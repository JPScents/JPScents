import type {
  AdminOrderRecord,
  PublicOrderRecord,
  OrderRowRecord,
} from "../repositories/order.repository";
import type {
  AdminOrder,
  AdminOrderRow,
  OnlineOrderStatus,
  OnlinePaymentAdmin,
  PublicOrder,
} from "../types";
import {
  canDispatchOnlineOrder,
  canRestartOnlineOrder,
  hasOpenPaymentIssue,
} from "../utils/payment-policy";

type OrderImageUrls = ReadonlyMap<string, string | undefined>;

function toOrderItems(order: PublicOrderRecord, imageUrls: OrderImageUrls) {
  return order.items.map((item) => {
    const variant = item.perfumeVariant;
    const unit = item.sizeUnitSnapshot ?? variant.sizeUnit;
    const sizeUnit = unit === "ML" ? "mL" : unit || "unit";
    const size = item.sizeValueSnapshot ?? variant.sizeValue;

    return {
      quantity: item.quantity,
      unitPriceMinor: item.unitPriceMinor,
      lineTotalMinor: item.quantity * item.unitPriceMinor,
      name: item.perfumeNameSnapshot ?? variant.perfume.name,
      sizeLabel: `${size.toString()} ${sizeUnit}`,
      imageUrl: imageUrls.get(variant.perfume.images[0]?.path ?? ""),
    };
  });
}

export function toOnlineStatus(
  order: Pick<PublicOrderRecord, "onlineCheckout" | "status" | "stockRestoredAt">,
  now: Date,
): OnlineOrderStatus | undefined {
  const checkout = order.onlineCheckout;
  if (!checkout) {
    return undefined;
  }
  const issueOpen = hasOpenPaymentIssue(checkout.attempts);
  const unresolved = checkout.attempts.some((attempt) => !attempt.closedAt) || issueOpen;
  const needsStaff = unresolved && now >= checkout.followUpUntil;
  let phase: OnlineOrderStatus["phase"] = "checking";
  if (order.status === "CANCELLED") {
    phase = checkout.fulfilmentHeldAt ? "cancelled" : "expired";
  } else if (issueOpen || needsStaff) {
    phase = "review";
  } else if (order.status === "PAID" || order.status === "DELIVERED") {
    phase = "paid";
  }
  const active = checkout.attempts.find((attempt) => attempt.retiredAt === null);
  return {
    deliveryFeeMinor: checkout.deliveryFeeMinor,
    totalMinor: checkout.totalMinor,
    phase,
    canResume:
      phase === "checking" &&
      now < checkout.paymentCutoff &&
      Boolean(
        active &&
        !active.closedAt &&
        !active.resumeBlocked &&
        (active.publishedAt || now < checkout.initializeBy),
      ),
    canRestart: canRestartOnlineOrder(order),
    needsStaff,
  };
}

export function toPublicOrder(
  order: PublicOrderRecord,
  imageUrls: OrderImageUrls,
  now = new Date(),
): PublicOrder {
  const online = toOnlineStatus(order, now);
  return {
    ...(online ? { online } : {}),
    reference: order.reference,
    subtotalMinor: order.subtotalMinor,
    status: order.status,
    createdAt: order.createdAt,
    usesCurrentCatalogueDetails: order.items.some(
      (item) =>
        item.perfumeNameSnapshot == null ||
        item.sizeValueSnapshot == null ||
        item.sizeUnitSnapshot == null,
    ),
    items: toOrderItems(order, imageUrls),
  };
}

function toAdminPayment(order: AdminOrderRecord): OnlinePaymentAdmin | undefined {
  const checkout = order.onlineCheckout;
  if (!checkout) {
    return undefined;
  }
  const captures = checkout.attempts.flatMap((attempt) => attempt.captures);
  return {
    canDispatch: canDispatchOnlineOrder(order),
    held: Boolean(checkout.fulfilmentHeldAt),
    issueOpen: hasOpenPaymentIssue(checkout.attempts),
    canCancel:
      order.status === "PAID" &&
      Boolean(checkout.fulfilmentHeldAt) &&
      captures.length > 0 &&
      captures.every((capture) => capture.refundState === "PROCESSED") &&
      !checkout.attempts.some(
        (attempt) => attempt.paymentUncertain || attempt.chargeSignals.length > 0,
      ),
    attempts: checkout.attempts.map((attempt) => ({
      reference: attempt.reference,
      closed: Boolean(attempt.closedAt),
      uncertain: attempt.paymentUncertain || attempt.chargeSignals.length > 0,
      captures: attempt.captures.map((capture) => ({
        transactionId: capture.providerTransactionId,
        amountMinor: capture.amountMinor.toString(),
        currency: capture.currency,
        verifiedAt: capture.verifiedAt,
        issue: capture.issue,
        refundState: capture.refundState,
        refundCheckedAt: capture.refundCheckedAt,
      })),
    })),
  };
}

export function toAdminOrder(order: AdminOrderRecord, imageUrls: OrderImageUrls): AdminOrder {
  const legacy = order.customerNameSnapshot == null;
  const payment = toAdminPayment(order);
  return {
    ...(payment ? { payment } : {}),
    ...toPublicOrder(order, imageUrls),
    legacy,
    customerName: order.customerNameSnapshot ?? order.customer.name,
    whatsappNumber: order.whatsappNumberSnapshot ?? order.customer.whatsappNumber,
    email: legacy ? order.customer.email : order.emailSnapshot,
    deliveryState: order.deliveryStateSnapshot ?? order.customer.deliveryState,
    deliveryCity: order.deliveryCitySnapshot ?? order.customer.deliveryCity,
    deliveryAddress: order.deliveryAddressSnapshot ?? order.customer.deliveryAddress,
    orderNote: order.orderNote,
    events: order.statusEvents.map((event) => ({
      id: event.id,
      fromStatus: event.fromStatus,
      toStatus: event.toStatus,
      createdAt: event.createdAt,
    })),
  };
}

export function toAdminOrderRow(order: OrderRowRecord): AdminOrderRow {
  const online = order.onlineCheckout;
  return {
    ...(online
      ? {
          totalMinor: online.totalMinor,
          paymentNeedsReview:
            hasOpenPaymentIssue(online.attempts) ||
            (online.followUpUntil <= new Date() &&
              online.attempts.some((attempt) => !attempt.closedAt)),
        }
      : {}),
    reference: order.reference,
    customerName: order.customerNameSnapshot ?? order.customer.name,
    whatsappNumber: order.whatsappNumberSnapshot ?? order.customer.whatsappNumber,
    subtotalMinor: order.subtotalMinor,
    status: order.status,
    createdAt: order.createdAt,
    itemCount: order._count.items,
  };
}
