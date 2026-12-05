"use server";

import { checkoutModeSetting, readPaymentTerms } from "@/config/payments";
import type { OrderStatus } from "@/db/generated/client";

import { parseCheckoutInput } from "../parsers/checkout.parser";
import {
  parseCheckoutLines,
  parseOnlineConsent,
  parseOrderSubmission,
} from "../parsers/order-submission.parser";
import { readCheckoutBrowser } from "../server/checkout-cookie";
import { writeConfirmationCookie } from "../server/confirmation-cookie";
import { startOrResumePayment } from "../services/online-payment.service";
import { createOnlineOrder, createOrder } from "../services/order.service";
import { checkPreviousCheckout, getPrivateCheckout } from "../services/private-checkout.service";
import type { CheckoutPaymentIssue } from "../types/checkout.types";
import { canRestartOnlineOrder, canShopAgain } from "../utils/payment-policy";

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

async function submitManualOrder(lines: unknown, checkout: unknown, key: unknown) {
  const parsed = parseOrderSubmission(lines, checkout, key);
  if (parsed.error !== undefined) {
    return { error: parsed.error };
  }
  if (parsed.errors !== undefined) {
    return { errors: parsed.errors };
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

export async function submitOrder(lines: unknown, checkout: unknown, consent: unknown) {
  if (checkoutModeSetting() === "manual") {
    const previous = await getPrivateCheckout();
    if (previous && !canShopAgain(previous) && !canRestartOnlineOrder(previous)) {
      return earlierPayment(previous);
    }
    return await submitManualOrder(lines, checkout, consent);
  }

  const terms = readPaymentTerms();
  if (!terms) {
    return { error: "Online checkout is temporarily paused." };
  }
  const browserHash = await readCheckoutBrowser();
  const accepted = parseOnlineConsent(consent);
  const cart = parseCheckoutLines(lines);
  if (!browserHash || !accepted || !cart) {
    return { error: "Refresh the order total before paying." };
  }
  const { input, errors } = parseCheckoutInput(checkout);
  if (!input) {
    return { errors };
  }
  if (!input.email) {
    return { errors: { email: "Enter the email address for your payment receipt." } };
  }
  let { after } = accepted;
  if (accepted.pendingReference) {
    const previous = await checkPreviousCheckout(browserHash, accepted.pendingReference);
    if (!previous) {
      return { error: "Checkout has changed. Refresh the page and try again." };
    }
    if (!canRestartOnlineOrder(previous)) {
      return earlierPayment(previous);
    }
    after = previous.reference;
  }

  const result = await createOnlineOrder(cart, input, {
    fingerprint: accepted.fingerprint,
    after,
    browserHash,
    terms,
  });
  if (!("saved" in result) || !result.saved) {
    if ("quoteChanged" in result && result.quoteChanged) {
      return { quoteChanged: result.quoteChanged };
    }
    return { error: "error" in result ? result.error : "Unable to place this order." };
  }

  if (result.duplicate) {
    return earlierPayment(result.saved);
  }

  const { id, reference, confirmationToken } = result.saved;
  await writeConfirmationCookie(confirmationToken);
  try {
    const url = await startOrResumePayment(id, browserHash);
    return { reference, paymentUrl: url };
  } catch {
    console.error("[orders] payment initialization failed");
    return { reference, paymentUrl: null };
  }
}
