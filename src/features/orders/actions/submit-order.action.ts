"use server";

import { checkoutModeSetting, readPaymentTerms } from "@/config/payments";
import type { OrderStatus } from "@/db/generated/client";

import { parseCheckoutInput } from "../parsers/checkout.parser";
import {
  isCheckoutPurchaseId,
  parseCheckoutLines,
  parseOrderSubmission,
  parseQuoteFingerprint,
} from "../parsers/order-submission.parser";
import { readCheckoutBrowser } from "../server/checkout-cookie";
import { writeConfirmationCookie } from "../server/confirmation-cookie";
import { startOrResumePayment } from "../services/online-payment.service";
import { createOnlineOrder, createOrder } from "../services/order.service";
import { checkPreviousCheckout, getPreviousPurchase } from "../services/private-checkout.service";
import type { CheckoutPaymentIssue } from "../types/checkout.types";
import { canRestartOnlineOrder, canResumeOnlineOrder, canShopAgain } from "../utils/payment-policy";

function earlierPayment(order: { reference: string; status: OrderStatus }): {
  paymentIssue: CheckoutPaymentIssue;
} {
  return {
    paymentIssue: {
      reference: order.reference,
      paid: order.status === "PAID" || order.status === "DELIVERED",
    },
  };
}

async function openCheckoutPayment(
  order: { id: string; reference: string; confirmationToken: string },
  browserHash: string,
) {
  const { id, reference, confirmationToken } = order;
  await writeConfirmationCookie(confirmationToken);
  try {
    const paymentUrl = await startOrResumePayment(id, browserHash);
    return { reference, paymentUrl };
  } catch {
    console.error("[orders] payment initialization failed");
    return { reference, paymentUrl: null };
  }
}

async function submitManualOrder(
  lines: unknown,
  checkout: unknown,
  key: unknown,
  purchaseId?: string,
) {
  const parsed = parseOrderSubmission(lines, checkout, key);
  if (parsed.error !== undefined) {
    return { error: parsed.error };
  }
  if (parsed.errors !== undefined) {
    return { errors: parsed.errors };
  }
  const previous = await getPreviousPurchase(parsed.lines, purchaseId);
  if (previous && !canShopAgain(previous) && !canRestartOnlineOrder(previous)) {
    return earlierPayment(previous);
  }
  const result = await createOrder(parsed.lines, parsed.input, parsed.submissionKey);
  if ("confirmationToken" in result && result.confirmationToken) {
    await writeConfirmationCookie(result.confirmationToken);
  }
  if ("order" in result && result.order) {
    return { order: result.order, duplicate: result.duplicate };
  }
  return { error: "error" in result ? result.error : "Unable to place this order." };
}

export async function submitOrder(
  lines: unknown,
  checkout: unknown,
  consent: unknown,
  cartId?: unknown,
) {
  if (cartId !== undefined && !isCheckoutPurchaseId(cartId)) {
    return { error: "Refresh checkout and try again." };
  }
  const purchaseId = cartId?.toLowerCase();
  if (checkoutModeSetting() === "manual") {
    return await submitManualOrder(lines, checkout, consent, purchaseId);
  }

  const terms = readPaymentTerms();
  if (!terms) {
    return { error: "Online checkout is temporarily paused." };
  }
  const browserHash = await readCheckoutBrowser();
  const fingerprint = parseQuoteFingerprint(consent);
  const cart = parseCheckoutLines(lines);
  if (!browserHash || !fingerprint || !cart) {
    return { error: "Refresh the order total before paying." };
  }
  const { input, errors } = parseCheckoutInput(checkout);
  if (!input) {
    return { errors };
  }
  if (!input.email) {
    return { errors: { email: "Enter the email address for your payment receipt." } };
  }
  const online = { browserHash, fingerprint, purchaseId, terms };
  let result = await createOnlineOrder(cart, input, online);
  if ("saved" in result && result.saved && result.duplicate) {
    const previous = await checkPreviousCheckout(browserHash, result.saved.reference);
    if (previous && canResumeOnlineOrder(previous, new Date())) {
      return await openCheckoutPayment(previous, browserHash);
    }
    if (!previous || !canRestartOnlineOrder(previous)) {
      return earlierPayment(previous ?? result.saved);
    }
    result = await createOnlineOrder(cart, input, { ...online, after: previous.reference });
  }
  if (!("saved" in result) || !result.saved) {
    if ("quoteChanged" in result && result.quoteChanged) {
      return { quoteChanged: result.quoteChanged };
    }
    return { error: "error" in result ? result.error : "Unable to place this order." };
  }

  if (result.duplicate) {
    return earlierPayment(result.saved);
  }

  return await openCheckoutPayment(result.saved, browserHash);
}
