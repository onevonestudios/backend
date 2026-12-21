import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '../database/prisma.service';
import { RiskThresholdService } from './risk-threshold.service';
import {
  RiskAction,
  ProofType,
  ProofValidationStatus,
  SkillTier,
} from '@prisma/client';
import { MatchRiskAssessedEvent } from '../common/events';

interface RiskFactor {
  type: string;
  points: number;
  details: string;
  triggeredAt: Date;
  /** When true, points reduce effective risk (trust bonus), not additive penalty. */
  isTrust?: boolean;
}

const DEFAULT_WEIGHTS: Record<string, number> = {
  DURATION_TOO_SHORT: 30,
  DURATION_TOO_LONG: 15,
  PROOF_QUALITY_INSUFFICIENT: 25,
  STREAM_INVALID: 40,
  OPPONENT_PATTERN: 20,
  SUBMISSION_DELAY: 15,
  HISTORICAL_FLAGS: 25,
  NEW_ACCOUNT: 10,
  DUPLICATE_MEDIA: 50,
  METADATA_MISMATCH: 35,
  STREAM_TITLE_MISMATCH: 40,
  SCORE_MONOTONICITY_VIOLATED: 80,
  STREAM_CONTENT_MISMATCH: 35,
  DUAL_STREAM_DIVERGENT: 75,
  OVERHEAD_ID_MISMATCH: 100,
  /** High-tier match: VOD completed but room verification code not seen on broadcast. */
  STREAM_VERIFICATION_MISSING: 30,
  /** Neither player chose home/away — HUD vs P1/P2 mapping may miss trust from VOD. */
  SIDE_UNSET: 12,
  /** HUD kit swatch inference disagrees with declared room sides (VOD). */
  KIT_COLOR_CONFLICTS_DECLARED_SIDES: 18,
};

const DEFAULT_TRUST_MAGNITUDES: Record<string, number> = {
  STREAM_VERIFIED: 25,
  VOD_SCORE_MATCHES_LIVE: 30,
  TEAM_MAPPING_RESOLVED: 15,
  DUAL_STREAM_ALIGNED: 35,
  KIT_COLOR_ALIGNS_DECLARED_SIDES: 12,
};

const TRUST_COMPOUND_EXTRA = 15;

/** When ≥3 trust signals fire, widen auto-approve / soft-flag bands (per-match). */
const TRUST_THRESHOLD_AUTO_APPROVE_BONUS = 10;
const TRUST_THRESHOLD_SOFT_FLAG_BONUS = 6;

function mobileSampleCount(summary: Record<string, unknown>): number {
  const observations = summary.observations as { frames?: unknown } | null;
  function count(samples: unknown, left: string, right: string) {
    if (!Array.isArray(samples)) return 0;
    return samples.filter((sample) =>
      [sample?.[left], sample?.[right]].every(
        (score) => Number.isInteger(score) && score >= 0 && score <= 30,
      ),
    ).length;
  }
  // The timeline reuses observed frames and can be empty when sides are unmapped.
  return Math.max(
    count(observations?.frames, 'left', 'right'),
    count(summary.scoreTimelineSamples, 'homeScore', 'awayScore'),
  );
}

@Injectable()
export class RiskScoringService {
  private readonly logger = new Logger(RiskScoringService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly eventEmitter: EventEmitter2,
    private readonly riskThresholdService: RiskThresholdService,
  ) {}

