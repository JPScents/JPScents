import "server-only";

import { checkoutModeSetting, readPaymentTerms } from "@/config/payments";

import { findPrivateCheckout } from "../repositories/online-checkout.repository";
import { releaseOnlineHold } from "../repositories/online-order-lifecycle.repository";
import { readCheckoutBrowser } from "../server/checkout-cookie";
import type { CheckoutEntry, CheckoutMode } from "../types/checkout.types";
import { canRestartOnlineOrder, canShopAgain } from "../utils/payment-policy";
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

export async function getCheckoutEntry(restartFrom?: string): Promise<CheckoutEntry> {
  try {
    const current = await getPrivateCheckout();
    if (!current) {
      return {};
    }
    const canRestart = canRestartOnlineOrder(current);
    if (canRestart || canShopAgain(current)) {
      return {
        after: current.reference,
        restartItems: canRestart && restartFrom === current.reference ? current.items : undefined,
      };
    }
    return { pendingReference: current.reference };
  } catch {
    console.error("[orders] previous checkout lookup failed");
    return { unavailable: true };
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
