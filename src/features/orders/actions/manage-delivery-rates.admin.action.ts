"use server";

import { getCurrentAdmin } from "@/lib/auth/admin";

import { parseDeliveryRateChange } from "../parsers/delivery-rate.parser";
import { listDeliveryRates, saveDeliveryRate } from "../repositories/delivery-rate.repository";

export async function getDeliveryRatesAdmin() {
  if (!(await getCurrentAdmin())) {
    return { error: "You are not authorized." } as const;
  }
  return { rates: await listDeliveryRates() };
}

export async function saveDeliveryRateAdmin(change: unknown, version: unknown) {
  if (!(await getCurrentAdmin())) {
    return { error: "You are not authorized." } as const;
  }
  const parsed = parseDeliveryRateChange(change, version);
  if ("error" in parsed) {
    return parsed;
  }
  try {
    return await saveDeliveryRate(parsed.change, parsed.version);
  } catch {
    console.error("[orders] delivery rate save failed");
    return { error: "The rate could not be saved. Reload the rates and try again." };
  }
}
