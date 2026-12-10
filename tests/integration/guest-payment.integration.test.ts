import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";

import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { PaymentTerms } from "@/config/payments";
import { PrismaClient } from "@/db/generated/client";
import type { PaystackTransaction } from "@/lib/paystack/payment";

import { startDisposablePostgres } from "./disposable-postgres";

const clients = vi.hoisted(() => ({ app: undefined as PrismaClient | undefined }));
vi.mock("@/db/prisma", () => ({
  get prisma() {
    if (!clients.app) {
      throw new Error("The test requires its disposable database.");
    }
    return clients.app;
  },
}));

import { toAdminOrder, toPublicOrder } from "@/features/orders/mappers/order.mapper";
import {
  findEffectiveDeliveryFee,
  listDeliveryRates,
  saveDeliveryRate,
} from "@/features/orders/repositories/delivery-rate.repository";
import {
  findPrivateCheckout,
  findPrivateCheckoutByPayment,
} from "@/features/orders/repositories/online-checkout.repository";
import {
  cancelRefundedOnlineOrder,
  holdOnlineFulfilment,
  releaseOnlineHold,
} from "@/features/orders/repositories/online-order-lifecycle.repository";
import {
  cancelOrderAndRestoreStock,
  createOrderWithStockDeduction,
  findAdminOrder,
  findOrderConfirmation,
  updateOrderStatus,
} from "@/features/orders/repositories/order.repository";
import {
  claimPaymentInitialization,
  claimVerification,
  listDuePaymentReferences,
  publishCheckoutLink,
  requestPaymentVerification,
  takeDueChargeSignals,
} from "@/features/orders/repositories/payment-attempt.repository";
import {
  recordPaymentVerification,
  recordRefundVerification,
} from "@/features/orders/repositories/payment-verification.repository";
import { getCheckoutQuote } from "@/features/orders/services/checkout-quote.service";
import {
  recheckPayment,
  sweepDuePayments,
} from "@/features/orders/services/online-payment.service";
import { canRestartOnlineOrder } from "@/features/orders/utils/payment-policy";

const migration = "20261202000000_guest_payments";
const terms: PaymentTerms = {
  mode: "TEST",
  minimumMinor: 100,
  maximumMinor: 10_000_000,
  initializationSeconds: 60,
  payableSeconds: 120,
  graceSeconds: 60,
  followUpSeconds: 86_400,
  captureClosesSession: true,
};
const hostedUrl = "https://checkout.paystack.com/synthetic";
let cluster: ReturnType<typeof startDisposablePostgres> | undefined;
let observer: PrismaClient;
let manualId: string;
let count = 0;
let providerId = 1000;

beforeAll(async () => {
  cluster = startDisposablePostgres({ beforeMigration: migration });
  const url = new URL(cluster.connectionString);
  url.searchParams.set("application_name", "jpscents_guest_observer");
  observer = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.href, max: 3 }) });
  const previous = await fixture();
  const legacy = await observer.order.create({
    data: {
      customer: {
        create: {
          name: "Legacy",
          whatsappNumber: "2348000000000",
          deliveryState: "Lagos",
          deliveryCity: "Ikeja",
          deliveryAddress: "Synthetic address",
        },
      },
      reference: "JP-LEGACY",
      subtotalMinor: 998_123,
      confirmationToken: randomUUID(),
      submissionKey: randomUUID(),
      items: {
        create: { perfumeVariantId: previous.variantId, quantity: 1, unitPriceMinor: 998_123 },
      },
      statusEvents: { create: { toStatus: "AWAITING_PAYMENT" } },
    },
  });
  manualId = legacy.id;
  cluster.applyMigration(migration);
  cluster.applyMigration("20261207000000_verified_unpaid_closure");

  // The repositories use Prisma over independent physical connections, separate from the observer.
  url.searchParams.set("application_name", "jpscents_guest_application");
  clients.app = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.href, max: 3 }) });
}, 20_000);

afterAll(async () => {
  try {
    await observer?.$disconnect();
    await clients.app?.$disconnect();
  } finally {
    cluster?.stop();
  }
});

async function fixture(stock = 2) {
  const id = randomUUID();
  const item = await observer.perfume.create({
    data: {
      slug: id,
      name: "Synthetic perfume",
      scentCue: "Amber",
      description: "Fixture",
      status: "PUBLISHED",
      scentCharacters: ["WARM"],
      occasions: ["EVERYDAY"],
      timesOfDay: ["DAY"],
      variants: { create: { sizeValue: 50, sizeUnit: "ML", priceMinor: 100_000, quantity: stock } },
    },
    include: { variants: true },
  });
  return {
    browserHash: id.replaceAll("-", ""),
    perfumeId: item.id,
    variantId: item.variants[0].id,
    input: {
      customerName: "Synthetic shopper",
      whatsappNumber: `234800${String(++count).padStart(7, "0")}`,
      email: `${id}@example.test`,
      deliveryState: "Anambra",
      deliveryCity: "Awka",
      deliveryAddress: "Synthetic address",
    },
    lines: [{ perfumeVariantId: item.variants[0].id, quantity: 1 }],
  };
}

