"use server";

import { revalidatePath } from "next/cache";

import { getCurrentAdmin } from "@/lib/auth/admin";

import {
  cancelRefundedOnlineOrder,
  findOnlineAdminOrder,
  holdOnlineFulfilment,
} from "../repositories/online-order-lifecycle.repository";
import { isOrderReference } from "../parsers/order-submission.parser";
import { recheckPayment } from "../services/online-payment.service";

export async function manageOnlineOrderAdmin(
  reference: unknown,
  operation: unknown,
  stockConfirmed: unknown = false,
) {
  const admin = await getCurrentAdmin();
  if (!admin) {
    return { error: "You are not authorized." };
  }
  if (!isOrderReference(reference)) {
    return { error: "Order not found." };
  }
  if (operation !== "recheck" && operation !== "hold" && operation !== "cancel") {
    return { error: "Choose a valid payment action." };
  }
  const order = await findOnlineAdminOrder(reference);
  if (!order) {
    return { error: "Online order not found." };
  }
  try {
    let result;
    if (operation === "recheck") {
      let checked = false;
      for (const attempt of order.attempts) {
        checked = Boolean(await recheckPayment(attempt.reference, true, true)) || checked;
      }
      result = checked
        ? { ok: true }
        : { error: "Payment is already being checked. Refresh and try again shortly." };
    } else if (operation === "hold") {
      result = await holdOnlineFulfilment(order.orderId, admin.id);
    } else if (stockConfirmed === true) {
      result = await cancelRefundedOnlineOrder(order.orderId, admin.id);
    } else {
      return { error: "Confirm that the items are on hand before cancellation." };
    }
    if ("ok" in result) {
      revalidatePath("/admin");
      revalidatePath("/admin/orders");
      revalidatePath(`/admin/orders/${reference}`);
    }
    return result;
  } catch {
    console.error("[orders] online order update failed");
    return { error: "Could not complete this action. Refresh the order and try again." };
  }
}
