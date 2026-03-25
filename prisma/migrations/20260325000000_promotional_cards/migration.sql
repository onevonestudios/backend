-- CreateEnum
CREATE TYPE "PromotionalCardInstanceStatus" AS ENUM ('OWNED', 'RESERVED', 'LISTED', 'CONSUMED', 'VOIDED');

-- CreateEnum
CREATE TYPE "PromotionalCardProvenance" AS ENUM ('EARNED', 'PURCHASED_STORE', 'PURCHASED_MARKETPLACE');

-- CreateEnum
CREATE TYPE "PromotionalCardListingStatus" AS ENUM ('ACTIVE', 'SOLD', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PromotionalCardStoreOrderStatus" AS ENUM ('PENDING', 'SUCCEEDED', 'FAILED');

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'PROMOTIONAL_CARD_EARNED';

-- AlterEnum
ALTER TYPE "WalletTransactionType" ADD VALUE 'MARKETPLACE_SELL_CREDIT';

-- AlterTable
ALTER TABLE "leagues" ADD COLUMN "requiresPromotionalCard" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "league_registrations" ADD COLUMN "promotionalCardInstanceId" TEXT;

-- CreateTable
CREATE TABLE "promotional_card_catalog" (
    "id" TEXT NOT NULL,
    "skillTier" "SkillTier" NOT NULL,
    "tierType" "TierType" NOT NULL,
    "label" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "promotional_card_catalog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promotional_card_store_skus" (
    "id" TEXT NOT NULL,
    "catalogId" TEXT NOT NULL,
    "priceCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'usd',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "promotional_card_store_skus_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promotional_card_store_orders" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "skuId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'usd',
    "status" "PromotionalCardStoreOrderStatus" NOT NULL DEFAULT 'PENDING',
    "stripePaymentIntentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "promotional_card_store_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promotional_card_instances" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "catalogId" TEXT NOT NULL,
    "skillTier" "SkillTier" NOT NULL,
    "tierType" "TierType" NOT NULL,
    "valueCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "status" "PromotionalCardInstanceStatus" NOT NULL DEFAULT 'OWNED',
    "provenance" "PromotionalCardProvenance" NOT NULL,
    "sourceLeagueSeasonId" TEXT,
    "sourceLeagueId" TEXT,
    "seasonIdForValue" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "promotional_card_instances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promotional_card_marketplace_listings" (
    "id" TEXT NOT NULL,
    "cardInstanceId" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "buyerId" TEXT,
    "priceCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'usd',
    "status" "PromotionalCardListingStatus" NOT NULL DEFAULT 'ACTIVE',
    "stripePaymentIntentId" TEXT,
    "platformFeeCents" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "soldAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),

    CONSTRAINT "promotional_card_marketplace_listings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "promotional_card_catalog_skillTier_tierType_key" ON "promotional_card_catalog"("skillTier", "tierType");

-- CreateIndex
CREATE INDEX "promotional_card_store_skus_catalogId_idx" ON "promotional_card_store_skus"("catalogId");

-- CreateIndex
CREATE UNIQUE INDEX "promotional_card_store_orders_stripePaymentIntentId_key" ON "promotional_card_store_orders"("stripePaymentIntentId");

-- CreateIndex
CREATE INDEX "promotional_card_store_orders_userId_idx" ON "promotional_card_store_orders"("userId");

-- CreateIndex
CREATE INDEX "promotional_card_store_orders_skuId_idx" ON "promotional_card_store_orders"("skuId");

-- CreateIndex
CREATE UNIQUE INDEX "promotional_card_instances_userId_sourceLeagueSeasonId_key" ON "promotional_card_instances"("userId", "sourceLeagueSeasonId");

-- CreateIndex
CREATE INDEX "promotional_card_instances_userId_idx" ON "promotional_card_instances"("userId");

-- CreateIndex
CREATE INDEX "promotional_card_instances_status_idx" ON "promotional_card_instances"("status");

-- CreateIndex
CREATE INDEX "promotional_card_instances_catalogId_idx" ON "promotional_card_instances"("catalogId");

-- CreateIndex
CREATE INDEX "promotional_card_instances_sourceLeagueSeasonId_idx" ON "promotional_card_instances"("sourceLeagueSeasonId");

-- CreateIndex
CREATE UNIQUE INDEX "promotional_card_marketplace_listings_cardInstanceId_key" ON "promotional_card_marketplace_listings"("cardInstanceId");

-- CreateIndex
CREATE UNIQUE INDEX "promotional_card_marketplace_listings_stripePaymentIntentId_key" ON "promotional_card_marketplace_listings"("stripePaymentIntentId");

-- CreateIndex
CREATE INDEX "promotional_card_marketplace_listings_sellerId_idx" ON "promotional_card_marketplace_listings"("sellerId");

-- CreateIndex
CREATE INDEX "promotional_card_marketplace_listings_status_idx" ON "promotional_card_marketplace_listings"("status");

-- CreateIndex
CREATE UNIQUE INDEX "league_registrations_promotionalCardInstanceId_key" ON "league_registrations"("promotionalCardInstanceId");

-- AddForeignKey
ALTER TABLE "league_registrations" ADD CONSTRAINT "league_registrations_promotionalCardInstanceId_fkey" FOREIGN KEY ("promotionalCardInstanceId") REFERENCES "promotional_card_instances"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotional_card_store_skus" ADD CONSTRAINT "promotional_card_store_skus_catalogId_fkey" FOREIGN KEY ("catalogId") REFERENCES "promotional_card_catalog"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotional_card_store_orders" ADD CONSTRAINT "promotional_card_store_orders_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotional_card_store_orders" ADD CONSTRAINT "promotional_card_store_orders_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "promotional_card_store_skus"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotional_card_instances" ADD CONSTRAINT "promotional_card_instances_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotional_card_instances" ADD CONSTRAINT "promotional_card_instances_catalogId_fkey" FOREIGN KEY ("catalogId") REFERENCES "promotional_card_catalog"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotional_card_instances" ADD CONSTRAINT "promotional_card_instances_sourceLeagueSeasonId_fkey" FOREIGN KEY ("sourceLeagueSeasonId") REFERENCES "league_seasons"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotional_card_marketplace_listings" ADD CONSTRAINT "promotional_card_marketplace_listings_cardInstanceId_fkey" FOREIGN KEY ("cardInstanceId") REFERENCES "promotional_card_instances"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotional_card_marketplace_listings" ADD CONSTRAINT "promotional_card_marketplace_listings_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotional_card_marketplace_listings" ADD CONSTRAINT "promotional_card_marketplace_listings_buyerId_fkey" FOREIGN KEY ("buyerId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
