import "server-only";

import { Prisma } from "@/db/generated/client";
import { prisma } from "@/db/prisma";

import type { DeliveryRateChange, DeliveryRates } from "../types/delivery-rate.types";
import { effectiveDeliveryFee } from "../utils/delivery-fee";

const policyId = 1;
class RateConflict extends Error {}

export async function lockDeliveryRates(tx: Prisma.TransactionClient) {
  await tx.$queryRaw`SELECT "id" FROM "DeliveryRatePolicy" WHERE "id" = ${policyId} FOR SHARE`;
}

export async function findEffectiveDeliveryFee(
  state: string,
  db: Pick<Prisma.TransactionClient, "deliveryStateRate"> = prisma,
) {
  const rate = await db.deliveryStateRate.findUnique({
    where: { state },
    select: { overrideMinor: true, group: { select: { feeMinor: true } } },
  });
  return effectiveDeliveryFee(rate?.overrideMinor, rate?.group?.feeMinor);
}

async function readDeliveryRates(tx: Prisma.TransactionClient): Promise<DeliveryRates> {
  const { version } = await tx.deliveryRatePolicy.findUniqueOrThrow({ where: { id: policyId } });
  const groups = await tx.deliveryRateGroup.findMany({ orderBy: { name: "asc" } });
  const states = await tx.deliveryStateRate.findMany({ orderBy: { state: "asc" } });
  return { version, groups, states };
}

export async function listDeliveryRates() {
  return await prisma.$transaction(async (tx) => {
    await lockDeliveryRates(tx);
    return await readDeliveryRates(tx);
  });
}

async function applyDeliveryRateChange(tx: Prisma.TransactionClient, change: DeliveryRateChange) {
  if (change.kind === "delete") {
    const deleted = await tx.deliveryRateGroup.deleteMany({
      where: { id: change.id, states: { none: {} } },
    });
    if (!deleted.count) {
      throw new RateConflict("Move all assigned destinations before deleting this group.");
    }
    return;
  }
  if (change.kind === "group") {
    const { id, name, feeMinor } = change;
    if (id) {
      await tx.deliveryRateGroup.update({ where: { id }, data: { name, feeMinor } });
    } else {
      await tx.deliveryRateGroup.create({ data: { name, feeMinor } });
    }
    return;
  }
  const { state, groupId, overrideMinor } = change;
  if (groupId === null && overrideMinor === null) {
    await tx.deliveryStateRate.deleteMany({ where: { state } });
    return;
  }
  await tx.deliveryStateRate.upsert({
    where: { state },
    create: { state, groupId, overrideMinor },
    update: { groupId, overrideMinor },
  });
}

export async function saveDeliveryRate(change: DeliveryRateChange, version: number) {
  try {
    return await prisma.$transaction(async (tx) => {
      const claimed = await tx.deliveryRatePolicy.updateMany({
        where: { id: policyId, version },
        data: { version: { increment: 1 } },
      });
      if (!claimed.count) {
        return { error: "Delivery rates changed elsewhere. Reload them before saving." } as const;
      }
      await applyDeliveryRateChange(tx, change);
      return { rates: await readDeliveryRates(tx) };
    });
  } catch (error) {
    if (error instanceof RateConflict) {
      return { error: error.message };
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === "P2002") {
        return { error: "A group with that name already exists." };
      }
      if (error.code === "P2003" || error.code === "P2025") {
        return { error: "That group no longer exists. Reload delivery rates and try again." };
      }
    }
    throw error;
  }
}
