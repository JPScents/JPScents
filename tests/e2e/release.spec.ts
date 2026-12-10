import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";

import { expect, request, test, type Page } from "@playwright/test";
import { PrismaPg } from "@prisma/adapter-pg";
import { createClient } from "@supabase/supabase-js";

import { PrismaClient } from "../../src/db/generated/client";

const origin = "http://localhost:3000";
const inbox = "http://127.0.0.1:56324";
const adminEmail = "admin@example.test";
const otherEmail = "shopper@example.test";
const otherPassword = randomUUID();
const photo = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPY2OUHAAN5AYrqfl0rAAAAAElFTkSuQmCC",
  "base64",
);

function setting(name: string) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing isolated browser configuration: ${name}.`);
  }
  return value;
}

let db: PrismaClient;
let provider: ReturnType<typeof createClient>;

test.beforeAll(async () => {
  db = new PrismaClient({ adapter: new PrismaPg({ connectionString: setting("DATABASE_URL") }) });
  provider = createClient(setting("NEXT_PUBLIC_SUPABASE_URL"), setting("JP_E2E_LOCAL_ADMIN_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const existing = await provider.auth.admin.listUsers();
  expect(Boolean(existing.error), "local Auth users can be listed").toBe(false);
  const adminUser = existing.data.users.find((user) => user.email === adminEmail);
  const otherUser = existing.data.users.find((user) => user.email === otherEmail);
  const admin = adminUser
    ? { data: { user: adminUser } }
    : await provider.auth.admin.createUser({
        email: adminEmail,
        email_confirm: true,
        app_metadata: { role: "admin" },
      });
  const other = otherUser
    ? await provider.auth.admin.updateUserById(otherUser.id, { password: otherPassword })
    : await provider.auth.admin.createUser({
        email: otherEmail,
        password: otherPassword,
        email_confirm: true,
      });
  expect(Boolean(admin.data.user && other.data.user), "synthetic users provisioned").toBe(true);
});

test.afterAll(async () => {
  await db?.$disconnect();
});

async function perfume(slug: string, quantity: number, name = "Synthetic Amber") {
  return db.perfume.create({
    data: {
      slug,
      name,
      scentCue: "Amber",
      description: "Synthetic browser test perfume",
      status: "PUBLISHED",
      scentCharacters: ["WARM"],
      occasions: ["EVERYDAY"],
      timesOfDay: ["DAY"],
      variants: { create: { sizeValue: "50", sizeUnit: "ML", priceMinor: 120_000, quantity } },
    },
    include: { variants: true },
  });
}

async function fillGuestCheckout(page: Page) {
  await page.getByLabel("Full name").fill("Synthetic Guest");
  await page.getByLabel("WhatsApp number").fill("08031234567");
  await page.getByLabel("Email", { exact: true }).fill("guest@example.test");
  await page.locator('select[autocomplete="address-level2"]').selectOption("Ikeja");
  await page.getByLabel("Delivery address").fill("1 Synthetic Street");
}

async function followMagicLink(page: Page, email: string) {
  let link: URL | undefined;
  await expect
    .poll(
      async () => {
        const listing = await fetch(`${inbox}/api/v1/messages`);
        const { messages } = await listing.json();
        const message = messages.find((entry: { To: Array<{ Address: string }> }) =>
          entry.To.some(({ Address }) => Address === email),
        );
        if (!message) {
          return false;
        }
        const response = await fetch(`${inbox}/api/v1/message/${message.ID}`);
        const { HTML } = await response.json();
        const href = HTML.match(/href="([^"]+)"/)?.[1]?.replaceAll("&amp;", "&");
        if (href) {
          const candidate = new URL(href);
          if (candidate.origin === origin && candidate.pathname === "/auth/confirm") {
            link = candidate;
          }
        }
        return Boolean(link);
      },
      { timeout: 15_000, message: "local inbox delivered an app sign-in link" },
    )
    .toBe(true);
  if (!link) {
    throw new Error("The local sign-in link was unavailable.");
  }
  await page.goto(link.href);
}

test("guest reviews a mobile quote, recovers a lost response and sees verified payment in the originating browser", async ({
  page,
  browser,
  context,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const product = await perfume("guest-amber", 1);
  await db.perfume.update({ where: { id: product.id }, data: { isBestseller: true } });
  await db.deliveryStateRate.upsert({
    where: { state: "Lagos" },
    create: { state: "Lagos", overrideMinor: 20_000 },
    update: { overrideMinor: 20_000 },
  });
  const [variant] = product.variants;
  await page.goto("/perfumes/guest-amber");
  await page.getByRole("button", { name: "Add to Cart" }).click();
  await expect(page.getByRole("dialog", { name: "Your cart" })).toBeVisible();
  await page.goto("/checkout");
  const secondTab = await context.newPage();
  try {
    await secondTab.goto("/checkout");
    await Promise.all(
      [page, secondTab].map((tab) =>
        tab.locator('select[autocomplete="address-level1"]').selectOption("Lagos"),
      ),
    );
    await expect(page.getByRole("button", { name: /^Pay / })).toBeEnabled();
    await expect(secondTab.getByRole("button", { name: /^Pay / })).toBeEnabled();
  } finally {
    await secondTab.close();
  }

  await fillGuestCheckout(page);

  const orderCount = () =>
    db.order.count({ where: { items: { some: { perfumeVariantId: variant.id } } } });
  const pay = page.getByRole("button", { name: /^Pay / });
  await db.deliveryStateRate.update({ where: { state: "Lagos" }, data: { overrideMinor: 15_000 } });
  await db.perfumeVariant.update({ where: { id: variant.id }, data: { priceMinor: 125_000 } });
  await pay.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("alert").filter({ hasText: "Review the updated total" }),
  ).toBeVisible();
  expect(await orderCount()).toBe(0);
  await expect(page.getByLabel("Email", { exact: true })).toHaveValue("guest@example.test");
  await expect(page.getByRole("region", { name: "Order summary" })).toContainText("₦150");
  const submittedCart = await page.evaluate(() => localStorage.getItem("jpscents.cart"));
  if (!submittedCart) {
    throw new Error("Expected the saved original cart.");
  }

  let lostResponse = false;
  await page.route("**/checkout", async (route) => {
    if (
      !lostResponse &&
      route.request().method() === "POST" &&
      route.request().headers()["next-action"]
    ) {
      lostResponse = true;
      // The real server commits, but the isolated HTTP client keeps Set-Cookie out of the browser.
      const upstream = await request.newContext();
      try {
        const submission = route.request();
        await upstream.fetch(submission, {
          headers: await submission.allHeaders(),
          maxRedirects: 0,
        });
      } finally {
        await upstream.dispose();
      }
      await route.fulfill({ status: 503, body: "Synthetic interrupted response" });
      return;
    }
    await route.continue();
  });
  await pay.click();
  await expect.poll(orderCount).toBe(1);
  expect(lostResponse).toBe(true);
  await expect(
    page.getByText("Unable to place this order. Please try again.", { exact: true }),
  ).toBeVisible();
  const confirmationWasDropped = !(await context.cookies()).some(
    (item) => item.name === "jpscents.order-confirmation",
  );
  expect(confirmationWasDropped).toBe(true);

  const saved = await db.order.findFirstOrThrow({
    where: { items: { some: { perfumeVariantId: variant.id } } },
    include: { onlineCheckout: { include: { attempts: true } }, statusEvents: true },
  });
  expect(saved.statusEvents).toHaveLength(1);
  expect(saved.onlineCheckout?.totalMinor).toBe(140_000);
  expect(saved.onlineCheckout?.attempts).toHaveLength(1);
  const attempt = saved.onlineCheckout?.attempts[0];
  expect(Boolean(attempt?.publishedAt)).toBe(true);
  if (!attempt) {
    throw new Error("Expected a published synthetic checkout attempt.");
  }

  const callback = `${origin}/checkout/confirm/return?reference=${attempt.reference}`;
  const recoveryUrl = `/checkout/confirm/recover?order=${saved.reference}`;
  const orderStatus = page.getByRole("link", { name: "View order status" });
  await expect(orderStatus).toHaveCount(0);
  const recoveryTab = await context.newPage();
  try {
    await recoveryTab.route("https://checkout.paystack.com/**", (route) =>
      route.fulfill({ contentType: "text/html", body: "<h1>Synthetic Paystack checkout</h1>" }),
    );
    await recoveryTab.goto("/checkout");
    await recoveryTab.getByRole("button", { name: "Continue to Paystack" }).click();
    await expect(recoveryTab).toHaveURL(`https://checkout.paystack.com/${attempt.reference}`);
    await expect(
      recoveryTab.getByRole("heading", { name: "Synthetic Paystack checkout" }),
    ).toBeVisible();
    expect(await orderCount()).toBe(1);
    await writeFile(
      setting("JP_E2E_PAYSTACK_STATE"),
      JSON.stringify({ [attempt.reference]: new Date().toISOString() }),
    );
    await recoveryTab.goto(callback);
    await expect(recoveryTab.getByRole("heading", { name: "Payment confirmed" })).toBeVisible();
    await expect(recoveryTab.getByRole("link", { name: "Open cart, 0 items" })).toBeVisible();
    await expect(recoveryTab.getByText("1 Synthetic Street")).toHaveCount(0);
  } finally {
    await recoveryTab.close();
  }

  await expect(page.getByRole("link", { name: "Open cart, 0 items" })).toBeVisible();
  await page.evaluate((cart) => localStorage.setItem("jpscents.cart", cart), submittedCart);
  await page.reload();
  await expect(page.getByRole("link", { name: "View order", exact: true })).toHaveAttribute(
    "href",
    recoveryUrl,
  );
  await expect(pay).toHaveCount(0);
  expect(await orderCount()).toBe(1);
  expect(await db.orderStatusEvent.count({ where: { orderId: saved.id, toStatus: "PAID" } })).toBe(
    1,
  );
  expect(await db.perfumeVariant.findUniqueOrThrow({ where: { id: variant.id } })).toMatchObject({
    quantity: 0,
  });
  expect(await db.perfume.findUniqueOrThrow({ where: { id: product.id } })).toMatchObject({
    isBestseller: false,
  });
  const signedOut = await browser.newPage();
  try {
    const unavailable = signedOut.getByRole("heading", {
      name: /can’t find that order confirmation/,
    });
    await signedOut.goto(callback);
    await expect(unavailable).toBeVisible();
    await signedOut.goto(`/checkout/confirm?order=${saved.reference}&restored=1`);
    await expect(unavailable).toBeVisible();
  } finally {
    await signedOut.close();
  }
});

