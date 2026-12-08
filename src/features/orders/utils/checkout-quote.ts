import "server-only";

import { createHash } from "node:crypto";

import type { PaymentTerms } from "@/config/payments";

import type { CheckoutQuoteLine } from "../types/checkout.types";

export function buildCheckoutQuote(
  state: string,
  deliveryFeeMinor: number,
  lines: CheckoutQuoteLine[],
  browserHash: string,
  purchaseId?: string,
) {
  const sorted = [...lines].sort((a, b) => a.perfumeVariantId.localeCompare(b.perfumeVariantId));
  const facts = sorted.map(({ perfumeVariantId, quantity, unitPriceMinor, name, sizeLabel }) => [
    perfumeVariantId,
    quantity,
    unitPriceMinor,
    name,
    sizeLabel,
  ]);
  const subtotalMinor = lines.reduce(
    (subtotal, line) => subtotal + line.quantity * line.unitPriceMinor,
    0,
  );
  return {
    state,
    lines,
    subtotalMinor,
    deliveryFeeMinor,
    totalMinor: subtotalMinor + deliveryFeeMinor,
    fingerprint: createHash("sha256")
      .update(JSON.stringify([browserHash, state, deliveryFeeMinor, facts, purchaseId]))
      .digest("hex"),
  };
}

export function fitsPaymentRange(totalMinor: number, terms: PaymentTerms) {
  return (
    Number.isSafeInteger(totalMinor) &&
    totalMinor >= terms.minimumMinor &&
    totalMinor <= terms.maximumMinor
  );
}
