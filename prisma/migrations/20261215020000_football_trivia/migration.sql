-- Football trivia: question bank, daily rounds, attempts, standings, knockout.

CREATE TYPE "TriviaPack" AS ENUM ('OPEN', 'FC');
CREATE TYPE "TriviaChannel" AS ENUM ('APP', 'SMS');
CREATE TYPE "TriviaDayPassSource" AS ENUM ('WALLET', 'VAS', 'FREE');
CREATE TYPE "TriviaKnockoutStatus" AS ENUM ('DRAFT', 'OPEN', 'IN_PROGRESS', 'COMPLETED');
CREATE TYPE "TriviaMatchRound" AS ENUM ('ROUND_OF_16', 'QUARTER_FINAL', 'SEMI_FINAL', 'FINAL');
CREATE TYPE "TriviaMatchStatus" AS ENUM ('SCHEDULED', 'IN_PLAY', 'COMPLETED');
CREATE TYPE "TriviaAbuseKind" AS ENUM ('PERFECT_SEASON', 'SHARED_MSISDN');

ALTER TABLE "vas_seasons" ADD COLUMN "pack" "TriviaPack" NOT NULL DEFAULT 'OPEN';
ALTER TABLE "vas_seasons" ADD COLUMN "prizeFirstCoins" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "vas_seasons" ADD COLUMN "prizeSecondCoins" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "vas_seasons" ADD COLUMN "prizeThirdCoins" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX "vas_seasons_pack_status_idx" ON "vas_seasons"("pack", "status");

