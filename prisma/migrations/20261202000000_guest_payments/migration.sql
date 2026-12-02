CREATE TYPE "PaymentMode" AS ENUM ('TEST', 'LIVE');
CREATE TYPE "PaymentIssue" AS ENUM ('AMOUNT_OR_CURRENCY', 'PAYMENT_TIME', 'REVERSAL', 'PAYMENT_REVIEW', 'HOLD_RELEASED', 'DUPLICATE');
CREATE TYPE "RefundState" AS ENUM ('UNCHECKED', 'UNAVAILABLE', 'NONE', 'PENDING', 'PARTIAL', 'PROCESSED');

CREATE TABLE "DeliveryRatePolicy" (
  "id" INTEGER PRIMARY KEY CHECK ("id" = 1),
  "version" INTEGER NOT NULL DEFAULT 1 CHECK ("version" > 0)
);
INSERT INTO "DeliveryRatePolicy" ("id") VALUES (1);

CREATE TABLE "DeliveryRateGroup" (
  "id" UUID PRIMARY KEY,
  "name" TEXT NOT NULL,
  "feeMinor" INTEGER NOT NULL CHECK ("feeMinor" >= 0)
);
CREATE UNIQUE INDEX "DeliveryRateGroup_name_key" ON "DeliveryRateGroup" ("name");

CREATE TABLE "DeliveryStateRate" (
  "state" TEXT PRIMARY KEY CHECK ("state" IN (
    'Abia', 'Adamawa', 'Akwa Ibom', 'Anambra', 'Bauchi', 'Bayelsa', 'Benue', 'Borno',
    'Cross River', 'Delta', 'Ebonyi', 'Edo', 'Ekiti', 'Enugu', 'FCT', 'Gombe', 'Imo',
    'Jigawa', 'Kaduna', 'Kano', 'Katsina', 'Kebbi', 'Kogi', 'Kwara', 'Lagos', 'Nasarawa',
    'Niger', 'Ogun', 'Ondo', 'Osun', 'Oyo', 'Plateau', 'Rivers', 'Sokoto', 'Taraba',
    'Yobe', 'Zamfara'
  )),
  "groupId" UUID REFERENCES "DeliveryRateGroup"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "overrideMinor" INTEGER CHECK ("overrideMinor" >= 0)
);
CREATE INDEX "DeliveryStateRate_groupId_idx" ON "DeliveryStateRate" ("groupId");

CREATE TABLE "OnlineCheckout" (
  "orderId" UUID PRIMARY KEY REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "browserHash" TEXT NOT NULL,
  "deliveryFeeMinor" INTEGER NOT NULL CHECK ("deliveryFeeMinor" >= 0),
  "totalMinor" INTEGER NOT NULL CHECK ("totalMinor" >= "deliveryFeeMinor"),
  "mode" "PaymentMode" NOT NULL,
  "initializeBy" TIMESTAMP(3) NOT NULL,
  "paymentCutoff" TIMESTAMP(3) NOT NULL,
  "holdUntil" TIMESTAMP(3) NOT NULL,
  "followUpUntil" TIMESTAMP(3) NOT NULL,
  "unpaidClosureStatus" TEXT NOT NULL CHECK ("unpaidClosureStatus" IN ('failed', 'abandoned')),
  "captureClosesSession" BOOLEAN NOT NULL,
  "fulfilmentHeldAt" TIMESTAMP(3),
  "fulfilmentHeldBy" TEXT,
  "stockConfirmedBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ("initializeBy" < "paymentCutoff" AND "paymentCutoff" < "holdUntil" AND "holdUntil" < "followUpUntil")
);
CREATE INDEX "OnlineCheckout_browserHash_createdAt_idx" ON "OnlineCheckout" ("browserHash", "createdAt");
CREATE INDEX "OnlineCheckout_holdUntil_idx" ON "OnlineCheckout" ("holdUntil");

