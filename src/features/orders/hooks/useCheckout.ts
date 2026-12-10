"use client";

import { useRouter } from "next/navigation";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
  type FormEvent,
} from "react";

import { siteConfig } from "@/config/site";

import { getPurchaseStatus } from "../actions/private-payment.action";
import { quoteCheckout } from "../actions/quote-checkout.action";
import { submitOrder } from "../actions/submit-order.action";
import { nigeriaLocations } from "../constants/nigeria-locations";
import {
  emptyCheckoutForm,
  readCheckoutDraft,
  readCheckoutDraftSnapshot,
  saveCheckoutDraft,
} from "../storage/checkout-draft-storage";
import type { CheckoutCart, CheckoutForm } from "../types";
import type {
  CheckoutMode,
  CheckoutPaymentIssue,
  CheckoutQuote,
  CheckoutRecovery,
} from "../types/checkout.types";
import { isNigerianState } from "../validators/delivery-location.validator";

// The tab's draft is written only when leaving checkout. It is read again on return.
const subscribeToDraft = () => () => {};
const noDraft = () => null;

export function useCheckout(cart: CheckoutCart, mode: CheckoutMode) {
  const router = useRouter();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const [payment, setPayment] = useState<{
    items: CheckoutCart["items"];
    issue: CheckoutPaymentIssue;
  }>();
  const [savedPurchase, setSavedPurchase] = useState<{
    items: CheckoutCart["items"];
    purchaseId: CheckoutCart["purchaseId"];
    recovery?: CheckoutRecovery;
  }>();
  const [pending, start] = useTransition();
  const submissionKey = useRef<string | null>(null);
  const submitting = useRef(false);
  const [editedForm, setForm] = useState<CheckoutForm>();
  const draft = useSyncExternalStore(subscribeToDraft, readCheckoutDraftSnapshot, noDraft);
  const [quoteState, setQuoteState] = useState<{
    key: string;
    quote?: CheckoutQuote;
    error?: string;
  }>();
  const [quoteVersion, retryQuote] = useState(0);
  const { items, purchaseId, hasInvalidLines } = cart;
  const savedForm = mode === "online" ? readCheckoutDraft(draft, cart) : emptyCheckoutForm;
  const form = editedForm ?? savedForm;
  const paymentIssue = payment?.items === items ? payment.issue : undefined;
  const canCheckRecovery = mode === "online" && items.length > 0;
  const hasCheckedPurchase =
    savedPurchase?.items === items && savedPurchase.purchaseId === purchaseId;
  const savedRecovery = canCheckRecovery && hasCheckedPurchase ? savedPurchase.recovery : undefined;
  // A saved order can reserve the last unit. Keep the existing recovery for an unavailable cart.
  const recovery =
    savedRecovery?.action === "continue" || hasInvalidLines ? savedRecovery : undefined;
  const checkingRecovery =
    canCheckRecovery && !hasCheckedPurchase && (hasInvalidLines || savedForm !== emptyCheckoutForm);
  useEffect(() => {
    if (!canCheckRecovery) {
      return;
    }
    let current = true;
    let requestCount = 0;
    const loadRecovery = async () => {
      const request = ++requestCount;
      try {
        const recovery = await getPurchaseStatus(items, purchaseId);
        if (current && request === requestCount) {
          setSavedPurchase({ items, purchaseId, recovery });
        }
      } catch {
        console.error("[orders] checkout recovery lookup failed");
        if (current && request === requestCount) {
          setSavedPurchase({ items, purchaseId });
        }
      }
    };
    const restoreAfterBack = (event: PageTransitionEvent) => {
      if (event.persisted) {
        setSavedPurchase(undefined);
        void loadRecovery();
      }
    };
    void loadRecovery();
    window.addEventListener("pageshow", restoreAfterBack);
    return () => {
      current = false;
      window.removeEventListener("pageshow", restoreAfterBack);
    };
  }, [canCheckRecovery, items, purchaseId]);
  const quoteKey = JSON.stringify([form.deliveryState, items, purchaseId, quoteVersion]);
  const shouldQuote =
    mode === "online" &&
    !recovery &&
    !checkingRecovery &&
    !hasInvalidLines &&
    isNigerianState(form.deliveryState) &&
    items.length > 0;
  useEffect(() => {
    if (!shouldQuote) {
      return;
    }
    let current = true;
    // Await cookie delivery before another tab can start its first quote.
    const request = navigator.locks
      ? navigator.locks.request("jpscents-checkout-quote", () =>
          quoteCheckout(form.deliveryState, items, purchaseId),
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
  }, [form.deliveryState, items, purchaseId, quoteKey, shouldQuote]);
  const quote = quoteState?.key === quoteKey ? quoteState.quote : undefined;
  const quoteError = quoteState?.key === quoteKey ? quoteState.error : undefined;
  const quotePending = shouldQuote && quoteState?.key !== quoteKey;

  const update = (field: keyof CheckoutForm, value: string) =>
    setForm((previous) => ({ ...(previous ?? form), [field]: value }));
  const updateState = (deliveryState: string) =>
    setForm((previous) => ({
      ...(previous ?? form),
      deliveryState,
      deliveryCity: "",
      customCity: "",
    }));
  const cities = isNigerianState(form.deliveryState)
    ? nigeriaLocations[form.deliveryState]
    : undefined;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (
      submitting.current ||
      hasInvalidLines ||
      paymentIssue?.paid ||
      mode === "paused" ||
      (mode === "online" && !quote)
    ) {
      return;
    }
    submitting.current = true;
    const consent = quote
      ? { fingerprint: quote.fingerprint }
      : (submissionKey.current ??= crypto.randomUUID());
    setMessage("");
    setPayment(undefined);
    start(async () => {
      try {
        const result = await submitOrder(items, form, consent, purchaseId);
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
          setPayment({ items, issue: result.paymentIssue });
          return;
        }
        let reference = "reference" in result ? result.reference : undefined;
        if (!reference && "order" in result) {
          reference = result.order?.reference;
        }
        if (!reference) {
          setMessage("Unable to display your order. Check your order status before trying again.");
          return;
        }
        if (mode === "manual") {
          cart.clearCart({ items, purchaseId });
        }
        if ("paymentUrl" in result && result.paymentUrl) {
          saveCheckoutDraft({ items, purchaseId }, form);
          window.location.assign(result.paymentUrl);
          return;
        }
        router.push(`${siteConfig.routes.checkoutConfirmation}?order=${reference}`);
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
    recovery,
    checkingRecovery,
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