CREATE TABLE "trivia_questions" (
    "id" TEXT NOT NULL,
    "pack" "TriviaPack" NOT NULL,
    "stem" TEXT NOT NULL,
    "options" JSONB NOT NULL,
    "correctIndex" INTEGER NOT NULL,
    "explanation" TEXT,
    "difficulty" INTEGER NOT NULL DEFAULT 1,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "trivia_questions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "trivia_questions_pack_active_idx" ON "trivia_questions"("pack", "active");

CREATE TABLE "trivia_rounds" (
    "id" TEXT NOT NULL,
    "vasSeasonId" TEXT NOT NULL,
    "pack" "TriviaPack" NOT NULL,
    "day" DATE NOT NULL,
    "questionIds" TEXT[],
    "frozenAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "trivia_rounds_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "trivia_rounds_vasSeasonId_day_key" ON "trivia_rounds"("vasSeasonId", "day");
CREATE INDEX "trivia_rounds_pack_day_idx" ON "trivia_rounds"("pack", "day");

CREATE TABLE "trivia_attempts" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "vasSeasonId" TEXT NOT NULL,
    "roundId" TEXT,
    "knockoutMatchId" TEXT,
    "channel" "TriviaChannel" NOT NULL DEFAULT 'APP',
    "answers" JSONB NOT NULL,
    "currentIndex" INTEGER NOT NULL DEFAULT 0,
    "score" INTEGER NOT NULL DEFAULT 0,
    "wrongCount" INTEGER NOT NULL DEFAULT 0,
    "completedAt" TIMESTAMP(3),
    "lastLockedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "trivia_attempts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "trivia_attempts_userId_roundId_key" ON "trivia_attempts"("userId", "roundId");
CREATE UNIQUE INDEX "trivia_attempts_userId_knockoutMatchId_key" ON "trivia_attempts"("userId", "knockoutMatchId");
CREATE INDEX "trivia_attempts_vasSeasonId_idx" ON "trivia_attempts"("vasSeasonId");
CREATE INDEX "trivia_attempts_userId_vasSeasonId_idx" ON "trivia_attempts"("userId", "vasSeasonId");

CREATE TABLE "trivia_season_standings" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "vasSeasonId" TEXT NOT NULL,
    "points" INTEGER NOT NULL DEFAULT 0,
    "wrongCount" INTEGER NOT NULL DEFAULT 0,
    "qualifiedDays" INTEGER NOT NULL DEFAULT 0,
    "lastCompletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "trivia_season_standings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "trivia_season_standings_userId_vasSeasonId_key" ON "trivia_season_standings"("userId", "vasSeasonId");
CREATE INDEX "trivia_season_standings_vasSeasonId_points_idx" ON "trivia_season_standings"("vasSeasonId", "points");

CREATE TABLE "trivia_day_passes" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "vasSeasonId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "source" "TriviaDayPassSource" NOT NULL,
    "postingId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trivia_day_passes_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "trivia_day_passes_userId_vasSeasonId_day_key" ON "trivia_day_passes"("userId", "vasSeasonId", "day");
CREATE INDEX "trivia_day_passes_vasSeasonId_day_idx" ON "trivia_day_passes"("vasSeasonId", "day");

CREATE TABLE "trivia_knockouts" (
    "id" TEXT NOT NULL,
    "vasSeasonId" TEXT NOT NULL,
    "fieldSize" INTEGER NOT NULL DEFAULT 16,
    "status" "TriviaKnockoutStatus" NOT NULL DEFAULT 'DRAFT',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "trivia_knockouts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "trivia_knockouts_vasSeasonId_key" ON "trivia_knockouts"("vasSeasonId");

CREATE TABLE "trivia_matches" (
    "id" TEXT NOT NULL,
    "knockoutId" TEXT NOT NULL,
    "round" "TriviaMatchRound" NOT NULL,
    "matchOrder" INTEGER NOT NULL,
    "player1Id" TEXT,
    "player2Id" TEXT,
    "winnerId" TEXT,
    "player1Seed" INTEGER,
    "player2Seed" INTEGER,
    "questionIds" TEXT[],
    "tiebreakerQuestionId" TEXT,
    "player1Score" INTEGER,
    "player2Score" INTEGER,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "windowEnd" TIMESTAMP(3) NOT NULL,
    "status" "TriviaMatchStatus" NOT NULL DEFAULT 'SCHEDULED',
    "nextMatchId" TEXT,
    "nextSlot" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "trivia_matches_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "trivia_matches_knockoutId_round_matchOrder_key" ON "trivia_matches"("knockoutId", "round", "matchOrder");
CREATE INDEX "trivia_matches_knockoutId_idx" ON "trivia_matches"("knockoutId");

CREATE TABLE "trivia_abuse_flags" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "vasSeasonId" TEXT NOT NULL,
    "kind" "TriviaAbuseKind" NOT NULL,
    "details" JSONB,
    "resolved" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trivia_abuse_flags_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "trivia_abuse_flags_vasSeasonId_resolved_idx" ON "trivia_abuse_flags"("vasSeasonId", "resolved");
CREATE INDEX "trivia_abuse_flags_userId_idx" ON "trivia_abuse_flags"("userId");

CREATE TABLE "trivia_sms_sessions" (
    "id" TEXT NOT NULL,
    "msisdn" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "pack" "TriviaPack" NOT NULL DEFAULT 'OPEN',
    "lastText" TEXT,
    "lastReplies" JSONB,
    "lastInboundAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trivia_sms_sessions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "trivia_sms_sessions_msisdn_key" ON "trivia_sms_sessions"("msisdn");
CREATE INDEX "trivia_sms_sessions_userId_idx" ON "trivia_sms_sessions"("userId");

ALTER TABLE "trivia_rounds" ADD CONSTRAINT "trivia_rounds_vasSeasonId_fkey" FOREIGN KEY ("vasSeasonId") REFERENCES "vas_seasons"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "trivia_attempts" ADD CONSTRAINT "trivia_attempts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "trivia_attempts" ADD CONSTRAINT "trivia_attempts_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "trivia_rounds"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "trivia_attempts" ADD CONSTRAINT "trivia_attempts_knockoutMatchId_fkey" FOREIGN KEY ("knockoutMatchId") REFERENCES "trivia_matches"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "trivia_season_standings" ADD CONSTRAINT "trivia_season_standings_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "trivia_season_standings" ADD CONSTRAINT "trivia_season_standings_vasSeasonId_fkey" FOREIGN KEY ("vasSeasonId") REFERENCES "vas_seasons"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "trivia_day_passes" ADD CONSTRAINT "trivia_day_passes_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "trivia_day_passes" ADD CONSTRAINT "trivia_day_passes_vasSeasonId_fkey" FOREIGN KEY ("vasSeasonId") REFERENCES "vas_seasons"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "trivia_knockouts" ADD CONSTRAINT "trivia_knockouts_vasSeasonId_fkey" FOREIGN KEY ("vasSeasonId") REFERENCES "vas_seasons"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "trivia_matches" ADD CONSTRAINT "trivia_matches_knockoutId_fkey" FOREIGN KEY ("knockoutId") REFERENCES "trivia_knockouts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "trivia_matches" ADD CONSTRAINT "trivia_matches_player1Id_fkey" FOREIGN KEY ("player1Id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "trivia_matches" ADD CONSTRAINT "trivia_matches_player2Id_fkey" FOREIGN KEY ("player2Id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "trivia_matches" ADD CONSTRAINT "trivia_matches_winnerId_fkey" FOREIGN KEY ("winnerId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "trivia_matches" ADD CONSTRAINT "trivia_matches_nextMatchId_fkey" FOREIGN KEY ("nextMatchId") REFERENCES "trivia_matches"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "trivia_abuse_flags" ADD CONSTRAINT "trivia_abuse_flags_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "trivia_abuse_flags" ADD CONSTRAINT "trivia_abuse_flags_vasSeasonId_fkey" FOREIGN KEY ("vasSeasonId") REFERENCES "vas_seasons"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "trivia_sms_sessions" ADD CONSTRAINT "trivia_sms_sessions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