  async assessMatch(
    matchRoomId: string,
    options?: { emitAssessmentEvent?: boolean },
  ): Promise<{
    totalScore: number;
    normalizedScore: number;
    action: RiskAction;
    factors: RiskFactor[];
  }> {
    const emitAssessmentEvent = options?.emitAssessmentEvent !== false;
    const room = await this.prisma.matchRoom.findUnique({
      where: { id: matchRoomId },
      include: {
        match: {
          include: {
            player1: { select: { id: true, skillTier: true, createdAt: true } },
            player2: { select: { id: true, skillTier: true, createdAt: true } },
          },
        },
        proofs: true,
        streams: true,
      },
    });

    if (!room) throw new Error('Match room not found');

    const mobileLive =
      room.mobileStreamEvidence != null ||
      room.mobileEvidenceMode === 'LIVE_STREAM' ||
      room.streams.some(
        (stream) =>
          (stream.contentAnalysisSummary as { mobilePilot?: boolean } | null)
            ?.mobilePilot === true,
      );

    const config = await this.riskThresholdService.getActiveConfig();
    const weights = { ...DEFAULT_WEIGHTS, ...config.factorWeights };

    const factors: RiskFactor[] = [];
    const now = new Date();

    if (room.matchStartedAt && room.matchEndedAt) {
      const durationMs =
        room.matchEndedAt.getTime() - room.matchStartedAt.getTime();
      const durationMin = durationMs / 60000;

      if (durationMin < 3) {
        factors.push({
          type: 'DURATION_TOO_SHORT',
          points: weights.DURATION_TOO_SHORT,
          details: `Match lasted ${durationMin.toFixed(1)} minutes (minimum: 3)`,
          triggeredAt: now,
        });
      }

      if (durationMin > 60) {
        factors.push({
          type: 'DURATION_TOO_LONG',
          points: weights.DURATION_TOO_LONG,
          details: `Match lasted ${durationMin.toFixed(1)} minutes (unusual length)`,
          triggeredAt: now,
        });
      }
    }

    const premiumStreamTiers: SkillTier[] = [
      SkillTier.ELITE,
      SkillTier.ADVANCED,
    ];
    const roomKickoffTitle = room as typeof room & {
      kickoffStreamTitleHadToken?: boolean | null;
    };
    if (
      !mobileLive &&
      roomKickoffTitle.kickoffStreamTitleHadToken === false &&
      room.streams.length > 0 &&
      (premiumStreamTiers.includes(room.match.player1.skillTier) ||
        premiumStreamTiers.includes(room.match.player2.skillTier))
    ) {
      factors.push({
        type: 'METADATA_MISMATCH',
        points: weights.METADATA_MISMATCH,
        details:
          'Kickoff stream title did not include room or verification code (recommended for high-tier matches)',
        triggeredAt: now,
      });
    }

    const eliteTiers: SkillTier[] = [SkillTier.ELITE];

    for (const proof of room.proofs) {
      const player =
        proof.playerId === room.match.player1Id
          ? room.match.player1
          : room.match.player2;

      if (
        eliteTiers.includes(player.skillTier) &&
        proof.proofType === ProofType.SCREENSHOT
      ) {
        factors.push({
          type: 'PROOF_QUALITY_INSUFFICIENT',
          points: weights.PROOF_QUALITY_INSUFFICIENT,
          details: `Elite player submitted screenshot only`,
          triggeredAt: now,
        });
      }
    }

    for (const stream of room.streams) {
      if (stream.validationStatus === ProofValidationStatus.INVALID) {
        factors.push({
          type: 'STREAM_INVALID',
          points: weights.STREAM_INVALID,
          details: `Stream validation failed: ${stream.validationError || 'unknown'}`,
          triggeredAt: now,
        });
      }
    }

    if (
      !mobileLive &&
      room.streams.length > 0 &&
      room.player1Side == null &&
      room.player2Side == null
    ) {
      factors.push({
        type: 'SIDE_UNSET',
        points: weights.SIDE_UNSET ?? 12,
        details:
          'Neither player set home/away — set sides before proofs for reliable VOD score alignment',
        triggeredAt: now,
      });
    }

    const player1Id = room.match.player1Id;
    const player2Id = room.match.player2Id;
    const oneDayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);

    const recentMatchCount = await this.prisma.match.count({
      where: {
        OR: [
          { player1Id, player2Id },
          { player1Id: player2Id, player2Id: player1Id },
        ],
        scheduledDate: { gte: oneDayAgo },
      },
    });

    if (recentMatchCount > 3) {
      factors.push({
        type: 'OPPONENT_PATTERN',
        points: weights.OPPONENT_PATTERN,
        details: `Same opponent ${recentMatchCount}x in last 24 hours`,
        triggeredAt: now,
      });
    }

