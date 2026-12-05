import "server-only";

import { checkoutModeSetting, readPaymentTerms } from "@/config/payments";

import { toOnlineStatus } from "../mappers/order.mapper";
import { findPrivateCheckout } from "../repositories/online-checkout.repository";
import { readCheckoutBrowser } from "../server/checkout-cookie";
import type { CheckoutEntry, CheckoutMode } from "../types/checkout.types";
import { canShopAgain } from "../utils/payment-policy";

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
    const status = toOnlineStatus(current, new Date());
    const canRestart = status?.canRestart === true;
    if (canRestart || canShopAgain(current)) {
      return {
        previousOrder: { reference: current.reference, paid: !canRestart },
        restartItems: canRestart && restartFrom === current.reference ? current.items : undefined,
      };
    }
    return {
      previousPayment: { reference: current.reference, canResume: status?.canResume === true },
    };
  } catch {
    console.error("[orders] previous checkout lookup failed");
    return { unavailable: true };
  }
}
