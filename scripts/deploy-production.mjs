import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";

const workerName = "jpscents-production";
const origin = "https://jpscents.shop";
const configFile = ".cloudflare/output/v1/workers/default/worker.config.json";
const { CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN, GH_TOKEN, GITHUB_SHA } = process.env;
const workerApi = `https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/workers/scripts/${workerName}`;
const sha = /^[0-9a-f]{40}$/;

async function cloudflare(path, body) {
  const response = await fetch(workerApi + path, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: `Bearer ${CLOUDFLARE_API_TOKEN}`,
      "Content-Type": "application/json",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(`Cloudflare ${path} returned HTTP ${response.status}.`);
  }
  const { success, result } = await response.json();
  if (!success || !result) {
    throw new Error(`Cloudflare did not confirm ${path}.`);
  }
  return result;
}

async function isLatestMain() {
  const response = await fetch(
    "https://api.github.com/repos/JPScents/JPScents/git/ref/heads/main",
    {
      headers: { Authorization: `Bearer ${GH_TOKEN}`, Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!response.ok) {
    throw new Error(`GitHub main lookup returned HTTP ${response.status}.`);
  }
  const { object } = await response.json();
  return object?.sha === GITHUB_SHA;
}

async function activeVersion() {
  const { deployments } = await cloudflare("/deployments");
  const active = deployments?.[0]?.versions;
  if (active?.length !== 1 || active[0].percentage !== 100) {
    throw new Error("Expected a single active production version at 100%.");
  }
  return active[0].version_id;
}

function requiresManualRelease(previousSha) {
  const diff = spawnSync("git", [
    "diff",
    "--quiet",
    previousSha,
    GITHUB_SHA,
    "--",
    "prisma/migrations",
    "prisma/schema.prisma",
    "cloudflare.config.ts",
    "worker/targets.mjs",
  ]);
  if (diff.status !== 0 && diff.status !== 1) {
    throw new Error("Could not compare the active revision with the tested commit.");
  }
  return diff.status === 1;
}

async function stageVersion(previous) {
  const config = JSON.parse(await readFile(configFile, "utf8"));
  if (config.name !== workerName) {
    throw new Error("Production build output targets an unexpected Worker.");
  }
  // The Cloudflare CLI inherits Worker secrets but omits plain dashboard settings.
  for (const { name, type, text } of previous.resources.bindings) {
    if (type === "plain_text" && !Object.hasOwn(config.env, name)) {
      config.env[name] = { type: config.env.NEXT_PUBLIC_SITE_URL.type, value: text };
    }
  }
  await writeFile(configFile, JSON.stringify(config), { mode: 0o600 });

  const upload = spawnSync(
    "./node_modules/.bin/cf",
    [
      "workers",
      "versions",
      "create",
      "--prebuilt",
      "--mode",
      "production",
      "--tag",
      GITHUB_SHA,
      "--message",
      `GitHub Actions run ${process.env.GITHUB_RUN_ID}`,
    ],
    {
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        CI: "1",
        CLOUDFLARE_ACCOUNT_ID,
        CLOUDFLARE_API_TOKEN,
      },
      encoding: "utf8",
      timeout: 180_000,
    },
  );
  // The CLI prints some binding values. Report only the version ID.
  const uploaded = `${upload.stdout}\n${upload.stderr}`.match(
    /Worker Version ID:\s+([\da-f-]{36})/i,
  )?.[1];
  if (upload.status !== 0 || !uploaded) {
    throw new Error("Cloudflare did not report a successful production upload.");
  }
  const candidate = await cloudflare(`/versions/${uploaded}`);
  const bindings = (version) =>
    version.resources.bindings
      .map(({ name, type, text }) => [name, type, type === "plain_text" ? text : null])
      .sort((a, b) => a[0].localeCompare(b[0]));
  if (
    candidate.annotations?.["workers/tag"] !== GITHUB_SHA ||
    JSON.stringify(bindings(candidate)) !== JSON.stringify(bindings(previous))
  ) {
    throw new Error(
      `Staged version ${uploaded} differs from the tested SHA or production bindings.`,
    );
  }
  return uploaded;
}

function promote(version) {
  return cloudflare("/deployments", {
    strategy: "percentage",
    versions: [{ version_id: version, percentage: 100 }],
  });
}

async function checkLiveSite() {
  const routes = ["/", "/perfumes", "/checkout", "/admin/login"];
  await Promise.all(
    routes.map(async (path) => {
      const response = await fetch(origin + path, {
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      });
      await response.body?.cancel();
      if (!response.ok || response.headers.get("X-JPScents-Runtime") !== "cloudflare") {
        throw new Error(`${path} did not return a healthy Cloudflare response.`);
      }
    }),
  );
}

export async function deployProduction() {
  if (
    process.env.GITHUB_EVENT_NAME !== "push" ||
    process.env.GITHUB_REF !== "refs/heads/main" ||
    !sha.test(GITHUB_SHA ?? "") ||
    !CLOUDFLARE_ACCOUNT_ID ||
    !CLOUDFLARE_API_TOKEN ||
    !GH_TOKEN
  ) {
    throw new Error("Expected a main push and the configured production deployment credentials.");
  }
  if (!(await isLatestMain())) {
    console.log("A newer commit is on main. Skipping this deployment.");
    return;
  }

  const previousId = await activeVersion();
  const previous = await cloudflare(`/versions/${previousId}`);
  const previousSha = previous.annotations?.["workers/tag"];
  if (!sha.test(previousSha ?? "")) {
    throw new Error("The active Worker version has no source commit tag. Run a manual release.");
  }
  if (previousSha === GITHUB_SHA) {
    await checkLiveSite();
    console.log(`${GITHUB_SHA} is already active as Worker version ${previousId}.`);
    return;
  }
  if (requiresManualRelease(previousSha)) {
    throw new Error("Database or Worker configuration changes require the manual release path.");
  }

  const candidate = await stageVersion(previous);
  if (!(await isLatestMain())) {
    console.log(`Staged ${candidate}. A newer commit is on main. Skipping promotion.`);
    return;
  }
  if ((await activeVersion()) !== previousId) {
    throw new Error("Production changed while staging. Review the staged version before retrying.");
  }
  await promote(candidate);
  console.log(`Promoted ${GITHUB_SHA} as ${candidate}. Rollback version is ${previousId}.`);
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      if ((await activeVersion()) !== candidate) {
        throw new Error("The new Worker version is not active yet.");
      }
      await checkLiveSite();
      console.log("Storefront, catalogue, checkout, and Admin sign-in passed.");
      return;
    } catch {
      if (attempt < 3) {
        await setTimeout(5_000);
      }
    }
  }
  if ((await activeVersion()) === candidate) {
    await promote(previousId);
    throw new Error(`The live check failed. Restored Worker version ${previousId}.`);
  }
  throw new Error("The live check failed after production changed. Check the active deployment.");
}

if (import.meta.main) {
  try {
    await deployProduction();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
