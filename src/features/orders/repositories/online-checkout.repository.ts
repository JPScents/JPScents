import "server-only";

import { createHash, randomBytes } from "node:crypto";

import type { PaymentTerms } from "@/config/payments";
import type { Prisma } from "@/db/generated/client";
import { prisma } from "@/db/prisma";

import type { OrderCartLine } from "../types";

export const unverifiedChargeSignals = {
  where: { processedAt: null },
  select: { providerTransactionId: true },
  take: 1,
} satisfies Prisma.PaymentAttempt$chargeSignalsArgs;

export const paymentAttemptFacts = {
  reference: true,
  publishedAt: true,
  retiredAt: true,
  closedAt: true,
  verifiedUnpaidStatus: true,
  resumeBlocked: true,
  paymentUncertain: true,
  chargeSignals: unverifiedChargeSignals,
  captures: {
    select: {
      issue: true,
      refundState: true,
      verifiedAt: true,
    },
  },
} satisfies Prisma.PaymentAttemptSelect;

export const onlineOrderFacts = {
  deliveryFeeMinor: true,
  totalMinor: true,
  initializeBy: true,
  paymentCutoff: true,
  holdUntil: true,
  followUpUntil: true,
  fulfilmentHeldAt: true,
  captureClosesSession: true,
  attempts: { select: paymentAttemptFacts, orderBy: { createdAt: "asc" } },
} satisfies Prisma.OnlineCheckoutSelect;

const privateCheckoutSelect = {
  id: true,
  reference: true,
  submissionKey: true,
  confirmationToken: true,
  status: true,
  stockRestoredAt: true,
  items: { select: { perfumeVariantId: true, quantity: true } },
  onlineCheckout: { select: onlineOrderFacts },
} satisfies Prisma.OrderSelect;

function findBrowserCheckout(
  browserHash: string,
  where: Prisma.OrderWhereInput,
  db: Pick<Prisma.TransactionClient, "order">,
) {
  return db.order.findFirst({
    where: { AND: [where, { onlineCheckout: { is: { browserHash } } }] },
    select: privateCheckoutSelect,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
}

export function findPrivateCheckout(
  browserHash: string,
  reference?: string,
  db: Pick<Prisma.TransactionClient, "order"> = prisma,
) {
  return findBrowserCheckout(browserHash, { reference }, db);
}

export function findPrivateCheckoutByPayment(browserHash: string, reference: string) {
  return findBrowserCheckout(
    browserHash,
    {
      onlineCheckout: {
        is: { attempts: { some: { reference, publishedAt: { not: null }, retiredAt: null } } },
      },
    },
    prisma,
  );
}

const purchaseKeyPrefix = "online-cart:";

export function checkoutPurchaseKey(
  browserHash: string,
  lines: OrderCartLine[],
  purchaseId?: string,
) {
  const cart = lines
    .map(({ perfumeVariantId, quantity }) => `${perfumeVariantId}:${quantity}`)
    .sort();
  const cartHash = createHash("sha256").update(cart.join(",")).digest("hex");
  return `${purchaseKeyPrefix}${browserHash}:${purchaseId ?? "legacy"}:${cartHash}:`;
}

export function checkoutPurchaseId(submissionKey: string) {
  if (submissionKey.startsWith(purchaseKeyPrefix)) {
    const purchaseId = submissionKey.split(":")[2];
    return purchaseId === "legacy" ? undefined : purchaseId;
  }
}

export function findPurchaseCheckout(
  browserHash: string,
  lines: OrderCartLine[],
  purchaseId: string | undefined,
  db: Pick<Prisma.TransactionClient, "order"> = prisma,
  mode?: PaymentTerms["mode"],
) {
  const matches: Prisma.OrderWhereInput[] = [
    { submissionKey: { startsWith: checkoutPurchaseKey(browserHash, lines, purchaseId) } },
  ];
  if (!purchaseId) {
    // Older orders have no purchase key. Match the complete saved cart for older browser carts.
    matches.push({
      submissionKey: { not: { startsWith: purchaseKeyPrefix } },
      items: { every: { OR: lines } },
      AND: lines.map((line) => ({ items: { some: line } })),
    });
  }
  return findBrowserCheckout(browserHash, { onlineCheckout: { is: { mode } }, OR: matches }, db);
}

export async function lockCheckoutBrowser(tx: Prisma.TransactionClient, browserHash: string) {
  // A concurrent Pay may have no order row to lock yet.
  await tx.$queryRaw`
    SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${browserHash}, 234885101::bigint))
  `;
}

export async function lockOnlineOrder(tx: Prisma.TransactionClient, orderId: string) {
  await tx.$queryRaw`SELECT "orderId" FROM "OnlineCheckout" WHERE "orderId" = ${orderId}::uuid FOR UPDATE`;
}

export function paymentReference() {
  return `jp-${randomBytes(18).toString("hex")}`;
}

export function newOnlineCheckout(
  browserHash: string,
  deliveryFeeMinor: number,
  totalMinor: number,
  terms: PaymentTerms,
): Prisma.OnlineCheckoutCreateWithoutOrderInput {
  const now = Date.now();
  const initializeBy = now + terms.initializationSeconds * 1000;
  const paymentCutoff = initializeBy + terms.payableSeconds * 1000;
  return {
    browserHash,
    deliveryFeeMinor,
    totalMinor,
    mode: terms.mode,
    initializeBy: new Date(initializeBy),
    paymentCutoff: new Date(paymentCutoff),
    holdUntil: new Date(paymentCutoff + terms.graceSeconds * 1000),
    followUpUntil: new Date(now + terms.followUpSeconds * 1000),
    // The original schema requires this field. Session closure uses verified payment evidence.
    unpaidClosureStatus: "failed",
    captureClosesSession: terms.captureClosesSession,
    attempts: { create: { reference: paymentReference() } },
  };
}
