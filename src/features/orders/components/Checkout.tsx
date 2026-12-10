"use client";

import Link from "next/link";
import { Suspense, use, useState, useTransition } from "react";

import { siteConfig } from "@/config/site";
import { formatNairaFromMinor } from "@/shared/utils/format-naira";

import { resumePrivatePayment } from "../actions/private-payment.action";
import {
  CUSTOM_CITY_MAX_LENGTH,
  nigeriaStates,
  OTHER_CITY_VALUE,
} from "../constants/nigeria-locations";
import { useCheckout } from "../hooks/useCheckout";
import type { CheckoutCart, CheckoutForm } from "../types";
import type { CheckoutEntry, CheckoutMode, CheckoutRecovery } from "../types/checkout.types";
import { OrderSummary } from "./OrderSummary";

function orderStatusUrl(reference: string) {
  return `${siteConfig.routes.checkoutConfirmation}/recover?order=${reference}`;
}

function OrderStatusLink({ reference }: { reference: string }) {
  return (
    <Link href={orderStatusUrl(reference)} prefetch={false} className="underline">
      View order status
    </Link>
  );
}

export function PendingCheckoutStatusLink({ entry }: { entry: Promise<CheckoutEntry> }) {
  const { recovery } = use(entry);
  return recovery ? <OrderStatusLink reference={recovery.reference} /> : null;
}

const recoveryLabels = {
  continue: { title: "Continue your payment", action: "Continue to Paystack" },
  check: { title: "Check your payment", action: "Check payment status" },
  view: { title: "Payment confirmed", action: "View order" },
} satisfies Record<CheckoutRecovery["action"], { title: string; action: string }>;

function CheckoutRecoveryPanel({
  recovery,
  restoreCart,
}: {
  recovery: CheckoutRecovery;
  restoreCart?: () => void;
}) {
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const labels = recoveryLabels[recovery.action];

  const resume = () => {
    setError("");
    start(async () => {
      try {
        const result = await resumePrivatePayment(recovery.reference);
        if (result.paymentUrl) {
          window.location.assign(result.paymentUrl);
        } else {
          setError(result.error ?? "We could not reopen Paystack. Please try again.");
        }
      } catch {
        setError("We could not reopen Paystack. Please try again.");
      }
    });
  };

  return (
    <section className="mx-auto max-w-public-container px-public-gutter-mobile py-16 lg:px-public-gutter-desktop">
      <h1 className="font-display text-5xl">{labels.title}</h1>
      <p className="mt-4 text-jp-text-secondary">
        {recovery.action === "continue" || restoreCart
          ? "Your order details are saved."
          : "Your items are still in your cart."}
      </p>
      {recovery.action === "continue" ? (
        <p className="mt-4">
          Total <strong className="ml-2">{formatNairaFromMinor(recovery.totalMinor)}</strong>
        </p>
      ) : null}
      <div className="mt-6 flex flex-wrap items-center gap-5">
        {recovery.action === "continue" ? (
          <button type="button" className="btn-primary" onClick={resume} disabled={pending}>
            {pending ? "Opening Paystack…" : labels.action}
          </button>
        ) : (
          <Link href={orderStatusUrl(recovery.reference)} prefetch={false} className="btn-primary">
            {labels.action}
          </Link>
        )}
        <Link href={siteConfig.routes.cart} onClick={restoreCart} className="text-sm underline">
          Return to cart
        </Link>
      </div>
      {error ? (
        <div className="mt-4 space-y-2 text-sm">
          <p role="alert">{error}</p>
          <OrderStatusLink reference={recovery.reference} />
        </div>
      ) : null}
    </section>
  );
}

function CartNeedsAttention() {
  return (
    <section className="mx-auto max-w-public-container px-public-gutter-mobile py-16 lg:px-public-gutter-desktop">
      <h1 className="font-display text-5xl">Your cart needs attention.</h1>
      <p className="mt-4 text-jp-text-secondary">
        Checkout is available once your cart has available perfumes.
      </p>
      <Link
        className="mt-6 inline-block border px-5 py-3 text-sm font-semibold"
        href={siteConfig.routes.cart}
      >
        Return to Cart
      </Link>
    </section>
  );
}

