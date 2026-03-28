-- CreateEnum
CREATE TYPE "PromotionalCardOwnershipEventType" AS ENUM ('MINT', 'TRANSFER', 'LIST', 'DELIST', 'RESERVE', 'RELEASE_RESERVE', 'CONSUME');

-- AlterTable
ALTER TABLE "promotional_card_marketplace_listings" ADD COLUMN "checkoutReservedUntil" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "promotional_card_ownership_events" (
    "id" TEXT NOT NULL,
    "instanceId" TEXT NOT NULL,
    "type" "PromotionalCardOwnershipEventType" NOT NULL,
    "fromUserId" TEXT,
    "toUserId" TEXT,
    "stripePaymentIntentId" TEXT,
    "storeOrderId" TEXT,
    "marketplaceListingId" TEXT,
    "leagueRegistrationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "promotional_card_ownership_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "promotional_card_ownership_events_instanceId_idx" ON "promotional_card_ownership_events"("instanceId");

-- CreateIndex
CREATE INDEX "promotional_card_ownership_events_createdAt_idx" ON "promotional_card_ownership_events"("createdAt");

-- AddForeignKey
ALTER TABLE "promotional_card_ownership_events" ADD CONSTRAINT "promotional_card_ownership_events_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "promotional_card_instances"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotional_card_ownership_events" ADD CONSTRAINT "promotional_card_ownership_events_fromUserId_fkey" FOREIGN KEY ("fromUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotional_card_ownership_events" ADD CONSTRAINT "promotional_card_ownership_events_toUserId_fkey" FOREIGN KEY ("toUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