test("Back and Paystack Close resume the same payment and preserve the cart through expiry", async ({
  page,
}) => {
  const previous = await perfume("expired-checkout", 2, "Previous perfume");
  const current = await perfume("replacement-checkout", 1, "Current perfume");
  await page.setViewportSize({ width: 390, height: 844 });
  const [variant] = previous.variants;
  await db.deliveryStateRate.upsert({
    where: { state: "Lagos" },
    create: { state: "Lagos", overrideMinor: 20_000 },
    update: { overrideMinor: 20_000 },
  });
  await page.route("https://checkout.paystack.com/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<h1>Synthetic Paystack checkout</h1><a href="${origin}/checkout">Close</a>`,
    }),
  );

  await page.goto("/perfumes/expired-checkout");
  await page.getByRole("button", { name: "Add to Cart" }).click();
  await expect(page.getByRole("dialog", { name: "Your cart" })).toBeVisible();
  await page.goto("/checkout");
  await page.locator('select[autocomplete="address-level1"]').selectOption("Lagos");
  await fillGuestCheckout(page);
  const submittedCart = await page.evaluate(() => localStorage.getItem("jpscents.cart"));
  if (!submittedCart) {
    throw new Error("Expected the saved original cart.");
  }
  expect(await db.perfumeVariant.findUniqueOrThrow({ where: { id: variant.id } })).toMatchObject({
    quantity: 2,
  });
  await page.getByRole("button", { name: /^Pay / }).click();
  await expect(page.getByRole("heading", { name: "Synthetic Paystack checkout" })).toBeVisible();
  const saved = await db.order.findFirstOrThrow({
    where: { items: { some: { perfumeVariantId: variant.id } } },
  });
  const attempt = await db.paymentAttempt.findFirstOrThrow({ where: { orderId: saved.id } });
  const hostedCheckout = page.url();
  const resume = page.getByRole("button", { name: "Continue to Paystack" });
  await db.paymentAttempt.update({
    where: { id: attempt.id },
    data: { resumeBlocked: true },
  });
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Continue your payment" })).toBeVisible();
  await expect(page.getByText("₦1,400", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Full name")).toHaveCount(0);
  await expect(page.getByLabel("Delivery address")).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("jpscents.cart"))).toBe(submittedCart);
  await resume.focus();
  await resume.press("Enter");
  await expect(page).toHaveURL(hostedCheckout);
  await page.getByRole("link", { name: "Close", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Continue your payment" })).toBeVisible();
  await expect(page.getByLabel("Email", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Return to cart", exact: true })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("jpscents.cart"))).toBe(submittedCart);
  await resume.click();
  await expect(page).toHaveURL(hostedCheckout);
  expect(await db.perfumeVariant.findUniqueOrThrow({ where: { id: variant.id } })).toMatchObject({
    quantity: 1,
  });

  const now = Date.now();
  await db.onlineCheckout.update({
    where: { orderId: saved.id },
    data: {
      initializeBy: new Date(now - 3_000),
      paymentCutoff: new Date(now - 2_000),
      holdUntil: new Date(now - 1_000),
      attempts: { updateMany: { where: {}, data: { nextCheckAt: new Date(now + 60_000) } } },
    },
  });
  const release = await page.request.get(`${origin}/api/cron/payments`, {
    headers: { authorization: `Bearer ${setting("CRON_SECRET")}` },
  });
  expect(release.ok()).toBe(true);
  expect(await db.order.findUniqueOrThrow({ where: { id: saved.id } })).toMatchObject({
    status: "CANCELLED",
    stockRestoredAt: expect.any(Date),
  });

  await page.getByRole("link", { name: "Close", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Checkout", exact: true })).toBeVisible();
  await expect(resume).toHaveCount(0);
  await expect(page.locator('select[autocomplete="address-level1"]')).toHaveValue("Lagos");
  await expect(page.getByLabel("Full name")).toHaveValue("Synthetic Guest");
  await expect(page.getByLabel("Email", { exact: true })).toHaveValue("guest@example.test");
  await expect(page.getByLabel("WhatsApp number")).toHaveValue("08031234567");
  await expect(page.getByLabel("Delivery address")).toHaveValue("1 Synthetic Street");
  await page.getByRole("button", { name: /^Pay / }).click();
  await expect(page.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
  await expect(page).toHaveURL(`${origin}/checkout`);
  expect(await page.evaluate(() => localStorage.getItem("jpscents.cart"))).toBe(submittedCart);
  expect(await db.paymentAttempt.count({ where: { orderId: saved.id } })).toBe(1);
  expect(
    await db.order.count({
      where: { items: { some: { perfumeVariantId: variant.id } } },
    }),
  ).toBe(1);
  expect(await db.paymentAttempt.findUniqueOrThrow({ where: { id: attempt.id } })).toMatchObject({
    closedAt: null,
  });

  await page.goto("/perfumes/replacement-checkout");
  await page.getByRole("button", { name: "Add to Cart" }).click();
  await expect(page.getByRole("dialog", { name: "Your cart" })).toBeVisible();
  await page.goto("/checkout");
  await expect(page).toHaveURL(`${origin}/checkout`);
  const summary = page.getByRole("region", { name: "Order summary" });
  await expect(summary).toContainText("Current perfume");
  await expect(summary).toContainText("Previous perfume");
  await expect(page.getByLabel("Email", { exact: true })).toHaveValue("");
  await expect(page.getByRole("button", { name: "Pay", exact: true })).toBeVisible();
  await page.locator('select[autocomplete="address-level1"]').selectOption("Lagos");
  await fillGuestCheckout(page);
  await page.getByLabel("Delivery address").fill("2 Synthetic Street");
  const pay = page.getByRole("button", { name: /^Pay / });
  await expect(pay).toBeEnabled();
  await pay.click();
  await expect(page.getByRole("heading", { name: "Synthetic Paystack checkout" })).toBeVisible();
  expect(
    await db.order.count({
      where: { items: { some: { perfumeVariantId: current.variants[0].id } } },
    }),
  ).toBe(1);
  const latest = await db.order.findFirstOrThrow({
    where: { items: { some: { perfumeVariantId: current.variants[0].id } } },
  });
  expect(await db.paymentAttempt.findUniqueOrThrow({ where: { id: attempt.id } })).toMatchObject({
    closedAt: null,
  });

  await page.goto(`${origin}/checkout/confirm/return?reference=${attempt.reference}`);
  await expect(page).toHaveURL(`${origin}/checkout/confirm?order=${saved.reference}&restored=1`);
  await expect(page.getByRole("heading", { name: "Payment session ended" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Try again", exact: true })).toHaveCount(0);

  const otherTab = await page.context().newPage();
  try {
    await otherTab.goto(`/checkout/confirm/recover?order=${latest.reference}`);
    await expect(otherTab.getByRole("region", { name: "Order summary" })).toContainText(
      "Current perfume",
    );
    await page.reload();
    await expect(page.getByRole("heading", { name: "Payment session ended" })).toBeVisible();
  } finally {
    await otherTab.close();
  }
});

test("Admin magic link allows image upload, stock conflict handling and cancellation", async ({
  page,
}) => {
  const product = await perfume("admin-amber", 1);
  const [variant] = product.variants;
  const customer = await db.customer.create({
    data: {
      name: "Synthetic Customer",
      whatsappNumber: "2348039999999",
      deliveryState: "Lagos",
      deliveryCity: "Ikeja",
      deliveryAddress: "2 Synthetic Street",
    },
  });
  const order = await db.order.create({
    data: {
      customerId: customer.id,
      reference: "JP-E2EADMIN",
      confirmationToken: randomUUID(),
      submissionKey: randomUUID(),
      subtotalMinor: 120_000,
      items: { create: { perfumeVariantId: variant.id, quantity: 1, unitPriceMinor: 120_000 } },
    },
  });

  await page.goto("/admin/login");
  await page.getByLabel("Email").fill(adminEmail);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByText(/secure sign-in link is on its way/)).toBeVisible();
  await followMagicLink(page, adminEmail);
  const callbackDestination = new URL(page.url());
  expect(callbackDestination.pathname, "Admin magic link callback destination").toBe("/admin");

  await test.step("preview, save, and reload an inherited delivery fee", async () => {
    await page.goto("/admin/orders");
    await page.getByRole("link", { name: "Delivery rates" }).click();
    await page.getByLabel("Group name").fill("Standard delivery");
    await page.getByLabel("Group rate in kobo").fill("300000");
    await page.getByRole("button", { name: "Save group", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("Delivery rates saved.");

    await page.getByLabel("Destination", { exact: true }).selectOption("FCT");
    await page.getByLabel("Assigned group").selectOption({ label: "Standard delivery" });
    await expect(page.getByText(/FCT will move from no group/)).toBeVisible();
    await page.getByRole("button", { name: "Save destination" }).click();
    const fctRow = page
      .getByRole("row")
      .filter({ has: page.getByRole("rowheader", { name: "FCT", exact: true }) });
    await expect(fctRow).toContainText("₦3,000");
    await page.reload();
    await expect(fctRow).toContainText("Standard delivery");
    await expect(fctRow).toContainText("₦3,000");
  });

  const editUrl = `/admin/perfumes/${product.id}`;
  await page.goto(editUrl);
  await page.locator('input[type="file"]').setInputFiles({
    name: "bottle.png",
    mimeType: "image/png",
    buffer: photo,
  });
  await page.getByLabel(/Alt text/i).fill("Synthetic bottle");
  await page
    .locator('button[type="submit"]')
    .filter({ hasText: /^Upload image$/ })
    .click();
  await expect.poll(() => db.perfumeImage.count({ where: { perfumeId: product.id } })).toBe(1);

  const storefront = await page.context().browser()!.newPage();
  try {
    await storefront.goto(`${origin}/perfumes/admin-amber`);
    const image = storefront.getByRole("img", { name: "Synthetic bottle" }).first();
    await expect(image).toBeVisible();
    await expect
      .poll(() => image.evaluate((img) => (img as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);
  } finally {
    await storefront.close();
  }

  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await db.perfumeVariant.update({ where: { id: variant.id }, data: { quantity: 0 } });
  await page.getByLabel("Quantity").fill("5");
  await page.getByRole("button", { name: "Save variant" }).click();
  await expect(page.getByRole("alert")).toContainText("Stock changed");
  await page.reload();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByLabel("Price (NGN)").fill("1500");
  await page.getByRole("button", { name: "Save variant" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await db.perfumeVariant.findUniqueOrThrow({ where: { id: variant.id } })).toMatchObject({
    quantity: 0,
    priceMinor: 150_000,
  });

  await page.goto(`/admin/orders/${order.reference}`);
  await page.getByRole("button", { name: "Cancel order", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel order" }).click();
  await expect(page.getByRole("button", { name: "Order cancelled" })).toBeDisabled();
  expect(await db.perfumeVariant.findUniqueOrThrow({ where: { id: variant.id } })).toMatchObject({
    quantity: 1,
  });
});

test("a signed-in non-Admin cannot open Admin or write private image objects", async ({ page }) => {
  const unprivileged = createClient(
    setting("NEXT_PUBLIC_SUPABASE_URL"),
    setting("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"),
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
  const otp = await unprivileged.auth.signInWithOtp({
    email: otherEmail,
    options: { emailRedirectTo: `${origin}/auth/confirm`, shouldCreateUser: false },
  });
  expect(Boolean(otp.error)).toBe(false);
  await followMagicLink(page, otherEmail);
  await page.goto("/admin/perfumes");
  await expect(page).toHaveURL(/\/admin\/login/);
  await page.goto("/admin/orders/delivery-rates");
  await expect(page).toHaveURL(/\/admin\/login/);

  const session = await unprivileged.auth.signInWithPassword({
    email: otherEmail,
    password: otherPassword,
  });
  expect(Boolean(session.data.session), "synthetic non-Admin authenticated with the provider").toBe(
    true,
  );
  const upload = await unprivileged.storage
    .from("perfume-images")
    .upload("perfumes/denied.png", photo, {
      contentType: "image/png",
    });
  expect(Boolean(upload.error), "private image write denied").toBe(true);
  expect(upload.data).toBeNull();
});
