-- Existing players and console signups should not receive the first-login guide.
ALTER TABLE "users" ADD COLUMN "fcMobileWelcomePending" BOOLEAN NOT NULL DEFAULT false;
