CREATE TYPE "PaymentPurchaseStatus" AS ENUM (
  'PENDING',
  'PAYMENT_VERIFIED',
  'ALLOCATION_PENDING',
  'COMPLETED',
  'FAILED',
  'RECONCILIATION_REQUIRED'
);

CREATE TABLE "LearnovaPaymentPurchase" (
  "id" UUID NOT NULL,
  "studentProfileId" UUID NOT NULL,
  "packageCode" TEXT NOT NULL,
  "packageVersion" INTEGER NOT NULL,
  "amountMinor" INTEGER NOT NULL,
  "currency" TEXT NOT NULL,
  "paymentProvider" TEXT NOT NULL,
  "providerOrderId" TEXT NOT NULL,
  "providerPaymentId" TEXT,
  "status" "PaymentPurchaseStatus" NOT NULL DEFAULT 'PENDING',
  "qualaiPurchaseId" TEXT,
  "qualaiReceiptId" TEXT,
  "qualaiTransactionId" TEXT,
  "failureReason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "LearnovaPaymentPurchase_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "LearnovaPaymentPurchase_studentProfileId_fkey"
    FOREIGN KEY ("studentProfileId") REFERENCES "StudentProfile"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "LearnovaPaymentPurchase_amount_positive"
    CHECK ("amountMinor" > 0),
  CONSTRAINT "LearnovaPaymentPurchase_package_version_positive"
    CHECK ("packageVersion" > 0)
);

CREATE UNIQUE INDEX "LearnovaPaymentPurchase_qualaiPurchaseId_key"
  ON "LearnovaPaymentPurchase"("qualaiPurchaseId")
  WHERE "qualaiPurchaseId" IS NOT NULL;
CREATE UNIQUE INDEX "LearnovaPaymentPurchase_studentProfileId_providerOrderId_key"
  ON "LearnovaPaymentPurchase"("studentProfileId", "providerOrderId");
CREATE INDEX "LearnovaPaymentPurchase_studentProfileId_createdAt_idx"
  ON "LearnovaPaymentPurchase"("studentProfileId", "createdAt");
CREATE INDEX "LearnovaPaymentPurchase_status_updatedAt_idx"
  ON "LearnovaPaymentPurchase"("status", "updatedAt");
