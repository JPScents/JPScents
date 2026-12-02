import { redirect } from "next/navigation";

import {
  getPrivateCheckout,
  recheckPayment,
  writeConfirmationCookie,
} from "@/features/orders/server";
import { isPaystackReference } from "@/lib/paystack/payment";

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const reference = query.get("reference");
  const alternate = query.get("trxref");
  if (!isPaystackReference(reference) || (alternate !== null && alternate !== reference)) {
    redirect("/checkout/confirm?restored=1&unavailable=1");
  }
  const order = await getPrivateCheckout();
  const matches = order?.onlineCheckout?.attempts.some(
    (attempt) => attempt.reference === reference && attempt.publishedAt && !attempt.retiredAt,
  );
  if (!order || !matches) {
    redirect("/checkout/confirm?restored=1&unavailable=1");
  }
  try {
    await recheckPayment(reference, true);
  } catch {
    console.error("[orders] callback verification failed");
  }
  await writeConfirmationCookie(order.confirmationToken);
  redirect(`/checkout/confirm?order=${order.reference}&restored=1`);
}
