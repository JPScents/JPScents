import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { cookies } from "next/headers";

const checkoutCookie = "jpscents.checkout-browser";
const capabilityPattern = /^[a-zA-Z0-9_-]{43}$/;

function browserHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export async function readCheckoutBrowser() {
  const token = (await cookies()).get(checkoutCookie)?.value;
  return token && capabilityPattern.test(token) ? browserHash(token) : undefined;
}

export async function ensureCheckoutBrowser() {
  const existing = await readCheckoutBrowser();
  if (existing) {
    return existing;
  }
  const token = randomBytes(32).toString("base64url");
  (await cookies()).set(checkoutCookie, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 7 * 24 * 60 * 60,
    path: "/checkout",
  });
  return browserHash(token);
}
