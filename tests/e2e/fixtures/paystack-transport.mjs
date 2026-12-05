import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";

const statePath = process.env.JP_E2E_PAYSTACK_STATE;
if (
  process.env.NEXT_PUBLIC_SITE_URL !== "http://localhost:3000" ||
  !statePath ||
  !isAbsolute(statePath) ||
  process.env.JP_CHECKOUT_MODE !== "test"
) {
  throw new Error("The synthetic Paystack transport requires the isolated browser runner.");
}

const networkFetch = globalThis.fetch;
const attempts = new Map();
let nextId = 900_000;

globalThis.fetch = async (resource, init) => {
  const url = new URL(resource instanceof Request ? resource.url : resource);
  if (url.origin !== "https://api.paystack.co") {
    return networkFetch(resource, init);
  }

  if (url.pathname === "/transaction/initialize") {
    const request = JSON.parse(init?.body ?? "{}");
    if (
      request.currency !== "NGN" ||
      !/^\d+$/.test(request.amount) ||
      JSON.stringify(request.channels) !== '["card","bank"]' ||
      request.callback_url !== "http://localhost:3000/checkout/confirm/return" ||
      request.metadata?.cancel_action !== "http://localhost:3000/checkout"
    ) {
      return Response.json({ status: false }, { status: 422 });
    }
    if (attempts.has(request.reference)) {
      return Response.json({ status: false }, { status: 409 });
    }
    attempts.set(request.reference, { amount: Number(request.amount), id: ++nextId });
    return Response.json({
      status: true,
      data: {
        reference: request.reference,
        authorization_url: `https://checkout.paystack.com/${request.reference}`,
      },
    });
  }

  if (url.pathname.startsWith("/transaction/verify/")) {
    const reference = url.pathname.split("/").at(-1);
    const attempt = attempts.get(reference);
    if (!attempt) {
      return Response.json({ status: false }, { status: 404 });
    }
    const state = JSON.parse(readFileSync(statePath, "utf8"));
    const paidAt = state[reference] ?? null;
    return Response.json({
      status: true,
      data: {
        ...attempt,
        reference,
        domain: "test",
        currency: "NGN",
        status: paidAt ? "success" : "abandoned",
        paid_at: paidAt,
      },
    });
  }

  if (url.pathname === "/refund") {
    return Response.json({ status: true, data: [] });
  }

  return Response.json({ status: false }, { status: 404 });
};
