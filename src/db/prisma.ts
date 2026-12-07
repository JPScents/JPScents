import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/db/generated/client";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };
const prismaRequest = new AsyncLocalStorage<{ client?: PrismaClient }>();

export function withPrismaRequest<T>(run: () => T): T {
  return prismaRequest.run({}, run);
}

function createPrismaClient() {
  const databaseUrl =
    process.env.DATABASE_URL ??
    (process.env.NODE_ENV === "production"
      ? undefined
      : "postgresql://postgres:postgres@127.0.0.1:56322/postgres");
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required for the server database client.");
  }

  return new PrismaClient({
    adapter: new PrismaPg({
      connectionString: databaseUrl,
      // A serverless instance only needs one local connection. Supavisor handles
      // pooling across instances; a larger per-instance pool exhausts the small
      // production database before an order transaction can acquire a connection.
      max: 1,
      connectionTimeoutMillis: 15_000,
      idleTimeoutMillis: 10_000,
    }),
  });
}

function getPrisma() {
  const request = prismaRequest.getStore();
  if (request) {
    // A Worker request owns its PostgreSQL socket, including during rendering.
    return (request.client ??= createPrismaClient());
  }

  return (globalForPrisma.prisma ??= createPrismaClient());
}

// Route configuration is evaluated at build time without runtime secrets. Create the
// client only when a server query actually runs, while keeping existing call sites direct.
export const prisma = new Proxy({} as PrismaClient, {
  get(_target, property) {
    return Reflect.get(getPrisma(), property);
  },
});
