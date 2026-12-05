import { afterEach, expect, it, vi } from "vitest";

const sweep = vi.hoisted(() => vi.fn());
vi.mock("@/features/orders/server", () => ({ sweepDuePayments: sweep }));

import { GET } from "@/app/api/cron/payments/route";

afterEach(() => {
  sweep.mockReset();
  vi.unstubAllEnvs();
});

it("denies unauthenticated scheduler calls and accepts the configured bearer credential while checkout is paused", async () => {
  vi.stubEnv("CRON_SECRET", "synthetic-cron");
  vi.stubEnv("JP_CHECKOUT_MODE", "");
  const request = (provided?: string) =>
    new Request("http://localhost/api/cron/payments", {
      headers: provided ? { authorization: provided } : {},
    });
  expect((await GET(request())).status).toBe(401);
  expect((await GET(request("Bearer another-fixture"))).status).toBe(401);
  expect(sweep).not.toHaveBeenCalled();
  sweep.mockResolvedValue({ checked: 1, released: 1, failures: 0 });
  const result = await GET(request("Bearer synthetic-cron"));
  expect(result.status).toBe(200);
  expect(await result.json()).toEqual({ checked: 1, released: 1, failures: 0 });
});
