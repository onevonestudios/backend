CREATE TABLE "mobile_practice_sessions" (
  "evidenceMode" "MobileEvidenceMode" NOT NULL DEFAULT 'PRIVATE_RECORDING' CHECK ("evidenceMode" = 'PRIVATE_RECORDING'),
  "id" TEXT PRIMARY KEY,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "playerAId" TEXT NOT NULL,
  "playerBId" TEXT,
  "nameA" TEXT,
  "nameB" TEXT,
  "consentA" BOOLEAN NOT NULL DEFAULT false,
  "consentB" BOOLEAN NOT NULL DEFAULT false,
  "recorderId" TEXT,
  "challenge" TEXT,
  "invite" TEXT,
  "readyA" BOOLEAN NOT NULL DEFAULT false,
  "readyB" BOOLEAN NOT NULL DEFAULT false,
  "startedAt" TIMESTAMP(3),
  "endedAt" TIMESTAMP(3),
  "reportA" JSONB,
  "reportB" JSONB,
  "uploadId" TEXT,
  "uploadedBytes" INTEGER NOT NULL DEFAULT 0,
  "totalBytes" INTEGER NOT NULL DEFAULT 0,
  "submittedAt" TIMESTAMP(3),
  "dismissedA" BOOLEAN NOT NULL DEFAULT false,
  "dismissedB" BOOLEAN NOT NULL DEFAULT false,
  "sha256" TEXT,
  "duplicate" BOOLEAN NOT NULL DEFAULT false,
  "analysis" JSONB,
  CHECK ("playerAId" <> "playerBId")
);

CREATE INDEX "mobile_practice_sessions_playerAId_expiresAt_idx" ON "mobile_practice_sessions" ("playerAId","expiresAt");
CREATE INDEX "mobile_practice_sessions_playerBId_expiresAt_idx" ON "mobile_practice_sessions" ("playerBId","expiresAt");
CREATE INDEX "mobile_practice_sessions_expiresAt_idx" ON "mobile_practice_sessions" ("expiresAt");
CREATE INDEX "mobile_practice_sessions_sha256_idx" ON "mobile_practice_sessions" ("sha256");

CREATE TABLE "mobile_practice_labels" (
  "sessionId" TEXT NOT NULL REFERENCES "mobile_practice_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "reviewerId" TEXT NOT NULL,
  "verdict" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("sessionId","reviewerId")
);
