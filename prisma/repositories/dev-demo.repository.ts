import type { PrismaClient } from "../../src/db/generated/client";

import { seedDemoCatalogue } from "./demo-catalogue.repository";

export async function seedDevDemoData(prisma: PrismaClient, reset: boolean) {
  await prisma.$transaction(
    async (tx) => {
      // Serialize delivery-rate changes with the normal checkout and Admin paths.
      await tx.$queryRaw`SELECT "id" FROM "DeliveryRatePolicy" WHERE "id" = 1 FOR UPDATE`;
      if (reset) {
        await tx.$executeRaw`TRUNCATE TABLE
          public."PaymentChargeSignal", public."PaymentCapture", public."PaymentAttempt",
          public."OnlineCheckout", public."PaymentSweep", public."OrderItem", public."OrderStatusEvent",
          public."Order", public."Customer", public."PerfumeImage", public."PerfumeVariant",
          public."Perfume", public."DeliveryStateRate", public."DeliveryRateGroup"`;
      }

      await seedDemoCatalogue(tx);
      const { count } = await tx.deliveryStateRate.createMany({
        data: [{ state: "Lagos", overrideMinor: 100_000 }],
        skipDuplicates: true,
      });
      if (count) {
        await tx.deliveryRatePolicy.update({
          where: { id: 1 },
          data: { version: { increment: 1 } },
        });
      }
    },
    { timeout: 30_000 },
  );
}
