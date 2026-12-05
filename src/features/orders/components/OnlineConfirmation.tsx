"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";

import { siteConfig } from "@/config/site";

import { refreshPrivatePayment, resumePrivatePayment } from "../actions/private-payment.action";
import type { OnlineOrderStatus, PublicOrder } from "../types";
import { OrderSummary } from "./OrderSummary";

const titles: Record<OnlineOrderStatus["phase"], string> = {
  checking: "Checking payment",
  paid: "Payment confirmed",
  expired: "Your stock hold expired",
  cancelled: "Order cancelled",
  review: "Your payment needs review",
};

function statusDescription(status: OnlineOrderStatus) {
  if (status.phase === "paid") {
    return "We verified your payment. Keep your order reference for delivery updates.";
  }
  if (status.phase === "cancelled") {
    return "This order was cancelled after the refund was verified.";
  }
  if (status.phase === "expired") {
    return status.canRestart
      ? "Your stock is no longer reserved. You can start a new order at current prices and availability."
      : "Your stock is no longer reserved. We’re checking whether payment settled. Contact support if you paid.";
  }
  if (status.phase === "review" || status.needsStaff) {
    return "JPScents staff need to check this payment. Contact support with your order reference.";
  }
  if (status.canResume) {
    return "Your order is saved. Continue to Paystack when you’re ready to pay.";
  }
  return "Paystack may still be processing your payment. You can close this page. JPScents will keep checking.";
}

export function OnlineConfirmation({
  order,
  status,
  supportUrl,
}: {
  order: PublicOrder;
  status: OnlineOrderStatus;
  supportUrl?: string;
}) {
  const router = useRouter();
  const [message, setMessage] = useState("");
  const [pending, start] = useTransition();
  const refreshing = useRef(false);
  const { reference } = order;
  const poll =
    !status.needsStaff &&
    (status.phase === "checking" || (status.phase === "expired" && !status.canRestart));

  useEffect(() => {
    if (!poll) {
      return;
    }
    const timer = window.setInterval(async () => {
      if (document.visibilityState !== "visible" || refreshing.current) {
        return;
      }
      refreshing.current = true;
      try {
        if ("ok" in (await refreshPrivatePayment(reference))) {
          router.refresh();
        }
      } catch {
        // Manual refresh remains available if the connection is interrupted.
      } finally {
        refreshing.current = false;
      }
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [poll, reference, router]);

  const refresh = () =>
    start(async () => {
      try {
        const result = await refreshPrivatePayment(reference);
        setMessage(
          "error" in result ? (result.error ?? "Could not check payment.") : "Status refreshed.",
        );
        router.refresh();
      } catch {
        setMessage("Could not check payment. Try again shortly.");
      }
    });

  const resume = () =>
    start(async () => {
      try {
        const result = await resumePrivatePayment(reference);
        if ("paymentUrl" in result && result.paymentUrl) {
          window.location.assign(result.paymentUrl);
          return;
        }
        setMessage(result.error ?? "We could not reopen checkout.");
        router.refresh();
      } catch {
        setMessage("Could not reopen checkout. Check your status before paying again.");
      }
    });

  return (
    <section className="mx-auto grid max-w-public-container gap-10 px-public-gutter-mobile py-12 lg:grid-cols-[minmax(0,1fr)_28rem] lg:px-public-gutter-desktop lg:py-16">
      <div>
        <p className="text-sm font-semibold text-jp-olive">Order {reference}</p>
        <div aria-live="polite">
          <h1 className="mt-4 font-display text-5xl lg:text-7xl">
            {status.canResume ? "Continue your payment" : titles[status.phase]}
          </h1>
          <p className="mt-5 max-w-xl leading-7 text-jp-text-secondary">
            {statusDescription(status)}
          </p>
          {status.needsStaff && status.phase === "expired" ? (
            <p className="mt-2 text-sm text-jp-text-secondary">
              This order is flagged for staff review.
            </p>
          ) : null}
        </div>
        <div className="mt-7 flex flex-wrap gap-3">
          {status.canResume ? (
            <button type="button" className="btn-primary" onClick={resume} disabled={pending}>
              Continue to Paystack
            </button>
          ) : null}
          {status.phase !== "paid" && !status.canRestart && !status.canResume ? (
            <button type="button" className="btn-primary" onClick={refresh} disabled={pending}>
              {pending ? "Checking…" : "Check payment status"}
            </button>
          ) : null}
          {status.canRestart ? (
            <Link href={`/checkout?after=${reference}`} className="btn-primary">
              Start over
            </Link>
          ) : null}
          {status.phase === "paid" ? (
            <Link
              href={siteConfig.routes.perfumes}
              className="border px-4 py-3 text-sm font-semibold"
            >
              Browse Perfumes
            </Link>
          ) : null}
          {status.phase !== "paid" ? (
            <Link href={siteConfig.routes.cart} className="self-center text-sm underline">
              Return to cart
            </Link>
          ) : null}
        </div>
        <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-jp-text-secondary">
          {supportUrl ? (
            <a href={supportUrl} target="_blank" rel="noreferrer" className="underline">
              Contact JPScents
            </a>
          ) : null}
          <button
            type="button"
            className="underline"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(reference);
                setMessage("Reference copied.");
              } catch {
                setMessage("Copy the order reference shown above.");
              }
            }}
          >
            Copy reference
          </button>
        </div>
        <p className="mt-3 text-sm" role="status">
          {message}
        </p>
      </div>
      <OrderSummary order={order} />
    </section>
  );
}
