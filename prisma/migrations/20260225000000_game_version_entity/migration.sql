-- CreateTable
CREATE TABLE "game_versions" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "order" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "game_versions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "game_versions_code_key" ON "game_versions"("code");

-- CreateIndex
CREATE INDEX "game_versions_isActive_idx" ON "game_versions"("isActive");

-- Game version rows: seeded via `prisma db seed` → `seedGameVersions` (prisma/seeder/game-versions.seeder.ts)

-- Alter columns from enum to varchar (preserve existing values as text)
ALTER TABLE "leagues" ALTER COLUMN "gameVersion" TYPE TEXT USING "gameVersion"::text;
ALTER TABLE "profiles" ALTER COLUMN "preferredGameVersion" TYPE TEXT USING "preferredGameVersion"::text;
ALTER TABLE "gaming_platform_links" ALTER COLUMN "gameVersion" TYPE TEXT USING "gameVersion"::text;
ALTER TABLE "skill_verifications" ALTER COLUMN "gameVersion" TYPE TEXT USING "gameVersion"::text;

-- Drop enum
DROP TYPE "GameVersion";
