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

export type DeliveryRateGroup = { id: string; name: string; feeMinor: number };
export type DeliveryStateRate = {
  state: string;
  groupId: string | null;
  overrideMinor: number | null;
};

export type DeliveryRates = {
  version: number;
  groups: DeliveryRateGroup[];
  states: DeliveryStateRate[];
};

export type DeliveryRateChange =
  | { kind: "group"; id: string | null; name: string; feeMinor: number }
  | { kind: "delete"; id: string }
  | ({ kind: "state" } & DeliveryStateRate);

export type CheckoutMode = "manual" | "online" | "paused";

export type CheckoutEntry = {
  after?: string;
  pendingReference?: string;
  restartItems?: OrderCartLine[];
  unavailable?: true;
};

export type CheckoutPaymentIssue = { reference: string; paid: boolean };
