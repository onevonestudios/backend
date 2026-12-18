-- Coin economy: ledger accounts, postings, VAS rails, and cents → coins.

-- Wallet transaction types for the coin ledger
ALTER TYPE "WalletTransactionType" ADD VALUE IF NOT EXISTS 'MINT';
ALTER TYPE "WalletTransactionType" ADD VALUE IF NOT EXISTS 'ENTRY';
ALTER TYPE "WalletTransactionType" ADD VALUE IF NOT EXISTS 'PRIZE';
ALTER TYPE "WalletTransactionType" ADD VALUE IF NOT EXISTS 'ESCROW_SURPLUS';
ALTER TYPE "WalletTransactionType" ADD VALUE IF NOT EXISTS 'CONVERSION';

-- New enums
CREATE TYPE "CoinAccountKind" AS ENUM ('USER', 'ESCROW', 'HOUSE', 'ISSUED');
CREATE TYPE "CoinPostingType" AS ENUM (
  'MINT',
  'ENTRY',
  'PRIZE',
  'ESCROW_SURPLUS',
  'CONVERSION',
  'REFUND',
  'HOUSE_PREFUND',
  'MARKETPLACE_SALE',
  'MARKETPLACE_FEE',
  'ADJUSTMENT'
);
CREATE TYPE "VasSubscriptionStatus" AS ENUM ('PENDING_CONFIRMATION', 'ACTIVE', 'STOPPED');
CREATE TYPE "VasSeasonStatus" AS ENUM ('DRAFT', 'OPEN', 'COMPLETED');
CREATE TYPE "CoinCompetitionType" AS ENUM ('LEAGUE', 'CHAMPIONS_LEAGUE', 'VAS_SEASON');

-- User wallet: spendable coins
ALTER TABLE "user_wallets" RENAME COLUMN "balanceCents" TO "balanceCoins";

-- Wallet transactions
ALTER TABLE "wallet_transactions" RENAME COLUMN "amountCents" TO "amountCoins";
ALTER TABLE "wallet_transactions" RENAME COLUMN "balanceCentsAfter" TO "balanceCoinsAfter";

-- Withdrawals become coin conversions paid in naira (kobo)
ALTER TABLE "withdrawal_requests" RENAME COLUMN "amountCents" TO "amountCoins";
ALTER TABLE "withdrawal_requests" ADD COLUMN "payoutKobo" INTEGER NOT NULL DEFAULT 0;

-- Season / league / CL prices
ALTER TABLE "season_tiers" RENAME COLUMN "entryFeeCents" TO "entryFeeCoins";
ALTER TABLE "season_tiers" RENAME COLUMN "grandPrizeCents" TO "grandPrizeCoins";
ALTER TABLE "season_tiers" ALTER COLUMN "currency" SET DEFAULT 'COIN';

ALTER TABLE "leagues" RENAME COLUMN "entryFeeCentsAtCreation" TO "entryFeeCoinsAtCreation";
ALTER TABLE "leagues" RENAME COLUMN "grandPrizeCentsAtCreation" TO "grandPrizeCoinsAtCreation";

ALTER TABLE "champions_leagues" RENAME COLUMN "grandPrizeCents" TO "grandPrizeCoins";

-- Promotional cards
ALTER TABLE "promotional_card_marketplace_rates" RENAME COLUMN "referencePriceCents" TO "referencePriceCoins";
ALTER TABLE "promotional_card_store_skus" RENAME COLUMN "priceCents" TO "priceCoins";
ALTER TABLE "promotional_card_store_skus" ALTER COLUMN "currency" SET DEFAULT 'COIN';
ALTER TABLE "promotional_card_store_orders" RENAME COLUMN "amountCents" TO "amountCoins";
ALTER TABLE "promotional_card_store_orders" ALTER COLUMN "currency" SET DEFAULT 'COIN';
ALTER TABLE "promotional_card_instances" RENAME COLUMN "valueCents" TO "valueCoins";
ALTER TABLE "promotional_card_instances" ALTER COLUMN "currency" SET DEFAULT 'COIN';
ALTER TABLE "promotional_card_marketplace_listings" RENAME COLUMN "priceCents" TO "priceCoins";
ALTER TABLE "promotional_card_marketplace_listings" RENAME COLUMN "platformFeeCents" TO "platformFeeCoins";
ALTER TABLE "promotional_card_marketplace_listings" ALTER COLUMN "currency" SET DEFAULT 'COIN';

