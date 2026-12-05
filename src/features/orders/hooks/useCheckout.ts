"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";

import { siteConfig } from "@/config/site";

import { quoteCheckout } from "../actions/quote-checkout.action";
import { submitOrder } from "../actions/submit-order.action";
import { nigeriaLocations } from "../constants/nigeria-locations";
import type { CheckoutCart, CheckoutForm } from "../types";
import type {
  CheckoutEntry,
  CheckoutMode,
  CheckoutPaymentIssue,
  CheckoutQuote,
} from "../types/checkout.types";
import { isNigerianState } from "../validators/delivery-location.validator";

export function useCheckout(cart: CheckoutCart, mode: CheckoutMode, entry: Promise<CheckoutEntry>) {
  const router = useRouter();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const [paymentIssue, setPaymentIssue] = useState<CheckoutPaymentIssue>();
  const [pending, start] = useTransition();
  const submissionKey = useRef<string | null>(null);
  const submitting = useRef(false);
  const [form, setForm] = useState<CheckoutForm>({
    customerName: "",
    whatsappNumber: "",
    email: "",
    deliveryState: "",
    deliveryCity: "",
    customCity: "",
    deliveryAddress: "",
    orderNote: "",
  });
  const [quoteState, setQuoteState] = useState<{
    key: string;
    quote?: CheckoutQuote;
    error?: string;
  }>();
  const [quoteVersion, retryQuote] = useState(0);
  const { items } = cart;
  const quoteKey = JSON.stringify([form.deliveryState, items, quoteVersion]);
  const shouldQuote = mode === "online" && isNigerianState(form.deliveryState) && items.length > 0;
  useEffect(() => {
    if (!shouldQuote) {
      return;
    }
    let current = true;
    // Await cookie delivery before another tab can start its first quote.
    const request = navigator.locks
      ? navigator.locks.request("jpscents-checkout-quote", () =>
          quoteCheckout(form.deliveryState, items),
        )
      : Promise.resolve({
          error: "Use a current browser to open online checkout, or contact JPScents.",
        });
    void request
      .then((result) => {
        if (current) {
          setQuoteState({ key: quoteKey, ...result });
        }
      })
      .catch(() => {
        if (current) {
          setQuoteState({ key: quoteKey, error: "Unable to check delivery. Try again." });
        }
      });
    return () => {
      current = false;
    };
  }, [form.deliveryState, items, quoteKey, shouldQuote]);
  const quote = quoteState?.key === quoteKey ? quoteState.quote : undefined;
  const quoteError = quoteState?.key === quoteKey ? quoteState.error : undefined;
  const quotePending = shouldQuote && quoteState?.key !== quoteKey;

  const update = (field: keyof CheckoutForm, value: string) =>
    setForm((previous) => ({ ...previous, [field]: value }));
  const updateState = (deliveryState: string) =>
    setForm((previous) => ({ ...previous, deliveryState, deliveryCity: "", customCity: "" }));
  const cities = isNigerianState(form.deliveryState)
    ? nigeriaLocations[form.deliveryState]
    : undefined;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (
      submitting.current ||
      paymentIssue?.paid ||
      mode === "paused" ||
      (mode === "online" && !quote)
    ) {
      return;
    }
    submitting.current = true;
    submissionKey.current ??= crypto.randomUUID();
    const key = submissionKey.current;
    setMessage("");
    setPaymentIssue(undefined);
    start(async () => {
      try {
        const { after, pendingReference, unavailable } = await entry;
        if (unavailable) {
          setMessage("We could not start checkout. Refresh the page and try again.");
          return;
        }
        const pendingOrder = paymentIssue?.reference ?? pendingReference;
        const result = await submitOrder(
          cart.items,
          form,
          quote
            ? {
                fingerprint: quote.fingerprint,
                after: pendingOrder ? undefined : after,
                pendingReference: pendingOrder,
              }
            : key,
        );
        if ("quoteChanged" in result && result.quoteChanged) {
          setErrors({});
          setQuoteState({ key: quoteKey, quote: result.quoteChanged });
          setMessage(
            "Your prices or delivery fee changed. Review the updated total and confirm again.",
          );
          return;
        }
        if ("errors" in result) {
          setErrors(result.errors ?? {});
          return;
        }
        if ("error" in result) {
          setErrors({});
          setMessage(result.error ?? "Unable to place this order.");
          if (mode === "online") {
            retryQuote((version) => version + 1);
          }
          return;
        }
        if ("paymentIssue" in result && result.paymentIssue) {
          setErrors({});
          setPaymentIssue(result.paymentIssue);
          return;
        }
        cart.clearCart();
        if ("paymentUrl" in result && result.paymentUrl) {
          window.location.assign(result.paymentUrl);
          return;
        }
        router.push(siteConfig.routes.checkoutConfirmation);
      } catch {
        setMessage("Unable to place this order. Please try again.");
      } finally {
        submitting.current = false;
      }
    });
  };
  return {
    form,
    errors,
    message,
    paymentIssue,
    pending,
    cities,
    update,
    updateState,
    submit,
    quote,
    quoteError,
    quotePending,
    retryQuote: () => retryQuote((version) => version + 1),
  };
}
