"use server";

import {
  isCheckoutPurchaseId,
  isOrderReference,
  parseCheckoutLines,
} from "../parsers/order-submission.parser";
import { findPrivateCheckout } from "../repositories/online-checkout.repository";
import { readCheckoutBrowser } from "../server/checkout-cookie";
import { writeConfirmationCookie } from "../server/confirmation-cookie";
import { recheckPayment, startOrResumePayment } from "../services/online-payment.service";
import { getPreviousPurchase } from "../services/private-checkout.service";

export async function getPurchaseStatus(lines: unknown, purchaseId?: unknown) {
  const cart = parseCheckoutLines(lines);
  if (!cart || (purchaseId !== undefined && !isCheckoutPurchaseId(purchaseId))) {
    return undefined;
  }
  const order = await getPreviousPurchase(cart, purchaseId?.toLowerCase());
  return order?.reference;
}

export async function refreshPrivatePayment(reference: unknown) {
  const hash = await readCheckoutBrowser();
  if (!hash || !isOrderReference(reference)) {
    return { error: "Order status is available from the browser that placed it." };
  }
  const order = await findPrivateCheckout(hash, reference);
  if (!order || !order.onlineCheckout) {
    return { error: "Order status is available from the browser that placed it." };
  }
  try {
    const attempt = order.onlineCheckout.attempts.find((entry) => entry.retiredAt === null);
    if (attempt?.publishedAt) {
      await recheckPayment(attempt.reference);
    }
    await writeConfirmationCookie(order.confirmationToken);
    return { ok: true };
  } catch {
    console.error("[orders] payment status refresh failed");
    return { error: "We could not refresh the order status. Try again shortly." };
  }
}

export async function resumePrivatePayment(reference: unknown) {
  const hash = await readCheckoutBrowser();
  if (!hash || !isOrderReference(reference)) {
    return { error: "Order status is available from the browser that placed it." };
  }
  const order = await findPrivateCheckout(hash, reference);
  if (!order) {
    return { error: "Order status is available from the browser that placed it." };
  }
  try {
    await writeConfirmationCookie(order.confirmationToken);
    const paymentUrl = await startOrResumePayment(order.id, hash);
    return paymentUrl
      ? { paymentUrl }
      : { error: "We are still checking this payment. Wait and check status again." };
  } catch {
    console.error("[orders] checkout recovery failed");
    return { error: "We could not reopen payment. Check your order status again shortly." };
  }
}
