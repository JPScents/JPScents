import type { Metadata } from "next";
import { Suspense } from "react";

import { Confirmation } from "@/features/orders/client";
import {
  getOrderConfirmation,
  getPaidCheckoutPurchase,
  getPrivateCheckout,
  isOrderReference,
  readConfirmationCookie,
} from "@/features/orders/server";

import { ClearPaidCart } from "./_components/ClearPaidCart";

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
  const confirmedOrder = order && (!reference || reference === order.reference) ? order : null;
  return (
    <>
      <Confirmation order={confirmedOrder} businessNumber={process.env.JP_SCENTS_WHATSAPP_NUMBER} />
      {confirmedOrder?.online?.phase === "paid" ? (
        <Suspense fallback={null}>
          <PaidCheckout reference={confirmedOrder.reference} />
        </Suspense>
      ) : null}
    </>
  );
}

async function PaidCheckout({ reference }: { reference: string }) {
  const purchase = await getPaidCheckoutPurchase(reference).catch(() => {
    console.error("[orders] paid cart reconciliation failed");
    return null;
  });
  return purchase ? <ClearPaidCart purchase={purchase} /> : null;
}
