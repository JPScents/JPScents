import type { OrderStatus, PaymentIssue, RefundState } from "@/db/generated/client";

type CapturedPayment = { issue: PaymentIssue | null; refundState: RefundState };
type AttemptFacts = {
  closedAt: Date | null;
  paymentUncertain: boolean;
  captures: CapturedPayment[];
  chargeSignals: Array<{ providerTransactionId: string }>;
};

export type OnlineOrderFacts = {
  status: OrderStatus;
  stockRestoredAt: Date | null;
  onlineCheckout: {
    fulfilmentHeldAt: Date | null;
    attempts: AttemptFacts[];
  } | null;
};

export function hasOpenPaymentIssue(attempts: AttemptFacts[]) {
  return attempts.some(
    (attempt) =>
      attempt.paymentUncertain ||
      attempt.chargeSignals.length > 0 ||
      attempt.captures.some((capture) =>
        capture.issue !== null
          ? capture.refundState !== "PROCESSED"
          : capture.refundState !== "NONE" && capture.refundState !== "UNCHECKED",
      ),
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
  const attempts = order.onlineCheckout?.attempts;
  return Boolean(
    order.status === "CANCELLED" &&
    order.stockRestoredAt &&
    attempts?.length &&
    attempts.every(
      (attempt) =>
        attempt.closedAt &&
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
