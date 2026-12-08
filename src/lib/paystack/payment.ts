import "server-only";

import { paystackCallback, paystackKey } from "@/config/payments";
import type { PaymentMode } from "@/db/generated/client";

export type PaystackTransaction = {
  reference: string;
  mode: PaymentMode;
  status: string;
  capture: {
    transactionId: string;
    amountMinor: bigint;
    currency: string;
    paidAt: Date | null;
  } | null;
};

export type RefundLookup =
  | { state: "NONE" | "UNAVAILABLE" | "PENDING" | "PARTIAL" }
  | { state: "PROCESSED"; refundId: string };

function record(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function parsePaystackJson(body: string): unknown {
  // Paystack transaction IDs can be unsigned 64-bit JSON numbers.
  return JSON.parse(body, (_key: string, value: unknown, context?: { source?: string }) => {
    const source = context?.source;
    return typeof value === "number" &&
      !Number.isSafeInteger(value) &&
      source &&
      /^[0-9]{16,20}$/.test(source)
      ? source
      : value;
  });
}

export function paystackId(value: unknown) {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) {
    return String(value);
  }
  return typeof value === "string" &&
    /^[1-9][0-9]{0,19}$/.test(value) &&
    BigInt(value) <= BigInt("18446744073709551615")
    ? value
    : null;
}

function minorAmount(value: unknown) {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return BigInt(value);
  }
  if (typeof value === "string" && /^\d{1,19}$/.test(value)) {
    const amount = BigInt(value);
    return amount <= BigInt("9223372036854775807") ? amount : null;
  }
  return null;
}

function paidTime(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value)) {
    return null;
  }
  const time = new Date(value);
  return Number.isNaN(time.getTime()) ? null : time;
}

async function requestPaystack(mode: PaymentMode, path: string, body?: object) {
  const key = paystackKey(mode);
  if (!key) {
    return null;
  }
  try {
    const response = await fetch(`https://api.paystack.co${path}`, {
      method: body ? "POST" : "GET",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      // Workers supports manual redirects. The status check below rejects them.
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(6000),
    });
    if (!response.ok) {
      return null;
    }
    const envelope = record(parsePaystackJson(await response.text()));
    return envelope?.status === true ? envelope : null;
  } catch {
    return null;
  }
}

export function isPaystackReference(value: unknown): value is string {
  return typeof value === "string" && /^jp-[0-9a-f]{36}$/.test(value);
}

export async function initializePaystack(input: {
  reference: string;
  mode: PaymentMode;
  amountMinor: number;
  email: string;
}) {
  const callback = paystackCallback(input.mode);
  if (!callback) {
    return null;
  }
  const result = await requestPaystack(input.mode, "/transaction/initialize", {
    reference: input.reference,
    amount: String(input.amountMinor),
    email: input.email,
    currency: "NGN",
    channels: ["card", "bank"],
    callback_url: callback,
    metadata: { cancel_action: new URL("/checkout", callback).href },
  });
  const data = record(result?.data);
  const url = data?.authorization_url;
  if (
    data?.reference !== input.reference ||
    typeof url !== "string" ||
    !/^https:\/\/checkout\.paystack\.com\/[A-Za-z0-9_-]{1,180}$/.test(url)
  ) {
    return null;
  }
  return url;
}

export function isReversal(status: string) {
  return ["reversed", "reversal_pending", "reversal-pending", "reversal pending"].includes(status);
}

function transactionFacts(
  result: Record<string, unknown> | null,
  mode: PaymentMode,
  reference: string,
) {
  const data = record(result?.data);
  if (
    !data ||
    data.domain !== mode.toLowerCase() ||
    data.reference !== reference ||
    typeof data.status !== "string"
  ) {
    return null;
  }
  const transaction: PaystackTransaction = { reference, mode, status: data.status, capture: null };
  if (data.status !== "success" && !isReversal(data.status)) {
    if (
      (data.status === "failed" || data.status === "abandoned") &&
      (data.paid_at != null || data.paidAt != null)
    ) {
      return null;
    }
    return transaction;
  }

  const transactionId = paystackId(data.id);
  const amountMinor = minorAmount(data.amount);
  if (
    transactionId === null ||
    amountMinor === null ||
    typeof data.currency !== "string" ||
    !/^[A-Z]{3}$/.test(data.currency)
  ) {
    return null;
  }
  transaction.capture = {
    transactionId,
    amountMinor,
    currency: data.currency,
    paidAt: paidTime(data.paid_at),
  };
  return transaction;
}

export async function verifyPaystack(mode: PaymentMode, reference: string) {
  const result = await requestPaystack(
    mode,
    `/transaction/verify/${encodeURIComponent(reference)}`,
  );
  return transactionFacts(result, mode, reference);
}

export async function verifyPaystackCharge(
  mode: PaymentMode,
  reference: string,
  transactionId: string,
) {
  const result = await requestPaystack(mode, `/transaction/${encodeURIComponent(transactionId)}`);
  const facts = transactionFacts(result, mode, reference);
  return facts?.capture?.transactionId === transactionId ? facts : null;
}

export async function lookupPaystackRefund(
  mode: PaymentMode,
  transactionId: string,
  amountMinor: bigint,
  currency: string,
): Promise<RefundLookup> {
  const result = await requestPaystack(
    mode,
    `/refund?transaction=${encodeURIComponent(transactionId)}&perPage=50`,
  );
  const meta = record(result?.meta);
  if (
    !Array.isArray(result?.data) ||
    result.data.length >= 50 ||
    (typeof meta?.pageCount === "number" && meta.pageCount > 1)
  ) {
    return { state: "UNAVAILABLE" };
  }
  let processedRefundId: string | null = null;
  let pending = false;
  let partial = false;
  for (const raw of result.data) {
    const refund = record(raw);
    const transaction = record(refund?.transaction);
    if (
      !refund ||
      refund.domain !== mode.toLowerCase() ||
      paystackId(transaction?.id ?? refund.transaction) !== transactionId ||
      refund.currency !== currency
    ) {
      return { state: "UNAVAILABLE" };
    }
    if (["pending", "processing", "needs-attention"].includes(String(refund.status))) {
      pending = true;
    } else if (refund.status === "processed") {
      const refundAmount = minorAmount(refund.amount);
      const id = paystackId(refund.id);
      if (refundAmount === null || !id) {
        return { state: "UNAVAILABLE" };
      }
      if (refundAmount === amountMinor && !processedRefundId) {
        processedRefundId = id;
      } else {
        partial = true;
      }
    } else if (refund.status !== "failed") {
      return { state: "UNAVAILABLE" };
    }
  }
  if (pending) {
    return { state: "PENDING" };
  }
  if (partial) {
    return { state: "PARTIAL" };
  }
  if (processedRefundId) {
    return { state: "PROCESSED", refundId: processedRefundId };
  }
  return { state: "NONE" };
}
