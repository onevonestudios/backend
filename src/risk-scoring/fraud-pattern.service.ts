import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../database/prisma.service';

export interface CollusionPattern {
  player1Id: string;
  player2Id: string;
  player1Name: string;
  player2Name: string;
  matchCount: number;
  timeframeHours: number;
  alternatingWins: boolean;
  suspicionScore: number;
}

export interface WinTradingPattern {
  player1Id: string;
  player2Id: string;
  player1Name: string;
  player2Name: string;
  player1Wins: number;
  player2Wins: number;
  totalMatches: number;
  alternatingPattern: boolean;
}

@Injectable()
export class FraudPatternService {
  private readonly logger = new Logger(FraudPatternService.name);

  constructor(private readonly prisma: PrismaService) {}

  private async resolveDisplayNames(
    playerIds: string[],
  ): Promise<Map<string, string>> {
    const unique = [...new Set(playerIds)];
    if (unique.length === 0) return new Map();

    const users = await this.prisma.user.findMany({
      where: { id: { in: unique } },
      select: { id: true, profile: { select: { displayName: true } } },
    });

    const map = new Map<string, string>();
    for (const u of users) {
      map.set(u.id, u.profile?.displayName || u.id.slice(0, 8));
    }
    return map;
  }

  async detectCollusionPatterns(
    windowHours = 24,
    minMatches = 3,
  ): Promise<CollusionPattern[]> {
    const since = new Date(Date.now() - windowHours * 60 * 60 * 1000);

    const matchPairs = await this.prisma.$queryRaw<
      { player1_id: string; player2_id: string; match_count: bigint }[]
    >`
      SELECT 
        CASE WHEN "player1Id" < "player2Id" THEN "player1Id" ELSE "player2Id" END as player1_id,
        CASE WHEN "player1Id" < "player2Id" THEN "player2Id" ELSE "player1Id" END as player2_id,
        COUNT(*) as match_count
      FROM matches
      WHERE "scheduledDate" >= ${since}
        AND "status" IN ('COMPLETED', 'PENDING_PROOF')
      GROUP BY player1_id, player2_id
      HAVING COUNT(*) >= ${minMatches}
      ORDER BY match_count DESC
    `;

    const allIds = matchPairs.flatMap((p) => [p.player1_id, p.player2_id]);
    const names = await this.resolveDisplayNames(allIds);

    const patterns: CollusionPattern[] = [];

    for (const pair of matchPairs) {
      const count = Number(pair.match_count);
      const alternating = await this.checkAlternatingWins(
        pair.player1_id,
        pair.player2_id,
        since,
      );

      let suspicionScore = 0;
      suspicionScore += Math.min(50, count * 10);
      if (alternating) suspicionScore += 30;
      if (count > 5) suspicionScore += 20;

      patterns.push({
        player1Id: pair.player1_id,
        player2Id: pair.player2_id,
        player1Name: names.get(pair.player1_id) || pair.player1_id.slice(0, 8),
        player2Name: names.get(pair.player2_id) || pair.player2_id.slice(0, 8),
        matchCount: count,
        timeframeHours: windowHours,
        alternatingWins: alternating,
        suspicionScore: Math.min(100, suspicionScore),
      });
    }

    return patterns;
  }

  private async checkAlternatingWins(
    player1Id: string,
    player2Id: string,
    since: Date,
  ): Promise<boolean> {
    const matches = await this.prisma.match.findMany({
      where: {
        OR: [
          { player1Id, player2Id },
          { player1Id: player2Id, player2Id: player1Id },
        ],
        scheduledDate: { gte: since },
        status: 'COMPLETED',
      },
      include: {
        result: { select: { player1Score: true, player2Score: true } },
      },
      orderBy: { scheduledDate: 'asc' },
    });

    if (matches.length < 3) return false;

    const winners: string[] = [];
    for (const m of matches) {
      if (!m.result) continue;
      if (m.result.player1Score > m.result.player2Score) {
        winners.push(m.player1Id);
      } else if (m.result.player2Score > m.result.player1Score) {
        winners.push(m.player2Id);
      }
    }

    if (winners.length < 3) return false;

    let alternations = 0;
    for (let i = 1; i < winners.length; i++) {
      if (winners[i] !== winners[i - 1]) alternations++;
    }

    return alternations / (winners.length - 1) > 0.7;
  }

  async detectWinTrading(
    windowDays = 7,
    minMatches = 5,
  ): Promise<WinTradingPattern[]> {
    const since = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);

    const matchPairs = await this.prisma.$queryRaw<
      { player1_id: string; player2_id: string; match_count: bigint }[]
    >`
      SELECT 
        CASE WHEN "player1Id" < "player2Id" THEN "player1Id" ELSE "player2Id" END as player1_id,
        CASE WHEN "player1Id" < "player2Id" THEN "player2Id" ELSE "player1Id" END as player2_id,
        COUNT(*) as match_count
      FROM matches
      WHERE "scheduledDate" >= ${since}
        AND "status" = 'COMPLETED'
      GROUP BY player1_id, player2_id
      HAVING COUNT(*) >= ${minMatches}
    `;

    const allIds = matchPairs.flatMap((p) => [p.player1_id, p.player2_id]);
    const names = await this.resolveDisplayNames(allIds);

    const patterns: WinTradingPattern[] = [];

    for (const pair of matchPairs) {
      const alternating = await this.checkAlternatingWins(
        pair.player1_id,
        pair.player2_id,
        since,
      );

      const results = await this.prisma.match.findMany({
        where: {
          OR: [
            { player1Id: pair.player1_id, player2Id: pair.player2_id },
            { player1Id: pair.player2_id, player2Id: pair.player1_id },
          ],
          scheduledDate: { gte: since },
          status: 'COMPLETED',
        },
        include: { result: true },
      });

      let p1Wins = 0;
      let p2Wins = 0;
      for (const m of results) {
        if (!m.result) continue;
        const isP1AsPlayer1 = m.player1Id === pair.player1_id;
        const p1Score = isP1AsPlayer1 ? m.result.player1Score : m.result.player2Score;
        const p2Score = isP1AsPlayer1 ? m.result.player2Score : m.result.player1Score;
        if (p1Score > p2Score) p1Wins++;
        else if (p2Score > p1Score) p2Wins++;
      }

      patterns.push({
        player1Id: pair.player1_id,
        player2Id: pair.player2_id,
        player1Name: names.get(pair.player1_id) || pair.player1_id.slice(0, 8),
        player2Name: names.get(pair.player2_id) || pair.player2_id.slice(0, 8),
        player1Wins: p1Wins,
        player2Wins: p2Wins,
        totalMatches: Number(pair.match_count),
        alternatingPattern: alternating,
      });
    }

    return patterns;
  }

  @Cron('0 */6 * * *')
  async runPeriodicPatternAnalysis() {
    this.logger.log('Running periodic fraud pattern analysis...');

    const collusion = await this.detectCollusionPatterns();
    const winTrading = await this.detectWinTrading();

    if (collusion.length > 0) {
      this.logger.warn(
        `Found ${collusion.length} potential collusion patterns`,
      );
    }

    if (winTrading.length > 0) {
      this.logger.warn(
        `Found ${winTrading.length} potential win-trading patterns`,
      );
    }
  }
}
