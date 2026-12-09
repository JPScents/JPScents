import "server-only";

import { checkoutModeSetting, readPaymentTerms, type PaymentTerms } from "@/config/payments";
import { getCurrentAdmin } from "@/lib/auth/admin";

type CheckoutAccess =
  | { mode: "online"; terms: PaymentTerms; mayResume: true }
  | { mode: "manual" | "paused"; terms?: never; mayResume: boolean };

export async function getCheckoutAccess(): Promise<CheckoutAccess> {
  const setting = checkoutModeSetting();
  const pilotAdminId = process.env.PAYSTACK_LIVE_PILOT_ADMIN_ID;
  let mayResume = true;
  let terms: PaymentTerms | null = null;

  if (pilotAdminId) {
    // Require removal of the pilot setting before opening checkout to guests.
    mayResume = setting !== "live" && (await getCurrentAdmin())?.id === pilotAdminId;
    if (setting === "manual" && mayResume) {
      terms = readPaymentTerms("LIVE");
    }
  } else if (setting === "test" || setting === "live") {
    terms = readPaymentTerms(setting === "test" ? "TEST" : "LIVE");
  }

  return terms
    ? { mode: "online", terms, mayResume: true }
    : { mode: setting === "manual" ? "manual" : "paused", mayResume };
}
