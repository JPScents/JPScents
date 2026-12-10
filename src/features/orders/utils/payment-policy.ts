import type { OrderStatus, PaymentIssue, RefundState } from "@/db/generated/client";

type CapturedPayment = { issue: PaymentIssue | null; refundState: RefundState; verifiedAt: Date };
type AttemptFacts = {
  publishedAt: Date | null;
  closedAt: Date | null;
  verifiedUnpaidStatus: string | null;
  paymentUncertain: boolean;
  captures: CapturedPayment[];
  chargeSignals: Array<{ providerTransactionId: string }>;
};

export type OnlineOrderFacts = {
  status: OrderStatus;
  stockRestoredAt: Date | null;
  onlineCheckout: {
    fulfilmentHeldAt: Date | null;
    captureClosesSession: boolean;
    attempts: AttemptFacts[];
  } | null;
};

export function hasClosedPaymentSession(
  {
    publishedAt,
    closedAt,
    verifiedUnpaidStatus,
    captures,
  }: Pick<AttemptFacts, "publishedAt" | "closedAt" | "verifiedUnpaidStatus" | "captures">,
  captureClosesSession: boolean,
) {
  // Older records could mark a published decline closed even though Paystack still allowed retries.
  if (!closedAt) {
    return false;
  }
  return (
    !publishedAt ||
    Boolean(verifiedUnpaidStatus) ||
    (captureClosesSession && captures.some((capture) => capture.verifiedAt <= closedAt))
  );
}

type ResumableOrder = {
  status: OrderStatus;
  stockRestoredAt: Date | null;
  onlineCheckout: {
    paymentCutoff: Date;
    initializeBy: Date;
    captureClosesSession: boolean;
    attempts: Array<AttemptFacts & { retiredAt: Date | null; resumeBlocked: boolean }>;
  } | null;
};

export function canResumeOnlineOrder(order: ResumableOrder, now: Date) {
  const checkout = order.onlineCheckout;
  if (
    !checkout ||
    order.status !== "AWAITING_PAYMENT" ||
    order.stockRestoredAt ||
    now >= checkout.paymentCutoff ||
    hasOpenPaymentIssue(checkout.attempts) ||
    checkout.attempts.some((attempt) => attempt.captures.length)
  ) {
    return false;
  }
  const attempt = checkout.attempts.find((attempt) => !attempt.retiredAt);
  return Boolean(
    attempt &&
    !attempt.closedAt &&
    (attempt.publishedAt
      ? checkout.captureClosesSession || !attempt.resumeBlocked
      : !attempt.resumeBlocked && now < checkout.initializeBy),
  );
}

export function hasPaymentException(attempts: AttemptFacts[]) {
  return attempts.some(
    (attempt) =>
      attempt.paymentUncertain ||
      attempt.captures.some((capture) =>
        capture.issue !== null
          ? capture.refundState !== "PROCESSED"
          : capture.refundState !== "NONE" && capture.refundState !== "UNCHECKED",
      ),
  );
}

export function hasOpenPaymentIssue(attempts: AttemptFacts[]) {
  return (
    hasPaymentException(attempts) || attempts.some((attempt) => attempt.chargeSignals.length > 0)
  );
}

export function canDispatchOnlineOrder(order: OnlineOrderFacts) {
  const checkout = order.onlineCheckout;
  return Boolean(
    checkout &&
    order.status === "PAID" &&
    order.stockRestoredAt === null &&
    !checkout.fulfilmentHeldAt &&
    !hasOpenPaymentIssue(checkout.attempts) &&
    checkout.attempts.some((attempt) => attempt.captures.some((capture) => !capture.issue)),
  );
}

export function canRestartOnlineOrder(order: OnlineOrderFacts) {
  const checkout = order.onlineCheckout;
  return Boolean(
    order.status === "CANCELLED" &&
    order.stockRestoredAt &&
    checkout?.attempts.length &&
    checkout.attempts.every(
      (attempt) =>
        hasClosedPaymentSession(attempt, checkout.captureClosesSession) &&
        !attempt.paymentUncertain &&
        !attempt.chargeSignals.length &&
        attempt.captures.every((capture) => capture.refundState === "PROCESSED"),
    ),
  );
}

export function canShopAgain(order: OnlineOrderFacts) {
  return (
    canDispatchOnlineOrder(order) ||
    (order.status === "DELIVERED" &&
      !!order.onlineCheckout &&
      !hasOpenPaymentIssue(order.onlineCheckout.attempts))
  );
}
