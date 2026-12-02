import { timingSafeEqual } from "node:crypto";

import { sweepDuePayments } from "@/features/orders/server";

function authorized(value: string | null) {
  const secret = process.env.CRON_SECRET;
  if (!secret || !value) {
    return false;
  }
  const provided = Buffer.from(value);
  const expected = Buffer.from(`Bearer ${secret}`);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

export async function GET(request: Request) {
  if (!authorized(request.headers.get("authorization"))) {
    return new Response(null, { status: 401, headers: { "Cache-Control": "no-store" } });
  }
  try {
    const result = await sweepDuePayments();
    if (result.completedAt) {
      const revision = process.env.VERCEL_GIT_COMMIT_SHA;
      console.info("[orders] payment sweep completed", {
        ...result,
        revision: revision && /^[0-9a-f]{40}$/i.test(revision) ? revision : undefined,
      });
    }
    return Response.json(result, {
      status: result.failures ? 503 : 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    console.error("[orders] payment sweep failed");
    return new Response(null, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