function EmptyCheckout({ entry, cart }: { entry: Promise<CheckoutEntry>; cart: CheckoutCart }) {
  const { recovery } = use(entry);
  return recovery ? (
    <CheckoutRecoveryPanel
      key={recovery.reference}
      recovery={recovery}
      restoreCart={() => cart.restoreCart(recovery.purchase)}
    />
  ) : (
    <CartNeedsAttention />
  );
}

function Fields({
  form,
  update,
  errors,
  fields,
  emailRequired = false,
}: {
  form: CheckoutForm;
  update: (field: keyof CheckoutForm, value: string) => void;
  errors: Record<string, string>;
  fields: [keyof CheckoutForm, string, string, string][];
  emailRequired?: boolean;
}) {
  return (
    <>
      {fields.map(([key, label, placeholder, type]) => (
        <label key={key} className="grid gap-2 text-sm font-semibold">
          {label}
          {type === "textarea" ? (
            <textarea
              value={form[key]}
              onChange={(event) => update(key, event.target.value)}
              placeholder={placeholder}
              rows={key === "deliveryAddress" ? 3 : 2}
              className="border bg-jp-surface p-3 font-normal"
              aria-invalid={Boolean(errors[key])}
              aria-describedby={errors[key] ? `${key}-error` : undefined}
            />
          ) : (
            <input
              value={form[key]}
              onChange={(event) => update(key, event.target.value)}
              placeholder={placeholder}
              type={type}
              required={key === "email" && emailRequired}
              inputMode={key === "whatsappNumber" ? "tel" : undefined}
              autoComplete={
                (
                  { customerName: "name", email: "email", whatsappNumber: "tel" } as Partial<
                    Record<keyof CheckoutForm, string>
                  >
                )[key]
              }
              className="h-12 border bg-jp-surface px-3 font-normal"
              aria-invalid={Boolean(errors[key])}
              aria-describedby={errors[key] ? `${key}-error` : undefined}
            />
          )}
          {errors[key] ? (
            <span id={`${key}-error`} role="alert" className="font-normal text-destructive">
              {errors[key]}
            </span>
          ) : null}
        </label>
      ))}
    </>
  );
}

