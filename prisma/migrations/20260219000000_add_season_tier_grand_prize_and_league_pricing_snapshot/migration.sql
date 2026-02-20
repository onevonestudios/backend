-- AlterTable
ALTER TABLE "season_tiers" ADD COLUMN "grandPrizeCents" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "leagues" ADD COLUMN "entryFeeCentsAtCreation" INTEGER,
ADD COLUMN "grandPrizeCentsAtCreation" INTEGER;
