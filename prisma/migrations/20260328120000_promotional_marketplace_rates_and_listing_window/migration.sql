-- CreateTable
CREATE TABLE "promotional_card_marketplace_rates" (
    "id" TEXT NOT NULL,
    "catalogId" TEXT NOT NULL,
    "referencePriceCents" INTEGER NOT NULL,
    "listingMarginBps" INTEGER NOT NULL DEFAULT 1000,
    "maxListingWindowHours" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "promotional_card_marketplace_rates_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "promotional_card_marketplace_rates_catalogId_key" ON "promotional_card_marketplace_rates"("catalogId");

ALTER TABLE "promotional_card_marketplace_rates" ADD CONSTRAINT "promotional_card_marketplace_rates_catalogId_fkey" FOREIGN KEY ("catalogId") REFERENCES "promotional_card_catalog"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE "promotional_card_marketplace_listings" ADD COLUMN "listingEndsAt" TIMESTAMP(3);

CREATE INDEX "promotional_card_marketplace_listings_listingEndsAt_idx" ON "promotional_card_marketplace_listings"("listingEndsAt");

-- Initial marketplace rate rows per catalog: run `prisma db seed` → `seedPromotionalMarketplaceRates` in prisma/seeder/promotional-cards.seeder.ts
