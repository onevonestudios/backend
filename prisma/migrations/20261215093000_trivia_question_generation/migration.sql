-- Track how often a generated question is drawn, and record each daily OpenRouter run.

ALTER TABLE "trivia_questions" ADD COLUMN "timesSelected" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "trivia_generation_runs" (
    "id" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "pack" "TriviaPack" NOT NULL,
    "created" INTEGER NOT NULL,
    "model" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trivia_generation_runs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "trivia_generation_runs_day_pack_key" ON "trivia_generation_runs"("day", "pack");
