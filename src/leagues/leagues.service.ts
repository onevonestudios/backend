import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
  Inject,
  forwardRef,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SkillVerificationService } from '../skill-verification/skill-verification.service';
import { StreamValidationService } from '../match-proof/stream-validation.service';
import {
  buildPublicLiveStreamForScores,
  SCORES_LIVE_STREAM_PROBE_MAX_AGE_MS,
} from './spectator-live-eligibility.util';
import {
  parseReplayWatchUrlToEmbed,
  publicReplayWatchEligibleHeuristic,
  type PublicSpectatorLiveStreamPayload,
} from './spectator-replay.util';
import { CreateLeagueDto } from './dto/create-league.dto';
import { UpdateLeagueDto } from './dto/update-league.dto';
import { RegisterLeagueDto } from './dto/register-league.dto';
import {
  ContentAnalysisStatus,
  LeagueStatus,
  MatchStatus,
  PaymentStatus,
  Prisma,
  ProofValidationStatus,
  PromotionalCardInstanceStatus,
  RegistrationStatus,
  RescheduleRequestStatus,
  ResultStatus,
  SeasonStatus,
  SkillTier,
  StreamPlatform,
  TierType,
  NotificationType,
} from '@prisma/client';
import { buildRegistrationEligibilityMismatchMessage } from '../promotion-relegation/season-eligibility-messages';
import {
  getPromotionEligibility,
  getRelegationEligibility,
} from '../promotion-relegation/promotion-relegation.service';
import { WalletService } from '../payment/wallet.service';
import { PaymentService } from '../payment/payment.service';
import { AuditService } from '../audit/audit.service';
import { AuditAction } from '@prisma/client';
import { PromotionalCardsService } from '../promotional-cards/promotional-cards.service';
import { resolveLeagueTierType } from '../promotional-cards/promotional-cards.utils';
import { MATCH_ROOM_JOIN_WINDOW_MINUTES } from '../common/constants/match-room.constants';
import { MatchRoomStreamGateService } from '../match-room/match-room-stream-gate.service';
import { VodAuthoritativeScoresService } from '../match-proof/vod-authoritative-scores.service';
import { VodPipelineGateService } from '../match-proof/vod-pipeline-gate.service';

/** When DB `tiers` is empty, infer skill tier from league tier type (common for season-tier leagues). */
const TIER_TYPE_TO_SKILL_TIER: Partial<Record<TierType, SkillTier>> = {
  [TierType.PREMIER]: SkillTier.ELITE,
  [TierType.CONFERENCE]: SkillTier.ADVANCED,
  [TierType.REGIONAL]: SkillTier.INTERMEDIATE,
  [TierType.ACADEMY]: SkillTier.BEGINNER,
  [TierType.LEAGUE]: SkillTier.ELITE,
};

function effectiveSkillTiersForMyLeague(league: {
  tiers: SkillTier[];
  seasonTier: { tier: SkillTier } | null;
  tierType: TierType | null;
}): SkillTier[] {
  if (league.seasonTier?.tier != null) {
    return [league.seasonTier.tier];
  }
  if (league.tiers?.length) {
    return [...league.tiers];
  }
  if (league.tierType != null) {
    const mapped = TIER_TYPE_TO_SKILL_TIER[league.tierType];
    if (mapped != null) {
      return [mapped];
    }
  }
  return [];
}

/** Highest skill first (Elite → Beginner) for my-leagues ordering */
const MY_LEAGUES_TIER_SORT_ORDER: SkillTier[] = [
  SkillTier.ELITE,
  SkillTier.ADVANCED,
  SkillTier.INTERMEDIATE,
  SkillTier.BEGINNER,
];

type LeagueForRegistrationEligibility = {
  name: string;
  gameVersion: string;
  seasonTierId: string | null;
  seasonTier: { tier: SkillTier; season: { id: string } } | null;
  tiers: SkillTier[];
  seasonId: string | null;
  division: { name: string; order: number } | null;
  tierType: TierType | null;
};

@Injectable()
export class LeaguesService {
  private readonly logger = new Logger(LeaguesService.name);

  constructor(
    private prisma: PrismaService,
    private skillVerificationService: SkillVerificationService,
    private walletService: WalletService,
    private paymentService: PaymentService,
    private audit: AuditService,
    private notificationsService: NotificationsService,
    private matchRoomStreamGate: MatchRoomStreamGateService,
    @Inject(forwardRef(() => PromotionalCardsService))
    private promotionalCardsService: PromotionalCardsService,
    private streamValidation: StreamValidationService,
    private readonly vodAuthoritativeScores: VodAuthoritativeScoresService,
    private readonly vodPipelineGate: VodPipelineGateService,
  ) {}

  private async backfillUserEligibilityForSeason(
    userId: string,
    forSeasonId: string,
  ) {
    const targetSeason = await this.prisma.season.findUnique({
      where: { id: forSeasonId },
      select: { id: true, year: true, quarter: true },
    });
    if (!targetSeason) {
      return null;
    }

    const previousSeason = await this.prisma.season.findFirst({
      where: {
        OR: [
          { year: { lt: targetSeason.year } },
          {
            year: targetSeason.year,
            quarter: { lt: targetSeason.quarter },
          },
        ],
      },
      orderBy: [{ year: 'desc' }, { quarter: 'desc' }],
      select: { id: true },
    });
    if (!previousSeason) {
      return null;
    }

    const previousLeague = await this.prisma.league.findFirst({
      where: {
        seasonId: previousSeason.id,
        status: LeagueStatus.COMPLETED,
        playerStatistics: {
          some: { userId },
        },
      },
      select: {
        tierType: true,
        tiers: true,
        seasonTier: {
          select: {
            tier: true,
          },
        },
        playerStatistics: {
          select: {
            userId: true,
          },
          orderBy: [
            { points: 'desc' },
            { goalsFor: 'desc' },
            { goalsAgainst: 'asc' },
          ],
        },
      },
    });

    const leagueTierType = previousLeague?.tierType ?? null;
    const leagueSkillTier =
      previousLeague?.seasonTier?.tier ?? (previousLeague?.tiers?.[0] as SkillTier | undefined);
    const statistics = previousLeague?.playerStatistics ?? [];

    if (!leagueTierType || !leagueSkillTier || statistics.length <= 5) {
      return null;
    }

    const top3 = statistics.slice(0, 3).map((stat) => stat.userId);
    const bottom3 = statistics.slice(-3).map((stat) => stat.userId);
    const middle = statistics.slice(3, -3).map((stat) => stat.userId);

    let eligibility:
      | { skillTier: SkillTier; allowedTierTypes: TierType[] }
      | null = null;
    if (top3.includes(userId)) {
      eligibility = getPromotionEligibility(leagueSkillTier, leagueTierType);
    } else if (bottom3.includes(userId)) {
      eligibility = getRelegationEligibility(leagueSkillTier, leagueTierType);
    } else if (middle.includes(userId)) {
      eligibility = {
        skillTier: leagueSkillTier,
        allowedTierTypes: [leagueTierType],
      };
    }

    if (!eligibility) {
      return null;
    }

    return this.prisma.seasonEligibility.upsert({
      where: {
        userId_forSeasonId: { userId, forSeasonId },
      },
      create: {
        userId,
        forSeasonId,
        skillTier: eligibility.skillTier,
        allowedTierTypes: eligibility.allowedTierTypes,
      },
      update: {
        skillTier: eligibility.skillTier,
        allowedTierTypes: eligibility.allowedTierTypes,
      },
    });
  }

  /**
   * No SeasonEligibility row: user's profile skill tier must match the league.
   * Row exists for the season: eligibility.skillTier and allowed division types apply.
   */
  private async assertLeagueRegistrationSkillAndDivisionEligibility(
    userId: string,
    league: LeagueForRegistrationEligibility,
  ): Promise<void> {
    const userSkillTier = await this.skillVerificationService.getUserSkillTier(
      userId,
      league.gameVersion,
    );
    const leagueTiers = league.seasonTierId ? [league.seasonTier!.tier] : league.tiers;
    if (!leagueTiers.length) {
      throw new BadRequestException('League has no skill tier configured');
    }

    const seasonIdForEligibility = league.seasonId ?? league.seasonTier?.season.id ?? null;
    const leagueTierType = resolveLeagueTierType(
      league.tierType,
      league.division?.name,
      league.name,
      league.division?.order,
    );

    if (seasonIdForEligibility != null && leagueTierType != null) {
      const eligibility = await this.prisma.seasonEligibility.findUnique({
        where: {
          userId_forSeasonId: { userId, forSeasonId: seasonIdForEligibility },
        },
      });
      const resolvedEligibility =
        eligibility ??
        (await this.backfillUserEligibilityForSeason(userId, seasonIdForEligibility));
      if (resolvedEligibility != null) {
        if (!leagueTiers.includes(resolvedEligibility.skillTier)) {
          throw new BadRequestException(
            buildRegistrationEligibilityMismatchMessage(
              resolvedEligibility.skillTier,
              resolvedEligibility.allowedTierTypes,
              'tier',
            ),
          );
        }
        if (!resolvedEligibility.allowedTierTypes.includes(leagueTierType)) {
          throw new BadRequestException(
            buildRegistrationEligibilityMismatchMessage(
              resolvedEligibility.skillTier,
              resolvedEligibility.allowedTierTypes,
              'division',
            ),
          );
        }
        return;
      }
    }

    if (!userSkillTier || !leagueTiers.includes(userSkillTier)) {
      throw new BadRequestException(
        `Your skill tier (${userSkillTier || 'not verified'}) does not qualify you to join this league. Consider joining a league that matches your skill tier.`,
      );
    }
  }

  private static startOfDay(d: Date): Date {
    const out = new Date(d);
    out.setUTCHours(0, 0, 0, 0);
    return out;
  }

  private static endOfDay(d: Date): Date {
    const out = new Date(d);
    out.setUTCHours(23, 59, 59, 999);
    return out;
  }

  /**
   * Last instant (UTC) of the registration end calendar day. Matches {@link registerForLeague} deadline checks.
   */
  static getRegistrationCloseCutoff(registrationEndDate: Date): Date {
    return LeaguesService.endOfDay(new Date(registrationEndDate));
  }

  /**
   * Get season name based on date (format: Q1 - 2026). Months map to quarters 1-6 (e.g. Jan-Feb=Q1, Nov-Dec=Q6).
   */
  private getSeasonName(date: Date): string {
    const month = date.getMonth() + 1; // getMonth() returns 0-11
    const year = date.getFullYear();

    const quarter =
      month <= 2 ? 1 : month <= 4 ? 2 : month <= 6 ? 3 : month <= 8 ? 4 : month <= 10 ? 5 : 6;

    return `Q${quarter} - ${year}`;
  }

  async createLeague(createLeagueDto: CreateLeagueDto) {
    const {
      seasonStartDate,
      seasonEndDate,
      registrationStartDate,
      registrationEndDate,
      ...leagueData
    } = createLeagueDto;

    if (new Date(seasonStartDate) >= new Date(seasonEndDate)) {
      throw new BadRequestException('Season end date must be after start date');
    }

    const league = await this.prisma.league.create({
      data: {
        ...leagueData,
        seasonStartDate: new Date(seasonStartDate),
        seasonEndDate: new Date(seasonEndDate),
        ...(registrationStartDate && { registrationStartDate: new Date(registrationStartDate) }),
        ...(registrationEndDate && { registrationEndDate: new Date(registrationEndDate) }),
        status: LeagueStatus.DRAFT,
        leagueSeasons: {
          create: {
            name: this.getSeasonName(new Date(seasonStartDate)),
            startDate: new Date(seasonStartDate),
            endDate: new Date(seasonEndDate),
            status: SeasonStatus.UPCOMING,
          },
        },
      } as any,
      include: {
        leagueSeasons: true,
      },
    });

    return league;
  }

