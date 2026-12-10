import "server-only";

import { readPaymentTerms, readVerifiedUnpaidClosureStatuses } from "@/config/payments";
import {
  initializePaystack,
  lookupPaystackRefund,
  verifyPaystack,
  verifyPaystackCharge,
} from "@/lib/paystack/payment";

import {
  claimPaymentInitialization,
  claimVerification,
  listDuePaymentReferences,
  takeDueChargeSignals,
  publishCheckoutLink,
} from "../repositories/payment-attempt.repository";
import {
  listExpiredOnlineHolds,
  recordSweepCompletion,
  releaseOnlineHold,
} from "../repositories/online-order-lifecycle.repository";
import {
  recordPaymentVerification,
  recordRefundVerification,
} from "../repositories/payment-verification.repository";

export async function startOrResumePayment(orderId: string, browserHash: string) {
  const result = await claimPaymentInitialization(orderId, browserHash, readPaymentTerms()?.mode);
  if (!result) {
    return null;
  }
  if ("url" in result) {
    return result.url ?? null;
  }
  const url = await initializePaystack(result.request);
  if (
    !url ||
    !readPaymentTerms() ||
    !(await publishCheckoutLink(orderId, result.request.id, url))
  ) {
    return null;
  }
  return url;
}

export async function recheckPayment(reference: string, force = false, includeRefunds = false) {
  const lease = await claimVerification(reference, force);
  if (!lease) {
    return null;
  }
  const targets = await takeDueChargeSignals(lease.id);
  let refunds: Awaited<ReturnType<typeof recordPaymentVerification>> = [];
  if (targets.length) {
    // Provider transaction IDs distinguish multiple signed captures of one reference.
    const observed = await Promise.all(
      targets.map(({ providerTransactionId }) =>
        verifyPaystackCharge(lease.checkout.mode, lease.reference, providerTransactionId),
      ),
    );
    for (const transaction of observed) {
      refunds = await recordPaymentVerification(lease, transaction, includeRefunds);
    }
  } else {
    const observed = await verifyPaystack(lease.checkout.mode, lease.reference);
    const unpaidStatus = readVerifiedUnpaidClosureStatuses(lease.checkout.mode).find(
      (status) => status === observed?.status,
    );
    refunds = await recordPaymentVerification(lease, observed, includeRefunds, unpaidStatus);
  }
  if (refunds.length) {
    const checked = await Promise.all(
      refunds.map(async (capture) => {
        const observedAt = new Date();
        const outcome = await lookupPaystackRefund(
          capture.mode,
          capture.providerTransactionId,
          capture.amountMinor,
          capture.currency,
        );
        return { captureId: capture.id, outcome, observedAt };
      }),
    );
    for (const { captureId, outcome, observedAt } of checked) {
      await recordRefundVerification(lease, captureId, outcome, observedAt);
    }
  }
  return { released: await releaseOnlineHold(lease.orderId) };
}

export async function sweepDuePayments() {
  const now = new Date();
  let checked = 0;
  let released = 0;
  let failures = 0;
  // Provider downtime cannot delay the stock-restoration pass beyond grace.
  for (const { orderId } of await listExpiredOnlineHolds(now, 50)) {
    try {
      if (await releaseOnlineHold(orderId)) {
        released++;
      }
    } catch {
      failures++;
    }
  }
  // Six attempts at up to three charge and four refund lookups each fit Workers Free's 50 subrequests.
  const attempts = await listDuePaymentReferences(now, 6);
  // The runtime pool has one connection. Parallel checks can time out waiting
  // for each other's transactions when database round trips are slow.
  for (const { reference } of attempts) {
    try {
      const result = await recheckPayment(reference);
      if (result) {
        checked++;
        released += Number(result.released);
      }
    } catch {
      failures++;
    }
  }
  const completedAt = failures ? null : new Date();
  if (completedAt) {
    await recordSweepCompletion(completedAt);
  } else {
    console.error("[orders] payment reconciliation had failed operations", { failures });
  }
  return { checked, released, failures, completedAt: completedAt?.toISOString() ?? null };
}
