const devProjectRef = "qcknjjxelferskzuwpqv";
const invalidTarget = "Set DIRECT_URL to the JPScents Dev session pooler or direct database URL.";

export function devDatabaseUrl(value: string | undefined) {
  let url: URL;
  try {
    url = new URL(value ?? "");
  } catch {
    throw new Error(invalidTarget);
  }

  const direct = url.hostname === `db.${devProjectRef}.supabase.co` && url.username === "postgres";
  const pooler =
    /^aws-\d+-eu-west-1\.pooler\.supabase\.com$/.test(url.hostname) &&
    url.username === `postgres.${devProjectRef}`;
  if (
    !(direct || pooler) ||
    (url.protocol !== "postgresql:" && url.protocol !== "postgres:") ||
    (url.port !== "" && url.port !== "5432") ||
    url.pathname !== "/postgres" ||
    !url.password
  ) {
    throw new Error(invalidTarget);
  }

  // Keep the validated host and discard query options that could override it.
  url.search = "?sslmode=require";
  url.hash = "";
  return url.href;
}
