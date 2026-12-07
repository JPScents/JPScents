ALTER TABLE "PaymentAttempt"
  ADD COLUMN "verifiedUnpaidStatus" TEXT,
  ADD CONSTRAINT "PaymentAttempt_verified_unpaid_closure_check" CHECK (
    "verifiedUnpaidStatus" IS NULL OR (
      "verifiedUnpaidStatus" IN ('failed', 'abandoned')
      AND "publishedAt" IS NOT NULL
      AND "closedAt" IS NOT NULL
    )
  );
