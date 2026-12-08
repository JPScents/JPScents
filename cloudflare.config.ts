import { bindings, defineConfig, defineWorker, triggers } from "cf/config";

import { workerTargets } from "./worker/targets.mjs";

export default defineConfig(({ mode }) => {
  if (mode !== "production" && mode !== "development") {
    throw new Error("Use production for JPScents Production or development for JPScents Dev.");
  }

  const environment = mode === "production" ? "production" : "preview";
  const target = workerTargets[environment];

  return {
    worker: defineWorker({
      name: target.name,
      entrypoint: "./worker/index.ts",
      compatibilityDate: "2026-12-06",
      workersDev: environment === "preview",
      previewUrls: environment === "preview",
      triggers: [
        triggers.scheduled({ schedule: "5,20,35,50 * * * *" }),
        ...(environment === "production"
          ? [
              triggers.fetch({ pattern: "jpscents.shop/*", zone: "jpscents.shop" }),
              triggers.fetch({ pattern: "www.jpscents.shop/*", zone: "jpscents.shop" }),
            ]
          : []),
      ],
      assets: {
        htmlHandling: "none",
        notFoundHandling: "none",
        runWorkerFirst: ["/*", "!/_next/static/*", "!/*/_next/static/*"],
      },
      observability: {
        enabled: true,
        redactQueryString: true,
        logs: { enabled: true, headSamplingRate: 0.25, invocationLogs: true, persist: true },
        traces: { enabled: false },
      },
      env: {
        ASSETS: bindings.assets(),
        SUPABASE_URL: bindings.text(`https://${target.supabaseProject}.supabase.co`),
        NEXT_PUBLIC_SITE_URL: bindings.text(target.origin),
        VERCEL_ENV: bindings.text(environment),
        DATABASE_URL: bindings.secret(),
        SUPABASE_PUBLISHABLE_KEY: bindings.secret(),
        CRON_SECRET: bindings.secret(),
        ...(environment === "production" ? { JP_SCENTS_ADMIN_EMAIL: bindings.secret() } : {}),
        JP_SCENTS_SECONDARY_ADMIN_EMAIL: bindings.secret(),
        JP_SCENTS_WHATSAPP_NUMBER: bindings.secret(),
      },
    }),
  };
});
