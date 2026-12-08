import handler from "vinext/server/fetch-handler";

import { withPrismaRequest } from "../src/db/prisma";
import { workerTargets } from "./targets.mjs";

function matchTarget(environment: string | undefined) {
  if (environment === "production" || environment === "preview") {
    return workerTargets[environment];
  }
  return null;
}

function isProjectDatabase(connectionString: string | undefined, project: string) {
  if (!connectionString) {
    return false;
  }

  try {
    const url = new URL(connectionString);
    return (
      (url.protocol === "postgresql:" || url.protocol === "postgres:") &&
      (url.hostname === `db.${project}.supabase.co` ||
        (url.hostname.endsWith(".pooler.supabase.com") && url.username.endsWith(`.${project}`)))
    );
  } catch {
    return false;
  }
}

function unavailable() {
  return new Response("The JPScents Worker is not ready to serve traffic.", {
    status: 503,
    headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
  });
}

const worker = {
  fetch(request: Request, env, context) {
    const url = new URL(request.url);
    const target = matchTarget(env.VERCEL_ENV);
    if (!target) {
      return unavailable();
    }
    if (target === workerTargets.production && url.hostname === "www.jpscents.shop") {
      return new Response(null, {
        status: 308,
        headers: {
          Location: `${target.origin}${url.pathname}${url.search}`,
          "X-JPScents-Runtime": "cloudflare",
        },
      });
    }
    if (url.origin !== target.origin) {
      return new Response(null, { status: 404 });
    }
    if (
      env.NEXT_PUBLIC_SITE_URL !== target.origin ||
      env.SUPABASE_URL !== `https://${target.supabaseProject}.supabase.co` ||
      !env.SUPABASE_PUBLISHABLE_KEY ||
      !isProjectDatabase(env.DATABASE_URL, target.supabaseProject)
    ) {
      return unavailable();
    }

    return withPrismaRequest(async () => {
      const response = await handler.fetch(request, env, context);
      const result = new Response(response.body, response);
      result.headers.set("X-JPScents-Runtime", "cloudflare");
      return result;
    });
  },

  async scheduled(_controller, env, context) {
    const target = matchTarget(env.VERCEL_ENV);
    if (!target || !env.CRON_SECRET) {
      throw new Error("Payment reconciliation is unavailable for this Worker.");
    }

    const request = new Request(new URL("/api/cron/payments", target.origin), {
      headers: { Authorization: `Bearer ${env.CRON_SECRET}` },
    });
    const response = await worker.fetch(request, env, context);
    if (!response.ok) {
      throw new Error(`Payment reconciliation failed with HTTP ${response.status}.`);
    }
  },
} satisfies ExportedHandler<Cloudflare.Env>;

export default worker;
