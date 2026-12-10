import type { CartPurchase } from "@/features/cart";

import type { OrderCartLine } from ".";

export type CheckoutQuoteLine = OrderCartLine & {
  name: string;
  sizeLabel: string;
  unitPriceMinor: number;
};

export type CheckoutQuote = {
  state: string;
  lines: CheckoutQuoteLine[];
  subtotalMinor: number;
  deliveryFeeMinor: number;
  totalMinor: number;
  fingerprint: string;
};

export type CheckoutMode = "manual" | "online" | "paused";

export type CheckoutEntry = {
  recovery?: CheckoutRecovery & { purchase: CartPurchase };
  restart?: CartPurchase;
};

export type CheckoutRecovery =
  | { reference: string; action: "continue"; totalMinor: number }
  | { reference: string; action: "check" | "view" };

export type CheckoutPaymentIssue = { reference: string; paid: boolean };
