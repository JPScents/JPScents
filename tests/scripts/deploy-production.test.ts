// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { spawn, read, write } = vi.hoisted(() => ({
  spawn: vi.fn(),
  read: vi.fn(),
  write: vi.fn(),
}));

vi.mock("node:child_process", () => ({ spawnSync: spawn }));
vi.mock("node:fs/promises", () => ({ readFile: read, writeFile: write }));
vi.mock("node:timers/promises", () => ({ setTimeout: vi.fn() }));

const testedSha = "1".repeat(40);
const previousSha = "2".repeat(40);
const previousId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const candidateId = "bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb";
const settings = [
  { name: "NEXT_PUBLIC_SITE_URL", type: "plain_text", text: "https://jpscents.shop" },
  { name: "JP_CHECKOUT_MODE", type: "plain_text", text: "live" },
  { name: "DATABASE_URL", type: "secret_text" },
];

function fixture({ latest = testedSha, changedBindings = false, smokeStatus = 200 } = {}) {
  const promotions: string[] = [];
  let active = previousId;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("api.github.com")) {
        return Response.json({ object: { sha: latest } });
      }
      if (url.startsWith("https://jpscents.shop/")) {
        return new Response(null, {
          status: smokeStatus,
          headers: { "X-JPScents-Runtime": "cloudflare" },
        });
      }
      if (url.endsWith("/deployments")) {
        if (init?.method === "POST") {
          const { versions } = JSON.parse(String(init.body));
          active = versions[0].version_id;
          promotions.push(active);
          return Response.json({ success: true, result: { id: active } });
        }
        return Response.json({
          success: true,
          result: { deployments: [{ versions: [{ version_id: active, percentage: 100 }] }] },
        });
      }
      const previous = url.endsWith(previousId);
      const bindings = !previous && changedBindings ? settings.slice(0, 1) : settings;
      return Response.json({
        success: true,
        result: {
          annotations: { "workers/tag": previous ? previousSha : testedSha },
          resources: { bindings },
        },
      });
    }),
  );
  return promotions;
}

async function deploy() {
  const { deployProduction } = await import("../../scripts/deploy-production.mjs");
  await deployProduction();
}

describe("Cloudflare production promotion", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.resetAllMocks();
    vi.stubEnv("GITHUB_EVENT_NAME", "push");
    vi.stubEnv("GITHUB_REF", "refs/heads/main");
    vi.stubEnv("GITHUB_SHA", testedSha);
    vi.stubEnv("GH_TOKEN", "synthetic-fixture");
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "synthetic-account");
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "synthetic-fixture");
    read.mockResolvedValue(
      JSON.stringify({
        name: "jpscents-production",
        env: { NEXT_PUBLIC_SITE_URL: { type: "plain_text", value: "https://jpscents.shop" } },
      }),
    );
    spawn.mockImplementation((command) =>
      command === "git"
        ? { status: 0 }
        : { status: 0, stdout: `Worker Version ID: ${candidateId}`, stderr: "" },
    );
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("promotes the tested revision with the live configuration", async () => {
    const promotions = fixture();
    await deploy();
    expect(promotions).toEqual([candidateId]);
    const [, config] = write.mock.calls[0];
    expect(JSON.parse(config).env.JP_CHECKOUT_MODE.value).toBe("live");
  });

  it("skips a superseded commit before staging anything", async () => {
    const promotions = fixture({ latest: previousSha });
    await deploy();
    expect(promotions).toEqual([]);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("refuses to deploy from a pull request even when credentials are present", async () => {
    vi.stubEnv("GITHUB_EVENT_NAME", "pull_request");
    const promotions = fixture();
    await expect(deploy()).rejects.toThrow(/Expected a main push/);
    expect(promotions).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("leaves schema and Worker configuration changes to a manual release", async () => {
    spawn.mockReturnValueOnce({ status: 1 });
    const promotions = fixture();
    await expect(deploy()).rejects.toThrow(/manual release path/);
    expect(promotions).toEqual([]);
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it("keeps the current version when the staged version lost a binding", async () => {
    const promotions = fixture({ changedBindings: true });
    await expect(deploy()).rejects.toThrow(/production bindings/);
    expect(promotions).toEqual([]);
  });

  it("restores the old version if the live check repeatedly fails", async () => {
    const promotions = fixture({ smokeStatus: 503 });
    await expect(deploy()).rejects.toThrow(/Restored Worker version/);
    expect(promotions).toEqual([candidateId, previousId]);
  });
});
