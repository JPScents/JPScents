"use client";

import { Suspense, use } from "react";

import { useCart } from "@/features/cart";
import type { CheckoutEntry, CheckoutMode } from "@/features/orders";
import { Checkout as OrderCheckout } from "@/features/orders/client";

type CheckoutProps = {
  mode: CheckoutMode;
  entry: Promise<CheckoutEntry>;
  restartFrom?: string;
  supportUrl?: string;
};

export function Checkout({ restartFrom, ...props }: CheckoutProps) {
  const cart = useCart();

  if (cart.resolutionState !== "idle") {
    const failed = cart.resolutionState === "error";
    return (
      <section className="mx-auto max-w-public-container px-public-gutter-mobile py-16 lg:px-public-gutter-desktop">
        <h1 className="font-display text-6xl">Checkout</h1>
        <p className="mt-5 text-jp-text-secondary" role={failed ? "alert" : "status"}>
          {failed
            ? "Cart availability could not be checked. Try again before Checkout."
            : "Checking current availability…"}
        </p>
        {failed ? (
          <button type="button" onClick={cart.refreshCart} className="mt-3 text-sm underline">
            Retry availability check
          </button>
        ) : null}
      </section>
    );
  }

  if (restartFrom && !cart.items.length) {
    return (
      <Suspense
        fallback={
          <p role="status" className="mx-auto max-w-public-container px-public-gutter-mobile py-16">
            Checking your previous items…
          </p>
        }
      >
        <RestartCheckout cart={cart} {...props} />
      </Suspense>
    );
  }

  return <OrderCheckout cart={cart} {...props} />;
}

function RestartCheckout({
  cart,
  ...props
}: Omit<CheckoutProps, "restartFrom"> & { cart: ReturnType<typeof useCart> }) {
  const { restartItems } = use(props.entry);
  if (!restartItems?.length) {
    return <OrderCheckout cart={cart} {...props} />;
  }

  return (
    <section className="mx-auto max-w-public-container px-public-gutter-mobile py-16 lg:px-public-gutter-desktop">
      <h1 className="font-display text-5xl">Start a new order</h1>
      <p className="mt-4 text-jp-text-secondary">
        Add the previous items to your cart and check current prices and availability.
      </p>
      <button
        type="button"
        className="btn-primary mt-5"
        onClick={() => {
          for (const item of restartItems) {
            cart.addItem(item.perfumeVariantId, item.quantity);
          }
          cart.setOpen(false);
        }}
      >
        Add previous items
      </button>
    </section>
  );
}
