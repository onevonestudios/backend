/*
  Warnings:

  - You are about to drop the column `version` on the `user_wallets` table. All the data in the column will be lost.

*/
-- AlterTable
ALTER TABLE "user_wallets" DROP COLUMN IF EXISTS "version";
