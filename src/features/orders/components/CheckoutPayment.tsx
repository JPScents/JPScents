"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Suspense, use, useState, useTransition, type ReactNode } from "react";

import { siteConfig } from "@/config/site";

import { refreshPrivatePayment, resumePrivatePayment } from "../actions/private-payment.action";
import type { CheckoutEntry } from "../types/checkout.types";

type CheckoutPaymentProps = {
  entry: Promise<CheckoutEntry>;
  recovered?: string;
  children?: ReactNode;
};

export function CheckoutPayment(props: CheckoutPaymentProps) {
  return (
    <Suspense fallback={<p role="status">Checking for a previous payment…</p>}>
      <PaymentControls {...props} />
    </Suspense>
  );
}

function PaymentControls({ entry, recovered, children }: CheckoutPaymentProps) {
  const { previousOrder, previousPayment, unavailable } = use(entry);
  const router = useRouter();
  const [message, setMessage] = useState("");
  const [pending, start] = useTransition();

  function checkPayment(reference?: string) {
    setMessage("");
    start(async () => {
      try {
        if (reference) {
          const result = await refreshPrivatePayment(reference);
          if (result.error) {
            setMessage(result.error);
          }
        }
        router.refresh();
      } catch {
        setMessage("We could not check the previous payment. Try again shortly.");
      }
    });
  }

  function resumePayment(reference: string) {
    setMessage("");
    start(async () => {
      try {
        const result = await resumePrivatePayment(reference);
        if (result.paymentUrl) {
          window.location.assign(result.paymentUrl);
          return;
        }
        setMessage(result.error ?? "We could not reopen the previous payment.");
        router.refresh();
      } catch {
        setMessage("We could not reopen the previous payment. Try again shortly.");
      }
    });
  }

  if (unavailable) {
    return (
      <div className="space-y-2 text-sm">
        <p role="status">We could not check for a previous payment.</p>
        <button
          type="button"
          className="underline"
          disabled={pending}
          onClick={() => checkPayment()}
        >
          Check again
        </button>
      </div>
    );
  }

  if (!previousPayment && !recovered) {
    return children;
  }

  const reference = previousPayment?.reference ?? recovered;
  const recoveredPaid = previousOrder?.paid && previousOrder.reference === recovered;
  let status = "An order was already started. Check its status before paying again.";
  if (previousPayment) {
    status = previousPayment.canResume
      ? `Order ${previousPayment.reference} already has a payment in progress.`
      : "We’re checking a previous payment before you can pay again.";
  } else if (recoveredPaid) {
    status = "Payment is confirmed for the previous order.";
  }

  return (
    <>
      <div className="space-y-2 border p-4 text-sm" aria-busy={pending}>
        <p role="status">{status}</p>
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {previousPayment?.canResume ? (
            <button
              type="button"
              className="font-semibold underline"
              disabled={pending}
              onClick={() => resumePayment(previousPayment.reference)}
            >
              Resume previous payment
            </button>
          ) : null}
          {previousPayment ? (
            <button
              type="button"
              className="underline"
              disabled={pending}
              onClick={() => checkPayment(previousPayment.reference)}
            >
              Check payment status
            </button>
          ) : null}
          {reference ? (
            <Link
              href={`${siteConfig.routes.checkoutConfirmation}/recover?order=${reference}`}
              prefetch={false}
              className="underline"
            >
              View previous order
            </Link>
          ) : null}
        </div>
        {message ? <p role="alert">{message}</p> : null}
      </div>
      {previousPayment || pending || recoveredPaid ? null : children}
    </>
  );
}
