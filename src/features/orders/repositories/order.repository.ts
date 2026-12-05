import "server-only";

import { randomBytes } from "node:crypto";

import { commerceConfig } from "@/config/commerce";
import type { PaymentTerms } from "@/config/payments";
import { Prisma, type OrderStatus } from "@/db/generated/client";
import { prisma } from "@/db/prisma";
import { deductStockForOrder, restoreStockForOrder } from "@/features/catalogue/server";
import { CustomerIdentityConflict, resolveCustomerForOrder } from "@/features/customers/server";

import type { CheckoutInput, OrderCartLine, OrderFilters } from "../types";
import type { CheckoutQuote } from "../types/checkout.types";
import { buildCheckoutQuote, fitsPaymentRange } from "../utils/checkout-quote";
import { canDispatchOnlineOrder, canRestartOnlineOrder } from "../utils/payment-policy";
import { findEffectiveDeliveryFee, lockDeliveryRates } from "./delivery-rate.repository";
import {
  checkoutPurchaseKey,
  findPrivateCheckout,
  findPurchaseCheckout,
  lockCheckoutBrowser,
  lockOnlineOrder,
  newOnlineCheckout,
  onlineOrderFacts,
  unverifiedChargeSignals,
} from "./online-checkout.repository";

const orderItems = {
  include: {
    perfumeVariant: {
      include: { perfume: { include: { images: { orderBy: { position: "asc" }, take: 1 } } } },
    },
  },
} satisfies Prisma.Order$itemsArgs;

const publicOrderSelect = {
  reference: true,
  subtotalMinor: true,
  status: true,
  createdAt: true,
  items: orderItems,
  stockRestoredAt: true,
  onlineCheckout: { select: onlineOrderFacts },
} satisfies Prisma.OrderSelect;

const checkoutOrderSelect = {
  ...publicOrderSelect,
  id: true,
  confirmationToken: true,
} satisfies Prisma.OrderSelect;

const adminOrderInclude = {
  items: orderItems,
  customer: true,
  statusEvents: { orderBy: { createdAt: "asc" } },
  onlineCheckout: {
    include: {
      attempts: {
        include: { captures: true, chargeSignals: unverifiedChargeSignals },
        orderBy: { createdAt: "asc" },
      },
    },
  },
} satisfies Prisma.OrderInclude;

export type PublicOrderRecord = Prisma.OrderGetPayload<{ select: typeof publicOrderSelect }>;
export type AdminOrderRecord = Prisma.OrderGetPayload<{ include: typeof adminOrderInclude }>;

export async function findOrderConfirmation(confirmationToken: string) {
  return await prisma.order.findUnique({
    where: { confirmationToken },
    select: publicOrderSelect,
  });
}

export async function findAdminOrder(reference: string) {
  return await prisma.order.findUnique({ where: { reference }, include: adminOrderInclude });
}

export async function listOrderRecords(filters: OrderFilters = {}, take?: number) {
  const query = filters.query;
  return await prisma.order.findMany({
    where: {
      ...(filters.status ? { status: filters.status } : {}),
      ...(query
        ? {
            OR: [
              { reference: { contains: query, mode: "insensitive" } },
              { customerNameSnapshot: { contains: query, mode: "insensitive" } },
              { whatsappNumberSnapshot: { contains: query } },
              {
                customerNameSnapshot: null,
                customer: {
                  OR: [
                    { name: { contains: query, mode: "insensitive" } },
                    { whatsappNumber: { contains: query } },
                  ],
                },
              },
            ],
          }
        : {}),
    },
    select: {
      reference: true,
      subtotalMinor: true,
      onlineCheckout: { select: onlineOrderFacts },
      status: true,
      createdAt: true,
      customerNameSnapshot: true,
      whatsappNumberSnapshot: true,
      customer: { select: { name: true, whatsappNumber: true } },
      _count: { select: { items: true } },
    },
    orderBy: { createdAt: "desc" },
    take,
  });
}

export type OrderRowRecord = Awaited<ReturnType<typeof listOrderRecords>>[number];

export async function countOrdersAwaitingPayment() {
  return await prisma.order.count({ where: { status: "AWAITING_PAYMENT" } });
}

export async function countOrdersSince(start: Date) {
  return await prisma.order.count({ where: { createdAt: { gte: start } } });
}

class OrderConflict extends Error {}
class CheckoutQuoteChanged extends Error {
  constructor(readonly quote: CheckoutQuote) {
    super("Checkout quote changed");
  }
}

export type OnlineConsent = {
  browserHash: string;
  fingerprint: string;
  terms: PaymentTerms;
  purchaseId?: string;
  after?: string;
};

