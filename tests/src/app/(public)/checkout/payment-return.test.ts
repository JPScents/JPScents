import { beforeEach, expect, it, vi } from "vitest";

const { order, verify, write } = vi.hoisted(() => ({
  order: vi.fn(),
  verify: vi.fn(),
  write: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  redirect: (destination: string) => {
    throw new Error(destination);
  },
}));
vi.mock("@/features/orders/server", () => ({
  getPrivateCheckout: order,
  recheckPayment: verify,
  writeConfirmationCookie: write,
}));
import { GET } from "@/app/(public)/checkout/confirm/return/route";

const reference = "jp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const request = new Request(`http://localhost/checkout/confirm/return?reference=${reference}`);

beforeEach(() => vi.resetAllMocks());

it("ignores unrelated and retired callbacks without verifying or granting confirmation", async () => {
  order.mockResolvedValueOnce(null).mockResolvedValueOnce({
    onlineCheckout: { attempts: [{ reference, publishedAt: null, retiredAt: new Date() }] },
  });
  for (let i = 0; i < 2; i++) {
    await expect(GET(request)).rejects.toThrow("/checkout/confirm?restored=1&unavailable=1");
  }
  expect(verify).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});

it("verifies only the current browser's published reference and restores private confirmation", async () => {
  order.mockResolvedValue({
    reference: "JP-ABCDEFG",
    onlineCheckout: { attempts: [{ reference, publishedAt: new Date(), retiredAt: null }] },
    confirmationToken: "synthetic-confirmation",
  });
  await expect(GET(request)).rejects.toThrow("/checkout/confirm?order=JP-ABCDEFG&restored=1");
  expect(verify).toHaveBeenCalledWith(reference, true);
  expect(write).toHaveBeenCalledWith("synthetic-confirmation");
});
