import "server-only";

import { checkoutModeSetting, readPaymentTerms } from "@/config/payments";

import {
  checkoutPurchaseId,
  findPrivateCheckout,
  findPrivateCheckoutByPayment,
  findPurchaseCheckout,
} from "../repositories/online-checkout.repository";
import { releaseOnlineHold } from "../repositories/online-order-lifecycle.repository";
import { readCheckoutBrowser } from "../server/checkout-cookie";
import type { OrderCartLine } from "../types";
import type { CheckoutEntry, CheckoutMode, CheckoutRecovery } from "../types/checkout.types";
import { canRestartOnlineOrder, canResumeOnlineOrder, canShopAgain } from "../utils/payment-policy";
import { recheckPayment } from "./online-payment.service";

export function currentCheckoutMode(): CheckoutMode {
  if (readPaymentTerms()) {
    return "online";
  }
  return checkoutModeSetting() === "manual" ? "manual" : "paused";
}

export async function getPrivateCheckout(reference?: string) {
  const hash = await readCheckoutBrowser();
  return hash ? await findPrivateCheckout(hash, reference) : null;
}

export async function getPrivateCheckoutByPayment(reference: string) {
  const hash = await readCheckoutBrowser();
  return hash ? await findPrivateCheckoutByPayment(hash, reference) : null;
}

export async function getPreviousPurchase(lines: OrderCartLine[], purchaseId?: string) {
  const hash = await readCheckoutBrowser();
  return hash ? await findPurchaseCheckout(hash, lines, purchaseId) : null;
}

type SavedCheckout = NonNullable<Awaited<ReturnType<typeof findPrivateCheckout>>>;

function checkoutPurchase(order: SavedCheckout) {
  return { items: order.items, purchaseId: checkoutPurchaseId(order.submissionKey) };
}

function checkoutRecovery(order: SavedCheckout): CheckoutRecovery {
  const { reference, onlineCheckout } = order;
  if (canShopAgain(order)) {
    return { reference, action: "view" };
  }
  if (onlineCheckout && canResumeOnlineOrder(order, new Date())) {
    return { reference, action: "continue", totalMinor: onlineCheckout.totalMinor };
  }
  return { reference, action: "check" };
}

export async function getCheckoutRecovery(lines: OrderCartLine[], purchaseId?: string) {
  const order = await getPreviousPurchase(lines, purchaseId);
  if (order && !canRestartOnlineOrder(order)) {
    return checkoutRecovery(order);
  }
}

export async function getPaidCheckoutPurchase(reference: string) {
  const order = await getPrivateCheckout(reference);
  return order && canShopAgain(order) ? checkoutPurchase(order) : null;
}

export async function getCheckoutEntry(restartFrom?: string): Promise<CheckoutEntry> {
  try {
    const current = await getPrivateCheckout(restartFrom);
    if (!current) {
      return {};
    }
    if (canRestartOnlineOrder(current)) {
      return restartFrom ? { restart: checkoutPurchase(current) } : {};
    }
    if (!canShopAgain(current)) {
      return { recovery: { ...checkoutRecovery(current), purchase: checkoutPurchase(current) } };
    }
    return {};
  } catch {
    console.error("[orders] previous checkout lookup failed");
    return {};
  }
}

export async function checkPreviousCheckout(browserHash: string, reference: string) {
  const previous = await findPrivateCheckout(browserHash, reference);
  if (!previous || canRestartOnlineOrder(previous) || canShopAgain(previous)) {
    return previous;
  }

  try {
    const attempt = previous.onlineCheckout?.attempts.find((entry) => !entry.retiredAt);
    if (attempt?.publishedAt) {
      await recheckPayment(attempt.reference);
    } else if (previous.status === "AWAITING_PAYMENT") {
      await releaseOnlineHold(previous.id);
    }
  } catch {
    console.error("[orders] previous payment verification failed");
  }

  return await findPrivateCheckout(browserHash, reference);
}
