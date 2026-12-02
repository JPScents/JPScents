import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { paystackSigning } from "@/config/payments";
import type { PaymentMode } from "@/db/generated/client";

import { isPaystackReference, parsePaystackJson, paystackId } from "./payment";

const hexSignature = /^[0-9a-f]{128}$/;

function matches(expected: Buffer, signature: string) {
  return hexSignature.test(signature) && timingSafeEqual(expected, Buffer.from(signature, "hex"));
}

function parseSignature(header: string, now: number) {
  const values = header.split(",").map((part) => part.trim());
  const times = values.filter((part) => part.startsWith("t="));
  const timestamp = times[0]?.slice(2);
  if (
    times.length !== 1 ||
    !timestamp ||
    !/^\d{1,12}$/.test(timestamp) ||
    Math.abs(Math.floor(now / 1000) - Number(timestamp)) > 300
  ) {
    return null;
  }
  const signatures = values.flatMap((part) => {
    const capture = /^v1=whk_[a-zA-Z0-9_-]+:([0-9a-f]{128})$/.exec(part);
    return capture ? [capture[1]] : [];
  });
  return { timestamp, signatures };
}

export function authenticatePaystackWebhook(
  payload: Buffer,
  headers: Headers,
  now = Date.now(),
): PaymentMode | null {
  const header = headers.get("paystack-signature");
  const legacy = headers.get("x-paystack-signature");
  const modes: PaymentMode[] = ["TEST", "LIVE"];
  const valid = modes.filter((mode) => {
    const signing = paystackSigning(mode);
    if (header !== null) {
      const signed = parseSignature(header, now);
      return (
        signing?.scheme === "timestamped" &&
        signed !== null &&
        signing.keys.some((key) => {
          const digest = createHmac("sha512", key)
            .update(`${signed.timestamp}.`)
            .update(payload)
            .digest();
          return signed.signatures.some((signature) => matches(digest, signature));
        })
      );
    }
    return Boolean(
      signing?.scheme === "legacy" &&
      legacy &&
      matches(createHmac("sha512", signing.keys[0]).update(payload).digest(), legacy),
    );
  });
  return valid.length === 1 ? valid[0] : null;
}

export function parsePaystackSignal(payload: Buffer, mode: PaymentMode) {
  const parsed = parsePaystackJson(payload.toString("utf8"));
  if (!parsed || typeof parsed !== "object") {
    return null;
  }
  const { event, data } = parsed as { event?: unknown; data?: unknown };
  if (typeof event !== "string" || !data || typeof data !== "object") {
    return null;
  }
  const refund = /^refund\.(pending|processing|needs-attention|failed|processed)$/.test(event);
  if (!refund && event !== "charge.success") {
    return null;
  }
  const fields = data as {
    reference?: unknown;
    transaction_reference?: unknown;
    domain?: unknown;
    id?: unknown;
  };
  const reference = refund ? fields.transaction_reference : fields.reference;
  if (fields.domain !== mode.toLowerCase() || !isPaystackReference(reference)) {
    return null;
  }
  return { reference, refund, transactionId: refund ? null : paystackId(fields.id) };
}
