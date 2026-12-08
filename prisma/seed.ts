import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/db/generated/client";

import { devDatabaseUrl } from "./dev-database";
import { seedDemoCatalogue } from "./repositories/demo-catalogue.repository";
import { seedDevDemoData } from "./repositories/dev-demo.repository";

const dev = process.argv.includes("--dev");
const reset = process.argv.includes("--reset");
if (reset && !dev) {
  throw new Error("Use npm run db:reset:dev to reset JPScents Dev.");
}

const databaseUrl = dev
  ? devDatabaseUrl(process.env.DIRECT_URL)
  : (process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:56322/postgres");

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });

const seed = dev ? seedDevDemoData(prisma, reset) : seedDemoCatalogue(prisma);
seed
  .then(() => {
    if (dev) {
      console.log("JPScents Dev demo data is ready.");
    }
  })
  .catch((error: unknown) => {
    if (!dev) {
      throw error;
    }
    console.error("Could not load Dev demo data. Check the Dev connection and migration status.");
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
