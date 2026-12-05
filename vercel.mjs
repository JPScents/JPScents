const devPreview =
  process.env.VERCEL_ENV === "preview" &&
  process.env.VERCEL_GIT_COMMIT_REF === "codex/guest-payments" &&
  process.env.NEXT_PUBLIC_SUPABASE_URL === "https://qcknjjxelferskzuwpqv.supabase.co";

export const config = devPreview
  ? {
      schedules: {
        "reconcile-payments": {
          schedule: "*/15 * * * *",
          path: "/api/cron/payments",
          requestMethod: "GET",
        },
      },
    }
  : {};
