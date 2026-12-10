import "server-only";

import type { PaymentMode } from "@/db/generated/client";

const MAX_FOLLOW_UP_SECONDS = 24 * 60 * 60;
const INITIALIZATION_SECONDS = 60;
const MAX_AMOUNT_MINOR = 2_147_483_647;

export type PaymentTerms = {
  mode: PaymentMode;
  minimumMinor: number;
  maximumMinor: number;
  initializationSeconds: number;
  payableSeconds: number;
  graceSeconds: number;
  followUpSeconds: number;
  captureClosesSession: boolean;
};

export function paystackKey(mode: PaymentMode) {
  const key = process.env[`PAYSTACK_${mode}_SECRET_KEY`];
  if (
    key?.startsWith(`sk_${mode.toLowerCase()}_`) ||
    (mode === "TEST" && key?.startsWith("rk_test_"))
  ) {
    return key;
  }
  return undefined;
}

function positiveInteger(value: string | undefined) {
  if (!value || !/^\d+$/.test(value)) {
    return null;
  }
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

export function checkoutModeSetting() {
  return process.env.JP_CHECKOUT_MODE;
}

export function readVerifiedUnpaidClosureStatuses(
  mode: PaymentMode,
): readonly ("failed" | "abandoned")[] {
  switch (process.env[`PAYSTACK_${mode}_VERIFIED_UNPAID_CLOSURE_STATUS`]) {
    case "failed":
      return ["failed"];
    case "abandoned":
      return ["abandoned"];
    case "failed,abandoned":
    case "abandoned,failed":
      return ["failed", "abandoned"];
    default:
      return [];
  }
}

export function readPaymentTerms(): PaymentTerms | null {
  const setting = checkoutModeSetting();
  if (setting !== "test" && setting !== "live") {
    return null;
  }
  const mode = setting === "test" ? "TEST" : "LIVE";
  const key = (name: string) => process.env[`PAYSTACK_${mode}_${name}`];
  const minimumMinor = positiveInteger(key("MIN_AMOUNT_KOBO"));
  const maximumMinor = positiveInteger(key("MAX_AMOUNT_KOBO"));
  const payableSeconds = positiveInteger(key("PAYABLE_SECONDS"));
  const graceSeconds = positiveInteger(key("GRACE_SECONDS"));
  const captureClosure = key("CAPTURE_CLOSES_SESSION");
  if (
    key("CHECKOUT_ENABLED") !== "true" ||
    !paystackKey(mode) ||
    !paystackCallback(mode) ||
    !paystackSigning(mode) ||
    !process.env.CRON_SECRET ||
    !minimumMinor ||
    !maximumMinor ||
    maximumMinor < minimumMinor ||
    maximumMinor > MAX_AMOUNT_MINOR ||
    !payableSeconds ||
    !graceSeconds ||
    INITIALIZATION_SECONDS + payableSeconds + graceSeconds >= MAX_FOLLOW_UP_SECONDS ||
    captureClosure !== "true"
  ) {
    return null;
  }
  return {
    mode,
    minimumMinor,
    maximumMinor,
    initializationSeconds: INITIALIZATION_SECONDS,
    payableSeconds,
    graceSeconds,
    followUpSeconds: MAX_FOLLOW_UP_SECONDS,
    captureClosesSession: captureClosure === "true",
  };
}

export function paystackCallback(mode: PaymentMode) {
  const value = process.env[`PAYSTACK_${mode}_CALLBACK_ORIGIN`];
  if (!value) {
    return null;
  }
  try {
    const url = new URL(value);
    const localTest =
      mode === "TEST" &&
      url.protocol === "http:" &&
      (url.hostname === "127.0.0.1" || url.hostname === "localhost");
    if (
      (url.protocol !== "https:" && !localTest) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    ) {
      return null;
    }
    return new URL("/checkout/confirm/return", url).href;
  } catch {
    return null;
  }
}

export function paystackSigning(mode: PaymentMode) {
  const scheme = process.env[`PAYSTACK_${mode}_WEBHOOK_SCHEME`];
  if (scheme === "legacy") {
    const key = paystackKey(mode);
    return key?.startsWith("sk_") ? { scheme, keys: [key] } : null;
  }
  if (scheme === "timestamped") {
    const key = process.env[`PAYSTACK_${mode}_WEBHOOK_SECRET`];
    const previousKey = process.env[`PAYSTACK_${mode}_PREVIOUS_WEBHOOK_SECRET`];
    if (key?.startsWith("whsec_")) {
      return {
        scheme,
        keys: previousKey?.startsWith("whsec_") ? [key, previousKey] : [key],
      };
    }
  }
  return null;
}
