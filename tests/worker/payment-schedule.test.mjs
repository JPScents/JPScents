import { afterEach, expect, it, vi } from "vitest";

const sweep = vi.hoisted(() => vi.fn());
vi.mock("@/features/orders/server", () => ({ sweepDuePayments: sweep }));
vi.mock("../../src/db/prisma", () => ({ withPrismaRequest: (run) => run() }));
vi.mock("vinext/server/fetch-handler", () => ({
  default: { fetch: (request) => GET(request) },
}));

import { GET } from "@/app/api/cron/payments/route";
import worker from "../../worker/index";
import { workerTargets } from "../../worker/targets.mjs";

function settings(environment) {
  const { origin, supabaseProject } = workerTargets[environment];
  return {
    VERCEL_ENV: environment,
    NEXT_PUBLIC_SITE_URL: origin,
    SUPABASE_URL: `https://${supabaseProject}.supabase.co`,
    SUPABASE_PUBLISHABLE_KEY: "synthetic-publishable-key",
    DATABASE_URL: `postgresql://fixture@db.${supabaseProject}.supabase.co/postgres`,
    CRON_SECRET: "synthetic-cron",
  };
}

afterEach(() => {
  sweep.mockReset();
  vi.unstubAllEnvs();
});

it.each(["preview", "production"])(
  "reconciles %s payments while checkout is manual",
  async (env) => {
    vi.stubEnv("JP_CHECKOUT_MODE", "manual");
    vi.stubEnv("CRON_SECRET", "synthetic-cron");
    sweep.mockResolvedValue({ checked: 1, released: 0, failures: 0 });

    await worker.scheduled({}, settings(env), {});

    expect(sweep).toHaveBeenCalledOnce();
  },
);

it("rejects a production sweep configured with the Dev database", async () => {
  vi.stubEnv("CRON_SECRET", "synthetic-cron");
  const production = { ...settings("production"), DATABASE_URL: settings("preview").DATABASE_URL };

  await expect(worker.scheduled({}, production, {})).rejects.toThrow("HTTP 503");
  expect(sweep).not.toHaveBeenCalled();
});
