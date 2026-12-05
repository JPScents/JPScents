import { describe, expect, it } from "vitest";

import { devDatabaseUrl } from "../../prisma/dev-database";

const pooler = "aws-0-eu-west-1.pooler.supabase.com";
const devRole = "postgres.qcknjjxelferskzuwpqv";

describe("Dev database connection", () => {
  it("accepts the Dev session and direct connections without alternate host options", () => {
    const session = `postgresql://${devRole}:fixture@${pooler}:5432/postgres`;
    const direct =
      "postgresql://postgres:fixture@db.qcknjjxelferskzuwpqv.supabase.co:5432/postgres";
    expect(devDatabaseUrl(`${session}?host=localhost&sslmode=disable`)).toBe(
      `${session}?sslmode=require`,
    );
    expect(devDatabaseUrl(direct)).toBe(`${direct}?sslmode=require`);
  });

  it.each([
    undefined,
    `postgresql://postgres.production:fixture@${pooler}:5432/postgres`,
    `postgresql://${devRole}:fixture@${pooler}:6543/postgres`,
    `postgresql://${devRole}:fixture@${pooler}.example:5432/postgres`,
    "postgresql://postgres:fixture@localhost:5432/postgres",
  ])("rejects a connection without the Dev session target", (url) => {
    expect(() => devDatabaseUrl(url)).toThrow("JPScents Dev");
  });
});
