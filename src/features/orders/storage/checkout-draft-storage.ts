import type { CheckoutCart, CheckoutForm } from "../types";

type Purchase = Pick<CheckoutCart, "items" | "purchaseId">;

const storageKey = "jpscents.checkout-draft";
export const emptyCheckoutForm: CheckoutForm = {
  customerName: "",
  whatsappNumber: "",
  email: "",
  deliveryState: "",
  deliveryCity: "",
  customCity: "",
  deliveryAddress: "",
  orderNote: "",
};

function purchaseKey({ items, purchaseId }: Purchase) {
  const lines = items.map(({ perfumeVariantId, quantity }) => `${perfumeVariantId}:${quantity}`);
  return JSON.stringify([purchaseId, lines.sort()]);
}

export function readCheckoutDraftSnapshot() {
  try {
    return window.sessionStorage.getItem(storageKey);
  } catch {
    return null;
  }
}

export function readCheckoutDraft(raw: string | null, purchase: Purchase): CheckoutForm {
  try {
    const draft = raw ? JSON.parse(raw) : null;
    if (
      draft?.purchase === purchaseKey(purchase) &&
      Object.keys(emptyCheckoutForm).every((field) => typeof draft.form?.[field] === "string")
    ) {
      return draft.form;
    }
  } catch {
    // An unavailable or stale draft must not prevent checkout.
  }
  return emptyCheckoutForm;
}

export function saveCheckoutDraft(purchase: Purchase, form: CheckoutForm) {
  try {
    window.sessionStorage.setItem(
      storageKey,
      JSON.stringify({ purchase: purchaseKey(purchase), form }),
    );
  } catch {
    // Checkout still works when the browser disables storage.
  }
}

export function clearCheckoutDraft(purchase: Purchase) {
  const raw = readCheckoutDraftSnapshot();
  if (raw && readCheckoutDraft(raw, purchase) !== emptyCheckoutForm) {
    try {
      window.sessionStorage.removeItem(storageKey);
    } catch {
      // The confirmed order does not depend on browser storage.
    }
  }
}
