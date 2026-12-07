import "server-only";

import type { PaymentIssue, Prisma } from "@/db/generated/client";
import { prisma } from "@/db/prisma";
import { isReversal, type PaystackTransaction, type RefundLookup } from "@/lib/paystack/payment";

import { hasClosedPaymentSession } from "../utils/payment-policy";
import { lockOnlineOrder } from "./online-checkout.repository";
import type { VerificationLease } from "./payment-attempt.repository";

const attemptDetails = {
  captures: true,
  checkout: {
    include: {
      order: { select: { status: true, stockRestoredAt: true } },
      attempts: {
        select: {
          paymentUncertain: true,
          captures: { select: { issue: true, refundState: true } },
        },
      },
    },
  },
} satisfies Prisma.PaymentAttemptInclude;

type Attempt = Prisma.PaymentAttemptGetPayload<{ include: typeof attemptDetails }>;
type CaptureFacts = NonNullable<PaystackTransaction["capture"]>;

function captureIssue(
  attempt: Attempt,
  transaction: PaystackTransaction,
  capture: CaptureFacts,
  now: Date,
): PaymentIssue | null {
  const { checkout } = attempt;
  if (transaction.status !== "success") {
    return "REVERSAL";
  }
  if (capture.amountMinor !== BigInt(checkout.totalMinor) || capture.currency !== "NGN") {
    return "AMOUNT_OR_CURRENCY";
  }
  if (checkout.order.status === "PAID" || checkout.order.status === "DELIVERED") {
    return "DUPLICATE";
  }
  const earliest = Math.floor(attempt.createdAt.getTime() / 1000) * 1000;
  if (
    !capture.paidAt ||
    capture.paidAt.getTime() < earliest ||
    capture.paidAt > checkout.paymentCutoff ||
    capture.paidAt > now
  ) {
    return "PAYMENT_TIME";
  }
  if (
    !attempt.publishedAt ||
    checkout.order.status !== "AWAITING_PAYMENT" ||
    checkout.order.stockRestoredAt ||
    now >= checkout.holdUntil
  ) {
    return "HOLD_RELEASED";
  }
  if (checkout.attempts.some((other) => other.paymentUncertain || other.captures.length > 0)) {
    return "PAYMENT_REVIEW";
  }
  return null;
}

async function writeCapture(
  tx: Prisma.TransactionClient,
  attempt: Attempt,
  transaction: PaystackTransaction,
  capture: CaptureFacts,
  now: Date,
) {
  const issue = captureIssue(attempt, transaction, capture, now);
  const written = await tx.paymentCapture.createMany({
    data: {
      attemptId: attempt.id,
      providerTransactionId: capture.transactionId,
      mode: transaction.mode,
      amountMinor: capture.amountMinor,
      currency: capture.currency,
      paidAt: capture.paidAt,
      verifiedAt: now,
      issue,
    },
    skipDuplicates: true,
  });
  if (written.count !== 1) {
    const existing = await tx.paymentCapture.findUniqueOrThrow({
      where: {
        mode_providerTransactionId: {
          mode: transaction.mode,
          providerTransactionId: capture.transactionId,
        },
      },
    });
    return (
      existing.attemptId === attempt.id &&
      existing.amountMinor === capture.amountMinor &&
      existing.currency === capture.currency
    );
  }
  if (issue === null) {
    const updated = await tx.$executeRaw`
      UPDATE "Order" AS o SET "status" = 'PAID', "updatedAt" = clock_timestamp()
      FROM "OnlineCheckout" AS c
      WHERE o."id" = ${attempt.orderId}::uuid AND c."orderId" = o."id"
        AND o."status" = 'AWAITING_PAYMENT' AND o."stockRestoredAt" IS NULL
        AND c."holdUntil" > clock_timestamp() AT TIME ZONE 'UTC'
    `;
    if (updated !== 1) {
      await tx.paymentCapture.update({
        where: {
          mode_providerTransactionId: {
            mode: transaction.mode,
            providerTransactionId: capture.transactionId,
          },
        },
        data: { issue: "HOLD_RELEASED" },
      });
    } else {
      await tx.orderStatusEvent.create({
        data: { orderId: attempt.orderId, fromStatus: "AWAITING_PAYMENT", toStatus: "PAID" },
      });
    }
  }
  return true;
}

function nextVerification(
  attempt: Attempt,
  now: Date,
  needed: boolean,
  signedWorkPending: boolean,
) {
  if (now >= attempt.checkout.followUpUntil) {
    return signedWorkPending ? new Date(now.getTime() + 300_000) : null;
  }
  if (!needed) {
    return null;
  }
  const due = [
    now.getTime() + 30_000,
    attempt.checkout.paymentCutoff.getTime(),
    attempt.checkout.holdUntil.getTime(),
    attempt.checkout.followUpUntil.getTime(),
  ].filter((value) => value > now.getTime());
  return new Date(Math.min(...due));
}

