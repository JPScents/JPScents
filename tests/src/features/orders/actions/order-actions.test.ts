import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cookies: { set: vi.fn(), get: vi.fn() },
  getCurrentAdmin: vi.fn(),
  createOrder: vi.fn(),
  createOnlineOrder: vi.fn(),
  checkPreviousCheckout: vi.fn(),
  getCheckoutQuote: vi.fn(),
  claimPaymentInitialization: vi.fn(),
  startOrResumePayment: vi.fn(),
  updateOrderStatus: vi.fn(),
  cancelOrder: vi.fn(),
  revalidatePath: vi.fn(),
}));
vi.mock("next/headers", () => ({ cookies: vi.fn(async () => mocks.cookies) }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/auth/admin", () => ({ getCurrentAdmin: mocks.getCurrentAdmin }));
vi.mock("@/features/orders/services/order.service", () => ({
  createOrder: mocks.createOrder,
  createOnlineOrder: mocks.createOnlineOrder,
}));
vi.mock("@/features/orders/services/private-checkout.service", () => ({
  checkPreviousCheckout: mocks.checkPreviousCheckout,
  getPreviousPurchase: vi.fn(),
}));
vi.mock("@/features/orders/services/checkout-quote.service", () => ({
  getCheckoutQuote: mocks.getCheckoutQuote,
}));
vi.mock("@/features/orders/services/online-payment.service", () => ({
  startOrResumePayment: mocks.startOrResumePayment,
}));
vi.mock("@/features/orders/repositories/payment-attempt.repository", () => ({
  claimPaymentInitialization: mocks.claimPaymentInitialization,
}));
vi.mock("@/features/orders/repositories/order.repository", () => ({
  updateOrderStatus: mocks.updateOrderStatus,
  cancelOrderAndRestoreStock: mocks.cancelOrder,
}));
import { changeOrderStatus } from "@/features/orders/actions/change-order-status.admin.action";
import { cancelOrderAdmin } from "@/features/orders/actions/cancel-order.admin.action";
import { quoteCheckout } from "@/features/orders/actions/quote-checkout.action";
import { submitOrder } from "@/features/orders/actions/submit-order.action";
import { getCheckoutAccess } from "@/features/orders/server/checkout-access";
import { readConfirmationCookie } from "@/features/orders/server/confirmation-cookie";

describe("order server actions", () => {
  const lines = [{ perfumeVariantId: "11111111-1111-4111-8111-111111111111", quantity: 1 }];
  const buyer = {
    customerName: "Synthetic name",
    whatsappNumber: "08031234567",
    deliveryState: "Lagos",
    deliveryCity: "Ikeja",
    deliveryAddress: "Synthetic address",
  };
  const manualKey = "22222222-2222-4222-8222-222222222222";
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.cookies.get.mockReturnValue(undefined);
    vi.stubEnv("JP_CHECKOUT_MODE", "manual");
  });
  afterEach(() => vi.unstubAllEnvs());
  it("rejects unauthorised status writes", async () => {
    mocks.getCurrentAdmin.mockResolvedValue(null);
    await expect(changeOrderStatus("JP-1", "PAID")).resolves.toEqual({
      error: "You are not authorized.",
    });
    expect(mocks.updateOrderStatus).not.toHaveBeenCalled();
  });
  it("authorizes cancellation before restoring stock and revalidates affected admin pages", async () => {
    mocks.getCurrentAdmin.mockResolvedValue(null);
    await expect(cancelOrderAdmin("JP-1")).resolves.toEqual({ error: "You are not authorized." });
    expect(mocks.cancelOrder).not.toHaveBeenCalled();

    mocks.getCurrentAdmin.mockResolvedValue({ id: "admin", email: "admin@example.com" });
    mocks.cancelOrder.mockResolvedValue({ ok: true });
    await expect(cancelOrderAdmin("JP-1")).resolves.toEqual({ ok: true });
    expect(mocks.cancelOrder).toHaveBeenCalledWith("JP-1");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/admin");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/admin/orders");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/admin/orders/JP-1");
  });
  it.each([null, 42, {}, "", "   "])("rejects invalid status references: %j", async (reference) => {
    mocks.getCurrentAdmin.mockResolvedValue({ id: "admin" });
    await expect(changeOrderStatus(reference, "PAID")).resolves.toEqual({
      error: "Order not found.",
    });
    expect(mocks.updateOrderStatus).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
  it("rejects invalid and cancellation statuses before repository writes", async () => {
    mocks.getCurrentAdmin.mockResolvedValue({ id: "admin" });
    await expect(changeOrderStatus("JP-1", "INVALID")).resolves.toEqual({
      error: "Choose a valid order status.",
    });
    await expect(changeOrderStatus("JP-1", "CANCELLED")).resolves.toEqual({
      error: "Use the cancellation action to cancel an order.",
    });
    expect(mocks.updateOrderStatus).not.toHaveBeenCalled();
  });
  it("normalizes status references and only revalidates successful writes", async () => {
    mocks.getCurrentAdmin.mockResolvedValue({ id: "admin" });
    mocks.updateOrderStatus.mockResolvedValueOnce({ error: "Order not found." });
    await changeOrderStatus(" JP-1 ", "PAID");
    expect(mocks.revalidatePath).not.toHaveBeenCalled();

    mocks.updateOrderStatus.mockResolvedValueOnce({ ok: true });
    await changeOrderStatus(" JP-1 ", "PAID");
    expect(mocks.updateOrderStatus).toHaveBeenCalledWith("JP-1", "PAID");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/admin/orders/JP-1");
  });
  it("sets secure 24-hour confirmation access without returning its token", async () => {
    mocks.createOrder.mockResolvedValue({
      order: { reference: "JP-1" },
      confirmationToken: "secret",
      duplicate: false,
    });
    await expect(submitOrder(lines, buyer, manualKey)).resolves.toEqual({
      order: { reference: "JP-1" },
      duplicate: false,
    });
    expect(mocks.cookies.set).toHaveBeenCalledWith(
      "jpscents.order-confirmation",
      "secret",
      expect.objectContaining({
        httpOnly: true,
        sameSite: "lax",
        maxAge: 86400,
        path: "/checkout/confirm",
      }),
    );
  });
  it("reads confirmation access from the same cookie and leaves it untouched after a failed submission", async () => {
    mocks.cookies.get.mockReturnValue({ value: "confirmation-fixture" });
    await expect(readConfirmationCookie()).resolves.toBe("confirmation-fixture");
    expect(mocks.cookies.get).toHaveBeenCalledWith("jpscents.order-confirmation");

    mocks.createOrder.mockResolvedValue({ error: "Invalid cart." });
    await expect(submitOrder(lines, buyer, manualKey)).resolves.toEqual({ error: "Invalid cart." });
    expect(mocks.cookies.set).not.toHaveBeenCalled();
  });
});

describe("tester-only Live checkout", () => {
  const tester = { id: "admitted-admin", email: "tester@example.test" };
  const lines = [{ perfumeVariantId: "11111111-1111-4111-8111-111111111111", quantity: 1 }];
  const buyer = {
    customerName: "Synthetic name",
    whatsappNumber: "08031234567",
    email: "buyer@example.test",
    deliveryState: "Lagos",
    deliveryCity: "Ikeja",
    deliveryAddress: "Synthetic address",
  };
  const consent = { fingerprint: "a".repeat(64) };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.cookies.get.mockReturnValue({ value: "b".repeat(43) });
    for (const [name, value] of Object.entries({
      JP_CHECKOUT_MODE: "manual",
      CRON_SECRET: "synthetic-cron-for-tests",
      PAYSTACK_LIVE_PILOT_ADMIN_ID: tester.id,
      PAYSTACK_LIVE_SECRET_KEY: "sk_live_fixture",
      PAYSTACK_LIVE_CHECKOUT_ENABLED: "true",
      PAYSTACK_LIVE_CALLBACK_ORIGIN: "https://shop.example.test",
      PAYSTACK_LIVE_WEBHOOK_SCHEME: "legacy",
      PAYSTACK_LIVE_MIN_AMOUNT_KOBO: "1000000",
      PAYSTACK_LIVE_MAX_AMOUNT_KOBO: "1000000",
      PAYSTACK_LIVE_PAYABLE_SECONDS: "900",
      PAYSTACK_LIVE_GRACE_SECONDS: "1200",
      PAYSTACK_LIVE_CAPTURE_CLOSES_SESSION: "true",
    })) {
      vi.stubEnv(name, value);
    }
  });

  afterEach(() => vi.unstubAllEnvs());

  it.each([null, { id: "other-admin", email: "other@example.test" }])(
    "keeps manual checkout available and blocks Live quotes and payment for %j",
    async (admin) => {
      mocks.getCurrentAdmin.mockResolvedValue(admin);
      mocks.createOrder.mockResolvedValue({ order: { reference: "JP-MANUAL" }, duplicate: false });

      await expect(getCheckoutAccess()).resolves.toEqual({ mode: "manual", mayResume: false });
      await expect(quoteCheckout("Lagos", lines)).resolves.toMatchObject({
        error: expect.any(String),
      });
      await submitOrder(lines, buyer, consent);
      expect(mocks.createOrder).not.toHaveBeenCalled();
      expect(mocks.getCheckoutQuote).not.toHaveBeenCalled();
      expect(mocks.createOnlineOrder).not.toHaveBeenCalled();
      expect(mocks.startOrResumePayment).not.toHaveBeenCalled();

      const manualKey = "22222222-2222-4222-8222-222222222222";
      await expect(submitOrder(lines, buyer, manualKey)).resolves.toMatchObject({
        order: { reference: "JP-MANUAL" },
      });
    },
  );

  it("lets the selected signed-in Admin quote and submit one eligible total", async () => {
    mocks.getCurrentAdmin.mockResolvedValue(tester);
    mocks.getCheckoutQuote.mockResolvedValue({ quote: { totalMinor: 1000000 } });
    mocks.createOnlineOrder.mockResolvedValue({
      saved: {
        id: "pilot-order",
        reference: "JP-PILOT",
        confirmationToken: "confirmation-fixture",
      },
    });
    const paymentUrl = "https://checkout.paystack.com/synthetic";
    mocks.startOrResumePayment.mockResolvedValue(paymentUrl);

    await expect(quoteCheckout("Lagos", lines)).resolves.toEqual({
      quote: { totalMinor: 1000000 },
    });
    await expect(submitOrder(lines, buyer, consent)).resolves.toEqual({
      reference: "JP-PILOT",
      paymentUrl,
    });
    expect(mocks.createOnlineOrder).toHaveBeenCalledWith(
      lines,
      expect.objectContaining({ email: buyer.email }),
      expect.objectContaining({
        terms: expect.objectContaining({
          mode: "LIVE",
          minimumMinor: 1000000,
          maximumMinor: 1000000,
          payableSeconds: 900,
          graceSeconds: 1200,
        }),
      }),
    );
  });

  it("requires the existing Live readiness settings and keeps public Live gated", async () => {
    mocks.getCurrentAdmin.mockResolvedValue(tester);
    vi.stubEnv("PAYSTACK_LIVE_CAPTURE_CLOSES_SESSION", "");
    await expect(getCheckoutAccess()).resolves.toMatchObject({ mode: "manual" });
    vi.stubEnv("PAYSTACK_LIVE_CAPTURE_CLOSES_SESSION", "true");
    vi.stubEnv("JP_CHECKOUT_MODE", "live");
    await expect(getCheckoutAccess()).resolves.toEqual({ mode: "paused", mayResume: false });
  });

  it("requires the tester's signed-in session to retrieve an issued payment link", async () => {
    const { startOrResumePayment } = await vi.importActual<
      typeof import("@/features/orders/services/online-payment.service")
    >("@/features/orders/services/online-payment.service");
    const paymentUrl = "https://checkout.paystack.com/synthetic";
    mocks.claimPaymentInitialization.mockResolvedValue({ url: paymentUrl });
    mocks.getCurrentAdmin.mockResolvedValue(null);
    await expect(startOrResumePayment("pilot-order", "browser-hash")).resolves.toBeNull();
    expect(mocks.claimPaymentInitialization).not.toHaveBeenCalled();

    mocks.getCurrentAdmin.mockResolvedValue(tester);
    await expect(startOrResumePayment("pilot-order", "browser-hash")).resolves.toBe(paymentUrl);
    expect(mocks.claimPaymentInitialization).toHaveBeenCalledWith(
      "pilot-order",
      "browser-hash",
      "LIVE",
    );

    mocks.getCurrentAdmin.mockResolvedValue(null);
    mocks.claimPaymentInitialization.mockClear();
    for (const setting of ["test", "paused"]) {
      vi.stubEnv("JP_CHECKOUT_MODE", setting);
      await expect(startOrResumePayment("pilot-order", "browser-hash")).resolves.toBeNull();
    }
    expect(mocks.claimPaymentInitialization).not.toHaveBeenCalled();

    mocks.getCurrentAdmin.mockResolvedValue(tester);
    await expect(startOrResumePayment("pilot-order", "browser-hash")).resolves.toBe(paymentUrl);
    expect(mocks.claimPaymentInitialization).toHaveBeenCalledWith(
      "pilot-order",
      "browser-hash",
      undefined,
    );
  });
});

