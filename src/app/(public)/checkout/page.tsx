import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { PendingCheckoutStatusLink } from "@/features/orders/client";
import { getCheckoutAccess, getCheckoutEntry, isOrderReference } from "@/features/orders/server";

import { Checkout } from "./_components/Checkout";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
  alternates: { canonical: null },
};

export default async function CheckoutPage({
  searchParams,
}: {
  searchParams: Promise<{ after?: string | string[] }>;
}) {
  const { after } = await searchParams;
  const restartFrom = isOrderReference(after) ? after : undefined;
  const entry = getCheckoutEntry(restartFrom);
  const { mode } = await getCheckoutAccess();
  const businessNumber = process.env.JP_SCENTS_WHATSAPP_NUMBER;
  const supportUrl =
    businessNumber && /^\d{7,15}$/.test(businessNumber)
      ? `https://wa.me/${businessNumber}`
      : undefined;
  if (mode === "paused") {
    return (
      <section className="mx-auto max-w-public-container px-public-gutter-mobile py-16 lg:px-public-gutter-desktop">
        <h1 className="font-display text-5xl">Online checkout is paused</h1>
        <p className="mt-4 text-jp-text-secondary">Your cart is saved in this browser.</p>
        <div className="mt-5 flex flex-wrap gap-4">
          <Link href="/cart" className="underline">
            Return to Cart
          </Link>
          {supportUrl ? (
            <a href={supportUrl} className="underline">
              Contact JPScents on WhatsApp
            </a>
          ) : null}
          <Suspense fallback={null}>
            <PendingCheckoutStatusLink entry={entry} />
          </Suspense>
        </div>
      </section>
    );
  }
  return <Checkout mode={mode} entry={entry} restartFrom={restartFrom} supportUrl={supportUrl} />;
}
