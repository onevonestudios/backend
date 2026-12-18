import { Injectable } from '@nestjs/common';
import { LeagueStatus, Prisma, SeasonStatus } from '@prisma/client';
import {
  FC_MOBILE_GAME_VERSION,
  FC_MOBILE_SYSTEM_DIVISION,
  FC_MOBILE_SYSTEM_LEAGUE,
} from './fc-mobile.helpers';

export type SystemLeagueRef = { leagueId: string; seasonId: string };

const SYSTEM_START = new Date('2026-01-01T00:00:00Z');
const SYSTEM_END = new Date('2100-01-01T00:00:00Z');

/**
 * Daily matches reuse the console Match + MatchRoom pipeline, which requires a league and season.
 * They hang off one hidden system league: DRAFT (excluded from listings and league crons),
 * in an inactive division, with no registrations.
 */
@Injectable()
export class FcMobileSystemLeagueService {
  private cached: SystemLeagueRef | null = null;

  /** Call inside the queue lock so two pairings never race to create it. */
  async ensure(tx: Prisma.TransactionClient): Promise<SystemLeagueRef> {
    if (this.cached) {
      return this.cached;
    }
    const existing = await tx.league.findFirst({
      where: {
        name: FC_MOBILE_SYSTEM_LEAGUE,
        gameVersion: FC_MOBILE_GAME_VERSION,
      },
      select: {
        id: true,
        leagueSeasons: {
          select: { id: true },
          take: 1,
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    if (existing?.leagueSeasons[0]) {
      this.cached = {
        leagueId: existing.id,
        seasonId: existing.leagueSeasons[0].id,
      };
      return this.cached;
    }

    const division = await tx.division.upsert({
      where: { name: FC_MOBILE_SYSTEM_DIVISION },
      create: {
        name: FC_MOBILE_SYSTEM_DIVISION,
        description:
          'System division for FC Mobile daily matches. Not shown to players.',
        order: 999,
        isActive: false,
      },
      update: {},
    });
    const leagueId =
      existing?.id ??
      (
        await tx.league.create({
          data: {
            name: FC_MOBILE_SYSTEM_LEAGUE,
            divisionId: division.id,
            tiers: [],
            gameVersion: FC_MOBILE_GAME_VERSION,
            platform: null,
            seasonStartDate: SYSTEM_START,
            seasonEndDate: SYSTEM_END,
            status: LeagueStatus.DRAFT,
            maxPlayers: 0,
            description:
              'System league for FC Mobile daily matches. Not open for registration.',
          },
        })
      ).id;
    const season = await tx.leagueSeason.create({
      data: {
        leagueId,
        name: 'FC Mobile Daily',
        startDate: SYSTEM_START,
        endDate: SYSTEM_END,
        status: SeasonStatus.IN_PROGRESS,
      },
    });
    // Not cached: the caller's transaction may still roll back.
    return { leagueId, seasonId: season.id };
  }
}
