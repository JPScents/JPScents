import "server-only";

import { randomBytes } from "node:crypto";

import type { PaymentTerms } from "@/config/payments";
import type { Prisma } from "@/db/generated/client";
import { prisma } from "@/db/prisma";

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
  attempts: { select: paymentAttemptFacts, orderBy: { createdAt: "asc" } },
} satisfies Prisma.OnlineCheckoutSelect;

const privateCheckoutSelect = {
  id: true,
  reference: true,
  confirmationToken: true,
  status: true,
  stockRestoredAt: true,
  items: { select: { perfumeVariantId: true, quantity: true } },
  onlineCheckout: { select: onlineOrderFacts },
} satisfies Prisma.OrderSelect;

export async function findPrivateCheckout(
  browserHash: string,
  reference?: string,
  db: Pick<Prisma.TransactionClient, "order"> = prisma,
) {
  return await db.order.findFirst({
    where: { reference, onlineCheckout: { is: { browserHash } } },
    select: privateCheckoutSelect,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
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
    unpaidClosureStatus: terms.unpaidClosureStatus,
    captureClosesSession: terms.captureClosesSession,
    attempts: { create: { reference: paymentReference() } },
  };
}