-- Ledger
CREATE TABLE "coin_accounts" (
    "id" TEXT NOT NULL,
    "kind" "CoinAccountKind" NOT NULL,
    "ownerKey" TEXT NOT NULL,
    "userId" TEXT,
    "competitionType" "CoinCompetitionType",
    "competitionId" TEXT,
    "balanceCoins" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "coin_accounts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "coin_accounts_ownerKey_key" ON "coin_accounts"("ownerKey");
CREATE INDEX "coin_accounts_kind_idx" ON "coin_accounts"("kind");
CREATE INDEX "coin_accounts_userId_idx" ON "coin_accounts"("userId");
CREATE INDEX "coin_accounts_competitionType_competitionId_idx" ON "coin_accounts"("competitionType", "competitionId");

ALTER TABLE "coin_accounts" ADD CONSTRAINT "coin_accounts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "coin_postings" (
    "id" TEXT NOT NULL,
    "type" "CoinPostingType" NOT NULL,
    "amountCoins" INTEGER NOT NULL,
    "fromAccountId" TEXT NOT NULL,
    "toAccountId" TEXT NOT NULL,
    "fromBalanceAfter" INTEGER NOT NULL,
    "toBalanceAfter" INTEGER NOT NULL,
    "referenceType" TEXT,
    "referenceId" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "coin_postings_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "coin_postings_fromAccountId_idx" ON "coin_postings"("fromAccountId");
CREATE INDEX "coin_postings_toAccountId_idx" ON "coin_postings"("toAccountId");
CREATE INDEX "coin_postings_type_idx" ON "coin_postings"("type");
CREATE INDEX "coin_postings_referenceType_referenceId_idx" ON "coin_postings"("referenceType", "referenceId");
CREATE INDEX "coin_postings_createdAt_idx" ON "coin_postings"("createdAt");

ALTER TABLE "coin_postings" ADD CONSTRAINT "coin_postings_fromAccountId_fkey" FOREIGN KEY ("fromAccountId") REFERENCES "coin_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "coin_postings" ADD CONSTRAINT "coin_postings_toAccountId_fkey" FOREIGN KEY ("toAccountId") REFERENCES "coin_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- VAS
CREATE TABLE "vas_seasons" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "dailyEntryCoins" INTEGER NOT NULL,
    "grandPrizeCoins" INTEGER NOT NULL DEFAULT 0,
    "qualifierDays" INTEGER NOT NULL DEFAULT 7,
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "status" "VasSeasonStatus" NOT NULL DEFAULT 'DRAFT',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vas_seasons_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "vas_seasons_status_idx" ON "vas_seasons"("status");

CREATE TABLE "vas_subscriptions" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "vasSeasonId" TEXT NOT NULL,
    "msisdn" TEXT,
    "status" "VasSubscriptionStatus" NOT NULL DEFAULT 'PENDING_CONFIRMATION',
    "confirmedAt" TIMESTAMP(3),
    "stoppedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vas_subscriptions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "vas_subscriptions_userId_vasSeasonId_key" ON "vas_subscriptions"("userId", "vasSeasonId");
CREATE INDEX "vas_subscriptions_vasSeasonId_idx" ON "vas_subscriptions"("vasSeasonId");
CREATE INDEX "vas_subscriptions_status_idx" ON "vas_subscriptions"("status");

ALTER TABLE "vas_subscriptions" ADD CONSTRAINT "vas_subscriptions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vas_subscriptions" ADD CONSTRAINT "vas_subscriptions_vasSeasonId_fkey" FOREIGN KEY ("vasSeasonId") REFERENCES "vas_seasons"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "vas_charges" (
    "id" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "billedKobo" INTEGER NOT NULL,
    "netShareKobo" INTEGER NOT NULL,
    "mintedCoins" INTEGER NOT NULL,
    "entryDebited" BOOLEAN NOT NULL DEFAULT false,
    "qualified" BOOLEAN NOT NULL DEFAULT false,
    "day" DATE NOT NULL,
    "aggregatorRef" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vas_charges_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "vas_charges_aggregatorRef_key" ON "vas_charges"("aggregatorRef");
CREATE UNIQUE INDEX "vas_charges_subscriptionId_day_key" ON "vas_charges"("subscriptionId", "day");
CREATE INDEX "vas_charges_day_idx" ON "vas_charges"("day");

ALTER TABLE "vas_charges" ADD CONSTRAINT "vas_charges_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "vas_subscriptions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
