import { DeliveryRatesAdmin } from "@/features/orders/client";
import { getDeliveryRatesAdmin } from "@/features/orders/server";

export default async function DeliveryRatesPage() {
  const result = await getDeliveryRatesAdmin();
  if ("error" in result) {
    return <p role="alert">{result.error}</p>;
  }
  return <DeliveryRatesAdmin initial={result.rates} />;
}