export async function recordPaymentVerification(
  lease: VerificationLease,
  observed: PaystackTransaction | null,
  includeRefunds: boolean,
  terminalUnpaidStatus: "failed" | "abandoned" | null = null,
) {
  return await prisma.$transaction(async (tx) => {
    await lockOnlineOrder(tx, lease.orderId);
    const attempt = await tx.paymentAttempt.findUniqueOrThrow({
      where: { id: lease.id },
      include: attemptDetails,
    });
    const now = new Date();
    const facts =
      observed?.reference === attempt.reference && observed.mode === attempt.checkout.mode
        ? observed
        : null;

    const captureMatches = facts?.capture
      ? await writeCapture(tx, attempt, facts, facts.capture, now)
      : false;
    if (captureMatches && facts?.capture) {
      await tx.paymentChargeSignal.updateMany({
        where: {
          attemptId: attempt.id,
          providerTransactionId: facts.capture.transactionId,
          processedAt: null,
        },
        data: { processedAt: now },
      });
    }
    const queuedCharges = await tx.paymentChargeSignal.count({
      where: { attemptId: attempt.id, processedAt: null },
    });
    const reversed = facts ? isReversal(facts.status) : false;
    const captures = await tx.paymentCapture.findMany({
      where: { attemptId: attempt.id },
      orderBy: [{ refundCheckedAt: { sort: "asc", nulls: "first" } }, { verifiedAt: "asc" }],
    });
    const reversedUnresolved =
      reversed &&
      (!captures.length || captures.some((capture) => capture.refundState !== "PROCESSED"));
    const unresolvedFacts =
      reversedUnresolved ||
      Boolean(facts?.capture && !captureMatches) ||
      (attempt.paymentUncertain && !facts?.capture);
    const staleSignal = attempt.verificationVersion !== lease.verificationVersion;
    const capturedClosed =
      !staleSignal &&
      now >= attempt.checkout.paymentCutoff &&
      captureMatches &&
      attempt.checkout.captureClosesSession &&
      (facts?.status === "success" ||
        captures.some(
          (capture) =>
            capture.refundState === "PROCESSED" &&
            capture.providerTransactionId === facts?.capture?.transactionId,
        ));
    // A lookup started before the cutoff can return after the cutoff.
    const unpaidClosed =
      !staleSignal &&
      !!attempt.publishedAt &&
      lease.startedAt >= attempt.checkout.paymentCutoff &&
      terminalUnpaidStatus !== null &&
      facts?.status === terminalUnpaidStatus &&
      !facts.capture &&
      !captures.length &&
      !queuedCharges &&
      !attempt.refundCheckPending &&
      !unresolvedFacts;
    const closedAt =
      (hasClosedPaymentSession(attempt, attempt.checkout.captureClosesSession)
        ? attempt.closedAt
        : null) ?? (capturedClosed || unpaidClosed ? now : null);
    const refundTargets = captures.filter(
      (capture) =>
        capture.refundState !== "PROCESSED" &&
        (includeRefunds ||
          reversed ||
          attempt.refundCheckPending ||
          attempt.paymentUncertain ||
          capture.issue !== null ||
          capture.refundState === "PENDING" ||
          capture.refundState === "PARTIAL" ||
          capture.refundState === "UNAVAILABLE"),
    );
    const refundCheckPending =
      attempt.refundCheckPending &&
      (!captures.length || captures.some((capture) => capture.refundState !== "PROCESSED"));
    const signedWorkPending = refundCheckPending || queuedCharges > 0;
    const needed = !closedAt || unresolvedFacts || signedWorkPending || refundTargets.length > 0;
    const safeToResume = facts?.status === "failed" || facts?.status === "abandoned";
    await tx.paymentAttempt.update({
      where: { id: attempt.id },
      data: {
        closedAt,
        ...(unpaidClosed ? { verifiedUnpaidStatus: terminalUnpaidStatus } : {}),
        ...(staleSignal
          ? {}
          : {
              nextCheckAt: nextVerification(attempt, now, needed, signedWorkPending),
              refundCheckPending,
              paymentUncertain:
                unresolvedFacts || (attempt.paymentUncertain && refundTargets.length > 0),
              resumeBlocked: !safeToResume || closedAt !== null,
            }),
      },
    });
    return refundTargets.slice(0, 4);
  });
}

export async function recordRefundVerification(
  lease: VerificationLease,
  captureId: string,
  outcome: RefundLookup,
  observedAt: Date,
) {
  await prisma.$transaction(async (tx) => {
    await lockOnlineOrder(tx, lease.orderId);
    const insufficientProof = outcome.state === "UNAVAILABLE" || outcome.state === "NONE";
    await tx.paymentCapture.updateMany({
      where: {
        id: captureId,
        attemptId: lease.id,
        refundState: {
          notIn: insufficientProof ? ["PROCESSED", "PENDING", "PARTIAL"] : ["PROCESSED"],
        },
        OR: [{ refundCheckedAt: null }, { refundCheckedAt: { lte: observedAt } }],
      },
      data: {
        refundState: outcome.state,
        refundCheckedAt: observedAt,
        ...(outcome.state === "PROCESSED"
          ? { providerRefundId: outcome.refundId, refundVerifiedAt: observedAt }
          : {}),
      },
    });
    if (outcome.state !== "PROCESSED") {
      return;
    }
    const unresolved = await tx.paymentCapture.count({
      where: { attemptId: lease.id, refundState: { not: "PROCESSED" } },
    });
    if (unresolved === 0) {
      await tx.paymentAttempt.updateMany({
        where: { id: lease.id, verificationVersion: lease.verificationVersion },
        data: { paymentUncertain: false, refundCheckPending: false },
      });
    }
  });
}
