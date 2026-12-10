import "server-only";

import { Prisma, type PaymentMode } from "@/db/generated/client";
import { prisma } from "@/db/prisma";

import { hasOpenPaymentIssue } from "../utils/payment-policy";
import {
  lockOnlineOrder,
  paymentReference,
  unverifiedChargeSignals,
} from "./online-checkout.repository";

const initializationLeaseMs = 15_000;
const verificationLeaseMs = 20_000;

export async function claimPaymentInitialization(
  orderId: string,
  browserHash: string,
  enabledMode: PaymentMode | undefined,
) {
  return await prisma.$transaction(async (tx) => {
    await lockOnlineOrder(tx, orderId);
    const checkout = await tx.onlineCheckout.findFirst({
      where: { orderId, browserHash },
      include: {
        order: { select: { status: true, stockRestoredAt: true, emailSnapshot: true } },
        attempts: { include: { captures: true, chargeSignals: unverifiedChargeSignals } },
      },
    });
    const now = new Date();
    if (
      !checkout ||
      checkout.order.status !== "AWAITING_PAYMENT" ||
      checkout.order.stockRestoredAt !== null ||
      checkout.paymentCutoff <= now ||
      hasOpenPaymentIssue(checkout.attempts) ||
      checkout.attempts.some((attempt) => attempt.captures.length > 0)
    ) {
      return null;
    }
    const attempt = checkout.attempts.find((entry) => entry.retiredAt === null);
    if (!attempt || attempt.closedAt || attempt.paymentUncertain) {
      return null;
    }
    if (attempt.publishedAt) {
      // Reopening the same reference cannot collect another payment when Paystack closes it on capture.
      return (checkout.captureClosesSession || !attempt.resumeBlocked) && attempt.hostedUrl
        ? { url: attempt.hostedUrl }
        : null;
    }
    if (
      checkout.mode !== enabledMode ||
      checkout.initializeBy <= now ||
      !checkout.order.emailSnapshot
    ) {
      return null;
    }
    let active = attempt;
    if (attempt.initializingAt) {
      if (now.getTime() - attempt.initializingAt.getTime() < initializationLeaseMs) {
        return null;
      }
      // The order lock serializes retirement with publication. The old link never left the server.
      await tx.paymentAttempt.update({
        where: { id: attempt.id },
        data: { retiredAt: now, closedAt: now },
      });
      active = await tx.paymentAttempt.create({
        data: { orderId, reference: paymentReference() },
        include: { captures: true, chargeSignals: unverifiedChargeSignals },
      });
    }
    await tx.paymentAttempt.update({
      where: { id: active.id },
      data: { initializingAt: now },
    });
    return {
      request: {
        id: active.id,
        reference: active.reference,
        mode: checkout.mode,
        amountMinor: checkout.totalMinor,
        email: checkout.order.emailSnapshot,
      },
    };
  });
}

export async function publishCheckoutLink(orderId: string, attemptId: string, hostedUrl: string) {
  return await prisma.$transaction(async (tx) => {
    await lockOnlineOrder(tx, orderId);
    const now = new Date();
    const published = await tx.paymentAttempt.updateMany({
      where: {
        id: attemptId,
        orderId,
        initializingAt: { not: null },
        retiredAt: null,
        publishedAt: null,
        closedAt: null,
        paymentUncertain: false,
        checkout: {
          initializeBy: { gt: now },
          attempts: {
            none: {
              OR: [
                { paymentUncertain: true },
                { captures: { some: {} } },
                { chargeSignals: { some: { processedAt: null } } },
              ],
            },
          },
          order: { status: "AWAITING_PAYMENT", stockRestoredAt: null },
        },
      },
      data: { publishedAt: now, hostedUrl, nextCheckAt: new Date(now.getTime() + 15_000) },
    });
    return published.count === 1;
  });
}

export async function requestPaymentVerification(
  reference: string,
  mode: PaymentMode,
  refundRequested: boolean,
  transactionId: string | null = null,
) {
  return await prisma.$transaction(async (tx) => {
    const attempt = await tx.paymentAttempt.findFirst({
      where: { reference, checkout: { mode } },
      select: { id: true, orderId: true },
    });
    if (!attempt) {
      return;
    }
    await lockOnlineOrder(tx, attempt.orderId);
    if (transactionId) {
      const recorded = await tx.paymentChargeSignal.upsert({
        where: {
          attemptId_providerTransactionId: {
            attemptId: attempt.id,
            providerTransactionId: transactionId,
          },
        },
        create: { attemptId: attempt.id, providerTransactionId: transactionId },
        update: {},
      });
      if (recorded.processedAt) {
        return;
      }
    }
    await tx.paymentAttempt.update({
      where: { id: attempt.id },
      data: {
        verificationVersion: { increment: 1 },
        nextCheckAt: new Date(),
        ...(refundRequested
          ? { paymentUncertain: true, resumeBlocked: true, refundCheckPending: true }
          : {}),
      },
    });
  });
}

