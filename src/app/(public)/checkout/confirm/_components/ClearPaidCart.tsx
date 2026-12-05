"use client";

import { useEffect } from "react";

import { useCart, type CartPurchase } from "@/features/cart";

export function ClearPaidCart({ purchase }: { purchase: CartPurchase }) {
  const { isHydrated, clearCart } = useCart();

  useEffect(() => {
    if (isHydrated) {
      clearCart(purchase);
    }
  }, [isHydrated, clearCart, purchase]);

  return null;
}
