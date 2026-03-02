-- CreateTable
CREATE TABLE "support_donations" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'usd',
    "stripePaymentIntentId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_donations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "support_donations_stripePaymentIntentId_key" ON "support_donations"("stripePaymentIntentId");

-- CreateIndex
CREATE INDEX "support_donations_userId_idx" ON "support_donations"("userId");

-- CreateIndex
CREATE INDEX "support_donations_createdAt_idx" ON "support_donations"("createdAt");

-- CreateIndex
CREATE INDEX "support_donations_stripePaymentIntentId_idx" ON "support_donations"("stripePaymentIntentId");

-- AddForeignKey
ALTER TABLE "support_donations" ADD CONSTRAINT "support_donations_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
