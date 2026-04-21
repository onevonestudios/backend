/*
  Warnings:

  - Added the required column `preferredVersion` to the `pilot_applications` table without a default value. This is not possible if the table is not empty.

*/
-- AlterTable
ALTER TABLE "pilot_applications" ADD COLUMN     "preferredVersion" TEXT NOT NULL;
