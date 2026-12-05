import "server-only";

import type { PaymentTerms } from "@/config/payments";
import { getPublishedVariantsByIds } from "@/features/catalogue/server";

import { findEffectiveDeliveryFee } from "../repositories/delivery-rate.repository";
import type { OrderCartLine } from "../types";
import { buildCheckoutQuote, fitsPaymentRange } from "../utils/checkout-quote";

export async function getCheckoutQuote(
  state: string,
  cart: OrderCartLine[],
  browserHash: string,
  terms: PaymentTerms,
  purchaseId?: string,
) {
  const [deliveryFeeMinor, variants] = await Promise.all([
    findEffectiveDeliveryFee(state),
    getPublishedVariantsByIds(cart.map((line) => line.perfumeVariantId)),
  ]);
  if (deliveryFeeMinor === null) {
    return { error: "Online delivery is unavailable for this destination." } as const;
  }
  const byId = new Map(variants.map((variant) => [variant.id, variant]));
  const lines = [];
  for (const line of cart) {
    const variant = byId.get(line.perfumeVariantId);
    if (!variant || variant.quantity < line.quantity) {
      return { error: "One or more perfumes are no longer available in that quantity." } as const;
    }
    lines.push({
      ...line,
      name: variant.perfume.name,
      sizeLabel: `${variant.sizeValue.toString()} ${variant.sizeUnit}`,
      unitPriceMinor: variant.priceMinor,
    });
  }
  const quote = buildCheckoutQuote(state, deliveryFeeMinor, lines, browserHash, purchaseId);
  if (!fitsPaymentRange(quote.totalMinor, terms)) {
    return { error: "This total is outside the range for online payment." } as const;
  }
  return { quote };
}
