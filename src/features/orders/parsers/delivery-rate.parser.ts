import { MAX_CHECKOUT_MINOR } from "../constants/checkout-money";
import type { DeliveryRateChange } from "../types/delivery-rate.types";
import { isNigerianState } from "../validators/delivery-location.validator";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isId(value: unknown): value is string {
  return typeof value === "string" && uuid.test(value);
}

function isFee(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= MAX_CHECKOUT_MINOR
  );
}

export function parseDeliveryRateChange(
  value: unknown,
  version: unknown,
): { change: DeliveryRateChange; version: number } | { error: string } {
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) {
    return { error: "Reload the delivery rates before making changes." };
  }
  if (!value || typeof value !== "object") {
    return { error: "Enter a valid delivery rate change." };
  }
  const raw = value as Record<string, unknown>;
  if (raw.kind === "group") {
    const name = typeof raw.name === "string" ? raw.name.trim() : "";
    if (name.length === 0 || name.length > 80 || !isFee(raw.feeMinor)) {
      return { error: "Enter a group name and a non-negative amount in whole kobo." };
    }
    if (raw.id === null || isId(raw.id)) {
      return { change: { kind: "group", id: raw.id, name, feeMinor: raw.feeMinor }, version };
    }
  }
  if (raw.kind === "delete" && isId(raw.id)) {
    return { change: { kind: "delete", id: raw.id }, version };
  }
  if (
    raw.kind === "state" &&
    typeof raw.state === "string" &&
    isNigerianState(raw.state) &&
    (raw.groupId === null || isId(raw.groupId)) &&
    (raw.overrideMinor === null || isFee(raw.overrideMinor))
  ) {
    return {
      change: {
        kind: "state",
        state: raw.state,
        groupId: raw.groupId,
        overrideMinor: raw.overrideMinor,
      },
      version,
    };
  }
  return { error: "Choose a valid destination and group, and enter an amount in whole kobo." };
}
