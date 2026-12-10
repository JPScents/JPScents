import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cookies: { set: vi.fn(), get: vi.fn() },
  getCurrentAdmin: vi.fn(),
  createOrder: vi.fn(),
  createOnlineOrder: vi.fn(),
  checkPreviousCheckout: vi.fn(),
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
vi.mock("@/features/orders/services/online-payment.service", () => ({
  startOrResumePayment: mocks.startOrResumePayment,
}));
vi.mock("@/features/orders/repositories/order.repository", () => ({
  updateOrderStatus: mocks.updateOrderStatus,
  cancelOrderAndRestoreStock: mocks.cancelOrder,
}));
import { changeOrderStatus } from "@/features/orders/actions/change-order-status.admin.action";
import { cancelOrderAdmin } from "@/features/orders/actions/cancel-order.admin.action";
import { submitOrder } from "@/features/orders/actions/submit-order.action";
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

  it("reopens the same payable session while the provider status is unresolved", async () => {
    const saved = {
      id: "existing-order",
      reference: "JP-ABCDEFG",
      confirmationToken: "synthetic-confirmation",
      status: "AWAITING_PAYMENT",
    };
    mocks.cookies.get.mockReturnValue({ value: "b".repeat(43) });
    mocks.createOnlineOrder.mockResolvedValue({ duplicate: true, saved });
    mocks.checkPreviousCheckout.mockResolvedValue({
      ...saved,
      onlineCheckout: {
        paymentCutoff: new Date(Date.now() + 60_000),
        captureClosesSession: true,
        attempts: [
          {
            publishedAt: new Date(),
            retiredAt: null,
            closedAt: null,
            resumeBlocked: true,
            captures: [],
            chargeSignals: [],
          },
        ],
      },
    });
    const paymentUrl = "https://checkout.paystack.com/existing";
    mocks.startOrResumePayment.mockResolvedValue(paymentUrl);

    await expect(
      submitOrder(lines, { ...buyer, email: "buyer@example.test" }, consent),
    ).resolves.toEqual({ reference: saved.reference, paymentUrl });
    expect(mocks.createOnlineOrder).toHaveBeenCalledOnce();
    expect(mocks.startOrResumePayment).toHaveBeenCalledExactlyOnceWith(
      saved.id,
      expect.any(String),
    );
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
