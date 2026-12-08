import "server-only";

import type { Prisma, OrderStatus } from "@/db/generated/client";
import { prisma } from "@/db/prisma";

import { lockOnlineOrder, unverifiedChargeSignals } from "./online-checkout.repository";
import { restorePlacedOrderStock } from "./order.repository";
import { unprovenPublishedClosure } from "./payment-attempt.repository";

const cancellationFacts = {
  order: {
    select: {
      status: true,
      stockRestoredAt: true,
      items: { select: { perfumeVariantId: true, quantity: true } },
    },
  },
  attempts: {
    select: {
      publishedAt: true,
      verifiedUnpaidStatus: true,
      paymentUncertain: true,
      refundCheckPending: true,
      chargeSignals: unverifiedChargeSignals,
      captures: { select: { refundState: true } },
    },
  },
} satisfies Prisma.OnlineCheckoutInclude;

type CheckoutForCancellation = Prisma.OnlineCheckoutGetPayload<{
  include: typeof cancellationFacts;
}>;

async function restoreOnlineStock(
  tx: Prisma.TransactionClient,
  checkout: CheckoutForCancellation,
  expectedStatus: OrderStatus,
  now: Date,
) {
  const claimed = await tx.order.updateMany({
    where: { id: checkout.orderId, status: expectedStatus, stockRestoredAt: null },
    data: { status: "CANCELLED", stockRestoredAt: now },
  });
  if (!claimed.count) {
    return false;
  }
  await restorePlacedOrderStock(tx, checkout.order.items);
  await tx.orderStatusEvent.create({
    data: { orderId: checkout.orderId, fromStatus: expectedStatus, toStatus: "CANCELLED" },
  });
  return true;
}

export async function releaseOnlineHold(orderId: string) {
  return await prisma.$transaction(async (tx) => {
    await lockOnlineOrder(tx, orderId);
    const checkout = await tx.onlineCheckout.findUnique({
      where: { orderId },
      include: cancellationFacts,
    });
    if (!checkout || checkout.order.status !== "AWAITING_PAYMENT") {
      return false;
    }
    const now = new Date();
    // After the issuance deadline even an in-flight initialization cannot publish a link.
    if (now >= checkout.initializeBy) {
      await tx.paymentAttempt.updateMany({
        where: {
          orderId,
          publishedAt: null,
          closedAt: null,
          paymentUncertain: false,
          captures: { none: {} },
          chargeSignals: { none: { processedAt: null } },
        },
        data: { closedAt: now },
      });
    }
    const unpaidClosed =
      now >= checkout.paymentCutoff &&
      checkout.attempts.every(
        (attempt) =>
          (!attempt.publishedAt || Boolean(attempt.verifiedUnpaidStatus)) &&
          !attempt.paymentUncertain &&
          !attempt.refundCheckPending &&
          !attempt.chargeSignals.length &&
          attempt.captures.length === 0,
      );
    if (now < checkout.holdUntil && !unpaidClosed) {
      return false;
    }
    return await restoreOnlineStock(tx, checkout, "AWAITING_PAYMENT", now);
  });
}

export async function listExpiredOnlineHolds(now: Date, take: number) {
  return await prisma.onlineCheckout.findMany({
    where: {
      order: { status: "AWAITING_PAYMENT" },
      OR: [
        { holdUntil: { lte: now } },
        {
          paymentCutoff: { lte: now },
          attempts: {
            every: {
              OR: [{ publishedAt: null }, { verifiedUnpaidStatus: { not: null } }],
              paymentUncertain: false,
              refundCheckPending: false,
              captures: { none: {} },
              chargeSignals: { none: { processedAt: null } },
            },
          },
        },
      ],
    },
    select: { orderId: true },
    orderBy: [{ holdUntil: "asc" }, { orderId: "asc" }],
    take,
  });
}

export async function findOnlineAdminOrder(reference: string) {
  return await prisma.onlineCheckout.findFirst({
    where: { order: { reference } },
    select: { orderId: true, attempts: { select: { reference: true } } },
  });
}

export async function holdOnlineFulfilment(orderId: string, adminId: string) {
  return await prisma.$transaction(async (tx) => {
    await lockOnlineOrder(tx, orderId);
    const changed = await tx.onlineCheckout.updateMany({
      where: { orderId, order: { status: "PAID", stockRestoredAt: null }, fulfilmentHeldAt: null },
      data: { fulfilmentHeldAt: new Date(), fulfilmentHeldBy: adminId },
    });
    return changed.count === 1
      ? { ok: true }
      : { error: "Refresh the order. Only a paid order awaiting dispatch can be placed on hold." };
  });
}

export async function cancelRefundedOnlineOrder(orderId: string, adminId: string) {
  return await prisma.$transaction(async (tx) => {
    await lockOnlineOrder(tx, orderId);
    const checkout = await tx.onlineCheckout.findUnique({
      where: { orderId },
      include: cancellationFacts,
    });
    if (!checkout) {
      return { error: "Order not found." } as const;
    }
    if (checkout.order.status === "CANCELLED" && checkout.order.stockRestoredAt) {
      return { unchanged: true } as const;
    }
    if (checkout.order.status !== "PAID" || !checkout.fulfilmentHeldAt) {
      return {
        error:
          "Place the paid order on hold before cancellation. Contact support for dispatched orders.",
      } as const;
    }

    const captures = checkout.attempts.flatMap((attempt) => attempt.captures);
    if (
      !captures.length ||
      checkout.attempts.some(
        (attempt) => attempt.paymentUncertain || attempt.chargeSignals.length > 0,
      ) ||
      captures.some((capture) => capture.refundState !== "PROCESSED")
    ) {
      return { error: "Verify a full processed refund for every captured payment first." } as const;
    }
    if (!(await restoreOnlineStock(tx, checkout, "PAID", new Date()))) {
      return { error: "The order changed. Refresh and try again." } as const;
    }
    await tx.onlineCheckout.update({
      where: { orderId },
      data: { stockConfirmedBy: adminId },
    });
    return { ok: true } as const;
  });
}

export async function recordSweepCompletion(now: Date) {
  await prisma.$executeRaw`
    INSERT INTO "PaymentSweep" ("id", "completedAt", "oldestUnresolvedAt")
    SELECT 1, ${now}, MIN(a."createdAt")
    FROM "PaymentAttempt" AS a
    JOIN "OnlineCheckout" AS c ON c."orderId" = a."orderId"
    WHERE (${unprovenPublishedClosure})
      OR a."paymentUncertain"
      OR EXISTS (
        SELECT 1 FROM "PaymentChargeSignal" AS s WHERE s."attemptId" = a.id AND s."processedAt" IS NULL
      )
      OR EXISTS (
        SELECT 1 FROM "PaymentCapture" AS p
        WHERE p."attemptId" = a.id AND p."refundState" <> 'PROCESSED'
          AND (p.issue IS NOT NULL OR p."refundState" IN ('PENDING', 'PARTIAL', 'UNAVAILABLE'))
      )
    ON CONFLICT ("id") DO UPDATE SET
      "completedAt" = EXCLUDED."completedAt",
      "oldestUnresolvedAt" = EXCLUDED."oldestUnresolvedAt"
    WHERE "PaymentSweep"."completedAt" < EXCLUDED."completedAt"
  `;
}