    for (const proof of room.proofs) {
      if (
        room.matchEndedAt &&
        proof.submittedAt.getTime() - room.matchEndedAt.getTime() >
          10 * 60 * 1000
      ) {
        factors.push({
          type: 'SUBMISSION_DELAY',
          points: weights.SUBMISSION_DELAY,
          details: `Proof submitted ${Math.round((proof.submittedAt.getTime() - room.matchEndedAt.getTime()) / 60000)} min after match end`,
          triggeredAt: now,
        });
      }
    }

    for (const player of [room.match.player1, room.match.player2]) {
      const priorFlags = await this.prisma.matchReview.count({
        where: {
          matchRoom: {
            match: {
              OR: [{ player1Id: player.id }, { player2Id: player.id }],
            },
          },
          decision: { in: ['REJECTED', 'ESCALATED'] },
        },
      });

      if (priorFlags >= 2) {
        factors.push({
          type: 'HISTORICAL_FLAGS',
          points: weights.HISTORICAL_FLAGS,
          details: `Player ${player.id} has ${priorFlags} prior flags`,
          triggeredAt: now,
        });
      }

      const accountAgeDays =
        (now.getTime() - player.createdAt.getTime()) / (24 * 60 * 60 * 1000);
      if (accountAgeDays < 7) {
        factors.push({
          type: 'NEW_ACCOUNT',
          points: weights.NEW_ACCOUNT,
          details: `Account is ${Math.floor(accountAgeDays)} days old`,
          triggeredAt: now,
        });
      }
    }

    for (const proof of room.proofs) {
      if (!proof.fileHash) continue;
      const duplicate = await this.prisma.matchProof.findFirst({
        where: {
          fileHash: proof.fileHash,
          id: { not: proof.id },
        },
      });
      if (duplicate) {
        factors.push({
          type: 'DUPLICATE_MEDIA',
          points: weights.DUPLICATE_MEDIA,
          details: `File hash matches existing proof ${duplicate.id}`,
          triggeredAt: now,
        });
      }
    }

    let dualStreamDivergent = false;
    let dualStreamAligned = false;
    for (const stream of room.streams) {
      const streamRow = stream as typeof stream & {
        contentAnalysisSummary?: unknown;
      };
      const summary = streamRow.contentAnalysisSummary as
        | Record<string, unknown>
        | null
        | undefined;
      if (!summary) continue;
      if (summary.dualStreamDivergent === true) dualStreamDivergent = true;
      if (summary.dualStreamAligned === true) dualStreamAligned = true;
    }
    if (dualStreamDivergent) {
      factors.push({
        type: 'DUAL_STREAM_DIVERGENT',
        points: weights.DUAL_STREAM_DIVERGENT ?? 75,
        details: 'Independent stream VOD timelines disagreed on score progression',
        triggeredAt: now,
      });
    }
    if (dualStreamAligned) {
      factors.push({
        type: 'DUAL_STREAM_ALIGNED',
        points: DEFAULT_TRUST_MAGNITUDES.DUAL_STREAM_ALIGNED,
        details: 'Two stream perspectives agreed on score timeline',
        triggeredAt: now,
        isTrust: true,
      });
    }