export function Checkout({
  cart,
  mode,
  entry,
  supportUrl,
}: {
  cart: CheckoutCart;
  mode: CheckoutMode;
  entry: Promise<CheckoutEntry>;
  supportUrl?: string;
}) {
  const {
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
    retryQuote,
  } = useCheckout(cart, mode);
  const online = mode === "online";
  let submitLabel = "Place order";
  if (online) {
    if (paymentIssue && !paymentIssue.paid) {
      submitLabel = "Try again";
    } else {
      submitLabel = quote ? `Pay ${formatNairaFromMinor(quote.totalMinor)}` : "Pay";
    }
  }
  if (pending) {
    submitLabel = online ? "Starting payment…" : "Saving order…";
  }
  if (recovery) {
    return <CheckoutRecoveryPanel key={recovery.reference} recovery={recovery} />;
  }
  if (cart.resolutionState !== "idle" || checkingRecovery) {
    const failed = cart.resolutionState === "error";
    return (
      <section className="mx-auto max-w-public-container px-public-gutter-mobile py-16 lg:px-public-gutter-desktop">
        <h1 className="font-display text-6xl">Checkout</h1>
        {failed ? (
          <p className="mt-5 text-jp-text-secondary" role="alert">
            Cart availability could not be checked. Try again before Checkout.
          </p>
        ) : (
          <p className="mt-5 text-jp-text-secondary" role="status">
            {checkingRecovery ? "Loading your checkout…" : "Checking current availability…"}
          </p>
        )}
        {failed ? (
          <button type="button" onClick={cart.refreshCart} className="mt-3 text-sm underline">
            Retry availability check
          </button>
        ) : null}
      </section>
    );
  }
  if (!cart.items.length) {
    return (
      <Suspense
        fallback={
          <p
            role="status"
            className="mx-auto max-w-public-container px-public-gutter-mobile py-16 lg:px-public-gutter-desktop"
          >
            Checking your checkout…
          </p>
        }
      >
        <EmptyCheckout entry={entry} cart={cart} />
      </Suspense>
    );
  }
  if (cart.hasInvalidLines) {
    return <CartNeedsAttention />;
  }
  const resolved = quote
    ? {
        online: quote,
        subtotalMinor: quote.subtotalMinor,
        items: quote.lines.map((line) => ({
          ...line,
          imageUrl: cart.lines.find((item) => item.perfumeVariantId === line.perfumeVariantId)
            ?.imageUrl,
          lineTotalMinor: line.quantity * line.unitPriceMinor,
        })),
      }
    : {
        items: cart.lines
          .filter((line) => line.isValid)
          .map((line) => ({
            name: line.name ?? "Perfume",
            sizeLabel: line.sizeLabel ?? "",
            quantity: line.requestedQuantity,
            unitPriceMinor: line.unitPriceMinor ?? 0,
            lineTotalMinor: line.lineAmountMinor,
            imageUrl: line.imageUrl,
          })),
        subtotalMinor: cart.subtotalMinor,
      };
  return (
    <section className="mx-auto max-w-public-container px-public-gutter-mobile py-12 lg:px-public-gutter-desktop lg:py-16">
      <div className="border-b pb-8 lg:flex lg:items-end lg:justify-between">
        <div>
          <h1 className="font-display text-6xl lg:text-7xl">Checkout</h1>
        </div>
        <p className="mt-4 max-w-md text-sm leading-6 text-jp-text-secondary">
          {online
            ? "Choose your delivery state, review the full total, then pay securely on Paystack."
            : "Place your order to receive a reference, then continue on WhatsApp for payment and delivery."}
        </p>
      </div>
      <form onSubmit={submit} className="mt-10 grid gap-10 lg:grid-cols-[minmax(0,1fr)_25rem]">
        <div className="space-y-10">
          <fieldset disabled={pending} className="grid gap-5 border-t pt-6">
            <legend className="flex w-full items-center justify-between border-b pb-4 font-display text-3xl">
              Contact details
            </legend>
            <div className="grid gap-5 lg:grid-cols-2">
              <Fields
                form={form}
                update={update}
                errors={errors}
                fields={[
                  ["customerName", "Full name", "Your name", "text"],
                  ["whatsappNumber", "WhatsApp number", "e.g. 0800 000 0000", "tel"],
                ]}
              />
              <div className="lg:col-span-2">
                <Fields
                  form={form}
                  update={update}
                  errors={errors}
                  fields={[
                    ["email", online ? "Email" : "Email (optional)", "you@example.com", "email"],
                  ]}
                  emailRequired={online}
                />
              </div>
            </div>
          </fieldset>
          <fieldset disabled={pending} className="grid gap-5 border-t pt-6">
            <legend className="flex w-full items-center justify-between border-b pb-4 font-display text-3xl">
              Delivery details
            </legend>
            <div className="grid gap-5 lg:grid-cols-2">
              <label className="grid gap-2 text-sm font-semibold">
                State
                <select
                  value={form.deliveryState}
                  onChange={(event) => updateState(event.target.value)}
                  autoComplete="address-level1"
                  className="h-12 border bg-jp-surface px-3 font-normal"
                  aria-invalid={Boolean(errors.deliveryState)}
                  aria-describedby={errors.deliveryState ? "deliveryState-error" : undefined}
                >
                  <option value="">Choose your state</option>
                  {nigeriaStates.map((state) => (
                    <option key={state} value={state}>
                      {state}
                    </option>
                  ))}
                </select>
                {errors.deliveryState ? (
                  <span
                    id="deliveryState-error"
                    role="alert"
                    className="font-normal text-destructive"
                  >
                    {errors.deliveryState}
                  </span>
                ) : null}
              </label>
              <label className="grid gap-2 text-sm font-semibold">
                City
                <select
                  value={form.deliveryCity}
                  onChange={(event) => update("deliveryCity", event.target.value)}
                  autoComplete="address-level2"
                  disabled={!cities}
                  className="h-12 border bg-jp-surface px-3 font-normal disabled:cursor-not-allowed disabled:opacity-50"
                  aria-invalid={Boolean(errors.deliveryCity)}
                  aria-describedby={errors.deliveryCity ? "deliveryCity-error" : undefined}
                >
                  <option value="">{cities ? "Choose your city" : "Choose a state first"}</option>
                  {cities?.map((city) => (
                    <option key={city} value={city}>
                      {city}
                    </option>
                  ))}
                  {cities ? <option value={OTHER_CITY_VALUE}>Other</option> : null}
                </select>
                {errors.deliveryCity ? (
                  <span
                    id="deliveryCity-error"
                    role="alert"
                    className="font-normal text-destructive"
                  >
                    {errors.deliveryCity}
                  </span>
                ) : null}
              </label>
            </div>
            {form.deliveryCity === OTHER_CITY_VALUE ? (
              <label className="grid gap-2 text-sm font-semibold">
                City name
                <input
                  value={form.customCity}
                  onChange={(event) => update("customCity", event.target.value)}
                  placeholder="Enter your city"
                  maxLength={CUSTOM_CITY_MAX_LENGTH}
                  autoComplete="address-level2"
                  className="h-12 border bg-jp-surface px-3 font-normal"
                  aria-invalid={Boolean(errors.customCity)}
                  aria-describedby={errors.customCity ? "customCity-error" : undefined}
                />
                <span className="text-xs font-normal text-jp-text-secondary">
                  Up to {CUSTOM_CITY_MAX_LENGTH} characters.
                </span>
                {errors.customCity ? (
                  <span id="customCity-error" role="alert" className="font-normal text-destructive">
                    {errors.customCity}
                  </span>
                ) : null}
              </label>
            ) : null}
            <Fields
              form={form}
              update={update}
              errors={errors}
              fields={[
                [
                  "deliveryAddress",
                  "Delivery address",
                  "Where should your order be delivered?",
                  "textarea",
                ],
                ["orderNote", "Order note (optional)", "Anything we should know?", "textarea"],
              ]}
            />
          </fieldset>
        </div>
        <div className="space-y-4">
          <OrderSummary order={resolved} awaitsQuote={online && !quote} />
          {quotePending ? <p role="status">Checking your total…</p> : null}
          {quoteError ? (
            <div className="space-y-2 text-sm">
              <p role="status">{quoteError}</p>
              <button type="button" onClick={retryQuote} className="underline">
                Check delivery again
              </button>
              {supportUrl ? (
                <a href={supportUrl} target="_blank" rel="noreferrer" className="block underline">
                  Contact JPScents on WhatsApp
                </a>
              ) : null}
            </div>
          ) : null}
          {message ? (
            <p role="alert" className="text-sm text-destructive">
              {message}
            </p>
          ) : null}
          {paymentIssue ? (
            <div className="space-y-2 text-sm">
              <p role="alert">
                {paymentIssue.paid
                  ? "This order is already paid."
                  : "Paystack is still checking your last checkout session. Your cart is saved."}
              </p>
              {paymentIssue.paid ? <OrderStatusLink reference={paymentIssue.reference} /> : null}
            </div>
          ) : null}
          {!paymentIssue?.paid ? (
            <button
              disabled={pending || mode === "paused" || (online && !quote)}
              className="h-14 w-full bg-jp-text-primary text-sm font-bold uppercase tracking-[.08em] text-jp-surface disabled:opacity-50"
            >
              {submitLabel}
            </button>
          ) : null}
          <div className="flex justify-between gap-4 text-xs text-jp-text-secondary">
            <Link href={siteConfig.routes.cart}>← Return to Cart</Link>
            {online ? <span>Secure payment on Paystack</span> : null}
          </div>
        </div>
      </form>
    </section>
  );
}
