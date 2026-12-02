import { redirect } from "next/navigation";

import {
  getPrivateCheckout,
  isOrderReference,
  writeConfirmationCookie,
} from "@/features/orders/server";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const reference = params.get("order");
  const order =
    reference === null || isOrderReference(reference)
      ? await getPrivateCheckout(reference ?? undefined)
      : null;
  if (order) {
    await writeConfirmationCookie(order.confirmationToken);
    redirect(`/checkout/confirm?order=${order.reference}&restored=1`);
  }
  redirect("/checkout/confirm?restored=1");
}
