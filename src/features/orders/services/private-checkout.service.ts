import "server-only";

import { checkoutModeSetting, readPaymentTerms } from "@/config/payments";

import { findPrivateCheckout } from "../repositories/online-checkout.repository";
import { readCheckoutBrowser } from "../server/checkout-cookie";
import type { CheckoutMode } from "../types/checkout.types";
import { canRestartOnlineOrder, canShopAgain } from "../utils/payment-policy";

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

export async function getCheckoutEntry(after?: string) {
  const current = await getPrivateCheckout();
  if (!current) {
    return { mode: currentCheckoutMode() };
  }
  if (after === current.reference && canRestartOnlineOrder(current)) {
    return { mode: currentCheckoutMode(), after: current.reference, restartItems: current.items };
  }
  if (canShopAgain(current)) {
    return { mode: currentCheckoutMode(), after: current.reference };
  }
  return { recover: current.reference };
}
