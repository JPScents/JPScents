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
  getPrivateCheckoutByPayment: order,
  recheckPayment: verify,
  writeConfirmationCookie: write,
}));
import { GET } from "@/app/(public)/checkout/confirm/return/route";

const reference = "jp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const request = new Request(`http://localhost/checkout/confirm/return?reference=${reference}`);

beforeEach(() => vi.resetAllMocks());

it("ignores a callback with no matching private order", async () => {
  order.mockResolvedValue(null);
  await expect(GET(request)).rejects.toThrow("/checkout/confirm?restored=1&unavailable=1");
  expect(verify).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});

it("verifies only the current browser's published reference and restores private confirmation", async () => {
  order.mockResolvedValue({
    reference: "JP-ABCDEFG",
    confirmationToken: "synthetic-confirmation",
  });
  await expect(GET(request)).rejects.toThrow("/checkout/confirm?order=JP-ABCDEFG&restored=1");
  expect(order).toHaveBeenCalledWith(reference);
  expect(verify).toHaveBeenCalledWith(reference, true);
  expect(write).toHaveBeenCalledWith("synthetic-confirmation");
});
