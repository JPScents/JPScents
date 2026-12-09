import { afterEach, expect, it, vi } from "vitest";

import { paystackKey, paystackSigning, readVerifiedUnpaidClosureStatuses } from "@/config/payments";

afterEach(() => vi.unstubAllEnvs());

it("allows a restricted Test API key and verifies timestamped events with a separate secret", () => {
  vi.stubEnv("PAYSTACK_TEST_SECRET_KEY", "rk_test_fixture");
  vi.stubEnv("PAYSTACK_LIVE_SECRET_KEY", "rk_test_fixture");
  vi.stubEnv("PAYSTACK_TEST_WEBHOOK_SCHEME", "timestamped");
  vi.stubEnv("PAYSTACK_TEST_WEBHOOK_SECRET", "whsec_fixture");
  expect(paystackKey("TEST")).toBe("rk_test_fixture");
  expect(paystackKey("LIVE")).toBeUndefined();
  expect(paystackSigning("TEST")).toEqual({ scheme: "timestamped", keys: ["whsec_fixture"] });
});

it("requires a mode-matched full secret key for legacy signatures", () => {
  vi.stubEnv("PAYSTACK_TEST_WEBHOOK_SCHEME", "legacy");
  vi.stubEnv("PAYSTACK_TEST_SECRET_KEY", "rk_test_fixture");
  expect(paystackSigning("TEST")).toBeNull();
  vi.stubEnv("PAYSTACK_TEST_SECRET_KEY", "sk_live_fixture");
  expect(paystackSigning("TEST")).toBeNull();
  vi.stubEnv("PAYSTACK_TEST_SECRET_KEY", "sk_test_fixture");
  expect(paystackSigning("TEST")).toEqual({ scheme: "legacy", keys: ["sk_test_fixture"] });
});

it("requires explicit unpaid closure statuses for each merchant mode", () => {
  vi.stubEnv("PAYSTACK_TEST_UNPAID_CLOSURE_STATUS", "failed");
  vi.stubEnv("PAYSTACK_TEST_VERIFIED_UNPAID_CLOSURE_STATUS", undefined);
  vi.stubEnv("PAYSTACK_LIVE_VERIFIED_UNPAID_CLOSURE_STATUS", "failed,ongoing");
  expect(readVerifiedUnpaidClosureStatuses("TEST")).toEqual([]);
  expect(readVerifiedUnpaidClosureStatuses("LIVE")).toEqual([]);

  vi.stubEnv("PAYSTACK_TEST_VERIFIED_UNPAID_CLOSURE_STATUS", "abandoned");
  vi.stubEnv("PAYSTACK_LIVE_VERIFIED_UNPAID_CLOSURE_STATUS", "failed,abandoned");
  expect(readVerifiedUnpaidClosureStatuses("TEST")).toEqual(["abandoned"]);
  expect(readVerifiedUnpaidClosureStatuses("LIVE")).toEqual(["failed", "abandoned"]);
});