    let anyStreamContentMismatch = mobileLive && room.streams.length === 0;
    for (const stream of room.streams) {
      const streamRow = stream as typeof stream & {
        contentAnalysisStatus?: string | null;
        contentAnalysisSummary?: unknown;
      };
      if (streamRow.contentAnalysisStatus !== 'COMPLETED') {
        if (mobileLive && stream.contentAnalysisError === 'MISSING_FOOTAGE') {
          anyStreamContentMismatch = true;
        }
        continue;
      }
      const summary = streamRow.contentAnalysisSummary as
        | Record<string, unknown>
        | null
        | undefined;
      if (!summary && !mobileLive) continue;

      const samples = mobileLive
        ? mobileSampleCount(summary ?? {})
        : Number(summary?.timelineSampleCount ?? 0);
      const hasReadableFinalHud =
        !mobileLive &&
        typeof summary?.finalHomeScore === 'number' &&
        Number.isFinite(summary.finalHomeScore) &&
        typeof summary.finalAwayScore === 'number' &&
        Number.isFinite(summary.finalAwayScore);
      if (
        samples === 0 &&
        !hasReadableFinalHud &&
        stream.validationStatus === ProofValidationStatus.VALID
      ) {
        anyStreamContentMismatch = true;
      }
      if (!summary) continue;
      const reasons = mobileLive && Array.isArray(summary.reasonCodes)
        ? summary.reasonCodes
        : [];
      if (
        (summary.monotonicityOk === false && samples >= 3) ||
        reasons.includes('SCORE_REGRESSION')
      ) {
        factors.push({
          type: 'SCORE_MONOTONICITY_VIOLATED',
          points: weights.SCORE_MONOTONICITY_VIOLATED ?? 80,
          details: `Score timeline non-monotonic for stream ${stream.id}`,
          triggeredAt: now,
        });
      }
      if (!mobileLive && summary.verificationCodeFound === true) {
        factors.push({
          type: 'STREAM_VERIFIED',
          points: DEFAULT_TRUST_MAGNITUDES.STREAM_VERIFIED,
          details: `Verification code detected on stream ${stream.id}`,
          triggeredAt: now,
          isTrust: true,
        });
      }
      if (
        !mobileLive &&
        summary.verificationCodeFound === false &&
        stream.validationStatus === ProofValidationStatus.VALID &&
        (premiumStreamTiers.includes(room.match.player1.skillTier) ||
          premiumStreamTiers.includes(room.match.player2.skillTier))
      ) {
        factors.push({
          type: 'STREAM_VERIFICATION_MISSING',
          points: weights.STREAM_VERIFICATION_MISSING ?? 30,
          details: `Verification code not detected on VOD for stream ${stream.id} (high-tier expectation)`,
          triggeredAt: now,
        });
      }
      if (summary.overheadNameplateForeign === true || reasons.includes('IDENTITY_CONFLICT')) {
        factors.push({
          type: 'OVERHEAD_ID_MISMATCH',
          points: weights.OVERHEAD_ID_MISMATCH ?? 100,
          details: mobileLive
            ? `Mobile identity conflict (stream ${stream.id})`
            : `Overhead/nameplate OCR did not match linked gaming IDs (stream ${stream.id})`,
          triggeredAt: now,
        });
      }
      if (mobileLive) continue;
      if (summary.vodScoreMatchesLive === true) {
        factors.push({
          type: 'VOD_SCORE_MATCHES_LIVE',
          points: DEFAULT_TRUST_MAGNITUDES.VOD_SCORE_MATCHES_LIVE,
          details: `VOD final score matched live room score (stream ${stream.id})`,
          triggeredAt: now,
          isTrust: true,
        });
      }
      if (
        summary.kitColorAgentEnabled === true &&
        summary.kitColorMeetsRiskThreshold === true &&
        summary.kitColorDeclaredSidesMatch === true
      ) {
        factors.push({
          type: 'KIT_COLOR_ALIGNS_DECLARED_SIDES',
          points: DEFAULT_TRUST_MAGNITUDES.KIT_COLOR_ALIGNS_DECLARED_SIDES,
          details: `HUD kit-colour inference aligned with declared sides (stream ${stream.id})`,
          triggeredAt: now,
          isTrust: true,
        });
      }
      if (
        summary.kitColorAgentEnabled === true &&
        summary.kitColorMeetsRiskThreshold === true &&
        summary.kitColorDeclaredSidesMatch === false
      ) {
        factors.push({
          type: 'KIT_COLOR_CONFLICTS_DECLARED_SIDES',
          points: weights.KIT_COLOR_CONFLICTS_DECLARED_SIDES ?? 18,
          details: `HUD kit-colour inference conflicted with declared sides (stream ${stream.id})`,
          triggeredAt: now,
        });
      }
    }
    if (anyStreamContentMismatch) {
      factors.push({
        type: 'STREAM_CONTENT_MISMATCH',
        points: weights.STREAM_CONTENT_MISMATCH ?? 35,
        details: mobileLive
          ? 'Mobile footage missing or no readable score frames'
          : 'VOD analysis found no readable scoreboard frames on validated stream(s)',
        triggeredAt: now,
      });
    }