async function quoteFor(f: Awaited<ReturnType<typeof fixture>>, purchaseId?: string) {
  await observer.deliveryStateRate.upsert({
    where: { state: "Anambra" },
    create: { state: "Anambra", overrideMinor: 20_000 },
    update: { overrideMinor: 20_000 },
  });
  const result = await getCheckoutQuote(
    f.input.deliveryState,
    f.lines,
    f.browserHash,
    terms,
    purchaseId,
  );
  if (!("quote" in result) || !result.quote) {
    throw new Error("The fixture quote must be available.");
  }
  return { browserHash: f.browserHash, fingerprint: result.quote.fingerprint, terms, purchaseId };
}

async function enroll() {
  const f = await fixture();
  const consent = await quoteFor(f);
  const result = await createOrderWithStockDeduction(f.lines, f.input, consent);
  if (!("order" in result) || !result.order) {
    throw new Error("The fixture online order must be saved.");
  }
  return { ...f, orderId: result.order.id, reference: result.order.reference };
}

async function expose(f: Awaited<ReturnType<typeof enroll>>) {
  const initialized = await claimPaymentInitialization(f.orderId, f.browserHash, "TEST");
  if (!initialized?.request) {
    throw new Error("The fixture must own initialization.");
  }
  const { id, reference } = initialized.request;
  expect(await publishCheckoutLink(f.orderId, id, hostedUrl)).toBe(true);
  return { id, reference };
}

async function paymentWindow(f: Awaited<ReturnType<typeof enroll>>, elapsed = false) {
  const now = Date.now();
  const cutoff = new Date(now - 20_000);
  await observer.onlineCheckout.update({
    where: { orderId: f.orderId },
    data: {
      initializeBy: new Date(now - 60_000),
      paymentCutoff: cutoff,
      holdUntil: new Date(now + (elapsed ? -1000 : 60_000)),
      followUpUntil: new Date(now + 300_000),
    },
  });
  await observer.paymentAttempt.updateMany({
    where: { orderId: f.orderId },
    data: { createdAt: new Date(now - 120_000) },
  });
  return cutoff;
}

function capture(
  reference: string,
  paidAt: Date,
  amountMinor = 120_000,
  status = "success",
): PaystackTransaction {
  return {
    reference,
    mode: "TEST",
    status,
    capture: {
      amountMinor: BigInt(amountMinor),
      transactionId: String(++providerId),
      currency: "NGN",
      paidAt,
    },
  };
}

async function verify(reference: string, facts: PaystackTransaction | null) {
  const lease = await claimVerification(reference, true);
  if (!lease) {
    throw new Error("The fixture verification lease is not available.");
  }
  const refunds = await recordPaymentVerification(lease, facts, false);
  return { lease, refunds };
}

async function stock(id: string) {
  return (await observer.perfumeVariant.findUniqueOrThrow({ where: { id } })).quantity;
}