async function checkCheckoutAdmission(
  tx: Prisma.TransactionClient,
  lines: OrderCartLine[],
  online: OnlineConsent,
) {
  await lockCheckoutBrowser(tx, online.browserHash);
  const latest = await findPurchaseCheckout(
    online.browserHash,
    lines,
    online.purchaseId,
    tx,
    online.terms.mode,
  );
  if (!latest) {
    if (online.after) {
      throw new OrderConflict("Open your order status to start a new checkout.");
    }
    return null;
  }
  if (latest.reference !== online.after) {
    return latest;
  }
  await lockOnlineOrder(tx, latest.id);
  const previous = await findPrivateCheckout(online.browserHash, latest.reference, tx);
  if (!previous || !canRestartOnlineOrder(previous)) {
    throw new OrderConflict("This order is still being resolved. Open your order status.");
  }
  return null;
}
const REFERENCE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

function createReference() {
  const code = [...randomBytes(7)].map((value) => REFERENCE_ALPHABET[value & 31]).join("");
  return `${commerceConfig.orderReference.prefix}${code}`;
}

export async function createOrderWithStockDeduction(
  lines: OrderCartLine[],
  input: CheckoutInput,
  submission: string | OnlineConsent,
) {
  const online = typeof submission === "string" ? undefined : submission;
  const submissionKey =
    typeof submission === "string"
      ? submission
      : `${checkoutPurchaseKey(submission.browserHash, lines, submission.purchaseId)}${submission.terms.mode}:${submission.after ?? "first"}`;
  try {
    return await prisma.$transaction(
      async (tx) => {
        const previous = online && (await checkCheckoutAdmission(tx, lines, online));
        if (previous || !online) {
          const duplicate = await tx.order.findUnique({
            where: previous ? { id: previous.id } : { submissionKey },
            select: checkoutOrderSelect,
          });
          if (duplicate) {
            return { order: duplicate, duplicate: true };
          }
        }

        if (online) {
          await lockDeliveryRates(tx);
        }
        const feeMinor = online ? await findEffectiveDeliveryFee(input.deliveryState, tx) : null;
        if (online && feeMinor === null) {
          throw new OrderConflict("Online delivery is unavailable for this destination.");
        }

        const stock = await deductStockForOrder(tx, lines);
        if ("error" in stock) {
          throw new OrderConflict(stock.error);
        }
        const byId = stock.variants;
        const subtotalMinor = lines.reduce(
          (total, line) => total + byId.get(line.perfumeVariantId)!.priceMinor * line.quantity,
          0,
        );
        const quote =
          online && feeMinor !== null
            ? buildCheckoutQuote(
                input.deliveryState,
                feeMinor,
                lines.map((line) => {
                  const variant = byId.get(line.perfumeVariantId)!;
                  return {
                    ...line,
                    name: variant.perfume.name,
                    sizeLabel: `${variant.sizeValue.toString()} ${variant.sizeUnit}`,
                    unitPriceMinor: variant.priceMinor,
                  };
                }),
                online.browserHash,
                online.purchaseId,
              )
            : null;
        if (online && quote) {
          if (!fitsPaymentRange(quote.totalMinor, online.terms)) {
            throw new OrderConflict("This total is outside the range for online payment.");
          }
          if (quote.fingerprint !== online.fingerprint) {
            throw new CheckoutQuoteChanged(quote);
          }
        }
        const customer = await resolveCustomerForOrder(tx, {
          name: input.customerName,
          whatsappNumber: input.whatsappNumber,
          email: input.email,
          deliveryState: input.deliveryState,
          deliveryCity: input.deliveryCity,
          deliveryAddress: input.deliveryAddress,
        });
        const complete = await tx.order.create({
          select: checkoutOrderSelect,
          data: {
            customerId: customer.id,
            customerNameSnapshot: input.customerName,
            whatsappNumberSnapshot: input.whatsappNumber,
            emailSnapshot: input.email ?? null,
            deliveryStateSnapshot: input.deliveryState,
            deliveryCitySnapshot: input.deliveryCity,
            deliveryAddressSnapshot: input.deliveryAddress,
            reference: createReference(),
            confirmationToken: randomBytes(32).toString("base64url"),
            submissionKey,
            orderNote: input.orderNote,
            subtotalMinor,
            status: "AWAITING_PAYMENT",
            items: {
              create: lines.map(({ perfumeVariantId, quantity }) => {
                const variant = byId.get(perfumeVariantId)!;
                return {
                  perfumeVariantId,
                  quantity,
                  unitPriceMinor: variant.priceMinor,
                  perfumeNameSnapshot: variant.perfume.name,
                  sizeValueSnapshot: variant.sizeValue,
                  sizeUnitSnapshot: variant.sizeUnit,
                };
              }),
            },
            statusEvents: { create: { toStatus: "AWAITING_PAYMENT" } },
            ...(online && quote
              ? {
                  onlineCheckout: {
                    create: newOnlineCheckout(
                      online.browserHash,
                      quote.deliveryFeeMinor,
                      quote.totalMinor,
                      online.terms,
                    ),
                  },
                }
              : {}),
          },
        });
        return { order: complete, duplicate: false };
      },
      { maxWait: 10_000, timeout: 15_000 },
    );
  } catch (error) {
    if (error instanceof CheckoutQuoteChanged) {
      return { quoteChanged: error.quote } as const;
    }
    // A duplicate can lose a stock race before reaching the submission-key constraint.
    // Resolve it after rollback, when the winning transaction's order is visible.
    if (
      !online &&
      (error instanceof OrderConflict ||
        (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002"))
    ) {
      const duplicate = await prisma.order.findUnique({
        where: { submissionKey },
        select: checkoutOrderSelect,
      });
      if (duplicate) {
        return { order: duplicate, duplicate: true };
      }
    }
    if (error instanceof OrderConflict || error instanceof CustomerIdentityConflict) {
      return { error: error.message } as const;
    }
    throw error;
  }
}

export async function updateOrderStatus(
  reference: string,
  nextStatus: Exclude<OrderStatus, "CANCELLED">,
) {
  return await prisma.$transaction(async (tx) => {
    const initial = await tx.order.findUnique({
      where: { reference },
      include: { onlineCheckout: { select: onlineOrderFacts } },
    });
    if (!initial) {
      return { error: "Order not found." } as const;
    }
    let order = initial;
    if (initial.onlineCheckout) {
      await lockOnlineOrder(tx, initial.id);
      order = await tx.order.findUniqueOrThrow({
        where: { id: initial.id },
        include: { onlineCheckout: { select: onlineOrderFacts } },
      });
      if (nextStatus !== "DELIVERED" || !canDispatchOnlineOrder(order)) {
        return {
          error:
            "Delivery requires verified payment and an order without a fulfilment hold or payment issue.",
        } as const;
      }
    }
    if (order.status === "CANCELLED") {
      return { error: "Cancelled orders cannot be reopened." } as const;
    }
    if (order.status === nextStatus) {
      return { unchanged: true } as const;
    }
    const changed = await tx.order.updateMany({
      where: { id: order.id, status: order.status, stockRestoredAt: null },
      data: { status: nextStatus },
    });
    if (changed.count !== 1) {
      return { error: "This order was updated elsewhere. Refresh and try again." } as const;
    }
    await tx.orderStatusEvent.create({
      data: { orderId: order.id, fromStatus: order.status, toStatus: nextStatus },
    });
    return { ok: true } as const;
  });
}

export async function cancelOrderAndRestoreStock(reference: string) {
  return await prisma.$transaction(
    async (tx) => {
      const order = await tx.order.findUnique({
        where: { reference },
        include: { items: true, onlineCheckout: { select: { orderId: true } } },
      });
      if (!order) {
        return { error: "Order not found." } as const;
      }
      if (order.onlineCheckout) {
        return { error: "Use the verified online refund and cancellation controls." } as const;
      }
      if (order.status === "CANCELLED" && order.stockRestoredAt) {
        return { unchanged: true } as const;
      }
      if (order.status === "CANCELLED") {
        return { error: "This cancelled order cannot be safely restored automatically." } as const;
      }
      const claimed = await tx.order.updateMany({
        where: { id: order.id, status: order.status, stockRestoredAt: null },
        data: { status: "CANCELLED", stockRestoredAt: new Date() },
      });
      if (claimed.count !== 1) {
        return { error: "This order was updated elsewhere. Refresh and try again." } as const;
      }
      await restorePlacedOrderStock(tx, order.items);
      await tx.orderStatusEvent.create({
        data: { orderId: order.id, fromStatus: order.status, toStatus: "CANCELLED" },
      });
      return { ok: true } as const;
    },
    { maxWait: 10_000, timeout: 15_000 },
  );
}

export async function restorePlacedOrderStock(
  tx: Prisma.TransactionClient,
  items: OrderCartLine[],
) {
  const quantities = new Map<string, number>();
  for (const item of items) {
    quantities.set(
      item.perfumeVariantId,
      (quantities.get(item.perfumeVariantId) ?? 0) + item.quantity,
    );
  }
  const restored = await restoreStockForOrder(
    tx,
    [...quantities].map(([perfumeVariantId, quantity]) => ({ perfumeVariantId, quantity })),
  );
  if (!restored) {
    throw new OrderConflict("Unable to restore order stock.");
  }
}
