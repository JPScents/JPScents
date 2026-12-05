export type CartRequestLine = { perfumeVariantId: string; quantity: number };
export type CartPurchase = { items: CartRequestLine[]; purchaseId?: string };
export type CartPayload = CartPurchase & { version: number };
export type ResolvedCartLine = {
  perfumeVariantId: string;
  requestedQuantity: number;
  name?: string;
  slug?: string;
  sizeLabel?: string;
  imageUrl?: string;
  imageAlt?: string;
  unitPriceMinor?: number;
  stock?: number;
  lineAmountMinor: number;
  isValid: boolean;
  issue?: "missing" | "unavailable" | "over-quantity";
};
