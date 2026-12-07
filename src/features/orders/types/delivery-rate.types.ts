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
