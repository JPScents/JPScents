"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { formatEnumLabel } from "@/shared/utils/format-enum-label";

import { changeOrderStatus } from "../actions/change-order-status.admin.action";
import { manageOnlineOrderAdmin } from "../actions/manage-online-order.admin.action";
import type { AdminOrder, OnlinePaymentAdmin } from "../types";

export function AdminOnlinePayment({
  order,
  payment,
}: {
  order: AdminOrder;
  payment: OnlinePaymentAdmin;
}) {
  const router = useRouter();
  const [stockConfirmed, setStockConfirmed] = useState(false);
  const [message, setMessage] = useState("");
  const [pending, start] = useTransition();
  const date = new Intl.DateTimeFormat("en-NG", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Africa/Lagos",
  });
  const act = (operation: "recheck" | "hold" | "cancel" | "deliver") => {
    start(async () => {
      try {
        const result =
          operation === "deliver"
            ? await changeOrderStatus(order.reference, "DELIVERED")
            : await manageOnlineOrderAdmin(order.reference, operation, stockConfirmed);
        setMessage(
          "error" in result
            ? (result.error ?? "Could not complete this action.")
            : operation === "recheck"
              ? "Payment and refunds checked. Review the result below."
              : "Order updated.",
        );
        router.refresh();
      } catch {
        setMessage("Could not complete this action. Refresh and try again.");
      }
    });
  };
  return (
    <section className="space-y-4 border bg-jp-admin-surface p-5">
      <h2 className="font-display text-3xl">Online payment</h2>
      {order.online?.needsStaff ? (
        <p role="status" className="border p-3 text-sm">
          Payment follow-up has reached 24 hours. Staff review is required.
        </p>
      ) : null}
      {payment.issueOpen ? (
        <p className="text-sm text-destructive">
          A payment or refund issue requires review before dispatch.
        </p>
      ) : null}
      {payment.held ? <p className="text-sm font-semibold">Fulfilment is on hold.</p> : null}
      {order.status === "DELIVERED" && payment.issueOpen ? (
        <p className="text-sm">This order was dispatched. Resolve refunds through support.</p>
      ) : null}
      <button
        type="button"
        className="w-full border px-3 py-2 text-sm font-semibold"
        onClick={() => act("recheck")}
        disabled={pending}
      >
        Check payment and refunds
      </button>
      <p role="status" className="text-sm">
        {pending ? "Working…" : message}
      </p>
      <ul className="space-y-3">
        {payment.attempts.map((attempt) => (
          <li key={attempt.reference} className="border-t pt-3 text-sm">
            <p className="break-all">
              Paystack reference <strong>{attempt.reference}</strong>
            </p>
            <p>
              {attempt.closed
                ? "Checkout closed"
                : attempt.uncertain
                  ? "Verification unresolved"
                  : "Awaiting verified closure"}
            </p>
            {attempt.captures.map((capture) => (
              <dl key={capture.transactionId} className="mt-3 space-y-2 border-l pl-3">
                <div>
                  <dt>Verified transaction</dt>
                  <dd>
                    {capture.transactionId} · {date.format(capture.verifiedAt)}
                  </dd>
                </div>
                <div>
                  <dt>Captured</dt>
                  <dd>
                    {capture.amountMinor} {capture.currency} minor units
                  </dd>
                </div>
                {capture.issue ? (
                  <div>
                    <dt>Issue</dt>
                    <dd>{formatEnumLabel(capture.issue)}</dd>
                  </div>
                ) : null}
                <div>
                  <dt>Refund</dt>
                  <dd>{formatEnumLabel(capture.refundState)}</dd>
                </div>
                {capture.refundCheckedAt ? (
                  <div>
                    <dt>Refund last checked</dt>
                    <dd>{date.format(capture.refundCheckedAt)}</dd>
                  </div>
                ) : null}
              </dl>
            ))}
          </li>
        ))}
      </ul>
      <p className="text-sm text-jp-text-secondary">
        Check for a pending, provider-managed or processed refund here before issuing one in
        Paystack.
      </p>
      {payment.canDispatch ? (
        <button
          type="button"
          className="w-full bg-jp-admin-action px-3 py-2 text-sm font-semibold text-white"
          onClick={() => act("deliver")}
          disabled={pending}
        >
          Mark delivered
        </button>
      ) : null}
      {order.status === "PAID" && !payment.held ? (
        <button
          type="button"
          className="w-full border px-3 py-2 text-sm font-semibold"
          onClick={() => act("hold")}
          disabled={pending}
        >
          Place fulfilment on hold
        </button>
      ) : null}
      {payment.canCancel ? (
        <div className="space-y-3 border-t pt-3">
          <label className="flex gap-2 text-sm">
            <input
              type="checkbox"
              checked={stockConfirmed}
              onChange={(event) => setStockConfirmed(event.target.checked)}
            />
            I confirm the items are on hand and have not been dispatched.
          </label>
          <button
            type="button"
            className="w-full bg-destructive px-3 py-2 text-sm font-semibold text-white disabled:opacity-45"
            onClick={() => act("cancel")}
            disabled={pending || !stockConfirmed}
          >
            Cancel refunded order and restore stock
          </button>
        </div>
      ) : null}
    </section>
  );
}
