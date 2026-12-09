"use server";

import { isCheckoutPurchaseId, parseCheckoutLines } from "../parsers/order-submission.parser";
import { getCheckoutAccess } from "../server/checkout-access";
import { ensureCheckoutBrowser } from "../server/checkout-cookie";
import { getCheckoutQuote } from "../services/checkout-quote.service";
import { isNigerianState } from "../validators/delivery-location.validator";

export async function quoteCheckout(state: unknown, lines: unknown, purchaseId?: unknown) {
  const { terms } = await getCheckoutAccess();
  if (!terms) {
    return { error: "Online checkout is temporarily paused." } as const;
  }
  const cart = parseCheckoutLines(lines);
  if (
    !cart ||
    typeof state !== "string" ||
    !isNigerianState(state) ||
    (purchaseId !== undefined && !isCheckoutPurchaseId(purchaseId))
  ) {
    return { error: "Choose a delivery state and check that your cart is available." } as const;
  }
  try {
    return await getCheckoutQuote(
      state,
      cart,
      await ensureCheckoutBrowser(),
      terms,
      purchaseId?.toLowerCase(),
    );
  } catch {
    console.error("[orders] delivery quote failed");
    return { error: "The total could not be checked. Try again." } as const;
  }
}
