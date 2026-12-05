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

  if (restartFrom && cart.isHydrated && !cart.items.length) {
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
  const { restart } = use(props.entry);
  if (!restart?.items.length) {
    return <OrderCheckout cart={cart} {...props} />;
  }

  return (
    <section className="mx-auto max-w-public-container px-public-gutter-mobile py-16 lg:px-public-gutter-desktop">
      <h1 className="font-display text-5xl">Start a new order</h1>
      <p className="mt-4 text-jp-text-secondary">
        Add the previous items to your cart and check current prices and availability.
      </p>
      <button type="button" className="btn-primary mt-5" onClick={() => cart.restoreCart(restart)}>
        Add previous items
      </button>
    </section>
  );
}
