-- CreateEnum
CREATE TYPE "AiTutorConversationStatus" AS ENUM ('ACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "AiTutorMessageRole" AS ENUM ('USER', 'ASSISTANT');

-- CreateEnum
CREATE TYPE "AiTutorUsageStatus" AS ENUM ('RESERVED', 'COMPLETED', 'FAILED', 'RECONCILIATION_REQUIRED');

-- CreateEnum
CREATE TYPE "StudentCreditTransactionType" AS ENUM ('PURCHASE', 'RESERVE', 'CHARGE', 'RELEASE', 'REFUND', 'ADJUSTMENT');

-- CreateTable
CREATE TABLE "AiTutorConversation" (
    "id" UUID NOT NULL,
    "studentProfileId" UUID NOT NULL,
    "title" TEXT,
    "status" "AiTutorConversationStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiTutorConversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiTutorMessage" (
    "id" UUID NOT NULL,
    "conversationId" UUID NOT NULL,
    "role" "AiTutorMessageRole" NOT NULL,
    "content" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiTutorMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiTutorUsage" (
    "id" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "conversationId" UUID NOT NULL,
    "studentProfileId" UUID NOT NULL,
    "status" "AiTutorUsageStatus" NOT NULL DEFAULT 'RESERVED',
    "model" TEXT,
    "promptTokens" INTEGER,
    "completionTokens" INTEGER,
    "totalTokens" INTEGER,
    "creditsCharged" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiTutorUsage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StudentCreditWallet" (
    "id" UUID NOT NULL,
    "studentProfileId" UUID NOT NULL,
    "availableCredits" INTEGER NOT NULL DEFAULT 0,
    "reservedCredits" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StudentCreditWallet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StudentCreditTransaction" (
    "id" UUID NOT NULL,
    "walletId" UUID NOT NULL,
    "usageId" UUID,
    "type" "StudentCreditTransactionType" NOT NULL,
    "amount" INTEGER NOT NULL,
    "externalReference" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StudentCreditTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AiTutorConversation_studentProfileId_updatedAt_idx" ON "AiTutorConversation"("studentProfileId", "updatedAt");

-- CreateIndex
CREATE INDEX "AiTutorMessage_conversationId_createdAt_id_idx" ON "AiTutorMessage"("conversationId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "AiTutorUsage_requestId_key" ON "AiTutorUsage"("requestId");

-- CreateIndex
CREATE INDEX "AiTutorUsage_studentProfileId_createdAt_idx" ON "AiTutorUsage"("studentProfileId", "createdAt");

-- CreateIndex
CREATE INDEX "AiTutorUsage_conversationId_createdAt_idx" ON "AiTutorUsage"("conversationId", "createdAt");

-- CreateIndex
CREATE INDEX "AiTutorUsage_status_createdAt_idx" ON "AiTutorUsage"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "StudentCreditWallet_studentProfileId_key" ON "StudentCreditWallet"("studentProfileId");

-- CreateIndex
CREATE UNIQUE INDEX "StudentCreditTransaction_externalReference_key" ON "StudentCreditTransaction"("externalReference");

-- CreateIndex
CREATE INDEX "StudentCreditTransaction_walletId_createdAt_idx" ON "StudentCreditTransaction"("walletId", "createdAt");

-- CreateIndex
CREATE INDEX "StudentCreditTransaction_usageId_idx" ON "StudentCreditTransaction"("usageId");

-- CreateIndex
CREATE INDEX "StudentCreditTransaction_type_createdAt_idx" ON "StudentCreditTransaction"("type", "createdAt");

-- AddForeignKey
ALTER TABLE "AiTutorConversation" ADD CONSTRAINT "AiTutorConversation_studentProfileId_fkey" FOREIGN KEY ("studentProfileId") REFERENCES "StudentProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiTutorMessage" ADD CONSTRAINT "AiTutorMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "AiTutorConversation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiTutorUsage" ADD CONSTRAINT "AiTutorUsage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "AiTutorConversation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiTutorUsage" ADD CONSTRAINT "AiTutorUsage_studentProfileId_fkey" FOREIGN KEY ("studentProfileId") REFERENCES "StudentProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudentCreditWallet" ADD CONSTRAINT "StudentCreditWallet_studentProfileId_fkey" FOREIGN KEY ("studentProfileId") REFERENCES "StudentProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudentCreditTransaction" ADD CONSTRAINT "StudentCreditTransaction_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "StudentCreditWallet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudentCreditTransaction" ADD CONSTRAINT "StudentCreditTransaction_usageId_fkey" FOREIGN KEY ("usageId") REFERENCES "AiTutorUsage"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AI Tutor billing integrity constraints

ALTER TABLE "StudentCreditWallet"
ADD CONSTRAINT "StudentCreditWallet_availableCredits_check"
CHECK ("availableCredits" >= 0);

ALTER TABLE "StudentCreditWallet"
ADD CONSTRAINT "StudentCreditWallet_reservedCredits_check"
CHECK ("reservedCredits" >= 0);

ALTER TABLE "StudentCreditTransaction"
ADD CONSTRAINT "StudentCreditTransaction_amount_check"
CHECK ("amount" > 0);

ALTER TABLE "AiTutorUsage"
ADD CONSTRAINT "AiTutorUsage_creditsCharged_check"
CHECK ("creditsCharged" >= 0);

ALTER TABLE "AiTutorUsage"
ADD CONSTRAINT "AiTutorUsage_tokenCounts_check"
CHECK (
    ("promptTokens" IS NULL OR "promptTokens" >= 0)
    AND ("completionTokens" IS NULL OR "completionTokens" >= 0)
    AND ("totalTokens" IS NULL OR "totalTokens" >= 0)
);