    const leagueSeasonId = room.match.seasonId;
    if (leagueSeasonId) {
      const prismaX = this.prisma as unknown as {
        teamDetectionResult: {
          findMany: (args: {
            where: { matchRoomId: string };
          }) => Promise<
            Array<{ userId: string; detectedClubKey: string; confidence: number }>
          >;
        };
        confirmedTeamSelection: {
          findUnique: (args: {
            where: {
              userId_leagueSeasonId: {
                userId: string;
                leagueSeasonId: string;
              };
            };
          }) => Promise<{ clubKey: string } | null>;
        };
      };
      const detections = await prismaX.teamDetectionResult.findMany({
        where: { matchRoomId },
      });
      let teamTrust = false;
      for (const d of detections) {
        if (d.confidence < 0.5) continue;
        const conf = await prismaX.confirmedTeamSelection.findUnique({
          where: {
            userId_leagueSeasonId: {
              userId: d.userId,
              leagueSeasonId,
            },
          },
        });
        if (conf && conf.clubKey === d.detectedClubKey) {
          teamTrust = true;
          break;
        }
      }
      if (teamTrust) {
        factors.push({
          type: 'TEAM_MAPPING_RESOLVED',
          points: DEFAULT_TRUST_MAGNITUDES.TEAM_MAPPING_RESOLVED,
          details: 'Detected club matched player-confirmed team for this season',
          triggeredAt: now,
          isTrust: true,
        });
      }
    }

    const penaltySum = factors
      .filter((f) => !f.isTrust)
      .reduce((sum, f) => sum + f.points, 0);
    const trustSum = factors
      .filter((f) => f.isTrust)
      .reduce((sum, f) => sum + f.points, 0);
    const trustSignalCount = factors.filter((f) => f.isTrust).length;
    const compound =
      trustSignalCount >= 2 ? TRUST_COMPOUND_EXTRA : 0;
    const effectivePenalty = Math.max(
      0,
      penaltySum - trustSum - compound,
    );

    const maxPossibleRisk = Object.values(weights).reduce(
      (a, b) => a + b,
      0,
    );
    const normalizedScore = Math.min(
      100,
      Math.round((effectivePenalty / maxPossibleRisk) * 100),
    );

    let thresholdConfig = config;
    if (trustSignalCount >= 3) {
      thresholdConfig = {
        ...config,
        autoApproveMax: config.autoApproveMax + TRUST_THRESHOLD_AUTO_APPROVE_BONUS,
        softFlagMax: config.softFlagMax + TRUST_THRESHOLD_SOFT_FLAG_BONUS,
      };
    }

    let action = this.riskThresholdService.resolveAction(
      normalizedScore,
      thresholdConfig,
    );
    if (dualStreamDivergent || mobileLive) {
      action = RiskAction.HARD_FLAG;
    }

    const totalScore = effectivePenalty;

    await this.prisma.matchRiskAssessment.upsert({
      where: { matchRoomId },
      create: {
        matchRoomId,
        totalScore,
        normalizedScore,
        factors: JSON.parse(JSON.stringify(factors)),
        action,
      },
      update: {
        totalScore,
        normalizedScore,
        factors: JSON.parse(JSON.stringify(factors)),
        action,
        assessedAt: now,
      },
    });

    if (emitAssessmentEvent) {
      this.eventEmitter.emit(
        'match.risk.assessed',
        new MatchRiskAssessedEvent(
          matchRoomId,
          room.matchId,
          normalizedScore,
          action,
        ),
      );
    }

    this.logger.log(
      `Risk assessment for room ${matchRoomId}: score=${normalizedScore}, action=${action}`,
    );

    return { totalScore, normalizedScore, action, factors };
  }
}