describe("PostgreSQL approved acceptance", () => {
  it("upgrades a populated manual order, preserves amounts and keeps browser roles out of the new tables", async () => {
    const saved = await observer.order.findUniqueOrThrow({
      where: { id: manualId },
      include: { onlineCheckout: true, items: true },
    });
    expect(saved).toMatchObject({
      subtotalMinor: 998_123,
      onlineCheckout: null,
      items: [{ unitPriceMinor: 998_123 }],
    });
    expect(toAdminOrder((await findAdminOrder(saved.reference))!, new Map())).toMatchObject({
      legacy: true,
      subtotalMinor: 998_123,
    });
    expect(await updateOrderStatus(saved.reference, "PAID")).toEqual({ ok: true });
    for (const role of ["anon", "authenticated"]) {
      const grants = await observer.$queryRaw<
        Array<{ canRead: boolean; canWrite: boolean; secured: boolean }>
      >`
        SELECT has_table_privilege(${role}, c.oid, 'SELECT') AS "canRead",
               has_table_privilege(${role}, c.oid, 'INSERT, UPDATE, DELETE') AS "canWrite",
               c.relrowsecurity AND c.relforcerowsecurity AS secured
        FROM pg_class c WHERE c.relname IN ('DeliveryRateGroup', 'DeliveryStateRate', 'DeliveryRatePolicy', 'OnlineCheckout', 'PaymentAttempt', 'PaymentCapture', 'PaymentChargeSignal', 'PaymentSweep')
      `;
      expect(grants).toHaveLength(8);
      expect(grants.every((grant) => !grant.canRead && !grant.canWrite && grant.secured)).toBe(
        true,
      );
    }
  });

  it("confirms every due payment through a slow single-connection pool", async () => {
    const orders: Awaited<ReturnType<typeof enroll>>[] = [];
    const charges = new Map<string, object>();
    for (let i = 0; i < 3; i++) {
      const order = await enroll();
      const attempt = await expose(order);
      const cutoff = await paymentWindow(order);
      await observer.paymentAttempt.update({
        where: { id: attempt.id },
        data: { nextCheckAt: new Date() },
      });
      orders.push(order);
      charges.set(`https://api.paystack.co/transaction/verify/${attempt.reference}`, {
        reference: attempt.reference,
        domain: "test",
        status: "success",
        amount: 120_000,
        currency: "NGN",
        paid_at: cutoff.toISOString(),
        id: ++providerId,
      });
    }
    const pool = new PrismaPg({ connectionString: cluster!.connectionString, max: 1 });
    const connect = pool.connect.bind(pool);
    vi.spyOn(pool, "connect").mockImplementationOnce(async () => {
      const connection = await connect();
      const start = connection.startTransaction.bind(connection);
      vi.spyOn(connection, "startTransaction").mockImplementation(async (level) => {
        const transaction = await start(level);
        // Model a slow round trip while the transaction owns the only connection.
        await setTimeout(400);
        return transaction;
      });
      return connection;
    });
    const worker = new PrismaClient({ adapter: pool, transactionOptions: { maxWait: 650 } });
    const previousClient = clients.app;
    clients.app = worker;
    vi.stubEnv("PAYSTACK_TEST_SECRET_KEY", "sk_test_fixture");
    vi.stubGlobal("fetch", (url: string) => {
      const data = charges.get(url);
      return Promise.resolve(Response.json({ status: Boolean(data), data }));
    });
    try {
      expect(await sweepDuePayments()).toMatchObject({
        checked: orders.length,
        failures: 0,
        completedAt: expect.any(String),
      });
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      clients.app = previousClient;
      await worker.$disconnect();
    }
    for (const order of orders) {
      const saved = await observer.order.findUniqueOrThrow({
        where: { id: order.orderId },
        include: { statusEvents: { where: { toStatus: "PAID" } } },
      });
      expect(saved.status).toBe("PAID");
      expect(saved.statusEvents).toHaveLength(1);
      expect(await stock(order.variantId)).toBe(1);
    }
  });

  it("checks active holds ahead of older work even if a webhook is missing", async () => {
    const olderOrder = await enroll();
    const older = await expose(olderOrder);
    const olderCheckAt = new Date(Date.now() - 60_000);
    await paymentWindow(olderOrder, true);
    await observer.paymentAttempt.update({
      where: { id: older.id },
      data: { nextCheckAt: olderCheckAt },
    });
    const signed = await expose(await enroll());
    const paid = capture(signed.reference, new Date());
    await requestPaymentVerification(signed.reference, "TEST", false, paid.capture!.transactionId);
    const unsigned = await expose(await enroll());
    await observer.paymentAttempt.update({
      where: { id: unsigned.id },
      data: { nextCheckAt: new Date(Date.now() - 30_000) },
    });

    expect(await listDuePaymentReferences(new Date(), 1)).toEqual([
      { reference: signed.reference },
    ]);

    await requestPaymentVerification(older.reference, "TEST", false, String(++providerId));
    await observer.paymentAttempt.update({
      where: { id: older.id },
      data: { nextCheckAt: olderCheckAt },
    });
    expect(await listDuePaymentReferences(new Date(), 1)).toEqual([
      { reference: signed.reference },
    ]);

    await verify(signed.reference, paid);
    expect(await listDuePaymentReferences(new Date(), 2)).toEqual([
      { reference: unsigned.reference },
      { reference: older.reference },
    ]);
  });

  it("handles group moves, standalone and zero overrides, stale saves and protected deletion", async () => {
    const change = async (data: Parameters<typeof saveDeliveryRate>[0]) => {
      const result = await saveDeliveryRate(data, (await listDeliveryRates()).version);
      expect(result).toHaveProperty("rates");
    };
    const empty = await listDeliveryRates();
    await change({ kind: "group", id: null, name: "South East", feeMinor: 25_000 });
    await change({ kind: "group", id: null, name: "North Central", feeMinor: 35_000 });
    const { groups } = await listDeliveryRates();
    const east = groups.find((item) => item.name === "South East")!;
    const central = groups.find((item) => item.name === "North Central")!;
    await change({ kind: "state", state: "Anambra", groupId: east.id, overrideMinor: 0 });
    await change({ kind: "state", state: "Enugu", groupId: east.id, overrideMinor: null });
    await change({ kind: "state", state: "FCT", groupId: central.id, overrideMinor: null });
    await change({ kind: "state", state: "Lagos", groupId: null, overrideMinor: 50_000 });
    expect(await findEffectiveDeliveryFee("Anambra")).toBe(0);
    expect(await findEffectiveDeliveryFee("Enugu")).toBe(25_000);
    expect(await findEffectiveDeliveryFee("FCT")).toBe(35_000);
    expect(await findEffectiveDeliveryFee("Lagos")).toBe(50_000);
    expect(await findEffectiveDeliveryFee("Kano")).toBeNull();
    expect(await saveDeliveryRate({ kind: "delete", id: east.id }, empty.version)).toHaveProperty(
      "error",
    );
    const current = await listDeliveryRates();
    expect(await saveDeliveryRate({ kind: "delete", id: east.id }, current.version)).toHaveProperty(
      "error",
    );
    expect((await listDeliveryRates()).version).toBe(current.version);
    await change({ kind: "state", state: "Anambra", groupId: east.id, overrideMinor: null });
    expect(await findEffectiveDeliveryFee("Anambra")).toBe(25_000);
    await change({ kind: "state", state: "Anambra", groupId: central.id, overrideMinor: null });
    expect(await findEffectiveDeliveryFee("Anambra")).toBe(35_000);
  });

  it("rolls back stale consent when equal totals hide a delivery and item-price change", async () => {
    const f = await fixture(1);
    await observer.perfume.update({ where: { id: f.perfumeId }, data: { isBestseller: true } });
    const consent = await quoteFor(f);
    await observer.deliveryStateRate.update({
      where: { state: "Anambra" },
      data: { overrideMinor: 15_000 },
    });
    await observer.perfumeVariant.update({
      where: { id: f.variantId },
      data: { priceMinor: 105_000 },
    });
    const result = await createOrderWithStockDeduction(
      f.lines,
      { ...f.input, deliveryCity: "Onitsha" },
      consent,
    );
    expect(result).toMatchObject({
      quoteChanged: { totalMinor: 120_000, deliveryFeeMinor: 15_000, subtotalMinor: 105_000 },
    });
    expect(await stock(f.variantId)).toBe(1);
    expect(await observer.perfume.findUniqueOrThrow({ where: { id: f.perfumeId } })).toMatchObject({
      isBestseller: true,
    });
    expect(await findPrivateCheckout(f.browserHash)).toBeNull();
    expect(
      await observer.customer.count({ where: { whatsappNumber: f.input.whatsappNumber } }),
    ).toBe(0);
    await observer.perfume.update({ where: { id: f.perfumeId }, data: { isBestseller: false } });
  });

  it("opens a different cart and keeps the original payment recoverable", async () => {
    const previous = await enroll();
    const attempt = await expose(previous);
    await observer.order.update({
      where: { id: previous.orderId },
      data: { submissionKey: `online:${previous.browserHash}:first` },
    });
    const previousConsent = {
      browserHash: previous.browserHash,
      fingerprint: "legacy retry does not need a new quote",
      terms,
    };
    const retry = await createOrderWithStockDeduction(
      previous.lines,
      previous.input,
      previousConsent,
    );
    expect(retry).toMatchObject({ duplicate: true, order: { id: previous.orderId } });

    const extra = await fixture();
    const different = { ...previous, lines: [...previous.lines, ...extra.lines] };
    const consent = await quoteFor(different);
    const newOrder = await createOrderWithStockDeduction(different.lines, different.input, consent);
    expect(newOrder).toMatchObject({ duplicate: false, order: { status: "AWAITING_PAYMENT" } });
    const reordered = await createOrderWithStockDeduction(
      [...different.lines].reverse(),
      different.input,
      consent,
    );
    expect(reordered).toMatchObject({
      duplicate: true,
      order: { reference: (await findPrivateCheckout(previous.browserHash))?.reference },
    });

    expect(
      await findPrivateCheckoutByPayment(previous.browserHash, attempt.reference),
    ).toMatchObject({ id: previous.orderId });
    expect(await findPrivateCheckoutByPayment(extra.browserHash, attempt.reference)).toBeNull();
    expect(
      await claimPaymentInitialization(previous.orderId, previous.browserHash, "TEST"),
    ).toEqual({ url: hostedUrl });
  });

  it("serializes two Pay requests and fences a late initializer after private recovery", async () => {
    const f = await fixture(1);
    await observer.perfume.update({ where: { id: f.perfumeId }, data: { isBestseller: true } });
    const consent = await quoteFor(f, randomUUID());
    const [one, two] = await Promise.all([
      createOrderWithStockDeduction(f.lines, f.input, consent),
      createOrderWithStockDeduction(f.lines, f.input, consent),
    ]);
    expect([one, two].filter((result) => "duplicate" in result && result.duplicate)).toHaveLength(
      1,
    );
    const saved = await observer.order.findFirstOrThrow({
      where: { onlineCheckout: { is: { browserHash: f.browserHash } } },
      include: { onlineCheckout: { include: { attempts: true } }, statusEvents: true, items: true },
    });
    expect(saved).toMatchObject({
      statusEvents: [{ toStatus: "AWAITING_PAYMENT" }],
      items: [{ unitPriceMinor: 100_000 }],
      onlineCheckout: {
        totalMinor: 120_000,
        deliveryFeeMinor: 20_000,
        attempts: [{ publishedAt: null }],
      },
    });
    expect(await stock(f.variantId)).toBe(0);
    expect(await observer.perfume.findUniqueOrThrow({ where: { id: f.perfumeId } })).toMatchObject({
      isBestseller: false,
    });
    expect(await findPrivateCheckout(f.browserHash)).toMatchObject({
      id: saved.id,
      confirmationToken: saved.confirmationToken,
    });
    expect(await findPrivateCheckout("unrelated", saved.reference)).toBeNull();

    const first = await claimPaymentInitialization(saved.id, f.browserHash, "TEST");
    expect(first?.request).toBeDefined();
    expect(await claimPaymentInitialization(saved.id, f.browserHash, "TEST")).toBeNull();
    await observer.paymentAttempt.updateMany({
      where: { orderId: saved.id },
      data: { initializingAt: new Date(Date.now() - 16_000) },
    });
    const second = await claimPaymentInitialization(saved.id, f.browserHash, "TEST");
    expect(second?.request?.reference).not.toBe(first?.request?.reference);
    expect(await publishCheckoutLink(saved.id, first!.request!.id, hostedUrl)).toBe(false);
    expect(await publishCheckoutLink(saved.id, second!.request!.id, hostedUrl)).toBe(true);
    expect(await claimPaymentInitialization(saved.id, f.browserHash, undefined)).toEqual({
      url: hostedUrl,
    });
    expect(
      await observer.paymentAttempt.count({
        where: { orderId: saved.id, publishedAt: { not: null } },
      }),
    ).toBe(1);
  });

  it("keeps a queued charge through release and blocks a replacement link while the earlier reference is unresolved", async () => {
    const f = await enroll();
    const first = (await claimPaymentInitialization(f.orderId, f.browserHash, "TEST"))!.request!;
    await observer.paymentAttempt.update({
      where: { id: first.id },
      data: { initializingAt: new Date(Date.now() - 16_000) },
    });
    const replacement = (await claimPaymentInitialization(f.orderId, f.browserHash, "TEST"))!
      .request!;
    const signalId = "190011";
    await requestPaymentVerification(first.reference, "TEST", false, signalId);
    expect(await publishCheckoutLink(f.orderId, replacement.id, hostedUrl)).toBe(false);
    expect(await claimPaymentInitialization(f.orderId, f.browserHash, "TEST")).toBeNull();

    const cutoff = await paymentWindow(f, true);
    expect(await releaseOnlineHold(f.orderId)).toBe(true);
    const savedSignal = await observer.paymentChargeSignal.findFirstOrThrow({
      where: { attemptId: first.id },
    });
    expect(savedSignal).toMatchObject({ providerTransactionId: signalId, processedAt: null });
    const facts = capture(first.reference, cutoff);
    await verify(first.reference, {
      ...facts,
      capture: { ...facts.capture!, transactionId: signalId },
    });
    expect(
      await observer.paymentChargeSignal.findFirstOrThrow({ where: { attemptId: first.id } }),
    ).toMatchObject({
      processedAt: expect.any(Date),
    });
    expect(await observer.order.findUniqueOrThrow({ where: { id: f.orderId } })).toMatchObject({
      status: "CANCELLED",
    });
    expect(await stock(f.variantId)).toBe(2);
  });

  it("retains separate queued charge IDs and prevents dispatch until every notice is resolved", async () => {
    const f = await enroll();
    const attempt = await expose(f);
    const first = capture(attempt.reference, new Date());
    const second = capture(attempt.reference, new Date());
    await requestPaymentVerification(
      attempt.reference,
      "TEST",
      false,
      first.capture!.transactionId,
    );
    await requestPaymentVerification(
      attempt.reference,
      "TEST",
      false,
      second.capture!.transactionId,
    );
    const { lease } = await verify(attempt.reference, first);
    expect(await updateOrderStatus(f.reference, "DELIVERED")).toHaveProperty("error");
    await recordPaymentVerification(lease, second, false);
    expect(
      await observer.paymentChargeSignal.count({
        where: { attemptId: attempt.id, processedAt: { not: null } },
      }),
    ).toBe(2);
    expect(await observer.paymentCapture.count({ where: { attemptId: attempt.id } })).toBe(2);
    expect(await updateOrderStatus(f.reference, "DELIVERED")).toHaveProperty("error");
  });

  it("keeps the receipt checking until a queued charge confirms the order", async () => {
    const f = await enroll();
    const attempt = await expose(f);
    const charge = capture(attempt.reference, new Date());
    await requestPaymentVerification(
      attempt.reference,
      "TEST",
      false,
      charge.capture!.transactionId,
    );
    const { confirmationToken } = (await findPrivateCheckout(f.browserHash, f.reference))!;
    const pending = (await findOrderConfirmation(confirmationToken))!;
    expect(toPublicOrder(pending, new Map()).online).toMatchObject({
      phase: "checking",
      canResume: false,
      canRestart: false,
    });
    expect(await updateOrderStatus(f.reference, "DELIVERED")).toHaveProperty("error");

    await verify(attempt.reference, charge);
    const paid = (await findOrderConfirmation(confirmationToken))!;
    expect(toPublicOrder(paid, new Map()).online?.phase).toBe("paid");
    expect(await stock(f.variantId)).toBe(1);
    expect(
      await observer.orderStatusEvent.count({
        where: { orderId: f.orderId, toStatus: "PAID" },
      }),
    ).toBe(1);
  });

  it("checks new charge notices even while older signed items remain unavailable", async () => {
    const f = await enroll();
    const attempt = await expose(f);
    for (const id of ["100", "200", "300", "400"]) {
      await requestPaymentVerification(attempt.reference, "TEST", false, id);
    }
    const first = await takeDueChargeSignals(attempt.id);
    expect(first.map((item) => item.providerTransactionId)).toEqual(["100", "200", "300"]);
    const second = await takeDueChargeSignals(attempt.id);
    expect(second[0].providerTransactionId).toBe("400");
    expect(
      await observer.paymentChargeSignal.count({
        where: { attemptId: attempt.id, processedAt: null },
      }),
    ).toBe(4);
  });

  it("keeps a late signed refund due until resolved and retains a pending refund across an empty lookup", async () => {
    const f = await enroll();
    const attempt = await expose(f);
    const paid = capture(attempt.reference, new Date());
    await verify(attempt.reference, paid);
    await paymentWindow(f, true);
    await observer.onlineCheckout.update({
      where: { orderId: f.orderId },
      data: {
        followUpUntil: new Date(Date.now() - 500),
      },
    });
    await requestPaymentVerification(attempt.reference, "TEST", true);
    await observer.paymentAttempt.update({
      where: { id: attempt.id },
      data: { verificationLeaseUntil: null },
    });
    const { lease, refunds } = await verify(attempt.reference, { ...paid, status: "reversed" });
    expect(refunds).toHaveLength(1);
    const queued = await observer.paymentAttempt.findUniqueOrThrow({ where: { id: attempt.id } });
    expect(queued.refundCheckPending).toBe(true);
    expect(queued.nextCheckAt).not.toBeNull();
    await recordRefundVerification(lease, refunds[0].id, { state: "PENDING" }, new Date());
    await recordRefundVerification(lease, refunds[0].id, { state: "NONE" }, new Date());
    expect(
      await observer.paymentCapture.findUniqueOrThrow({ where: { id: refunds[0].id } }),
    ).toMatchObject({
      refundState: "PENDING",
    });
    expect(await updateOrderStatus(f.reference, "DELIVERED")).toHaveProperty("error");
    await recordRefundVerification(
      lease,
      refunds[0].id,
      { state: "PROCESSED", refundId: "12345" },
      new Date(),
    );
    expect(
      await observer.paymentAttempt.findUniqueOrThrow({ where: { id: attempt.id } }),
    ).toMatchObject({
      refundCheckPending: false,
    });
  });

  it("accepts verified on-time payment in grace exactly once and isolates same-total orders", async () => {
    const paid = await enroll();
    const other = await enroll();
    const attempt = await expose(paid);
    const cutoff = await paymentWindow(paid);
    expect(await updateOrderStatus(paid.reference, "PAID")).toHaveProperty("error");
    const payment = capture(attempt.reference, cutoff);
    await verify(attempt.reference, payment);
    await observer.paymentAttempt.update({
      where: { id: attempt.id },
      data: { verificationLeaseUntil: null },
    });
    await verify(attempt.reference, payment);
    expect(await releaseOnlineHold(paid.orderId)).toBe(false);
    const saved = await observer.order.findUniqueOrThrow({
      where: { id: paid.orderId },
      include: { statusEvents: true },
    });
    expect(saved.status).toBe("PAID");
    expect(saved.statusEvents.filter((event) => event.toStatus === "PAID")).toHaveLength(1);
    expect(await stock(paid.variantId)).toBe(1);
    expect(await observer.order.findUniqueOrThrow({ where: { id: other.orderId } })).toMatchObject({
      status: "AWAITING_PAYMENT",
    });
    expect(await updateOrderStatus(paid.reference, "DELIVERED")).toEqual({ ok: true });
    expect(await cancelRefundedOnlineOrder(paid.orderId, "fixture-admin")).toHaveProperty("error");
    expect(await stock(paid.variantId)).toBe(1);
  });

  it("keeps a published decline unresolved even after the stock hold expires", async () => {
    const f = await enroll();
    const attempt = await expose(f);
    const failed: PaystackTransaction = {
      reference: attempt.reference,
      mode: "TEST",
      status: "failed",
      capture: null,
    };
    await verify(attempt.reference, null);
    expect(
      await observer.paymentAttempt.findUniqueOrThrow({ where: { id: attempt.id } }),
    ).toMatchObject({
      resumeBlocked: true,
    });
    expect(await claimPaymentInitialization(f.orderId, f.browserHash, "TEST")).toEqual({
      url: hostedUrl,
    });
    expect(await releaseOnlineHold(f.orderId)).toBe(false);
    await paymentWindow(f);
    await observer.paymentAttempt.update({
      where: { id: attempt.id },
      data: { verificationLeaseUntil: null },
    });
    await verify(attempt.reference, null);
    expect(await releaseOnlineHold(f.orderId)).toBe(false);
    expect(await claimPaymentInitialization(f.orderId, f.browserHash, "TEST")).toBeNull();
    await observer.paymentAttempt.update({
      where: { id: attempt.id },
      data: { verificationLeaseUntil: null },
    });
    await verify(attempt.reference, failed);
    expect(await releaseOnlineHold(f.orderId)).toBe(false);
    await observer.paymentAttempt.update({
      where: { id: attempt.id },
      data: { closedAt: new Date(), nextCheckAt: null, verificationLeaseUntil: null },
    });
    expect(await releaseOnlineHold(f.orderId)).toBe(false);
    await paymentWindow(f, true);
    expect(await releaseOnlineHold(f.orderId)).toBe(true);
    expect(await releaseOnlineHold(f.orderId)).toBe(false);
    expect(await stock(f.variantId)).toBe(2);
    const previous = (await findPrivateCheckout(f.browserHash))!;
    expect(canRestartOnlineOrder(previous)).toBe(false);
    const nextQuote = await quoteFor(f);
    const next = await createOrderWithStockDeduction(f.lines, f.input, {
      ...nextQuote,
      after: previous.reference,
    });
    expect(next).toMatchObject({ error: expect.stringContaining("still being resolved") });
    const lease = await claimVerification(attempt.reference);
    expect(lease).not.toBeNull();
    await recordPaymentVerification(lease!, failed, false);
    expect(
      await observer.paymentAttempt.findUniqueOrThrow({ where: { id: attempt.id } }),
    ).toMatchObject({
      closedAt: null,
      nextCheckAt: expect.any(Date),
    });
    expect(await observer.order.findUniqueOrThrow({ where: { id: f.orderId } })).toMatchObject({
      status: "CANCELLED",
    });
  });

  it.each(["failed", "abandoned"])("retries after verified %s expiry", async (status) => {
    const f = await enroll();
    const attempt = await expose(f);
    vi.stubEnv("PAYSTACK_TEST_SECRET_KEY", "sk_test_fixture");
    vi.stubEnv("PAYSTACK_TEST_VERIFIED_UNPAID_CLOSURE_STATUS", "failed,abandoned");
    let providerStatus = status;
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      expect(url).toBe(`https://api.paystack.co/transaction/verify/${attempt.reference}`);
      return Response.json({
        status: true,
        data: {
          reference: attempt.reference,
          domain: "test",
          status: providerStatus,
          paid_at: null,
        },
      });
    });
    const check = async () => {
      await observer.paymentAttempt.update({
        where: { id: attempt.id },
        data: { verificationLeaseUntil: null },
      });
      return await recheckPayment(attempt.reference, true);
    };
    try {
      expect(await check()).toEqual({ released: false });
      expect(await claimPaymentInitialization(f.orderId, f.browserHash, "TEST")).toEqual({
        url: hostedUrl,
      });

      await paymentWindow(f);
      providerStatus = "pending";
      expect(await check()).toEqual({ released: false });
      expect(canRestartOnlineOrder((await findPrivateCheckout(f.browserHash, f.reference))!)).toBe(
        false,
      );

      providerStatus = status;
      expect(await check()).toEqual({ released: true });
      expect(await releaseOnlineHold(f.orderId)).toBe(false);
      expect(await stock(f.variantId)).toBe(2);
      const previous = (await findPrivateCheckout(f.browserHash, f.reference))!;
      expect(previous.status).toBe("CANCELLED");
      expect(canRestartOnlineOrder(previous)).toBe(true);
      expect(
        await observer.orderStatusEvent.count({
          where: { orderId: f.orderId, toStatus: "CANCELLED" },
        }),
      ).toBe(1);

      const next = await createOrderWithStockDeduction(f.lines, f.input, {
        ...(await quoteFor(f)),
        after: f.reference,
      });
      expect(next).toMatchObject({
        duplicate: false,
        order: { status: "AWAITING_PAYMENT" },
      });
      expect("order" in next && next.order?.id).not.toBe(f.orderId);
      expect(await observer.order.findUniqueOrThrow({ where: { id: f.orderId } })).toMatchObject({
        status: "CANCELLED",
      });
    } finally {
      fetch.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it("keeps the hold when unpaid evidence comes from a lookup started too early or superseded by a charge notice", async () => {
    const f = await enroll();
    const attempt = await expose(f);
    const beforeCutoff = (await claimVerification(attempt.reference, true))!;
    const cutoff = new Date(beforeCutoff.startedAt.getTime() + 60_000);
    await observer.onlineCheckout.update({
      where: { orderId: f.orderId },
      data: { paymentCutoff: cutoff },
    });
    const unpaid: PaystackTransaction = {
      reference: attempt.reference,
      mode: "TEST",
      status: "failed",
      capture: null,
    };
    try {
      vi.setSystemTime(new Date(cutoff.getTime() + 1000));
      await recordPaymentVerification(beforeCutoff, unpaid, false, "failed");
      expect(await releaseOnlineHold(f.orderId)).toBe(false);

      const afterCutoff = (await claimVerification(attempt.reference, true))!;
      await requestPaymentVerification(attempt.reference, "TEST", false, "190012");
      await recordPaymentVerification(afterCutoff, unpaid, false, "failed");
      expect(await releaseOnlineHold(f.orderId)).toBe(false);
      expect(
        await observer.paymentAttempt.findUniqueOrThrow({ where: { id: attempt.id } }),
      ).toMatchObject({
        closedAt: null,
        verifiedUnpaidStatus: null,
        nextCheckAt: expect.any(Date),
      });
      expect(await stock(f.variantId)).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("records late and overdue captures without reopening or restoring more than once", async () => {
    const late = await enroll();
    const lateAttempt = await expose(late);
    await paymentWindow(late);
    await verify(lateAttempt.reference, capture(lateAttempt.reference, new Date()));
    expect(
      await observer.paymentCapture.findFirstOrThrow({ where: { attemptId: lateAttempt.id } }),
    ).toMatchObject({ issue: "PAYMENT_TIME" });

    const f = await enroll();
    const attempt = await expose(f);
    const cutoff = await paymentWindow(f, true);
    const lease = (await claimVerification(attempt.reference, true))!;
    const results = await Promise.all([
      recordPaymentVerification(lease, capture(attempt.reference, cutoff), false),
      releaseOnlineHold(f.orderId),
      releaseOnlineHold(f.orderId),
    ]);
    expect(results.filter((result) => result === true)).toHaveLength(1);
    expect(
      await observer.paymentCapture.findFirstOrThrow({ where: { attemptId: attempt.id } }),
    ).toMatchObject({ issue: "HOLD_RELEASED" });
    expect(
      await observer.orderStatusEvent.findMany({ where: { orderId: f.orderId } }),
    ).toHaveLength(2);
    expect(await stock(f.variantId)).toBe(2);
    expect(canRestartOnlineOrder((await findPrivateCheckout(f.browserHash))!)).toBe(false);
  });

  it("processes due work while checkout is paused and flags unresolved stock releases after 24 hours", async () => {
    const f = await enroll();
    const attempt = await expose(f);
    await paymentWindow(f, true);
    await observer.onlineCheckout.update({
      where: { orderId: f.orderId },
      data: { followUpUntil: new Date(Date.now() - 400) },
    });
    await requestPaymentVerification(attempt.reference, "LIVE", false, "556679");
    await requestPaymentVerification(attempt.reference, "TEST", false, "556679");
    const [one, two] = await Promise.all([sweepDuePayments(), sweepDuePayments()]);
    expect(one.failures + two.failures).toBe(0);
    expect(await observer.paymentSweep.findUniqueOrThrow({ where: { id: 1 } })).toMatchObject({
      oldestUnresolvedAt: expect.any(Date),
    });
    expect(await observer.order.findUniqueOrThrow({ where: { id: f.orderId } })).toMatchObject({
      status: "CANCELLED",
      stockRestoredAt: expect.any(Date),
    });
    expect(await stock(f.variantId)).toBe(2);
    const order = toAdminOrder((await findAdminOrder(f.reference))!, new Map());
    expect(order.online).toMatchObject({ phase: "expired", needsStaff: true, canRestart: false });
  });

  it("keeps mismatches, reversals and duplicate charges visible and cancels a refunded order once", async () => {
    const f = await enroll();
    const attempt = await expose(f);
    const cutoff = await paymentWindow(f);
    const paid = capture(attempt.reference, cutoff);
    await verify(attempt.reference, paid);
    await observer.paymentAttempt.update({
      where: { id: attempt.id },
      data: { verificationLeaseUntil: null },
    });
    const duplicate = capture(attempt.reference, cutoff);
    await verify(attempt.reference, duplicate);
    await observer.paymentAttempt.update({
      where: { id: attempt.id },
      data: { verificationLeaseUntil: null },
    });
    const mismatched = capture(attempt.reference, cutoff, 117_000);
    const { lease } = await verify(attempt.reference, mismatched);
    expect(await observer.paymentCapture.findMany({ where: { attemptId: attempt.id } })).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ issue: null }),
        expect.objectContaining({ issue: "DUPLICATE" }),
        expect.objectContaining({ issue: "AMOUNT_OR_CURRENCY" }),
      ]),
    );
    expect(await cancelOrderAndRestoreStock(f.reference)).toHaveProperty("error");
    expect(await updateOrderStatus(f.reference, "DELIVERED")).toHaveProperty("error");
    expect(await holdOnlineFulfilment(f.orderId, "fixture-admin")).toEqual({ ok: true });
    expect(await cancelRefundedOnlineOrder(f.orderId, "fixture-admin")).toHaveProperty("error");
    const captures = await observer.paymentCapture.findMany({ where: { attemptId: attempt.id } });
    await recordRefundVerification(lease, captures[0].id, { state: "PENDING" }, new Date());
    expect(await cancelRefundedOnlineOrder(f.orderId, "fixture-admin")).toHaveProperty("error");
    await observer.paymentAttempt.update({
      where: { id: attempt.id },
      data: { verificationLeaseUntil: null },
    });
    const reversal = await verify(attempt.reference, { ...paid, status: "reversed" });
    expect(await cancelRefundedOnlineOrder(f.orderId, "fixture-admin")).toHaveProperty("error");
    await Promise.all(
      captures.map(({ id }, i) =>
        recordRefundVerification(
          reversal.lease,
          id,
          { state: "PROCESSED", refundId: String(i + 1) },
          new Date(),
        ),
      ),
    );
    const results = await Promise.all([
      cancelRefundedOnlineOrder(f.orderId, "fixture-admin"),
      cancelRefundedOnlineOrder(f.orderId, "fixture-admin"),
    ]);
    expect(results).toEqual(expect.arrayContaining([{ ok: true }, { unchanged: true }]));
    expect(await stock(f.variantId)).toBe(2);
    expect(
      await observer.orderStatusEvent.count({
        where: { orderId: f.orderId, toStatus: "CANCELLED" },
      }),
    ).toBe(1);
    expect(canRestartOnlineOrder((await findPrivateCheckout(f.browserHash))!)).toBe(true);
    await observer.paymentAttempt.update({
      where: { id: attempt.id },
      data: {
        closedAt: new Date(cutoff.getTime() - 1),
        nextCheckAt: null,
        verificationLeaseUntil: null,
      },
    });
    expect(canRestartOnlineOrder((await findPrivateCheckout(f.browserHash))!)).toBe(false);
    expect(await claimVerification(attempt.reference)).toMatchObject({ id: attempt.id });
  });
});
