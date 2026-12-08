import { createHmac } from "node:crypto";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

const record = vi.hoisted(() => vi.fn());
vi.mock("@/features/orders/server", () => ({ requestPaymentVerification: record }));

import { POST } from "@/app/api/paystack/webhook/route";

const signingKey = "whsec_fixture";
const reference = "jp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const raw = `{ "event": "charge.success", "data": { "reference": "${reference}", "domain": "test", "id": 123 } }`;

function event(body: string, signedBody = body, time = Math.floor(Date.now() / 1000)) {
  const mac = createHmac("sha512", signingKey).update(`${time}.`).update(signedBody).digest("hex");
  return new Request("http://localhost/api/paystack/webhook", {
    method: "POST",
    headers: { "paystack-signature": `t=${time},v1=whk_fixture:${mac}` },
    body,
  });
}

beforeEach(() => {
  record.mockReset();
  vi.stubEnv("PAYSTACK_TEST_WEBHOOK_SCHEME", "timestamped");
  vi.stubEnv("PAYSTACK_TEST_WEBHOOK_SECRET", signingKey);
});
afterEach(() => vi.unstubAllEnvs());

it("authenticates the unchanged raw bytes and acknowledges only durable verification work", async () => {
  record
    .mockRejectedValueOnce(new Error("Synthetic unavailable DB"))
    .mockResolvedValueOnce(undefined);
  const logger = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    expect((await POST(event(raw))).status).toBe(503);
    expect((await POST(event(raw))).status).toBe(200);
    expect(record).toHaveBeenCalledWith(reference, "TEST", false, "123");
  } finally {
    logger.mockRestore();
  }
});

it("rejects a mismatched body and old timestamps before recording work", async () => {
  expect((await POST(event(raw, JSON.stringify(JSON.parse(raw))))).status).toBe(401);
  expect((await POST(event(raw, raw, Math.floor(Date.now() / 1000) - 301))).status).toBe(401);
  expect(record).not.toHaveBeenCalled();
});

it("does not record work for the wrong mode and supports authenticated refund signals", async () => {
  expect((await POST(event(raw.replace('"test"', '"live"')))).status).toBe(200);
  expect(record).not.toHaveBeenCalled();
  const refund = JSON.stringify({
    event: "refund.processed",
    data: { domain: "test", transaction_reference: reference },
  });
  expect((await POST(event(refund))).status).toBe(200);
  expect(record).toHaveBeenCalledWith(reference, "TEST", true, null);
});

it("checks legacy signatures only under explicitly selected legacy settings", async () => {
  vi.stubEnv("PAYSTACK_TEST_SECRET_KEY", "sk_test_fixture");
  const signature = createHmac("sha512", "sk_test_fixture").update(raw).digest("hex");
  const legacy = () =>
    new Request("http://localhost/api/paystack/webhook", {
      method: "POST",
      headers: { "x-paystack-signature": signature },
      body: raw,
    });
  expect((await POST(legacy())).status).toBe(401);
  vi.stubEnv("PAYSTACK_TEST_WEBHOOK_SCHEME", "legacy");
  expect((await POST(legacy())).status).toBe(200);
});

it("declines a signed charge notice whose transaction cannot be queued exactly", async () => {
  const invalid = raw.replace('"id": 123', '"id": null');
  const logger = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    expect((await POST(event(invalid))).status).toBe(422);
    expect(record).not.toHaveBeenCalled();
  } finally {
    logger.mockRestore();
  }
});
