"use client";

import { useEffect } from "react";

import { useCart, type CartPurchase } from "@/features/cart";
import { clearCheckoutDraft } from "@/features/orders/client";

export function ClearPaidCart({ purchase }: { purchase: CartPurchase }) {
  const { isHydrated, clearCart } = useCart();

  useEffect(() => {
    if (isHydrated) {
      clearCheckoutDraft(purchase);
      clearCart(purchase);
    }
  }, [isHydrated, clearCart, purchase]);

  return null;
}
