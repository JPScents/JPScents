import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  initializePaystack,
  lookupPaystackRefund,
  verifyPaystack,
  verifyPaystackCharge,
} from "@/lib/paystack/payment";

const reference = "jp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const providerFetch = vi.fn();
const successful = {
  domain: "test",
  reference,
  status: "success",
  id: 123,
  amount: 120_000,
  currency: "NGN",
  paid_at: "2026-12-02T12:00:00.000Z",
  customer: { email: "buyer@example.test" },
};

function response(data: unknown) {
  providerFetch.mockResolvedValueOnce(Response.json({ status: true, data }));
}

beforeEach(() => {
  providerFetch.mockReset();
  vi.stubGlobal("fetch", providerFetch);
  vi.stubEnv("PAYSTACK_TEST_SECRET_KEY", "sk_test_fixture");
  vi.stubEnv("PAYSTACK_LIVE_SECRET_KEY", "sk_live_fixture");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Paystack transport", () => {
  it.each([
    { mode: "TEST", origin: "http://localhost:3000" },
    { mode: "LIVE", origin: "https://shop.example.test" },
  ] as const)(
    "initializes $mode with only Card and Pay with Bank at the saved amount",
    async ({ mode, origin }) => {
      vi.stubEnv(`PAYSTACK_${mode}_CALLBACK_ORIGIN`, origin);
      response({ reference, authorization_url: "https://checkout.paystack.com/synthetic" });
      const input = {
        mode,
        amountMinor: 120_000,
        email: "buyer@example.test",
        reference,
      } as const;
      await expect(initializePaystack(input)).resolves.toBe(
        "https://checkout.paystack.com/synthetic",
      );
      expect(JSON.parse(providerFetch.mock.calls[0][1].body)).toEqual({
        amount: "120000",
        currency: "NGN",
        email: input.email,
        reference,
        channels: ["card", "bank"],
        callback_url: `${origin}/checkout/confirm/return`,
        metadata: { cancel_action: `${origin}/checkout` },
      });
      response({ reference, authorization_url: "https://example.test/synthetic" });
      await expect(initializePaystack(input)).resolves.toBeNull();
    },
  );

  it.each([
    { domain: "live" },
    { reference: "jp-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" },
    { amount: 1.5 },
    { id: null },
  ])("rejects unbound or malformed verification facts %j", async (invalid) => {
    response({ ...successful, ...invalid });
    await expect(verifyPaystack("TEST", reference)).resolves.toBeNull();
  });

  it("uses provider paid time and preserves the actual amount and currency for exception handling", async () => {
    response({ ...successful, paid_at: null, amount: 119_000, currency: "USD" });
    await expect(verifyPaystack("TEST", reference)).resolves.toEqual({
      mode: "TEST",
      reference,
      status: "success",
      capture: {
        transactionId: "123",
        amountMinor: BigInt(119_000),
        currency: "USD",
        paidAt: null,
      },
    });
  });

  it("locates each signed charge by provider ID and checks its order reference", async () => {
    response({ ...successful, id: 321 });
    await expect(verifyPaystackCharge("TEST", reference, "123")).resolves.toBeNull();
    response(successful);
    await expect(verifyPaystackCharge("TEST", reference, "123")).resolves.toMatchObject({
      capture: { transactionId: "123" },
    });
    expect(providerFetch.mock.calls[0][0]).toBe("https://api.paystack.co/transaction/123");
  });

  it("retains an unsigned 64-bit transaction identity without rounding it", async () => {
    const unsigned = "18446744073709551615";
    const raw = JSON.stringify({ status: true, data: successful }).replace(
      '"id":123',
      `"id":${unsigned}`,
    );
    providerFetch.mockResolvedValueOnce(new Response(raw));
    await expect(verifyPaystackCharge("TEST", reference, unsigned)).resolves.toMatchObject({
      capture: { transactionId: unsigned },
    });
  });

  it("keeps timeouts and not found unresolved", async () => {
    providerFetch.mockRejectedValueOnce(new DOMException("Synthetic timeout", "TimeoutError"));
    providerFetch.mockResolvedValueOnce(new Response(null, { status: 404 }));
    await expect(verifyPaystack("TEST", reference)).resolves.toBeNull();
    await expect(verifyPaystack("TEST", reference)).resolves.toBeNull();
  });

  it("rejects a provider redirect on an authenticated request", async () => {
    providerFetch.mockResolvedValueOnce(Response.redirect("https://example.test/", 307));

    await expect(verifyPaystack("TEST", reference)).resolves.toBeNull();
    expect(providerFetch).toHaveBeenCalledOnce();
    expect(providerFetch.mock.calls[0][1]).toMatchObject({ redirect: "manual" });
  });

  it("rejects an unpaid status with a conflicting payment timestamp", async () => {
    response({ ...successful, status: "failed" });
    response({ ...successful, status: "abandoned", paid_at: null, paidAt: successful.paid_at });
    await expect(verifyPaystack("TEST", reference)).resolves.toBeNull();
    await expect(verifyPaystack("TEST", reference)).resolves.toBeNull();
  });

  it("requires a full processed refund on the same transaction, currency and mode", async () => {
    const refund = {
      id: 19,
      amount: 117_000,
      domain: "test",
      transaction: 123,
      currency: "NGN",
      status: "processed",
    };
    const lookup = () => lookupPaystackRefund("TEST", "123", BigInt(117_000), "NGN");
    response([{ ...refund, status: "pending" }]);
    await expect(lookup()).resolves.toEqual({ state: "PENDING" });
    response([{ ...refund, transaction: 321 }]);
    await expect(lookup()).resolves.toEqual({ state: "UNAVAILABLE" });
    response([{ ...refund, currency: "USD" }]);
    await expect(lookup()).resolves.toEqual({ state: "UNAVAILABLE" });
    response([{ ...refund, domain: "live" }]);
    await expect(lookup()).resolves.toEqual({ state: "UNAVAILABLE" });
    response([{ ...refund, amount: 100_000 }]);
    await expect(lookup()).resolves.toEqual({ state: "PARTIAL" });
    response([refund]);
    await expect(lookup()).resolves.toEqual({ state: "PROCESSED", refundId: "19" });
  });
});
