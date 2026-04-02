import { MatchStatus, PrismaClient } from '@prisma/client';
export type SeededResultMode = 'manual' | 'ocr_auto' | 'auto_confirmed';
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
export declare const STATUSES_ELIGIBLE_FOR_BACKFILL: MatchStatus[];
export declare function seedScheduledMatchResults(prisma: PrismaClient, options?: {
    leagueNameContains?: string | null;
    limit?: number;
}): Promise<SeedScheduledMatchResultsSummary>;
