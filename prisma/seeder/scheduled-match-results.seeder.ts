import {
  MatchStatus,
  PrismaClient,
  ResultStatus,
} from '@prisma/client';

export type SeededResultMode = 'manual' | 'ocr_auto' | 'auto_confirmed';

function randomScore(): { p1: number; p2: number } {
  const p1 = Math.floor(Math.random() * 6);
  const p2 = Math.floor(Math.random() * 6);
  if (p1 === p2) {
    return Math.random() < 0.5 ? { p1: p1 + 1, p2 } : { p1, p2: p2 + 1 };
  }
  return { p1, p2 };
}

function resultLabel(
  userScore: number,
  oppScore: number,
): 'win' | 'draw' | 'loss' {
  if (userScore > oppScore) {
    return 'win';
  }
  if (userScore < oppScore) {
    return 'loss';
  }
  return 'draw';
}

export type SeedScheduledMatchResultsSummary = {
  filledCount: number;
  seasonIds: string[];
  userIds: string[];
  details: Array<{
    matchId: string;
    leagueName: string;
    mode: SeededResultMode;
    score: string;
  }>;
};

/** Match rows we backfill when they have no linked MatchResult yet. */
export const STATUSES_ELIGIBLE_FOR_BACKFILL: MatchStatus[] = [
  MatchStatus.SCHEDULED,
  MatchStatus.IN_PROGRESS,
  MatchStatus.COMPLETED,
];

/**
 * Fills league matches that are SCHEDULED, IN_PROGRESS, or COMPLETED but have no MatchResult yet
 * (including COMPLETED rows in an inconsistent state after bugs or manual DB edits).
 *
 * Modes (rotated by row index):
 * - manual: submittedBy one player, confirmedBy the opponent (both involved).
 * - ocr_auto: CONFIRMED immediately with placeholder screenshot + ocrDetectedScore (mirrors OCR match path).
 * - auto_confirmed: CONFIRMED with confirmedBy === submittedBy (mirrors delayed auto-confirm style).
 */
export async function seedScheduledMatchResults(
  prisma: PrismaClient,
  options?: {
    leagueNameContains?: string | null;
    limit?: number;
  },
): Promise<SeedScheduledMatchResultsSummary> {
  const leagueFilter = options?.leagueNameContains?.trim();
  const limit = options?.limit;

  const eligibleWhere = {
    status: { in: STATUSES_ELIGIBLE_FOR_BACKFILL },
    NOT: {
      result: {
        isNot: null,
      },
    },
    ...(leagueFilter
      ? {
          league: {
            name: { contains: leagueFilter, mode: 'insensitive' as const },
          },
        }
      : {}),
  };

  const matches = await prisma.match.findMany({
    where: eligibleWhere,
    include: {
      league: { select: { name: true } },
    },
    orderBy: { scheduledDate: 'asc' },
    ...(typeof limit === 'number' && limit > 0 ? { take: limit } : {}),
  });

  const seasonIdSet = new Set<string>();
  const userIdSet = new Set<string>();
  const details: SeedScheduledMatchResultsSummary['details'] = [];

  const modes: SeededResultMode[] = ['manual', 'ocr_auto', 'auto_confirmed'];

  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const { p1, p2 } = randomScore();
    const mode = modes[i % modes.length]!;

    const submitterIsP1 = i % 2 === 0;
    const submittedBy = submitterIsP1 ? m.player1Id : m.player2Id;
    const opponentId = submitterIsP1 ? m.player2Id : m.player1Id;

    let confirmedBy: string;
    let screenshotUrl: string | null = null;
    let ocrDetectedScore: string | null = null;

    if (mode === 'manual') {
      confirmedBy = opponentId;
    } else {
      confirmedBy = submittedBy;
    }

    if (mode === 'ocr_auto') {
      screenshotUrl = 'seed://scheduled-match-results/ocr-placeholder';
      ocrDetectedScore = `${p1}-${p2}`;
    }

    const now = new Date();
    const scoreStr = `${p1}-${p2}`;

    await prisma.$transaction(async (tx) => {
      const result = await tx.matchResult.create({
        data: {
          matchId: m.id,
          player1Score: p1,
          player2Score: p2,
          submittedBy,
          confirmedBy,
          status: ResultStatus.CONFIRMED,
          confirmedAt: now,
          screenshotUrl,
          ocrDetectedScore,
          ocrDetectedPlayer1: null,
          ocrDetectedPlayer2: null,
          ocrFailureReason: null,
          statisticsProcessedAt: null,
        },
      });

      await tx.match.update({
        where: { id: m.id },
        data: {
          status: MatchStatus.COMPLETED,
          resultId: result.id,
        },
      });

      await tx.matchHistory.create({
        data: {
          userId: m.player1Id,
          matchId: m.id,
          opponentId: m.player2Id,
          result: resultLabel(p1, p2),
          score: scoreStr,
          date: now,
        },
      });

      await tx.matchHistory.create({
        data: {
          userId: m.player2Id,
          matchId: m.id,
          opponentId: m.player1Id,
          result: resultLabel(p2, p1),
          score: `${p2}-${p1}`,
          date: now,
        },
      });
    });

    seasonIdSet.add(m.seasonId);
    userIdSet.add(m.player1Id);
    userIdSet.add(m.player2Id);

    details.push({
      matchId: m.id,
      leagueName: m.league.name,
      mode,
      score: scoreStr,
    });
  }

  return {
    filledCount: matches.length,
    seasonIds: [...seasonIdSet],
    userIds: [...userIdSet],
    details,
  };
}