  async getAllLeagues(
    tier?: string,
    platform?: string,
    gameVersion?: string,
    status?: string,
    seasonId?: string,
    allSeasons: boolean = false,
    page: number = 1,
    limit: number = 6,
  ) {
    const where: any = {};

    if (tier) where.tiers = { has: tier };
    if (platform) where.platform = platform;
    if (gameVersion) where.gameVersion = gameVersion;
    if (status) {
      where.status = status;
    } else if (!seasonId && !allSeasons) {
      where.status = { not: LeagueStatus.DRAFT };
    }
    if (seasonId) {
      where.seasonId = seasonId;
    } else if (!allSeasons) {
      // Only show leagues from the single latest ACTIVE season
      const latestActiveSeason = await this.prisma.season.findFirst({
        where: { status: 'ACTIVE' },
        orderBy: [{ year: 'desc' }, { quarter: 'desc' }],
        select: { id: true },
      });
      if (latestActiveSeason) {
        where.seasonId = latestActiveSeason.id;
      } else {
        const skip = (page - 1) * limit;
        return {
          data: [],
          meta: {
            total: 0,
            page,
            limit,
            totalPages: 0,
            hasMore: false,
          },
        };
      }
    } else {
      // allSeasons: exclude DRAFT only so admin sees all leagues
      where.status = { not: LeagueStatus.DRAFT };
    }

    const skip = (page - 1) * limit;

    const [leagues, total] = await Promise.all([
      this.prisma.league.findMany({
        where,
        include: {
          division: true,
          seasonTier: { include: { season: true } },
          registrations: {
            select: {
              id: true,
              userId: true,
              status: true,
            },
          },
          leagueSeasons: {
            orderBy: {
              startDate: 'desc',
            },
            take: 1,
          },
        },
        orderBy: [
          // { name: 'asc' },
          { createdAt: 'asc' },
        ],
        skip,
        take: limit,
      }),
      this.prisma.league.count({ where }),
    ]);

    const leagueIds = leagues.map((l) => l.id);
    const matchCountByLeagueAndStatus =
      leagueIds.length > 0
        ? await this.prisma.match.groupBy({
            by: ['leagueId', 'status'],
            where: { leagueId: { in: leagueIds } },
            _count: { id: true },
          })
        : [];
    const matchCountMap: Record<string, { completed: number; scheduled: number; live: number }> = {};
    for (const id of leagueIds) {
      matchCountMap[id] = { completed: 0, scheduled: 0, live: 0 };
    }
    for (const row of matchCountByLeagueAndStatus) {
      if (!matchCountMap[row.leagueId]) continue;
      const key = row.status === MatchStatus.COMPLETED ? 'completed' : row.status === MatchStatus.SCHEDULED ? 'scheduled' : row.status === MatchStatus.IN_PROGRESS ? 'live' : null;
      if (key) {
        matchCountMap[row.leagueId][key] = row._count.id;
      }
    }

    let totalByLeague: Record<string, number> = {};
    let confirmedByLeague: Record<string, number> = {};
    if (leagueIds.length > 0) {
      const totalRows = await this.prisma.match.groupBy({
        by: ['leagueId'],
        where: { leagueId: { in: leagueIds } },
        _count: { id: true },
      });
      totalByLeague = totalRows.reduce<Record<string, number>>((acc, r) => {
        acc[r.leagueId] = r._count.id;
        return acc;
      }, {});
      const confirmedRows = await this.prisma.matchResult.findMany({
        where: {
          status: { in: [ResultStatus.CONFIRMED, ResultStatus.ADMIN_OVERRIDE] },
          match: { leagueId: { in: leagueIds } },
        },
        select: { match: { select: { leagueId: true } } },
      });
      confirmedByLeague = confirmedRows.reduce<Record<string, number>>((acc, r) => {
        const lid = r.match.leagueId;
        acc[lid] = (acc[lid] ?? 0) + 1;
        return acc;
      }, {});
    }

    const data = leagues.map((league) => {
      const approvedCount = league.registrations.filter((r) => r.status === RegistrationStatus.APPROVED).length;
      const pendingApprovalCount = league.registrations.filter((r) => r.status === RegistrationStatus.PENDING).length;
      const matchCounts = matchCountMap[league.id] ?? { completed: 0, scheduled: 0, live: 0 };
      const totalMatches = totalByLeague[league.id] ?? 0;
      const confirmedCount = confirmedByLeague[league.id] ?? 0;
      const matchProgress = { total: totalMatches, confirmed: confirmedCount };
      return {
        ...league,
        currentPlayerCount: approvedCount,
        pendingApprovalCount,
        spotsAvailable: league.maxPlayers - approvedCount,
        matchCounts,
        matchProgress,
      };
    });

    return {
      data,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        hasMore: page * limit < total,
      },
    };
  }

  /**
   * Used only by {@link getActiveSeasonScores} (public scores hub). League detail / fixtures pages use
   * {@link getLeagueById} and keep full results for participants.
   *
   * Only expose line scores when the result is final for spectators — opponent confirmed, submitter-only
   * finalization (OCR auto, delayed auto-confirm, etc.), or admin override. Pending / disputed stay null.
   */
  private sanitizeResultForPublicScores<
    T extends {
      status: ResultStatus;
      submittedBy: string;
      confirmedBy: string | null;
      confirmedBySystem?: boolean | null;
      screenshotUrl: string | null;
      ocrDetectedScore: string | null;
      player1Score: number;
      player2Score: number;
    } | null,
  >(result: T): T | null {
    if (!result) {
      return null;
    }
    if (result.status === ResultStatus.ADMIN_OVERRIDE) {
      return result;
    }
    if (result.status === ResultStatus.FORFEIT) {
      return result;
    }
    if (result.status === ResultStatus.DISPUTED || result.status === ResultStatus.PENDING) {
      return null;
    }
    if (result.status !== ResultStatus.CONFIRMED) {
      return null;
    }
    const opponentConfirmed =
      !!result.confirmedBy &&
      !!result.submittedBy &&
      result.confirmedBy !== result.submittedBy;
    if (opponentConfirmed) {
      return result;
    }
    // Submitter-only confirmation: OCR auto-confirm, cron auto-confirm after delay, or seeded finals.
    // PENDING never reaches here; CONFIRMED + same confirmer/submitter is always a finalized path in API.
    if (
      !!result.confirmedBy &&
      !!result.submittedBy &&
      result.confirmedBy === result.submittedBy
    ) {
      return result;
    }
    /** Match room risk / VOD pipeline: explicit flag or legacy CONFIRMED with no human confirmer. */
    if (result.confirmedBySystem === true) {
      return result;
    }
    if (result.confirmedBy === null && result.submittedBy) {
      return result;
    }
    return null;
  }

  /**
   * Snapshot-only fallback when `matchRoom.id` is missing from the query (rare).
   */
  private pipelineProcessingFromSnapshot(match: {
    matchRoom: {
      matchEndedAt: Date | null;
      vodAnalysisJobs?: { status: string }[];
      streams?: {
        contentAnalysisStatus: ContentAnalysisStatus;
        validationStatus: ProofValidationStatus;
        platform: StreamPlatform;
      }[];
    } | null;
  }): boolean {
    const mr = match.matchRoom;
    if (!mr?.matchEndedAt) {
      return false;
    }
    const vod = mr.vodAnalysisJobs?.[0]?.status;
    const vodBusy = vod === 'PENDING' || vod === 'PROCESSING';
    const pendingTwitchYouTubeUrl =
      mr.streams?.some(
        (s) =>
          (s.platform === StreamPlatform.TWITCH ||
            s.platform === StreamPlatform.YOUTUBE) &&
          s.validationStatus === ProofValidationStatus.PENDING,
      ) ?? false;
    const unsettledValidStreams =
      mr.streams?.some(
        (s) =>
          s.validationStatus === ProofValidationStatus.VALID &&
          (s.platform === StreamPlatform.TWITCH ||
            s.platform === StreamPlatform.YOUTUBE) &&
          (s.contentAnalysisStatus === ContentAnalysisStatus.PENDING ||
            s.contentAnalysisStatus === ContentAnalysisStatus.RUNNING),
      ) ?? false;
    return vodBusy || pendingTwitchYouTubeUrl || unsettledValidStreams;
  }

  /**
   * Room finished play but the official line is not final; automated VOD/stream pipeline still
   * running — aligned with {@link VodPipelineGateService.shouldDeferMatchFinalization} (including
   * time / completed-run fallback so UI does not stay on “processing” forever).
   */
  private async resolvePipelineProcessingState(match: {
    status: MatchStatus;
    result: {
      /** Prisma/call-site unions may omit some enum members; compare as full ResultStatus at runtime. */
      status: ResultStatus | string;
      confirmedBySystem?: boolean | null;
    } | null;
    matchRoom: {
      id?: string;
      matchEndedAt: Date | null;
      vodAnalysisJobs?: { status: string }[];
      streams?: {
        contentAnalysisStatus: ContentAnalysisStatus;
        validationStatus: ProofValidationStatus;
        platform: StreamPlatform;
      }[];
    } | null;
  }): Promise<boolean> {
    const mr = match.matchRoom;
    if (!mr?.matchEndedAt) {
      return false;
    }

    const r = match.result;

    if (
      r?.status === ResultStatus.ADMIN_OVERRIDE ||
      r?.status === ResultStatus.FORFEIT ||
      (r?.status === ResultStatus.CONFIRMED &&
        r.confirmedBySystem !== true)
    ) {
      return false;
    }

    const pendingTwitchYouTubeUrl =
      mr.streams?.some(
        (s) =>
          (s.platform === StreamPlatform.TWITCH ||
            s.platform === StreamPlatform.YOUTUBE) &&
          s.validationStatus === ProofValidationStatus.PENDING,
      ) ?? false;
    const unsettledValidStreams =
      mr.streams?.some(
        (s) =>
          s.validationStatus === ProofValidationStatus.VALID &&
          (s.platform === StreamPlatform.TWITCH ||
            s.platform === StreamPlatform.YOUTUBE) &&
          (s.contentAnalysisStatus === ContentAnalysisStatus.PENDING ||
            s.contentAnalysisStatus === ContentAnalysisStatus.RUNNING),
      ) ?? false;

    if (
      r?.status === ResultStatus.CONFIRMED &&
      r.confirmedBySystem === true
    ) {
      if (!mr.id) {
        return pendingTwitchYouTubeUrl || unsettledValidStreams;
      }
      const defer =
        await this.vodPipelineGate.shouldDeferMatchFinalization(mr.id);
      if (!defer) {
        return false;
      }
      return true;
    }

    if (
      r?.status === ResultStatus.CONFIRMED ||
      r?.status === ResultStatus.ADMIN_OVERRIDE ||
      r?.status === ResultStatus.FORFEIT
    ) {
      return false;
    }

    if (!mr.id) {
      return this.pipelineProcessingFromSnapshot({ matchRoom: mr });
    }

    return this.vodPipelineGate.shouldDeferMatchFinalization(mr.id);
  }

  private async buildPipelineScorePreview(
    matchRoomId: string | undefined,
    pipelineProcessing: boolean,
    liveP1: number,
    liveP2: number,
  ): Promise<{
    player1Score: number;
    player2Score: number;
    source: 'vod' | 'room';
  } | null> {
    if (!pipelineProcessing || !matchRoomId) {
      return null;
    }
    const vod =
      await this.vodAuthoritativeScores.previewStreamDerivedScoresForRoom(
        matchRoomId,
      );
    if (vod) {
      return {
        player1Score: vod.player1Score,
        player2Score: vod.player2Score,
        source: 'vod',
      };
    }
    return {
      player1Score: liveP1,
      player2Score: liveP2,
      source: 'room',
    };
  }

  /**
   * Public watch page: live gate (same as scores hub) or post-match replay (VOD/archive).
   */
  async getPublicSpectatorLiveByMatchId(matchId: string): Promise<{
    matchId: string;
    status: MatchStatus;
    spectatorMode: 'live' | 'replay';
    interactionsOpen: boolean;
    liveStream: PublicSpectatorLiveStreamPayload;
    liveScores: { player1Score: number; player2Score: number } | null;
    player1: {
      id: string;
      displayName: string;
      avatarUrl: string | null;
    };
    player2: {
      id: string;
      displayName: string;
      avatarUrl: string | null;
    };
    player1Side: 'HOME' | 'AWAY' | null;
    player2Side: 'HOME' | 'AWAY' | null;
    player1KitColor: string | null;
    player2KitColor: string | null;
    league: {
      id: string;
      name: string;
      primarySkillTier: SkillTier | null;
    };
  } | null> {
    const match = await this.prisma.match.findUnique({
      where: { id: matchId },
      include: {
        league: {
          select: {
            id: true,
            name: true,
            tiers: true,
            tierType: true,
            seasonTier: { select: { tier: true } },
          },
        },
        player1: { include: { profile: true } },
        player2: { include: { profile: true } },
        result: {
          select: {
            player1Score: true,
            player2Score: true,
            status: true,
          },
        },
        matchRoom: {
          select: {
            livePlayer1Score: true,
            livePlayer2Score: true,
            matchStartedAt: true,
            matchEndedAt: true,
            player1Side: true,
            player2Side: true,
            player1KitColor: true,
            player2KitColor: true,
            player1StreamPlatform: true,
            player1StreamSubject: true,
            player1StreamActivatedAt: true,
            player2StreamPlatform: true,
            player2StreamSubject: true,
            player2StreamActivatedAt: true,
            streamFeaturedTwitchLogin: true,
            streamFeaturedYoutubeVideoId: true,
            streamLastProbeAt: true,
            streams: {
              select: {
                playerId: true,
                streamUrl: true,
                platform: true,
              },
              orderBy: { createdAt: 'desc' },
            },
          },
        },
      },
    });

    if (!match) {
      return null;
    }

    const p1Name =
      match.player1.profile?.displayName ||
      match.player1.email ||
      'Player 1';
    const p2Name =
      match.player2.profile?.displayName ||
      match.player2.email ||
      'Player 2';

    const playersOut = {
      player1: {
        id: match.player1Id,
        displayName: p1Name,
        avatarUrl: match.player1.profile?.avatarUrl ?? null,
      },
      player2: {
        id: match.player2Id,
        displayName: p2Name,
        avatarUrl: match.player2.profile?.avatarUrl ?? null,
      },
    };

    const streamPresentation = {
      player1Side: match.matchRoom?.player1Side ?? null,
      player2Side: match.matchRoom?.player2Side ?? null,
      player1KitColor: match.matchRoom?.player1KitColor ?? null,
      player2KitColor: match.matchRoom?.player2KitColor ?? null,
    };

    const effectiveTiers = effectiveSkillTiersForMyLeague(match.league);
    const primarySkillTier =
      effectiveTiers.length > 0
        ? [...effectiveTiers].sort(
            (a, b) =>
              MY_LEAGUES_TIER_SORT_ORDER.indexOf(a) -
              MY_LEAGUES_TIER_SORT_ORDER.indexOf(b),
          )[0]!
        : null;
    const leagueOut = {
      id: match.league.id,
      name: match.league.name,
      primarySkillTier,
    };

    const liveStreamGate = buildPublicLiveStreamForScores(
      match.status,
      match.matchRoom,
    );
    if (liveStreamGate) {
      const isLiveStatus =
        match.status === MatchStatus.IN_PROGRESS ||
        match.status === MatchStatus.ROOM_ACTIVE;
      const liveScores =
        isLiveStatus && match.matchRoom
          ? {
              player1Score: match.matchRoom.livePlayer1Score,
              player2Score: match.matchRoom.livePlayer2Score,
            }
          : null;

      return {
        matchId: match.id,
        status: match.status,
        spectatorMode: 'live',
        interactionsOpen: true,
        liveStream: {
          type: liveStreamGate.type,
          twitchChannel: liveStreamGate.twitchChannel,
          youtubeVideoId: liveStreamGate.youtubeVideoId,
          twitchVideoId: null,
        },
        liveScores,
        ...playersOut,
        ...streamPresentation,
        league: leagueOut,
      };
    }

    if (!this.isPublicReplayEligible(match.status, match.matchRoom)) {
      return null;
    }

    const replayStream = await this.resolvePublicReplayStreamPayload(
      match.matchRoom!,
      match.player1Id,
      match.player2Id,
    );
    if (!replayStream) {
      return null;
    }

    const liveScoresReplay = this.lineScoresForSpectatorReplay(
      match.result,
      match.matchRoom,
    );

    return {
      matchId: match.id,
      status: match.status,
      spectatorMode: 'replay',
      interactionsOpen: false,
      liveStream: replayStream,
      liveScores: liveScoresReplay,
      ...playersOut,
      ...streamPresentation,
      league: leagueOut,
    };
  }

  private isPublicReplayEligible(
    status: MatchStatus,
    room: {
      matchEndedAt: Date | null;
      player1StreamActivatedAt: Date | null;
      player2StreamActivatedAt: Date | null;
    } | null,
  ): boolean {
    return publicReplayWatchEligibleHeuristic(status, room);
  }

  private lineScoresForSpectatorReplay(
    result: {
      player1Score: number;
      player2Score: number;
      status: ResultStatus;
    } | null,
    room: {
      livePlayer1Score: number;
      livePlayer2Score: number;
    } | null,
  ): { player1Score: number; player2Score: number } | null {
    if (
      result &&
      (result.status === ResultStatus.CONFIRMED ||
        result.status === ResultStatus.ADMIN_OVERRIDE ||
        result.status === ResultStatus.FORFEIT)
    ) {
      return {
        player1Score: result.player1Score,
        player2Score: result.player2Score,
      };
    }
    if (room) {
      return {
        player1Score: room.livePlayer1Score,
        player2Score: room.livePlayer2Score,
      };
    }
    return null;
  }

  private async resolvePublicReplayStreamPayload(
    room: {
      matchStartedAt: Date | null;
      matchEndedAt: Date | null;
      player1StreamPlatform: StreamPlatform | null;
      player1StreamSubject: string | null;
      player1StreamActivatedAt: Date | null;
      player2StreamPlatform: StreamPlatform | null;
      player2StreamSubject: string | null;
      player2StreamActivatedAt: Date | null;
      streamFeaturedTwitchLogin: string | null;
      streamFeaturedYoutubeVideoId: string | null;
      streams: Array<{
        playerId: string;
        streamUrl: string;
        platform: StreamPlatform;
      }>;
    },
    player1Id: string,
    player2Id: string,
  ): Promise<PublicSpectatorLiveStreamPayload | null> {
    const replayMatchWindow =
      room.matchStartedAt && room.matchEndedAt
        ? {
            matchStartedAt: room.matchStartedAt,
            matchEndedAt: room.matchEndedAt,
          }
        : undefined;

    const tryResolve = async (
      playerId: string,
      platform: StreamPlatform | null,
    ): Promise<PublicSpectatorLiveStreamPayload | null> => {
      if (
        platform !== StreamPlatform.TWITCH &&
        platform !== StreamPlatform.YOUTUBE
      ) {
        return null;
      }
      const s = room.streams.find((x) => x.playerId === playerId);
      if (
        !s ||
        (s.platform !== StreamPlatform.TWITCH &&
          s.platform !== StreamPlatform.YOUTUBE)
      ) {
        return null;
      }
      const url = await this.streamValidation.resolveReplayWatchUrl(
        s.platform,
        s.streamUrl,
        false,
        replayMatchWindow,
      );
      return parseReplayWatchUrlToEmbed(url);
    };

    let payload =
      (await tryResolve(player1Id, room.player1StreamPlatform)) ??
      (await tryResolve(player2Id, room.player2StreamPlatform));

    if (!payload && room.streamFeaturedYoutubeVideoId) {
      payload = {
        type: 'youtube',
        twitchChannel: null,
        youtubeVideoId: room.streamFeaturedYoutubeVideoId,
        twitchVideoId: null,
      };
    }

    const twitchLogin = (login: string | null | undefined) =>
      login?.replace(/^#/, '').trim().toLowerCase() || null;

    if (!payload && room.streamFeaturedTwitchLogin) {
      const ch = twitchLogin(room.streamFeaturedTwitchLogin);
      if (ch) {
        payload = {
          type: 'twitch',
          twitchChannel: ch,
          youtubeVideoId: null,
          twitchVideoId: null,
        };
      }
    }

    if (!payload && room.player1StreamPlatform === StreamPlatform.TWITCH) {
      const ch = twitchLogin(room.player1StreamSubject);
      if (ch && room.player1StreamActivatedAt) {
        payload = {
          type: 'twitch',
          twitchChannel: ch,
          youtubeVideoId: null,
          twitchVideoId: null,
        };
      }
    }
    if (!payload && room.player2StreamPlatform === StreamPlatform.TWITCH) {
      const ch = twitchLogin(room.player2StreamSubject);
      if (ch && room.player2StreamActivatedAt) {
        payload = {
          type: 'twitch',
          twitchChannel: ch,
          youtubeVideoId: null,
          twitchVideoId: null,
        };
      }
    }

    return payload;
  }

  /**
   * Probes Twitch/YouTube live state for matches in ROOM_ACTIVE / IN_PROGRESS so the public scores hub
   * can show the watch icon (same rules as {@link PublicStreamsService.listLiveMatchStreams}).
   */
  private async probeLiveStreamsForScoresDay<
    M extends {
      id: string;
      status: MatchStatus;
      matchRoom: { roomCode: string } | null;
    },
  >(
    matches: M[],
    isLiveStatus: (s: MatchStatus) => boolean,
  ): Promise<
    Map<
      string,
      {
        type: 'twitch' | 'youtube';
        twitchChannel: string | null;
        youtubeVideoId: string | null;
        youtubeChannelId: string | null;
      }
    >
  > {
    const out = new Map<
      string,
      {
        type: 'twitch' | 'youtube';
        twitchChannel: string | null;
        youtubeVideoId: string | null;
        youtubeChannelId: string | null;
      }
    >();
    const targets = matches.filter(
      (m) => isLiveStatus(m.status) && !!m.matchRoom?.roomCode,
    );
    const chunkSize = 6;
    for (let i = 0; i < targets.length; i += chunkSize) {
      const chunk = targets.slice(i, i + chunkSize);
      await Promise.all(
        chunk.map(async (m) => {
          const roomCode = m.matchRoom!.roomCode;
          try {
            const snap = await this.matchRoomStreamGate.probeByRoomCode(roomCode);
            if (
              !snap.atLeastOneLive ||
              (!snap.featuredEmbed.twitchChannel &&
                !snap.featuredEmbed.youtubeVideoId &&
                !snap.featuredEmbed.youtubeChannelId)
            ) {
              return;
            }
            const isYoutube =
              snap.featuredEmbed.type === 'youtube' ||
              !!snap.featuredEmbed.youtubeVideoId ||
              !!snap.featuredEmbed.youtubeChannelId;
            out.set(m.id, {
              type: isYoutube ? 'youtube' : 'twitch',
              twitchChannel: snap.featuredEmbed.twitchChannel,
              youtubeVideoId: snap.featuredEmbed.youtubeVideoId,
              youtubeChannelId: snap.featuredEmbed.youtubeChannelId,
            });
          } catch (e) {
            this.logger.warn(
              `Scores hub live stream probe failed for room ${roomCode}: ${(e as Error).message}`,
            );
          }
        }),
      );
    }
    return out;
  }

  /**
   * Spectators see the same public Twitch/YouTube URLs as everyone else. Helix/API probes can lag behind
   * OBS by minutes; once a player has activated Twitch we still expose their channel for site embeds.
   */
  private resolveSpectatorStreamForScoresRow(
    status: MatchStatus,
    room: {
      player1StreamPlatform: StreamPlatform | null;
      player1StreamSubject: string | null;
      player1StreamActivatedAt: Date | null;
      player2StreamPlatform: StreamPlatform | null;
      player2StreamSubject: string | null;
      player2StreamActivatedAt: Date | null;
      streamFeaturedTwitchLogin?: string | null;
      streamFeaturedYoutubeVideoId?: string | null;
    } | null,
    probed: {
      type: 'twitch' | 'youtube';
      twitchChannel: string | null;
      youtubeVideoId: string | null;
      youtubeChannelId: string | null;
    } | null,
  ): {
    liveStream: {
      type: 'twitch' | 'youtube';
      twitchChannel: string | null;
      youtubeVideoId: string | null;
      youtubeChannelId: string | null;
    } | null;
    publicSpectatorUrl: string | null;
  } {
    const live =
      status === MatchStatus.IN_PROGRESS || status === MatchStatus.ROOM_ACTIVE;
    if (!live) {
      return { liveStream: null, publicSpectatorUrl: null };
    }
    if (
      probed &&
      (probed.twitchChannel ||
        probed.youtubeVideoId ||
        probed.youtubeChannelId)
    ) {
      return { liveStream: probed, publicSpectatorUrl: null };
    }
    if (!room) {
      return { liveStream: null, publicSpectatorUrl: null };
    }

    const featuredYt = room.streamFeaturedYoutubeVideoId?.trim();
    if (featuredYt) {
      return {
        liveStream: {
          type: 'youtube',
          twitchChannel: null,
          youtubeVideoId: featuredYt,
          youtubeChannelId: null,
        },
        publicSpectatorUrl: null,
      };
    }

    const featuredTwitch =
      room.streamFeaturedTwitchLogin?.replace(/^#/, '').trim().toLowerCase() ||
      null;
    if (featuredTwitch) {
      return {
        liveStream: {
          type: 'twitch',
          twitchChannel: featuredTwitch,
          youtubeVideoId: null,
          youtubeChannelId: null,
        },
        publicSpectatorUrl: null,
      };
    }

    const twitchLogin = (() => {
      if (
        room.player1StreamPlatform === StreamPlatform.TWITCH &&
        room.player1StreamSubject &&
        room.player1StreamActivatedAt
      ) {
        return room.player1StreamSubject.replace(/^#/, '').toLowerCase();
      }
      if (
        room.player2StreamPlatform === StreamPlatform.TWITCH &&
        room.player2StreamSubject &&
        room.player2StreamActivatedAt
      ) {
        return room.player2StreamSubject.replace(/^#/, '').toLowerCase();
      }
      return null;
    })();

    if (twitchLogin) {
      return {
        liveStream: {
          type: 'twitch',
          twitchChannel: twitchLogin,
          youtubeVideoId: null,
          youtubeChannelId: null,
        },
        publicSpectatorUrl: null,
      };
    }

    const ytChannelId = (() => {
      if (
        room.player1StreamPlatform === StreamPlatform.YOUTUBE &&
        room.player1StreamSubject &&
        room.player1StreamActivatedAt
      ) {
        return room.player1StreamSubject.trim();
      }
      if (
        room.player2StreamPlatform === StreamPlatform.YOUTUBE &&
        room.player2StreamSubject &&
        room.player2StreamActivatedAt
      ) {
        return room.player2StreamSubject.trim();
      }
      return null;
    })();

    if (ytChannelId) {
      return {
        liveStream: null,
        publicSpectatorUrl: `https://www.youtube.com/channel/${ytChannelId}/live`,
      };
    }

    return { liveStream: null, publicSpectatorUrl: null };
  }

  async getActiveSeasonScores(date?: string) {
    const activeSeason = await this.prisma.season.findFirst({
      where: { status: 'ACTIVE' },
      orderBy: [{ year: 'desc' }, { quarter: 'desc' }],
      select: {
        id: true,
        name: true,
        year: true,
        quarter: true,
        startDate: true,
        endDate: true,
      },
    });

    if (!activeSeason) {
      throw new NotFoundException('No active season found');
    }

    const scoresStatuses = [
      MatchStatus.SCHEDULED,
      MatchStatus.ROOM_ACTIVE,
      MatchStatus.IN_PROGRESS,
      MatchStatus.PENDING_PROOF,
      MatchStatus.COMPLETED,
    ];

    const seasonMatchDates = await this.prisma.match.findMany({
      where: {
        status: { in: scoresStatuses },
        league: {
          seasonId: activeSeason.id,
          status: { not: LeagueStatus.DRAFT },
        },
      },
      select: {
        scheduledDate: true,
      },
      orderBy: [{ scheduledDate: 'asc' }],
    });

    let selectedDateObj = date ? new Date(`${date}T00:00:00.000Z`) : new Date();
    if (Number.isNaN(selectedDateObj.getTime())) {
      throw new BadRequestException('Invalid date format. Use YYYY-MM-DD');
    }

    if (!date && seasonMatchDates.length > 0) {
      const firstMatchDate = seasonMatchDates[0].scheduledDate;
      const lastMatchDate = seasonMatchDates[seasonMatchDates.length - 1].scheduledDate;
      if (selectedDateObj < firstMatchDate) {
        selectedDateObj = firstMatchDate;
      } else if (selectedDateObj > lastMatchDate) {
        selectedDateObj = lastMatchDate;
      }
    }

    const dayStart = LeaguesService.startOfDay(selectedDateObj);
    const dayEnd = LeaguesService.endOfDay(selectedDateObj);

    const matches = await this.prisma.match.findMany({
      where: {
        scheduledDate: {
          gte: dayStart,
          lte: dayEnd,
        },
        status: { in: scoresStatuses },
        league: {
          seasonId: activeSeason.id,
          status: { not: LeagueStatus.DRAFT },
        },
      },
      include: {
        league: {
          include: {
            division: true,
            seasonTier: {
              include: {
                season: true,
              },
            },
            season: true,
          },
        },
        player1: {
          include: {
            profile: true,
          },
        },
        player2: {
          include: {
            profile: true,
          },
        },
        result: true,
        matchRoom: {
          select: {
            id: true,
            roomCode: true,
            livePlayer1Score: true,
            livePlayer2Score: true,
            matchEndedAt: true,
            player1StreamPlatform: true,
            player1StreamSubject: true,
            player1StreamActivatedAt: true,
            player2StreamPlatform: true,
            player2StreamSubject: true,
            player2StreamActivatedAt: true,
            streamFeaturedTwitchLogin: true,
            streamFeaturedYoutubeVideoId: true,
            streamLastProbeAt: true,
            vodAnalysisJobs: {
              orderBy: { updatedAt: 'desc' },
              take: 1,
              select: { status: true },
            },
            streams: {
              select: {
                contentAnalysisStatus: true,
                validationStatus: true,
                platform: true,
              },
              orderBy: { createdAt: 'desc' },
              take: 12,
            },
          },
        },
      },
      orderBy: [{ scheduledDate: 'asc' }],
    });

    const isLiveStatus = (s: MatchStatus) =>
      s === MatchStatus.IN_PROGRESS || s === MatchStatus.ROOM_ACTIVE;

    const liveStreamByMatchId = await this.probeLiveStreamsForScoresDay(matches, isLiveStatus);

    const groupsMap = new Map<
      string,
      {
        league: (typeof matches)[number]['league'];
        matches: Array<{
          id: string;
          scheduledDate: Date;
          status: MatchStatus;
          player1Id: string;
          player2Id: string;
          player1: (typeof matches)[number]['player1'];
          player2: (typeof matches)[number]['player2'];
          result: (typeof matches)[number]['result'];
          liveScores: { player1Score: number; player2Score: number } | null;
          liveStream: {
            type: 'twitch' | 'youtube';
            twitchChannel: string | null;
            youtubeVideoId: string | null;
            youtubeChannelId: string | null;
          } | null;
          /** YouTube-only activation when Helix/search has not returned a live video id yet */
          publicSpectatorUrl: string | null;
          replayWatchAvailable: boolean;
          pipelineProcessing: boolean;
          pipelineScorePreview: {
            player1Score: number;
            player2Score: number;
            source: 'vod' | 'room';
          } | null;
        }>;
        counts: { scheduled: number; live: number; completed: number };
      }
    >();

    for (const match of matches) {
      const existing = groupsMap.get(match.leagueId);
      if (!existing) {
        groupsMap.set(match.leagueId, {
          league: match.league,
          matches: [],
          counts: { scheduled: 0, live: 0, completed: 0 },
        });
      }

      const group = groupsMap.get(match.leagueId)!;
      const liveScores = isLiveStatus(match.status) && match.matchRoom
        ? {
            player1Score: match.matchRoom.livePlayer1Score,
            player2Score: match.matchRoom.livePlayer2Score,
          }
        : null;

      const gateStream = buildPublicLiveStreamForScores(
        match.status,
        match.matchRoom,
      );
      const probedLive = liveStreamByMatchId.get(match.id) ?? null;
      const resolved = this.resolveSpectatorStreamForScoresRow(
        match.status,
        match.matchRoom,
        probedLive,
      );
      const liveStream =
        gateStream != null
          ? {
              type: gateStream.type,
              twitchChannel: gateStream.twitchChannel,
              youtubeVideoId: gateStream.youtubeVideoId,
              youtubeChannelId: null,
            }
          : resolved.liveStream;

      const mr = match.matchRoom;
      const replayWatchAvailable = publicReplayWatchEligibleHeuristic(
        match.status,
        mr
          ? {
              matchEndedAt: mr.matchEndedAt,
              player1StreamActivatedAt: mr.player1StreamActivatedAt,
              player2StreamActivatedAt: mr.player2StreamActivatedAt,
            }
          : null,
      );
      const publicSpectatorUrl =
        gateStream != null ? null : resolved.publicSpectatorUrl;

      const pipelineProcessing = await this.resolvePipelineProcessingState({
        status: match.status,
        result: match.result,
        matchRoom: match.matchRoom,
      });

      const pipelineScorePreview = await this.buildPipelineScorePreview(
        mr?.id,
        pipelineProcessing,
        mr?.livePlayer1Score ?? 0,
        mr?.livePlayer2Score ?? 0,
      );

      group.matches.push({
        id: match.id,
        scheduledDate: match.scheduledDate,
        status: match.status,
        player1Id: match.player1Id,
        player2Id: match.player2Id,
        player1: match.player1,
        player2: match.player2,
        result: this.sanitizeResultForPublicScores(match.result),
        liveScores,
        liveStream,
        publicSpectatorUrl,
        replayWatchAvailable,
        pipelineProcessing,
        pipelineScorePreview,
      });

      if (match.status === MatchStatus.SCHEDULED) {
        group.counts.scheduled += 1;
      } else if (isLiveStatus(match.status)) {
        group.counts.live += 1;
      } else {
        group.counts.completed += 1;
      }
    }

    let availableDates: string[] = [];
    if (seasonMatchDates.length > 0) {
      const firstDate = LeaguesService.startOfDay(seasonMatchDates[0].scheduledDate);
      const lastDate = LeaguesService.startOfDay(seasonMatchDates[seasonMatchDates.length - 1].scheduledDate);
      
      let current = firstDate;
      while (current <= lastDate) {
        availableDates.push(current.toISOString().slice(0, 10));
        current = new Date(current.getTime() + 24 * 60 * 60 * 1000);
      }
    } else {
      availableDates = [dayStart.toISOString().slice(0, 10)];
    }

    return {
      season: activeSeason,
      selectedDate: dayStart.toISOString().slice(0, 10),
      availableDates,
      groups: Array.from(groupsMap.values()).sort((a, b) =>
        a.league.name.localeCompare(b.league.name),
      ),
    };
  }

  async getMyLeaguesWithUpcomingMatches(userId: string) {
    const now = new Date();
    const registrations = await this.prisma.leagueRegistration.findMany({
      where: {
        userId,
        status: { in: [RegistrationStatus.PENDING, RegistrationStatus.APPROVED] },
      },
      include: {
        league: {
          include: {
            division: true,
            season: true,
            seasonTier: { select: { tier: true } },
          },
        },
        payment: true,
      },
      orderBy: { registeredAt: 'desc' },
    });

    const result = await Promise.all(
      registrations.map(async (reg) => {
        const joinWindowEnd = new Date(
          now.getTime() +
            MATCH_ROOM_JOIN_WINDOW_MINUTES * 60 * 1000,
        );
        const [liveMatches, upcomingMatches] = await Promise.all([
          this.prisma.match.findMany({
            where: {
              leagueId: reg.leagueId,
              OR: [{ player1Id: userId }, { player2Id: userId }],
              AND: [
                {
                  OR: [
                    {
                      status: {
                        in: [
                          MatchStatus.ROOM_ACTIVE,
                          MatchStatus.IN_PROGRESS,
                          MatchStatus.PENDING_PROOF,
                        ],
                      },
                    },
                    {
                      status: MatchStatus.SCHEDULED,
                      scheduledDate: { lte: joinWindowEnd },
                    },
                  ],
                },
              ],
            },
            include: {
              player1: { include: { profile: true } },
              player2: { include: { profile: true } },
              matchRoom: {
                select: {
                  roomCode: true, status: true, expiresAt: true, proofDeadline: true,
                  matchStartedAt: true, matchEndedAt: true,
                  proofs: { where: { playerId: userId }, select: { id: true }, take: 1 },
                  review: { select: { decision: true } },
                },
              },
            },
            orderBy: { scheduledDate: 'asc' },
          }),
          this.prisma.match.findMany({
            where: {
              leagueId: reg.leagueId,
              status: MatchStatus.SCHEDULED,
              scheduledDate: { gt: joinWindowEnd },
              OR: [{ player1Id: userId }, { player2Id: userId }],
            },
            include: {
              player1: { include: { profile: true } },
              player2: { include: { profile: true } },
              matchRoom: { select: { roomCode: true, status: true, expiresAt: true, proofDeadline: true, matchStartedAt: true, matchEndedAt: true } },
            },
            orderBy: { scheduledDate: 'asc' },
            take: 5,
          }),
        ]);
        const mapMatch = (m: (typeof liveMatches)[number] | (typeof upcomingMatches)[number]) => {
          const opponent = m.player1Id === userId ? m.player2 : m.player1;
          const mr = 'matchRoom' in m ? m.matchRoom : null;
          const room = mr
            ? {
                roomCode: mr.roomCode,
                status: mr.status,
                expiresAt: mr.expiresAt.toISOString(),
                proofDeadline: (mr as any).proofDeadline?.toISOString() ?? null,
                matchStartedAt: (mr as any).matchStartedAt?.toISOString() ?? null,
                matchEndedAt: (mr as any).matchEndedAt?.toISOString() ?? null,
                userProofSubmitted: !!((mr as any).proofs?.length),
                reviewDecision: (mr as any).review?.decision ?? null,
              }
            : undefined;
          return {
            id: m.id,
            scheduledDate: m.scheduledDate,
            status: m.status,
            opponent: opponent ? { id: opponent.id, profile: opponent.profile } : null,
            matchRoom: room,
          };
        };
        const tiersEffective = effectiveSkillTiersForMyLeague({
          tiers: reg.league.tiers ?? [],
          seasonTier: reg.league.seasonTier,
          tierType: reg.league.tierType,
        });
        const tiersOut =
          tiersEffective.length > 0 ? tiersEffective : (reg.league.tiers ?? []);

        return {
          league: {
            id: reg.league.id,
            name: reg.league.name,
            gameVersion: reg.league.gameVersion,
            division: reg.league.division,
            status: reg.league.status,
            tierType: reg.league.tierType,
            tiers: tiersOut,
            seasonTier: reg.league.seasonTier
              ? { tier: reg.league.seasonTier.tier }
              : null,
            season: reg.league.season
              ? { id: reg.league.season.id, name: reg.league.season.name, startDate: reg.league.season.startDate }
              : null,
          },
          registrationId: reg.id,
          registrationStatus: reg.status,
          payment: reg.payment ?? undefined,
          liveMatches: liveMatches.map(mapMatch),
          upcomingMatches: upcomingMatches.map(mapMatch),
        };
      }),
    );

    const statusOrder: Record<string, number> = {
      IN_PROGRESS: 0,
      REGISTRATION_CLOSED: 1,
      REGISTRATION_OPEN: 2,
      COMPLETED: 3,
      DRAFT: 4,
      CANCELLED: 5,
    };
    const getStatusRank = (s: string) => statusOrder[s] ?? 99;

    /** Lower = higher skill (Elite first, then ADVANCED, INTERMEDIATE, BEGINNER). */
    const tierSortRank = (league: {
      tiers: SkillTier[];
      seasonTier: { tier: SkillTier } | null;
    }): number => {
      const rankOf = (t: SkillTier) => {
        const i = MY_LEAGUES_TIER_SORT_ORDER.indexOf(t);
        return i === -1 ? 99 : i;
      };
      if (league.seasonTier?.tier != null) {
        return rankOf(league.seasonTier.tier);
      }
      if (league.tiers?.length) {
        return Math.min(...league.tiers.map((t) => rankOf(t)));
      }
      return 99;
    };

    const seasonSortKey = (league: { season?: { startDate: Date | string } | null }) =>
      league.season?.startDate ? new Date(league.season.startDate).getTime() : 0;

    /** Lower `division.order` first (schema: 1 = Premier … toward Academy). */
    const divisionSortKey = (league: { division?: { order: number } }) =>
      typeof league.division?.order === 'number' ? league.division.order : 999;

    /** Season (newest first) → skill tier (Elite→Beginner) → division (Premier→Academy) → status. */
    result.sort((a, b) => {
      const aSeason = seasonSortKey(a.league);
      const bSeason = seasonSortKey(b.league);
      if (bSeason !== aSeason) {
        return bSeason - aSeason;
      }
      const ta = tierSortRank(a.league as { tiers: SkillTier[]; seasonTier: { tier: SkillTier } | null });
      const tb = tierSortRank(b.league as { tiers: SkillTier[]; seasonTier: { tier: SkillTier } | null });
      if (ta !== tb) {
        return ta - tb;
      }
      const aDiv = divisionSortKey(a.league);
      const bDiv = divisionSortKey(b.league);
      if (aDiv !== bDiv) {
        return aDiv - bDiv;
      }
      return getStatusRank(a.league.status) - getStatusRank(b.league.status);
    });

    return result;
  }

  /** Get my matches for calendar export (iCal). Returns list of { id, scheduledDate, leagueName, opponentName }. */
  async getMyMatchesForCalendar(userId: string) {
    const registrations = await this.prisma.leagueRegistration.findMany({
      where: { userId, status: RegistrationStatus.APPROVED },
      select: { leagueId: true },
    });
    const leagueIds = registrations.map((r) => r.leagueId);
    if (leagueIds.length === 0) {
      return [];
    }

    const now = new Date();
    const pastCutoff = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    const matches = await this.prisma.match.findMany({
      where: {
        leagueId: { in: leagueIds },
        OR: [{ player1Id: userId }, { player2Id: userId }],
        scheduledDate: { gte: pastCutoff },
        status: { in: [MatchStatus.SCHEDULED, MatchStatus.IN_PROGRESS, MatchStatus.COMPLETED] },
      },
      include: {
        league: { select: { name: true } },
        player1: { include: { profile: true } },
        player2: { include: { profile: true } },
      },
      orderBy: { scheduledDate: 'asc' },
    });

    return matches.map((m) => {
      const opponent = m.player1Id === userId ? m.player2 : m.player1;
      const opponentName = opponent?.profile?.displayName ?? opponent?.email ?? 'Opponent';
      return {
        id: m.id,
        scheduledDate: m.scheduledDate,
        leagueName: m.league.name,
        opponentName,
      };
    });
  }

  /** Full iCal document for a user's matches. */
  async buildICalendarForUser(userId: string): Promise<string> {
    const matches = await this.getMyMatchesForCalendar(userId);
    const lines: string[] = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//oneVoneStudios//EN',
      'CALSCALE:GREGORIAN',
    ];
    for (const m of matches) {
      const start = new Date(m.scheduledDate);
      const end = new Date(start.getTime() + 90 * 60 * 1000);
      const formatUtc = (d: Date) =>
        d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
      const summary = `League: ${m.leagueName} vs ${m.opponentName}`
        .replace(/\\/g, '\\\\')
        .replace(/;/g, '\\;')
        .replace(/,/g, '\\,');
      lines.push(
        'BEGIN:VEVENT',
        `UID:match-${m.id}@onevone.play`,
        `DTSTAMP:${formatUtc(new Date())}`,
        `DTSTART:${formatUtc(start)}`,
        `DTEND:${formatUtc(end)}`,
        `SUMMARY:${summary}`,
        'END:VEVENT',
      );
    }
    lines.push('END:VCALENDAR');
    return lines.join('\r\n');
  }

  /** Resolve user id for calendar subscription URL (opaque token). */
  async getUserIdForIcalFeedToken(token: string): Promise<string | null> {
    const trimmed = token?.trim();
    if (!trimmed) return null;
    const user = await this.prisma.user.findFirst({
      where: { icalFeedToken: trimmed } as Prisma.UserWhereInput,
      select: { id: true, disabledAt: true, deletedAt: true },
    });
    if (!user || user.disabledAt || user.deletedAt) {
      return null;
    }
    return user.id;
  }

  async getLeagueById(leagueId: string) {
    const league = await this.prisma.league.findUnique({
      where: { id: leagueId },
      include: {
        division: true,
        seasonTier: { include: { season: true } },
        registrations: {
          include: {
            user: {
              include: {
                profile: true,
                gamingPlatformLinks: true,
                skillVerifications: {
                  where: {
                    status: 'APPROVED',
                  },
                  orderBy: {
                    reviewedAt: 'desc',
                  },
                  take: 1,
                },
              },
            },
            payment: true,
          },
        },
        leagueSeasons: {
          orderBy: {
            startDate: 'desc',
          },
        },
        matches: {
          orderBy: { scheduledDate: 'asc' },
          include: {
            player1: {
              include: {
                profile: true,
              },
            },
            player2: {
              include: {
                profile: true,
              },
            },
            result: true,
            matchRoom: {
              select: {
                id: true,
                roomCode: true, status: true, expiresAt: true, proofDeadline: true,
                matchStartedAt: true, matchEndedAt: true,
                livePlayer1Score: true,
                livePlayer2Score: true,
                forfeitType: true, forfeitResolvedAt: true, forfeitWinnerId: true,
                proofs: { select: { playerId: true }, },
                review: { select: { decision: true } },
                vodAnalysisJobs: {
                  orderBy: { updatedAt: 'desc' },
                  take: 1,
                  select: { status: true },
                },
                streams: {
                  select: {
                    contentAnalysisStatus: true,
                    validationStatus: true,
                    platform: true,
                  },
                  take: 12,
                },
              },
            },
            rescheduleRequests: {
              where: { status: RescheduleRequestStatus.PENDING },
              include: { requestedBy: { include: { profile: true } } },
              orderBy: { createdAt: 'desc' },
              take: 1,
            },
          },
        },
      },
    });

    if (!league) {
      throw new NotFoundException('League not found');
    }

    const matchesWithPipeline = await Promise.all(
      league.matches.map(async (m) => {
        const pipelineProcessing = await this.resolvePipelineProcessingState({
          status: m.status,
          result: m.result,
          matchRoom: m.matchRoom,
        });
        const mr = m.matchRoom;
        const pipelineScorePreview = await this.buildPipelineScorePreview(
          mr?.id,
          pipelineProcessing,
          mr?.livePlayer1Score ?? 0,
          mr?.livePlayer2Score ?? 0,
        );
        return {
          ...m,
          pipelineProcessing,
          pipelineScorePreview,
        };
      }),
    );

    return {
      ...league,
      matches: matchesWithPipeline,
      currentPlayerCount: league.registrations.filter(
        (r) => r.status === RegistrationStatus.APPROVED,
      ).length,
      spotsAvailable:
        league.maxPlayers -
        league.registrations.filter((r) => r.status === RegistrationStatus.APPROVED).length,
    };
  }

  async registerForLeague(userId: string, registerLeagueDto: RegisterLeagueDto) {
    const { leagueId } = registerLeagueDto;

    const league = await this.prisma.league.findUnique({
      where: { id: leagueId },
      include: {
        seasonTier: { include: { season: true } },
        division: { select: { name: true, order: true } },
        registrations: {
          where: {
            status: RegistrationStatus.APPROVED,
          },
        },
      },
    });

    if (!league) {
      throw new NotFoundException('League not found');
    }

    if (league.status !== LeagueStatus.REGISTRATION_OPEN) {
      throw new BadRequestException('League registration is not open');
    }

    const now = new Date();
    const seasonStart = new Date(league.seasonStartDate);

    if (now > seasonStart) {
      throw new BadRequestException('Registration has closed (season has started)');
    }

    const leagueWithRegDates = league as typeof league & {
      registrationStartDate?: Date | null;
      registrationEndDate?: Date | null;
    };
    if (leagueWithRegDates.registrationEndDate) {
      const endOfReg = LeaguesService.endOfDay(new Date(leagueWithRegDates.registrationEndDate));
      if (now > endOfReg) {
        throw new BadRequestException('Registration period has ended');
      }
    }
    if (leagueWithRegDates.registrationStartDate) {
      const startOfReg = LeaguesService.startOfDay(new Date(leagueWithRegDates.registrationStartDate));
      if (now < startOfReg) {
        throw new BadRequestException('Registration has not opened yet');
      }
    }

    const regInclude = {
      user: { include: { profile: true } },
      league: true,
      payment: true,
    };

    // Check if already registered (or has pending payment to resume)
    const existingRegistration = await this.prisma.leagueRegistration.findUnique({
      where: {
        leagueId_userId: {
          leagueId,
          userId,
        },
      },
    });

    if (existingRegistration) {
      // Re-join after withdraw: reuse same registration row, set to PENDING
      if (existingRegistration.status === RegistrationStatus.WITHDRAWN) {
        const seasonIdForRejoin = league.seasonId ?? league.seasonTier?.seasonId;
        const myActiveRegistrationCount = await this.prisma.leagueRegistration.count({
          where: {
            userId,
            status: { in: [RegistrationStatus.PENDING, RegistrationStatus.APPROVED] },
            league: {
              status: { notIn: [LeagueStatus.COMPLETED, LeagueStatus.CANCELLED] },
              ...(seasonIdForRejoin
                ? { seasonId: seasonIdForRejoin }
                : { seasonId: null }),
            },
          },
        });
        if (myActiveRegistrationCount >= 1) {
          throw new BadRequestException(
            seasonIdForRejoin
              ? 'You can join at most one league per season'
              : 'You can join at most one league',
          );
        }
        if (league.registrations.length >= league.maxPlayers) {
          throw new BadRequestException('League is full');
        }
        await this.assertLeagueRegistrationSkillAndDivisionEligibility(userId, league);
        if (league.platform) {
          const platformLink = await this.prisma.gamingPlatformLink.findFirst({
            where: {
              userId,
              platform: league.platform,
              gameVersion: league.gameVersion,
            },
          });
          if (!platformLink) {
            throw new BadRequestException(
              `You must link your ${league.platform} account for ${league.gameVersion} before registering`,
            );
          }
        }

        const updated = await this.prisma.leagueRegistration.update({
          where: { id: existingRegistration.id },
          data: { status: RegistrationStatus.PENDING, approvedAt: null },
          include: regInclude,
        });

        const entryFeeCentsRejoin =
          league.entryFeeCentsAtCreation ?? league.seasonTier?.entryFeeCents ?? 0;

        if (entryFeeCentsRejoin > 0) {
          const payment = await (this.prisma as any).payment.findFirst({
            where: { leagueRegistrationId: existingRegistration.id },
          });
          if (payment?.status === 'SUCCEEDED') {
            return updated;
          }
          const existingPayment = await (this.prisma as any).payment.findFirst({
            where: { leagueRegistrationId: existingRegistration.id },
          });
          if (!existingPayment) {
            await (this.prisma as any).payment.create({
              data: {
                leagueRegistrationId: existingRegistration.id,
                amountCents: entryFeeCentsRejoin,
                currency: 'usd',
                status: 'PENDING',
              },
            });
          } else if (existingPayment.status !== 'PENDING') {
            await (this.prisma as any).payment.update({
              where: { id: existingPayment.id },
              data: { status: 'PENDING', paidAt: null, stripePaymentIntentId: null },
            });
          }
          const { clientSecret } =
            await this.paymentService.createPaymentIntentForLeagueRegistration(
              existingRegistration.id,
              entryFeeCentsRejoin,
              'usd',
              userId,
            );
          return {
            registration: updated,
            clientSecret,
            amountCents: entryFeeCentsRejoin,
          };
        }

        return updated;
      }

      const entryFeeCentsForCheck =
        league.entryFeeCentsAtCreation ?? league.seasonTier?.entryFeeCents ?? 0;
      if (entryFeeCentsForCheck > 0) {
        const paid = await (this.prisma as any).payment.findFirst({
          where: {
            leagueRegistrationId: existingRegistration.id,
            status: 'SUCCEEDED',
          },
        });
        if (!paid) {
          await this.assertLeagueRegistrationSkillAndDivisionEligibility(userId, league);

          // Ensure a PENDING Payment record exists for webhook to update (e.g. if first attempt failed after creating reg)
          const existingPayment = await (this.prisma as any).payment.findFirst({
            where: { leagueRegistrationId: existingRegistration.id },
          });
          if (!existingPayment) {
            await (this.prisma as any).payment.create({
              data: {
                leagueRegistrationId: existingRegistration.id,
                amountCents: entryFeeCentsForCheck,
                currency: 'usd',
                status: 'PENDING',
              },
            });
          }
          const regWithInclude = await this.prisma.leagueRegistration.findUnique({
            where: { id: existingRegistration.id },
            include: {
              user: { include: { profile: true } },
              league: true,
              payment: true,
            },
          });
          if (!regWithInclude) {
            throw new ConflictException('You are already registered for this league');
          }
          const { clientSecret } =
            await this.paymentService.createPaymentIntentForLeagueRegistration(
              existingRegistration.id,
              entryFeeCentsForCheck,
              'usd',
              userId,
            );
          return {
            registration: regWithInclude,
            clientSecret,
            amountCents: entryFeeCentsForCheck,
          };
        }
      }
      throw new ConflictException('You are already registered for this league');
    }

    // Max 1 league per season (when league has seasonId); else global max 1 for legacy leagues
    const seasonId = league.seasonId ?? league.seasonTier?.seasonId;
    const myActiveRegistrationCount = await this.prisma.leagueRegistration.count({
      where: {
        userId,
        status: { in: [RegistrationStatus.PENDING, RegistrationStatus.APPROVED] },
        league: {
          status: { notIn: [LeagueStatus.COMPLETED, LeagueStatus.CANCELLED] },
          ...(seasonId
            ? { seasonId }
            : { seasonId: null }),
        },
      },
    });
    if (myActiveRegistrationCount >= 1) {
      throw new BadRequestException(
        seasonId
          ? 'You can join at most one league per season'
          : 'You can join at most one league',
      );
    }

    // Check if league is full
    if (league.registrations.length >= league.maxPlayers) {
      throw new BadRequestException('League is full');
    }

    await this.assertLeagueRegistrationSkillAndDivisionEligibility(userId, league);

    // Check platform link (only if league has a specific platform requirement)
    if (league.platform) {
      const platformLink = await this.prisma.gamingPlatformLink.findFirst({
        where: {
          userId,
          platform: league.platform,
          gameVersion: league.gameVersion,
        },
      });

      if (!platformLink) {
        throw new BadRequestException(
          `You must link your ${league.platform} account for ${league.gameVersion} before registering`,
        );
      }
    }

    const baseEntryFeeCents =
      league.entryFeeCentsAtCreation ??
      league.seasonTier?.entryFeeCents ??
      0;

    const userRow = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { skillTier: true },
    });
    if (!userRow) {
      throw new NotFoundException('User not found');
    }

    const promoId = registerLeagueDto.promotionalCardInstanceId;
    if (league.requiresPromotionalCard && !promoId) {
      throw new BadRequestException('This league requires a promotional card');
    }

    let entryFeeCents = baseEntryFeeCents;
    let promotionalCardInstanceId: string | undefined;

    if (promoId) {
      const card = await this.prisma.promotionalCardInstance.findFirst({
        where: {
          id: promoId,
          userId,
          status: PromotionalCardInstanceStatus.OWNED,
        },
      });
      if (!card) {
        throw new BadRequestException('Invalid promotional card');
      }
      this.promotionalCardsService.assertCardUsableForLeague(
        card,
        league as typeof league & {
          seasonTier: (typeof league)['seasonTier'];
          division: { name: string | null; order: number };
        },
        userRow.skillTier,
      );
      promotionalCardInstanceId = card.id;
      entryFeeCents = this.promotionalCardsService.computeNetEntryFee(
        baseEntryFeeCents,
        card.valueCents,
      );
    }

    if (entryFeeCents === 0) {
      if (promotionalCardInstanceId) {
        const registration = await this.prisma.$transaction(async (tx) => {
          const reg = await tx.leagueRegistration.create({
            data: {
              leagueId,
              userId,
              status: RegistrationStatus.APPROVED,
              approvedAt: new Date(),
              promotionalCardInstanceId,
            },
          });
          await tx.promotionalCardInstance.update({
            where: { id: promotionalCardInstanceId },
            data: { status: PromotionalCardInstanceStatus.CONSUMED },
          });
          return tx.leagueRegistration.findUniqueOrThrow({
            where: { id: reg.id },
            include: regInclude,
          });
        });
        return registration;
      }
      const registration = await this.prisma.leagueRegistration.create({
        data: {
          leagueId,
          userId,
          status: RegistrationStatus.PENDING,
        },
        include: regInclude,
      });
      return registration;
    }

    if (registerLeagueDto.payWithWallet) {
      const balance = await this.walletService.getBalance(userId);
      if (balance >= entryFeeCents) {
        const registration = await this.prisma.$transaction(async (tx) => {
          const reg = await tx.leagueRegistration.create({
            data: {
              leagueId,
              userId,
              status: RegistrationStatus.PENDING,
              promotionalCardInstanceId,
            },
          });
          if (promotionalCardInstanceId) {
            await tx.promotionalCardInstance.update({
              where: { id: promotionalCardInstanceId },
              data: { status: PromotionalCardInstanceStatus.RESERVED },
            });
          }
          await this.walletService.deductForLeagueEntryInTx(
            tx,
            userId,
            entryFeeCents,
            reg.id,
          );
          await tx.payment.create({
            data: {
              leagueRegistrationId: reg.id,
              amountCents: entryFeeCents,
              currency: 'usd',
              status: 'SUCCEEDED' as const,
              paidAt: new Date(),
            },
          });
          const updated = await tx.leagueRegistration.update({
            where: { id: reg.id },
            data: {
              status: RegistrationStatus.APPROVED,
              approvedAt: new Date(),
            },
            include: regInclude,
          });
          if (promotionalCardInstanceId) {
            await tx.promotionalCardInstance.update({
              where: { id: promotionalCardInstanceId },
              data: { status: PromotionalCardInstanceStatus.CONSUMED },
            });
          }
          return updated;
        });
        return registration;
      }
    }

    const registration = await this.prisma.$transaction(async (tx) => {
      const reg = await tx.leagueRegistration.create({
        data: {
          leagueId,
          userId,
          status: RegistrationStatus.PENDING,
          promotionalCardInstanceId,
        },
        include: regInclude,
      });
      if (promotionalCardInstanceId) {
        await tx.promotionalCardInstance.update({
          where: { id: promotionalCardInstanceId },
          data: { status: PromotionalCardInstanceStatus.RESERVED },
        });
      }
      return reg;
    });

    await this.prisma.payment.create({
      data: {
        leagueRegistrationId: registration.id,
        amountCents: entryFeeCents,
        currency: 'usd',
        status: 'PENDING' as const,
      },
    });

    const { clientSecret, paymentIntentId } =
      await this.paymentService.createPaymentIntentForLeagueRegistration(
        registration.id,
        entryFeeCents,
        'usd',
        userId,
      );

    return {
      registration,
      clientSecret,
      amountCents: entryFeeCents,
    };
  }

  async approveRegistration(registrationId: string) {
    const registration = await this.prisma.leagueRegistration.findUnique({
      where: { id: registrationId },
      include: {
        league: {
          include: {
            seasonTier: { select: { entryFeeCents: true } },
          },
        },
      },
    });

    if (!registration) {
      throw new NotFoundException('Registration not found');
    }

    if (
      registration.status !== RegistrationStatus.PENDING &&
      registration.status !== RegistrationStatus.REJECTED
    ) {
      throw new BadRequestException('Registration has already been approved');
    }

    const entryFeeCents =
      (registration.league as any).entryFeeCentsAtCreation ??
      (registration.league as any).seasonTier?.entryFeeCents ??
      0;
    if (entryFeeCents > 0) {
      const paid = await (this.prisma as any).payment.findFirst({
        where: {
          leagueRegistrationId: registrationId,
          status: 'SUCCEEDED',
        },
      });
      if (!paid) {
        throw new BadRequestException('Registration has not been paid');
      }
    }

    // Check if league is full
    const approvedCount = await this.prisma.leagueRegistration.count({
      where: {
        leagueId: registration.leagueId,
        status: RegistrationStatus.APPROVED,
      },
    });

    if (approvedCount >= registration.league.maxPlayers) {
      throw new BadRequestException('League is full');
    }

    const updated = await this.prisma.leagueRegistration.update({
      where: { id: registrationId },
      data: {
        status: RegistrationStatus.APPROVED,
        approvedAt: new Date(),
      },
      include: {
        user: {
          include: {
            profile: true,
          },
        },
        league: true,
      },
    });

    return updated;
  }

  /**
   * Approve all pending registrations for a league (Admin only). Respects maxPlayers.
   * For paid leagues (entry fee > 0), only approves registrations that have paid (payment status SUCCEEDED).
   */
  async approveAllRegistrations(leagueId: string): Promise<{ approvedCount: number }> {
    const league = await this.prisma.league.findUnique({
      where: { id: leagueId },
      select: {
        id: true,
        maxPlayers: true,
        entryFeeCentsAtCreation: true,
        seasonTier: { select: { entryFeeCents: true } },
      },
    });

    if (!league) {
      throw new NotFoundException('League not found');
    }

    const entryFeeCents =
      league.entryFeeCentsAtCreation ?? league.seasonTier?.entryFeeCents ?? 0;
    const isPaidLeague = entryFeeCents > 0;

    const approvedCount = await this.prisma.leagueRegistration.count({
      where: {
        leagueId,
        status: RegistrationStatus.APPROVED,
      },
    });

    const slotsLeft = Math.max(0, league.maxPlayers - approvedCount);
    if (slotsLeft === 0) {
      return { approvedCount: 0 };
    }

    const allPending = await this.prisma.leagueRegistration.findMany({
      where: {
        leagueId,
        status: RegistrationStatus.PENDING,
      },
      take: slotsLeft + 100,
      select: { id: true },
    });

    let idsToApprove: string[];
    if (isPaidLeague) {
      const pendingIds = allPending.map((r) => r.id);
      const paidRegIds = await (
        this.prisma as any
      ).payment.findMany({
        where: {
          leagueRegistrationId: { in: pendingIds },
          status: 'SUCCEEDED',
        },
        select: { leagueRegistrationId: true },
      });
      const paidSet = new Set(paidRegIds.map((p: { leagueRegistrationId: string }) => p.leagueRegistrationId));
      idsToApprove = allPending
        .filter((r) => paidSet.has(r.id))
        .slice(0, slotsLeft)
        .map((r) => r.id);
    } else {
      idsToApprove = allPending.slice(0, slotsLeft).map((r) => r.id);
    }

    if (idsToApprove.length === 0) {
      return { approvedCount: 0 };
    }

    await this.prisma.leagueRegistration.updateMany({
      where: {
        id: { in: idsToApprove },
      },
      data: {
        status: RegistrationStatus.APPROVED,
        approvedAt: new Date(),
      },
    });

    return { approvedCount: idsToApprove.length };
  }

  async rejectRegistration(registrationId: string) {
    const registration = await this.prisma.leagueRegistration.findUnique({
      where: { id: registrationId },
    });

    if (!registration) {
      throw new NotFoundException('Registration not found');
    }

    // Only update if not already rejected (idempotent)
    if (registration.status === RegistrationStatus.REJECTED) {
      return registration;
    }

    const updated = await this.prisma.leagueRegistration.update({
      where: { id: registrationId },
      data: {
        status: RegistrationStatus.REJECTED,
      },
    });

    return updated;
  }

  /**
   * Withdraw (leave) a league registration. Caller must be the registrant.
   * Allowed only when league status is REGISTRATION_OPEN so the user can leave before being locked in.
   */
  async withdrawRegistration(registrationId: string, userId: string) {
    const registration = await this.prisma.leagueRegistration.findUnique({
      where: { id: registrationId },
      include: {
        league: { select: { id: true, status: true } },
      },
    });

    if (!registration) {
      throw new NotFoundException('Registration not found');
    }

    if (registration.userId !== userId) {
      throw new BadRequestException('You can only withdraw your own registration');
    }

    if (registration.status === RegistrationStatus.WITHDRAWN) {
      return registration;
    }

    const league = registration.league as { id: string; status: LeagueStatus };
    if (league.status !== LeagueStatus.REGISTRATION_OPEN) {
      throw new BadRequestException(
        'You can only leave a league while registration is still open. Once the league has closed registration or started, contact support.',
      );
    }

    await this.promotionalCardsService.releaseCardFromRegistration(registrationId);

    const updated = await this.prisma.leagueRegistration.update({
      where: { id: registrationId },
      data: {
        status: RegistrationStatus.WITHDRAWN,
      },
    });

    return updated;
  }

  /**
   * List registrations that are eligible for refund (Admin only), paginated.
   * Eligible: WITHDRAWN + paid not refunded, or PENDING/APPROVED + league CANCELLED + paid not refunded.
   * Excludes registrations with $0 payments (free leagues).
   */
  async getRegistrationsDueRefund(params: {
    page: number;
    limit: number;
    search?: string;
    tier?: SkillTier;
    divisionId?: string;
  }) {
    const { page, limit, search, tier, divisionId } = params;
    const includeRef = {
      league: { select: { id: true, name: true, status: true, tiers: true, divisionId: true } },
      payment: { select: { id: true, amountCents: true, status: true } },
      user: {
        select: {
          id: true,
          email: true,
          profile: { select: { displayName: true } },
        },
      },
    } as const;

    const baseConditions: Prisma.LeagueRegistrationWhereInput[] = [
      {
        payment: {
          status: PaymentStatus.SUCCEEDED,
          amountCents: { gt: 0 },
        },
      },
      {
        OR: [
          { status: RegistrationStatus.WITHDRAWN },
          {
            status: {
              in: [RegistrationStatus.PENDING, RegistrationStatus.APPROVED],
            },
            league: { status: LeagueStatus.CANCELLED },
          },
        ],
      },
    ];

    if (tier) {
      baseConditions.push({ league: { tiers: { has: tier } } });
    }

    if (divisionId) {
      baseConditions.push({ league: { divisionId } });
    }

    if (search) {
      const term = search.trim();
      if (term) {
        baseConditions.push({
          OR: [
            { user: { email: { contains: term, mode: 'insensitive' } } },
            { user: { profile: { displayName: { contains: term, mode: 'insensitive' } } } },
            { league: { name: { contains: term, mode: 'insensitive' } } },
          ],
        });
      }
    }

    const where: Prisma.LeagueRegistrationWhereInput = { AND: baseConditions };

    const skip = (page - 1) * limit;

    const [total, items] = await Promise.all([
      this.prisma.leagueRegistration.count({ where }),
      this.prisma.leagueRegistration.findMany({
        where,
        include: includeRef,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
    ]);

    const totalPages = total === 0 ? 0 : Math.ceil(total / limit);

    return { items, total, page, limit, totalPages };
  }

  /**
   * Issue refund for a registration that had a successful payment. Admin only.
   * Credits the user's wallet with type REFUND and sets Payment.status to REFUNDED.
   */
  async refundWithdrawnRegistration(registrationId: string) {
    const registration = await this.prisma.leagueRegistration.findUnique({
      where: { id: registrationId },
      include: {
        league: { select: { id: true, name: true, status: true } },
        payment: true,
      },
    });

    if (!registration) {
      throw new NotFoundException('Registration not found');
    }

    const league = registration.league as { id: string; name: string; status: string };
    const isWithdrawn = registration.status === RegistrationStatus.WITHDRAWN;
    const isPaidInCancelledLeague =
      (registration.status === RegistrationStatus.PENDING ||
        registration.status === RegistrationStatus.APPROVED) &&
      league?.status === LeagueStatus.CANCELLED;

    if (!isWithdrawn && !isPaidInCancelledLeague) {
      throw new BadRequestException(
        'Refund is only allowed for withdrawn registrations or paid registrations when the league is cancelled',
      );
    }

    const payment = registration.payment;
    if (!payment) {
      throw new BadRequestException('No payment record for this registration');
    }

    if (payment.status === 'REFUNDED') {
      throw new BadRequestException('This registration has already been refunded');
    }

    if (payment.status !== 'SUCCEEDED') {
      throw new BadRequestException('Refund is only allowed when payment succeeded');
    }

    await this.walletService.addFunds(
      registration.userId,
      payment.amountCents,
      'REFUND',
      'LeagueRegistration',
      registrationId,
      { leagueName: (registration.league as { name: string }).name },
    );

    await this.prisma.payment.update({
      where: { id: payment.id },
      data: { status: 'REFUNDED' },
    });

    const amountDollars = (payment.amountCents / 100).toFixed(2);
    const leagueName = (registration.league as { name: string }).name;
    await this.notificationsService.create({
      userId: registration.userId,
      type: NotificationType.WALLET_ADJUSTED,
      title: 'Refund issued',
      body: `You've been refunded $${amountDollars} for "${leagueName}". The amount has been credited to your wallet.`,
      linkUrl: '/wallet',
    });

    return { refundedCents: payment.amountCents };
  }

  /**
   * Generate round-robin fixtures for a league and create zero PlayerStatistics for standings.
   * Idempotent: no-op if fixtures already exist for the current season.
   */
  async generateFixtures(leagueId: string): Promise<{ matchCount: number; playerCount: number }> {
    const league = await this.prisma.league.findUnique({
      where: { id: leagueId },
      include: {
        leagueSeasons: {
          orderBy: { startDate: 'desc' },
          take: 1,
        },
        registrations: {
          where: { status: RegistrationStatus.APPROVED },
          select: { userId: true },
        },
      },
    });

    if (!league) {
      throw new NotFoundException('League not found');
    }

    if (
      league.status !== LeagueStatus.REGISTRATION_CLOSED &&
      league.status !== LeagueStatus.IN_PROGRESS
    ) {
      throw new BadRequestException(
        'Fixtures can only be generated when league status is REGISTRATION_CLOSED or IN_PROGRESS',
      );
    }

    const season = league.leagueSeasons[0];
    if (!season) {
      throw new BadRequestException('League has no season');
    }

    const existingMatchCount = await this.prisma.match.count({
      where: { leagueId, seasonId: season.id },
    });
    if (existingMatchCount > 0) {
      throw new BadRequestException('Fixtures have already been generated for this season');
    }

    const playerIds = league.registrations.map((r) => r.userId);
    if (playerIds.length < 10) {
      throw new BadRequestException('At least 10 approved players are required to generate fixtures');
    }

    // Use league's season dates (stipulated on league/bulk update) so all fixture times fall within season start–end
    const seasonStart = new Date(league.seasonStartDate);
    seasonStart.setUTCHours(0, 0, 0, 0);
    const seasonEnd = new Date(league.seasonEndDate);
    seasonEnd.setUTCHours(23, 59, 59, 999);
    const windowStart = seasonStart;
    const windowEnd = seasonEnd;
    const windowMs = Math.max(0, windowEnd.getTime() - windowStart.getTime());
    const totalDays = Math.max(1, Math.ceil(windowMs / (24 * 60 * 60 * 1000)));
    // Random hour between 18:00 and 23:00 UTC for each fixture
    const minHourUtc = 18;
    const maxHourUtc = 23;

    const pairs: [string, string][] = [];
    for (let i = 0; i < playerIds.length; i++) {
      for (let j = i + 1; j < playerIds.length; j++) {
        pairs.push([playerIds[i], playerIds[j]]);
      }
    }

    // Shuffle pairs so fixture order is random (not playing opponents in straight order)
    for (let i = pairs.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pairs[i], pairs[j]] = [pairs[j], pairs[i]];
    }

    const matchCount = pairs.length;
    const MIN_GAP_MINUTES = 30; // Minimum gap between matches for same user (30-45 mins)
    const userScheduledTimes = new Map<string, Date[]>();

    // Helper to check if a time conflicts with existing matches for a user
    const hasConflict = (userId: string, proposedTime: Date): boolean => {
      const existingTimes = userScheduledTimes.get(userId) || [];
      const gapMs = MIN_GAP_MINUTES * 60 * 1000;
      return existingTimes.some(
        (existing) => Math.abs(existing.getTime() - proposedTime.getTime()) < gapMs,
      );
    };

    // Helper to find a non-conflicting time slot
    const findAvailableTime = (
      player1Id: string,
      player2Id: string,
      baseDayOffset: number,
      maxAttempts: number = 20,
    ): Date | null => {
      const availableMinutes = [0, 15, 30, 45];
      const availableHours = Array.from(
        { length: maxHourUtc - minHourUtc + 1 },
        (_, i) => minHourUtc + i,
      );

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const dayOffset =
          attempt < 3
            ? baseDayOffset
            : Math.min(
                baseDayOffset + Math.floor(attempt / 3),
                totalDays - 1,
              );

        const hour =
          availableHours[Math.floor(Math.random() * availableHours.length)];
        const minute =
          availableMinutes[
            Math.floor(Math.random() * availableMinutes.length)
          ];

        const candidateTime = new Date(
          Date.UTC(
            windowStart.getUTCFullYear(),
            windowStart.getUTCMonth(),
            windowStart.getUTCDate() + dayOffset,
            hour,
            minute,
            0,
            0,
          ),
        );

        if (candidateTime.getTime() > windowEnd.getTime()) {
          continue;
        }

        if (
          !hasConflict(player1Id, candidateTime) &&
          !hasConflict(player2Id, candidateTime)
        ) {
          return candidateTime;
        }
      }

      return null;
    };

    for (let idx = 0; idx < pairs.length; idx++) {
      const [player1Id, player2Id] = pairs[idx];
      const baseDayOffset =
        totalDays <= 1
          ? 0
          : Math.floor((idx / Math.max(1, matchCount - 1)) * (totalDays - 1));

      let scheduledDate = findAvailableTime(
        player1Id,
        player2Id,
        baseDayOffset,
      );

      if (!scheduledDate) {
        this.logger.warn(
          `Could not find conflict-free time for match ${idx + 1}/${matchCount} (${player1Id} vs ${player2Id}), using fallback`,
        );
        scheduledDate = new Date(
          Date.UTC(
            windowStart.getUTCFullYear(),
            windowStart.getUTCMonth(),
            windowStart.getUTCDate() + baseDayOffset,
            minHourUtc + Math.floor(Math.random() * (maxHourUtc - minHourUtc + 1)),
            0,
            0,
            0,
          ),
        );
        if (scheduledDate.getTime() > windowEnd.getTime()) {
          scheduledDate = new Date(windowEnd.getTime());
        }
      }

      await this.prisma.match.create({
        data: {
          leagueId,
          seasonId: season.id,
          player1Id,
          player2Id,
          scheduledDate,
          status: MatchStatus.SCHEDULED,
        },
      });

      if (!userScheduledTimes.has(player1Id)) {
        userScheduledTimes.set(player1Id, []);
      }
      if (!userScheduledTimes.has(player2Id)) {
        userScheduledTimes.set(player2Id, []);
      }
      userScheduledTimes.get(player1Id)!.push(scheduledDate);
      userScheduledTimes.get(player2Id)!.push(scheduledDate);
    }

    for (const userId of playerIds) {
      await this.prisma.playerStatistics.upsert({
        where: {
          userId_leagueId_seasonId: {
            userId,
            leagueId,
            seasonId: season.id,
          },
        },
        update: {},
        create: {
          userId,
          leagueId,
          seasonId: season.id,
          matchesPlayed: 0,
          wins: 0,
          draws: 0,
          losses: 0,
          goalsFor: 0,
          goalsAgainst: 0,
          points: 0,
        },
      });
    }

    return { matchCount, playerCount: playerIds.length };
  }

  /**
   * Regenerate fixtures when league is not yet in progress and all existing fixtures are SCHEDULED (or CANCELLED/POSTPONED).
   * Deletes existing matches and player stats for the current season, then generates new fixtures using season start/end dates.
   */
  async regenerateFixtures(leagueId: string): Promise<{ matchCount: number; playerCount: number }> {
    const league = await this.prisma.league.findUnique({
      where: { id: leagueId },
      include: {
        leagueSeasons: { orderBy: { startDate: 'desc' }, take: 1 },
      },
    });

    if (!league) {
      throw new NotFoundException('League not found');
    }

    if (
      league.status === LeagueStatus.IN_PROGRESS ||
      league.status === LeagueStatus.COMPLETED ||
      league.status === LeagueStatus.CANCELLED
    ) {
      throw new BadRequestException(
        'Cannot regenerate fixtures once the league is in progress, completed, or cancelled',
      );
    }

    const season = league.leagueSeasons[0];
    if (!season) {
      throw new BadRequestException('League has no season');
    }

    const existingMatches = await this.prisma.match.findMany({
      where: { leagueId, seasonId: season.id },
      select: { status: true },
    });

    const cannotRegenerate = existingMatches.some(
      (m) => m.status === MatchStatus.IN_PROGRESS || m.status === MatchStatus.COMPLETED,
    );
    if (cannotRegenerate) {
      throw new BadRequestException(
        'Cannot regenerate: some fixtures are already in progress or completed',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.playerStatistics.deleteMany({
        where: { leagueId, seasonId: season.id },
      });
      await tx.match.deleteMany({
        where: { leagueId, seasonId: season.id },
      });
    });

    return this.generateFixtures(leagueId);
  }

  async bulkRegenerateFixtures(leagueIds: string[]): Promise<{
    successCount: number;
    failCount: number;
    results: Array<{
      leagueId: string;
      success: boolean;
      matchCount?: number;
      playerCount?: number;
      error?: string;
    }>;
  }> {
    const results: Array<{
      leagueId: string;
      success: boolean;
      matchCount?: number;
      playerCount?: number;
      error?: string;
    }> = [];

    let successCount = 0;
    let failCount = 0;

    for (const leagueId of leagueIds) {
      try {
        const result = await this.regenerateFixtures(leagueId);
        results.push({
          leagueId,
          success: true,
          matchCount: result.matchCount,
          playerCount: result.playerCount,
        });
        successCount++;
      } catch (error) {
        const errorMessage =
          error instanceof Error
            ? error.message
            : typeof error === 'object' && error !== null && 'message' in error
              ? String(error.message)
              : 'Unknown error';
        results.push({
          leagueId,
          success: false,
          error: errorMessage,
        });
        failCount++;
      }
    }

    return {
      successCount,
      failCount,
      results,
    };
  }

  async updateLeagueStatus(leagueId: string, status: LeagueStatus, actorId?: string) {
    const league = await this.prisma.league.findUnique({
      where: { id: leagueId },
      include: {
        leagueSeasons: {
          orderBy: { startDate: 'desc' },
          take: 1,
        },
      },
    });

    if (!league) {
      throw new NotFoundException('League not found');
    }

    const data: { status: LeagueStatus; registrationEndDate?: Date } = { status };
    if (status === LeagueStatus.REGISTRATION_CLOSED) {
      data.registrationEndDate = new Date();
    }

    const updated = await this.prisma.league.update({
      where: { id: leagueId },
      data,
    });

    if (status === LeagueStatus.IN_PROGRESS) {
      const currentSeason = league.leagueSeasons[0];
      if (currentSeason) {
        await this.prisma.leagueSeason.update({
          where: { id: currentSeason.id },
          data: { status: SeasonStatus.IN_PROGRESS },
        });
      } else {
        const seasonStart = new Date(league.seasonStartDate);
        const seasonEnd = new Date(league.seasonEndDate);
        await this.prisma.leagueSeason.create({
          data: {
            leagueId,
            name: this.getSeasonName(seasonStart),
            startDate: seasonStart,
            endDate: seasonEnd,
            status: SeasonStatus.IN_PROGRESS,
          },
        });
      }
    }

    if (status === LeagueStatus.COMPLETED && league.leagueSeasons[0]) {
      await this.prisma.leagueSeason.update({
        where: { id: league.leagueSeasons[0].id },
        data: { status: SeasonStatus.COMPLETED },
      });
    }

    if (status === LeagueStatus.CANCELLED) {
      await this.prisma.match.updateMany({
        where: { leagueId },
        data: { status: MatchStatus.CANCELLED },
      });
      await this.prisma.leagueSeason.updateMany({
        where: { leagueId },
        data: { status: SeasonStatus.CANCELLED },
      });
    }

    if (actorId) {
      await this.audit.log({
        actorId,
        action: AuditAction.LEAGUE_STATUS_CHANGED,
        entityType: 'League',
        entityId: leagueId,
        details: { leagueName: league.name, previousStatus: league.status, newStatus: status },
      });
    }

    return updated;
  }

  /**
   * Update status for multiple leagues in a single transaction (bulk action for admin).
   */
  async bulkUpdateLeagueStatus(leagueIds: string[], status: LeagueStatus, actorId?: string) {
    return this.prisma.$transaction(async (tx) => {
      const results: { id: string; updated: boolean }[] = [];
      for (const leagueId of leagueIds) {
        const league = await tx.league.findUnique({
          where: { id: leagueId },
          include: {
            leagueSeasons: { orderBy: { startDate: 'desc' }, take: 1 },
          },
        });
        if (!league) {
          continue;
        }
        if (league.status === LeagueStatus.COMPLETED || league.status === LeagueStatus.CANCELLED) {
          continue;
        }
        const data: Record<string, unknown> = { status };
        if (status === LeagueStatus.REGISTRATION_CLOSED) {
          data.registrationEndDate = new Date();
        }
        if (status === LeagueStatus.DRAFT) {
          data.registrationStartDate = null;
          data.registrationEndDate = null;
        }
        await tx.league.update({
          where: { id: leagueId },
          data,
        });
        if (status === LeagueStatus.IN_PROGRESS) {
          const currentSeason = league.leagueSeasons[0];
          if (currentSeason) {
            await tx.leagueSeason.update({
              where: { id: currentSeason.id },
              data: { status: SeasonStatus.IN_PROGRESS },
            });
          } else {
            const seasonStart = new Date(league.seasonStartDate);
            const seasonEnd = new Date(league.seasonEndDate);
            await tx.leagueSeason.create({
              data: {
                leagueId,
                name: this.getSeasonName(seasonStart),
                startDate: seasonStart,
                endDate: seasonEnd,
                status: SeasonStatus.IN_PROGRESS,
              },
            });
          }
        }
        if (status === LeagueStatus.COMPLETED && league.leagueSeasons[0]) {
          await tx.leagueSeason.update({
            where: { id: league.leagueSeasons[0].id },
            data: { status: SeasonStatus.COMPLETED },
          });
        }
        if (status === LeagueStatus.CANCELLED) {
          await tx.match.updateMany({
            where: { leagueId },
            data: { status: MatchStatus.CANCELLED },
          });
          await tx.leagueSeason.updateMany({
            where: { leagueId },
            data: { status: SeasonStatus.CANCELLED },
          });
        }
        results.push({ id: leagueId, updated: true });
      }
      if (actorId && results.length > 0) {
        await this.audit.log({
          actorId,
          action: AuditAction.LEAGUE_BULK_STATUS,
          entityType: 'League',
          entityId: results[0].id,
          details: { leagueIds: results.map((r) => r.id), count: results.length, status },
        });
      }
      return { updatedCount: results.length, leagueIds: results.map((r) => r.id) };
    });
  }

  /**
   * Apply the same update (dates, status) to multiple leagues. Skips completed/cancelled leagues.
   */
  async bulkUpdateLeagues(
    leagueIds: string[],
    dto: {
      status?: string;
      seasonStartDate?: string;
      seasonEndDate?: string;
      registrationStartDate?: string | null;
      registrationEndDate?: string | null;
    },
    actorId?: string,
  ): Promise<{ updatedCount: number; leagueIds: string[] }> {
    const updateDto: UpdateLeagueDto = {};
    if (dto.status !== undefined) {
      updateDto.status = dto.status as LeagueStatus;
    }
    if (dto.seasonStartDate !== undefined) updateDto.seasonStartDate = dto.seasonStartDate;
    if (dto.seasonEndDate !== undefined) updateDto.seasonEndDate = dto.seasonEndDate;
    if (dto.registrationStartDate !== undefined) updateDto.registrationStartDate = dto.registrationStartDate;
    if (dto.registrationEndDate !== undefined) updateDto.registrationEndDate = dto.registrationEndDate;

    const updated: string[] = [];
    for (const id of leagueIds) {
      try {
        await this.updateLeague(id, updateDto, undefined);
        updated.push(id);
      } catch {
        // Skip leagues that can't be updated (e.g. completed/cancelled or not found)
      }
    }
    if (actorId && updated.length > 0) {
      await this.audit.log({
        actorId,
        action: AuditAction.LEAGUE_BULK_UPDATE,
        entityType: 'League',
        entityId: updated[0],
        details: { leagueIds: updated, count: updated.length, updatedFields: Object.keys(dto) },
      });
    }
    return { updatedCount: updated.length, leagueIds: updated };
  }

  async updateLeague(leagueId: string, updateLeagueDto: UpdateLeagueDto, actorId?: string) {
    const league = await this.prisma.league.findUnique({
      where: { id: leagueId },
    });

    if (!league) {
      throw new NotFoundException('League not found');
    }

    if (
      league.status === LeagueStatus.COMPLETED ||
      league.status === LeagueStatus.CANCELLED
    ) {
      throw new BadRequestException('Cannot update a completed or cancelled league');
    }

    const data: Record<string, unknown> = {};

    if (updateLeagueDto.status !== undefined) {
      data.status = updateLeagueDto.status;
      if (updateLeagueDto.status === LeagueStatus.REGISTRATION_CLOSED) {
        data.registrationEndDate = new Date();
      }
      if (updateLeagueDto.status === LeagueStatus.DRAFT) {
        data.registrationStartDate = null;
        data.registrationEndDate = null;
      }
      if (
        updateLeagueDto.status === LeagueStatus.REGISTRATION_OPEN &&
        (updateLeagueDto.registrationStartDate === null || updateLeagueDto.registrationStartDate === undefined)
      ) {
        const todayStart = LeaguesService.startOfDay(new Date());
        const regClose = new Date(todayStart);
        regClose.setUTCDate(regClose.getUTCDate() + 10);
        const seasonStart = new Date(todayStart);
        seasonStart.setUTCDate(seasonStart.getUTCDate() + 5);
        const seasonEnd = new Date(seasonStart);
        seasonEnd.setUTCDate(seasonEnd.getUTCDate() + 30);
        data.registrationStartDate = todayStart;
        data.registrationEndDate = LeaguesService.endOfDay(regClose);
        data.seasonStartDate = seasonStart;
        data.seasonEndDate = seasonEnd;
      }
    }
    if (updateLeagueDto.seasonStartDate !== undefined) {
      data.seasonStartDate = new Date(updateLeagueDto.seasonStartDate);
    }
    if (updateLeagueDto.seasonEndDate !== undefined) {
      data.seasonEndDate = new Date(updateLeagueDto.seasonEndDate);
    }
    if (updateLeagueDto.registrationStartDate !== undefined) {
      data.registrationStartDate = updateLeagueDto.registrationStartDate
        ? new Date(updateLeagueDto.registrationStartDate)
        : null;
    }
    if (updateLeagueDto.registrationEndDate !== undefined) {
      data.registrationEndDate = updateLeagueDto.registrationEndDate
        ? new Date(updateLeagueDto.registrationEndDate)
        : null;
    }
    if (data.status === LeagueStatus.REGISTRATION_CLOSED) {
      data.registrationEndDate = new Date();
    }

    const seasonStart = (data.seasonStartDate as Date) ?? league.seasonStartDate;
    const seasonEnd = (data.seasonEndDate as Date) ?? league.seasonEndDate;
    if (new Date(seasonStart) >= new Date(seasonEnd)) {
      throw new BadRequestException('Season end date must be after start date');
    }

    const updated = await this.prisma.league.update({
      where: { id: leagueId },
      data: data as any,
    });

    if (actorId && updateLeagueDto.status !== undefined) {
      await this.audit.log({
        actorId,
        action: AuditAction.LEAGUE_STATUS_CHANGED,
        entityType: 'League',
        entityId: leagueId,
        details: {
          leagueName: league.name,
          previousStatus: league.status,
          newStatus: updateLeagueDto.status,
        },
      });
    }

    if (data.status === LeagueStatus.CANCELLED) {
      await this.prisma.match.updateMany({
        where: { leagueId },
        data: { status: MatchStatus.CANCELLED },
      });
    }

    if (data.status === LeagueStatus.DRAFT) {
      await this.prisma.$transaction(async (tx) => {
        await tx.playerStatistics.deleteMany({ where: { leagueId } });
        await tx.match.deleteMany({ where: { leagueId } });
        await tx.leagueRegistration.deleteMany({ where: { leagueId } });
      });
      await this.prisma.leagueSeason.updateMany({
        where: { leagueId },
        data: { status: SeasonStatus.UPCOMING },
      });
    }

    if (data.status === LeagueStatus.REGISTRATION_OPEN && data.seasonStartDate && data.seasonEndDate) {
      const currentSeason = await this.prisma.leagueSeason.findFirst({
        where: { leagueId },
        orderBy: { startDate: 'desc' },
      });
      if (currentSeason) {
        await this.prisma.leagueSeason.update({
          where: { id: currentSeason.id },
          data: { startDate: seasonStart, endDate: seasonEnd },
        });
      }
    }

    if (data.status === LeagueStatus.IN_PROGRESS) {
      const currentSeason = await this.prisma.leagueSeason.findFirst({
        where: { leagueId },
        orderBy: { startDate: 'desc' },
      });
      if (currentSeason) {
        await this.prisma.leagueSeason.update({
          where: { id: currentSeason.id },
          data: { status: SeasonStatus.IN_PROGRESS },
        });
      }
    }

    if (data.status === LeagueStatus.COMPLETED) {
      const currentSeason = await this.prisma.leagueSeason.findFirst({
        where: { leagueId },
        orderBy: { startDate: 'desc' },
      });
      if (currentSeason) {
        await this.prisma.leagueSeason.update({
          where: { id: currentSeason.id },
          data: { status: SeasonStatus.COMPLETED },
        });
      }
    }

    if (data.status === LeagueStatus.CANCELLED) {
      await this.prisma.leagueSeason.updateMany({
        where: { leagueId },
        data: { status: SeasonStatus.CANCELLED },
      });
    }

    return updated;
  }
}

