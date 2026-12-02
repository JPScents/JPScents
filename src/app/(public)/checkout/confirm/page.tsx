import type { Metadata } from "next";
import { redirect } from "next/navigation";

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
  const order = unavailable ? null : await getOrderConfirmation(await readConfirmationCookie());
  if (!restored && !unavailable && (!reference || isOrderReference(reference))) {
    const saved = await getPrivateCheckout(reference);
    if (saved && saved.reference !== order?.reference) {
      redirect(`/checkout/confirm/recover?order=${saved.reference}`);
    }
  }
  return (
    <Confirmation
      order={order && (!reference || reference === order.reference) ? order : null}
      businessNumber={process.env.JP_SCENTS_WHATSAPP_NUMBER}
    />
  );
}
