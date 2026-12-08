"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { ModalShell } from "@/components/shared/ModalShell";
import { siteConfig } from "@/config/site";
import type { OrderStatus } from "@/db/generated/client";
import { formatEnumLabel } from "@/shared/utils/format-enum-label";

import { changeOrderStatus } from "../actions/change-order-status.admin.action";
import { cancelOrderAdmin } from "../actions/cancel-order.admin.action";
import { orderStatuses } from "../constants/order-statuses";
import type { AdminOrder, PublicOrder } from "../types";
import { AdminOnlinePayment } from "./AdminOnlinePayment";
import { OrderSummary } from "./OrderSummary";

function whatsappUrl(
  number: string | undefined,
  customerName: string | undefined,
  reference: string,
  items: PublicOrder["items"],
) {
  if (!number || !/^\d{7,15}$/.test(number)) {
    return undefined;
  }
  const context = items
    .map((item) => `${item.name} ${item.sizeLabel} ×${item.quantity}`)
    .join(", ");
  return `https://wa.me/${number}?text=${encodeURIComponent(`Hello ${customerName || "there"}, this is JPScents following up on your order ${reference} (${context}). How can we help?`)}`;
}

export function AdminOrderDetail({ order }: { order: AdminOrder | null }) {
  const router = useRouter();
  const [message, setMessage] = useState("");
  const [cancellationMessage, setCancellationMessage] = useState("");
  const [cancellationDialogOpen, setCancellationDialogOpen] = useState(false);
  const [pending, start] = useTransition();
  const [status, setStatus] = useState<OrderStatus>(order?.status ?? "AWAITING_PAYMENT");
  if (!order) {
    return (
      <section>
        <h1 className="font-display text-5xl">Order not found</h1>
        <p className="mt-4 text-jp-text-secondary">
          This order does not exist or is no longer available.
        </p>
        <Link
          href={siteConfig.routes.adminOrders}
          className="mt-6 inline-block border px-4 py-3 text-sm"
        >
          Back to Orders
        </Link>
      </section>
    );
  }
  const url = whatsappUrl(order.whatsappNumber, order.customerName, order.reference, order.items);
  return (
    <section>
      <Link href={siteConfig.routes.adminOrders} className="text-sm">
        ← Orders
      </Link>
      <div className="mt-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[.14em] text-jp-olive">Order</p>
          <h1 className="mt-2 font-display text-5xl">{order.reference}</h1>
        </div>
        <span className="border px-3 py-2 text-sm">{formatEnumLabel(order.status)}</span>
      </div>
      <div className="mt-8 grid gap-7 lg:grid-cols-[1fr_22rem]">
        <div className="space-y-7">
          <OrderSummary order={order} />
          <section className="border bg-jp-admin-surface p-6">
            <h2 className="font-display text-3xl">Activity</h2>
            <ol className="mt-5 space-y-4">
              {order.events.map((event) => (
                <li key={event.id} className="border-l pl-4 text-sm">
                  <strong>{formatEnumLabel(event.toStatus)}</strong>
                  <p className="mt-1 text-jp-text-secondary">
                    {new Intl.DateTimeFormat("en-NG", {
                      dateStyle: "medium",
                      timeStyle: "short",
                    }).format(event.createdAt)}
                    {event.fromStatus
                      ? ` · changed from ${formatEnumLabel(event.fromStatus)}`
                      : " · order placed"}
                  </p>
                </li>
              ))}
            </ol>
          </section>
        </div>
        <aside className="space-y-6">
          <section className="border bg-jp-admin-surface p-5">
            <h2 className="font-display text-3xl">Customer</h2>
            {order.legacy ? (
              <p className="mt-2 text-sm text-jp-text-secondary">
                This legacy order shows current customer and catalogue details where the original
                details are unavailable.
              </p>
            ) : null}
            <dl className="mt-4 space-y-3 text-sm">
              <div>
                <dt className="text-jp-text-secondary">Name</dt>
                <dd>{order.customerName}</dd>
              </div>
              <div>
                <dt className="text-jp-text-secondary">WhatsApp</dt>
                <dd>{order.whatsappNumber}</dd>
              </div>
              {order.email ? (
                <div>
                  <dt className="text-jp-text-secondary">Email</dt>
                  <dd>{order.email}</dd>
                </div>
              ) : null}
            </dl>
            {url ? (
              <a
                href={url}
                target="_blank"
                rel="noreferrer"
                className="mt-5 inline-block border px-4 py-3 text-sm font-semibold"
              >
                Message customer on WhatsApp
              </a>
            ) : null}
          </section>
          <section className="border bg-jp-admin-surface p-5">
            <h2 className="font-display text-3xl">Delivery</h2>
            <p className="mt-4 text-sm">
              <strong>
                {order.deliveryCity}, {order.deliveryState}
              </strong>
              <br />
              {order.deliveryAddress}
            </p>
            {order.orderNote ? (
              <p className="mt-4 text-sm text-jp-text-secondary">{order.orderNote}</p>
            ) : null}
          </section>
          {order.payment ? (
            <AdminOnlinePayment order={order} payment={order.payment} />
          ) : (
            <>
              <section className="border bg-jp-admin-surface p-5">
                <h2 className="font-display text-3xl">Update status</h2>
                <select
                  value={status}
                  onChange={(event) => setStatus(event.target.value as OrderStatus)}
                  disabled={pending || order.status === "CANCELLED"}
                  className="mt-4 h-11 w-full border bg-white px-3 text-sm"
                >
                  {orderStatuses.map((value) => (
                    <option
                      key={value}
                      value={value}
                      disabled={value === "CANCELLED" && order.status !== "CANCELLED"}
                    >
                      {formatEnumLabel(value)}
                    </option>
                  ))}
                </select>
                <button
                  disabled={pending || status === order.status}
                  onClick={() =>
                    start(async () => {
                      const result = await changeOrderStatus(order.reference, status);
                      setMessage(
                        "error" in result
                          ? (result.error ?? "Unable to update this order.")
                          : "unchanged" in result
                            ? "Status is already current."
                            : "Status updated.",
                      );
                    })
                  }
                  className="mt-3 w-full bg-jp-admin-action py-3 text-sm font-semibold text-white disabled:opacity-45"
                >
                  Save status
                </button>
                {message ? (
                  <p className="mt-3 text-sm" role="status">
                    {message}
                  </p>
                ) : null}
              </section>
              <section className="border border-destructive bg-jp-admin-surface p-5">
                <h2 className="font-display text-3xl">Cancel order</h2>
                <p className="mt-3 text-sm text-jp-text-secondary">
                  Cancellation keeps the order history and restores its item quantities to stock.
                </p>
                <button
                  className="mt-4 w-full bg-destructive py-3 text-sm font-semibold text-white disabled:opacity-45"
                  disabled={pending || order.status === "CANCELLED"}
                  type="button"
                  onClick={() => {
                    setCancellationMessage("");
                    setCancellationDialogOpen(true);
                  }}
                >
                  {order.status === "CANCELLED" ? "Order cancelled" : "Cancel order"}
                </button>
              </section>
            </>
          )}
        </aside>
      </div>
      <ModalShell
        open={cancellationDialogOpen}
        onOpenChange={(nextOpen) => {
          if (!pending) {
            setCancellationDialogOpen(nextOpen);
          }
        }}
        title="Cancel this order?"
        description={`This keeps ${order.reference} in the order history and restores its item quantities to stock. This cannot be undone.`}
      >
        <div className="flex flex-wrap justify-end gap-3">
          <button
            className="h-10 border border-jp-admin-border px-4 text-sm font-semibold"
            disabled={pending}
            type="button"
            onClick={() => setCancellationDialogOpen(false)}
          >
            Cancel
          </button>
          <button
            className="h-10 bg-destructive px-4 text-sm font-semibold text-white disabled:opacity-45"
            disabled={pending}
            type="button"
            onClick={() =>
              start(async () => {
                const result = await cancelOrderAdmin(order.reference);
                if ("ok" in result || "unchanged" in result) {
                  setCancellationDialogOpen(false);
                  router.refresh();
                  return;
                }
                setCancellationMessage(result.error ?? "Unable to cancel this order.");
              })
            }
          >
            {pending ? "Cancelling…" : "Cancel order"}
          </button>
        </div>
        {cancellationMessage ? (
          <p className="mt-3 text-sm text-destructive" role="alert">
            {cancellationMessage}
          </p>
        ) : null}
      </ModalShell>
    </section>
  );
}