CREATE TABLE "PaymentAttempt" (
  "id" UUID PRIMARY KEY,
  "orderId" UUID NOT NULL REFERENCES "OnlineCheckout"("orderId") ON DELETE RESTRICT ON UPDATE CASCADE,
  "reference" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "initializingAt" TIMESTAMP(3),
  "retiredAt" TIMESTAMP(3),
  "publishedAt" TIMESTAMP(3),
  "hostedUrl" TEXT,
  "nextCheckAt" TIMESTAMP(3),
  "verificationVersion" INTEGER NOT NULL DEFAULT 0,
  "verificationLeaseUntil" TIMESTAMP(3),
  "closedAt" TIMESTAMP(3),
  "refundCheckPending" BOOLEAN NOT NULL DEFAULT false,
  "paymentUncertain" BOOLEAN NOT NULL DEFAULT false,
  "resumeBlocked" BOOLEAN NOT NULL DEFAULT false,
  CHECK (("publishedAt" IS NULL) = ("hostedUrl" IS NULL)),
  CHECK ("publishedAt" IS NULL OR "retiredAt" IS NULL)
);
CREATE UNIQUE INDEX "PaymentAttempt_reference_key" ON "PaymentAttempt" ("reference");
CREATE INDEX "PaymentAttempt_orderId_idx" ON "PaymentAttempt" ("orderId");
CREATE INDEX "PaymentAttempt_nextCheckAt_idx" ON "PaymentAttempt" ("nextCheckAt");
CREATE UNIQUE INDEX "PaymentAttempt_current_order" ON "PaymentAttempt" ("orderId")
  WHERE "retiredAt" IS NULL;

CREATE TABLE "PaymentCapture" (
  "id" UUID PRIMARY KEY,
  "attemptId" UUID NOT NULL REFERENCES "PaymentAttempt"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "providerTransactionId" TEXT NOT NULL,
  "mode" "PaymentMode" NOT NULL,
  "amountMinor" BIGINT NOT NULL CHECK ("amountMinor" >= 0),
  "currency" TEXT NOT NULL,
  "paidAt" TIMESTAMP(3),
  "verifiedAt" TIMESTAMP(3) NOT NULL,
  "issue" "PaymentIssue",
  "refundState" "RefundState" NOT NULL DEFAULT 'UNCHECKED',
  "refundCheckedAt" TIMESTAMP(3),
  "providerRefundId" TEXT,
  "refundVerifiedAt" TIMESTAMP(3),
  CHECK ("refundState" <> 'PROCESSED' OR ("providerRefundId" IS NOT NULL AND "refundVerifiedAt" IS NOT NULL))
);
CREATE UNIQUE INDEX "PaymentCapture_mode_providerTransactionId_key" ON "PaymentCapture" ("mode", "providerTransactionId");
CREATE INDEX "PaymentCapture_attemptId_idx" ON "PaymentCapture" ("attemptId");

CREATE TABLE "PaymentChargeSignal" (
  "attemptId" UUID NOT NULL REFERENCES "PaymentAttempt"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "providerTransactionId" TEXT NOT NULL,
  "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastCheckedAt" TIMESTAMP(3),
  "processedAt" TIMESTAMP(3),
  PRIMARY KEY ("attemptId", "providerTransactionId")
);

CREATE TABLE "PaymentSweep" (
  "id" INTEGER PRIMARY KEY CHECK ("id" = 1),
  "completedAt" TIMESTAMP(3) NOT NULL,
  "oldestUnresolvedAt" TIMESTAMP(3)
);

REVOKE ALL ON TABLE "DeliveryRatePolicy", "DeliveryRateGroup", "DeliveryStateRate",
  "OnlineCheckout", "PaymentAttempt", "PaymentCapture", "PaymentChargeSignal", "PaymentSweep" FROM PUBLIC, anon, authenticated;

ALTER TABLE "DeliveryRatePolicy" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "DeliveryRatePolicy" FORCE ROW LEVEL SECURITY;
ALTER TABLE "DeliveryRateGroup" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "DeliveryRateGroup" FORCE ROW LEVEL SECURITY;
ALTER TABLE "DeliveryStateRate" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "DeliveryStateRate" FORCE ROW LEVEL SECURITY;
ALTER TABLE "OnlineCheckout" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "OnlineCheckout" FORCE ROW LEVEL SECURITY;
ALTER TABLE "PaymentAttempt" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PaymentAttempt" FORCE ROW LEVEL SECURITY;
ALTER TABLE "PaymentCapture" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PaymentCapture" FORCE ROW LEVEL SECURITY;
ALTER TABLE "PaymentChargeSignal" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PaymentChargeSignal" FORCE ROW LEVEL SECURITY;
ALTER TABLE "PaymentSweep" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PaymentSweep" FORCE ROW LEVEL SECURITY;