describe("online admission boundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const [name, value] of Object.entries({
      JP_CHECKOUT_MODE: "test",
      CRON_SECRET: "synthetic-cron-for-tests",
      PAYSTACK_TEST_SECRET_KEY: "sk_test_fixture",
      PAYSTACK_TEST_CHECKOUT_ENABLED: "true",
      PAYSTACK_TEST_CALLBACK_ORIGIN: "http://localhost:3000",
      PAYSTACK_TEST_WEBHOOK_SCHEME: "legacy",
      PAYSTACK_TEST_MIN_AMOUNT_KOBO: "100",
      PAYSTACK_TEST_MAX_AMOUNT_KOBO: "1000000",
      PAYSTACK_TEST_PAYABLE_SECONDS: "1800",
      PAYSTACK_TEST_GRACE_SECONDS: "300",
      PAYSTACK_TEST_CAPTURE_CLOSES_SESSION: "true",
    })) {
      vi.stubEnv(name, value);
    }
  });
  afterEach(() => vi.unstubAllEnvs());
  const lines = [{ perfumeVariantId: "11111111-1111-4111-8111-111111111111", quantity: 1 }];
  const buyer = {
    customerName: "Synthetic name",
    whatsappNumber: "08031234567",
    deliveryState: "Lagos",
    deliveryCity: "Ikeja",
    deliveryAddress: "Synthetic address",
  };
  const consent = { fingerprint: "a".repeat(64) };

  it("requires the originating cookie and receipt email before saving or calling the provider", async () => {
    mocks.cookies.get.mockReturnValue(undefined);
    await expect(submitOrder(lines, buyer, consent)).resolves.toMatchObject({
      error: expect.any(String),
    });
    mocks.cookies.get.mockReturnValue({ value: "b".repeat(43) });
    await expect(submitOrder(lines, buyer, consent)).resolves.toMatchObject({
      errors: { email: expect.any(String) },
    });
    expect(mocks.createOnlineOrder).not.toHaveBeenCalled();
    expect(mocks.startOrResumePayment).not.toHaveBeenCalled();
  });

  it("pauses creation if proven limits are missing", async () => {
    vi.stubEnv("PAYSTACK_TEST_GRACE_SECONDS", "");
    await expect(submitOrder(lines, buyer, consent)).resolves.toMatchObject({
      error: expect.stringContaining("paused"),
    });
    expect(mocks.createOnlineOrder).not.toHaveBeenCalled();
  });

  it("returns a newly verified earlier payment without starting a second one", async () => {
    const reference = "JP-ABCDEFG";
    mocks.cookies.get.mockReturnValue({ value: "b".repeat(43) });
    mocks.createOnlineOrder.mockResolvedValue({
      duplicate: true,
      saved: { reference, status: "AWAITING_PAYMENT" },
    });
    mocks.checkPreviousCheckout.mockResolvedValue({ reference, status: "PAID" });

    await expect(
      submitOrder(lines, { ...buyer, email: "buyer@example.test" }, consent),
    ).resolves.toEqual({ paymentIssue: { reference, paid: true } });
    expect(mocks.createOnlineOrder).toHaveBeenCalledTimes(1);
    expect(mocks.checkPreviousCheckout).toHaveBeenCalledWith(expect.any(String), reference);
    expect(mocks.startOrResumePayment).not.toHaveBeenCalled();
  });

  it("persists acknowledgement access and omits the private token from success", async () => {
    mocks.cookies.get.mockReturnValue({ value: "b".repeat(43) });
    mocks.createOnlineOrder.mockResolvedValue({
      saved: {
        id: "synthetic-id",
        reference: "JP-ABCDEFG",
        confirmationToken: "synthetic-confirmation",
      },
    });
    mocks.startOrResumePayment.mockResolvedValue("https://checkout.paystack.com/synthetic");
    await expect(
      submitOrder(lines, { ...buyer, email: "buyer@example.test" }, consent),
    ).resolves.toEqual({
      reference: "JP-ABCDEFG",
      paymentUrl: "https://checkout.paystack.com/synthetic",
    });
    expect(mocks.cookies.set).toHaveBeenCalledWith(
      "jpscents.order-confirmation",
      "synthetic-confirmation",
      expect.any(Object),
    );
  });
});
