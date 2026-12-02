import { requestPaymentVerification } from "@/features/orders/server";
import { authenticatePaystackWebhook, parsePaystackSignal } from "@/lib/paystack/webhook";

const MAX_PAYLOAD_BYTES = 256 * 1024;

async function readPayload(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) {
    return Buffer.alloc(0);
  }
  const chunks = [];
  let bytes = 0;
  while (true) {
    const item = await reader.read();
    if (item.done) {
      return Buffer.concat(chunks, bytes);
    }
    bytes += item.value.byteLength;
    if (bytes > MAX_PAYLOAD_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(Buffer.from(item.value));
  }
}

export async function POST(request: Request) {
  if (!request.headers.has("paystack-signature") && !request.headers.has("x-paystack-signature")) {
    return new Response(null, { status: 401 });
  }
  const payload = await readPayload(request);
  if (!payload) {
    return new Response(null, { status: 413 });
  }
  const mode = authenticatePaystackWebhook(payload, request.headers);
  if (!mode) {
    return new Response(null, { status: 401 });
  }
  let signal;
  try {
    signal = parsePaystackSignal(payload, mode);
  } catch {
    return new Response(null, { status: 400 });
  }
  if (signal) {
    if (!signal.refund && !signal.transactionId) {
      console.error("[orders] charge notification missing a usable transaction ID");
      return new Response(null, { status: 422 });
    }
    try {
      await requestPaymentVerification(signal.reference, mode, signal.refund, signal.transactionId);
    } catch {
      console.error("[orders] webhook persistence failed");
      return new Response(null, { status: 503 });
    }
  }
  return new Response(null, { status: 200 });
}
