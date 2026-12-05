import type { Metadata } from "next";

import { Confirmation } from "@/features/orders/client";
import {
  getOrderConfirmation,
  getPrivateCheckout,
  isOrderReference,
  readConfirmationCookie,
} from "@/features/orders/server";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
  alternates: { canonical: null },
  referrer: "no-referrer",
};

export default async function ConfirmationPage({
  searchParams,
}: {
  searchParams: Promise<{ order?: string | string[]; restored?: string; unavailable?: string }>;
}) {
  const { order: reference, restored, unavailable } = await searchParams;
  let order = unavailable ? null : await getOrderConfirmation(await readConfirmationCookie());
  if (!unavailable && (reference === undefined || isOrderReference(reference))) {
    const needsRecovery = reference ? order?.reference !== reference : !restored;
    if (needsRecovery) {
      const saved = await getPrivateCheckout(reference);
      if (saved && saved.reference !== order?.reference) {
        order = await getOrderConfirmation(saved.confirmationToken);
      }
    }
  }
  return (
    <Confirmation
      order={order && (!reference || reference === order.reference) ? order : null}
      businessNumber={process.env.JP_SCENTS_WHATSAPP_NUMBER}
    />
  );
}