const verificationLeaseSelect = {
  id: true,
  reference: true,
  orderId: true,
  verificationVersion: true,
  paymentUncertain: true,
  checkout: { select: { mode: true } },
} satisfies Prisma.PaymentAttemptSelect;

export async function claimVerification(reference: string, force = false) {
  const now = new Date();
  return await prisma.$transaction(async (tx) => {
    const leaseUntil = new Date(now.getTime() + verificationLeaseMs);
    const [claimed] = await tx.$queryRaw<Array<{ id: string }>>`
      UPDATE "PaymentAttempt" AS a
      SET "verificationLeaseUntil" = ${leaseUntil}, "verificationVersion" = a."verificationVersion" + 1
      FROM "OnlineCheckout" AS c
      WHERE c."orderId" = a."orderId"
        AND a.reference = ${reference}
        AND (a."verificationLeaseUntil" IS NULL OR a."verificationLeaseUntil" <= ${now})
        ${force ? Prisma.empty : Prisma.sql`AND ${verificationDue(now)}`}
      RETURNING a.id
    `;
    if (!claimed) {
      return null;
    }
    const attempt = await tx.paymentAttempt.findUniqueOrThrow({
      where: { id: claimed.id },
      select: verificationLeaseSelect,
    });
    return { ...attempt, startedAt: now };
  });
}

export type VerificationLease = NonNullable<Awaited<ReturnType<typeof claimVerification>>>;

// Match the restart policy, including legacy markers without verified evidence.
export const unprovenPublishedClosure = Prisma.sql`
  a."publishedAt" IS NOT NULL AND (
    a."closedAt" IS NULL OR (
      a."verifiedUnpaidStatus" IS NULL AND (NOT c."captureClosesSession" OR NOT EXISTS (
        SELECT 1 FROM "PaymentCapture" AS p
        WHERE p."attemptId" = a.id AND p."verifiedAt" <= a."closedAt"
      ))
    )
  )
`;

function verificationDue(now: Date) {
  return Prisma.sql`(
    a."nextCheckAt" <= ${now} OR (
      a."closedAt" IS NOT NULL AND c."followUpUntil" > ${now} AND (${unprovenPublishedClosure})
    )
  )`;
}

export async function listDuePaymentReferences(now: Date, take: number) {
  // Check active holds first so a missing webhook can still settle before expiry.
  return await prisma.$queryRaw<Array<{ reference: string }>>`
    SELECT a.reference FROM "PaymentAttempt" AS a
    JOIN "OnlineCheckout" AS c ON c."orderId" = a."orderId"
    JOIN "Order" AS o ON o.id = c."orderId"
    WHERE ${verificationDue(now)}
      AND (a."verificationLeaseUntil" IS NULL OR a."verificationLeaseUntil" <= ${now})
    ORDER BY CASE
      WHEN o.status <> 'AWAITING_PAYMENT' OR c."holdUntil" <= ${now} THEN 2
      WHEN EXISTS (
        SELECT 1 FROM "PaymentChargeSignal" AS signal
        WHERE signal."attemptId" = a.id AND signal."processedAt" IS NULL
      ) THEN 0
      ELSE 1
    END, a."nextCheckAt" ASC, a.id ASC
    LIMIT ${take}
  `;
}

export async function takeDueChargeSignals(attemptId: string) {
  return await prisma.$transaction(async (tx) => {
    const entries = await tx.paymentChargeSignal.findMany({
      where: { attemptId, processedAt: null },
      select: { providerTransactionId: true },
      orderBy: [
        { lastCheckedAt: { sort: "asc", nulls: "first" } },
        { recordedAt: "asc" },
        { providerTransactionId: "asc" },
      ],
      take: 3,
    });
    // Rotate unresolved entries so an unavailable response cannot starve later signed work.
    if (entries.length) {
      await tx.paymentChargeSignal.updateMany({
        where: {
          attemptId,
          processedAt: null,
          providerTransactionId: { in: entries.map((entry) => entry.providerTransactionId) },
        },
        data: { lastCheckedAt: new Date() },
      });
    }
    return entries;
  });
}
