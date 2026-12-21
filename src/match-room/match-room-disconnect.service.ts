import { mobileRoomUrl } from './mobile-room-url';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  DisconnectResolution,
  NotificationType,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { MatchGateway } from '../gateway/match.gateway';
import { NotificationsService } from '../notifications/notifications.service';
import { VodAnalysisQueueService } from '../match-proof/vod-analysis-queue.service';
import { ConfigService } from '../config/config.service';
import { DISCONNECT_REGULATION_THRESHOLD_MINUTES } from '../common/constants/match-room.constants';

export interface DisconnectReportResult {
  resolution: DisconnectResolution;
  minutesElapsed: number;
  /** Wall-clock threshold (minutes) used in the decision. */
  thresholdMinutes: number;
  /**
   * Player-facing copy describing what happens next — surfaced verbatim in the
   * room UI so we don't fork the wording between the API and the frontend.
   */
  policyMessage: string;
  /**
   * The set of actions the room UI should now offer the player. Kept as a
   * discriminated union here (rather than free-form strings) so the frontend
   * gets compile-time safety against typos.
   */
  nextActions: Array<
    | 'REPLAY_AGREED'
    | 'REQUEST_MANUAL_REVIEW'
    | 'WAIT_FOR_VOD_ANALYSIS'
    | 'SUBMIT_PROOF_SCREENSHOT'
    | 'REQUEST_RESCHEDULE'
  >;
}

/**
 * Implements Phase 5 of the player feedback plan: a deterministic, auditable
 * policy for what happens when a match disconnects mid-game.
 *
 * Decision rule:
 *  - **Before** {@link DISCONNECT_REGULATION_THRESHOLD_MINUTES} of wall-clock
 *    elapsed from `matchStartedAt`: not enough match has been played to
 *    declare a result. Players are offered replay, reschedule, or manual
 *    review (room is marked `PENDING_REPLAY` and the existing forfeit cron
 *    leaves it untouched until one of those actions happens).
 *  - **At or after** the threshold: the platform commits to a final score.
 *    VOD analysis is enqueued; we record `PENDING_VOD_ANALYSIS` and the
 *    downstream VOD pipeline updates the room with the resolved score and
 *    flips the resolution to `RESOLVED_BY_VOD` (high confidence) or routes
 *    to admin review (`RESOLVED_MANUAL_REVIEW`) when the VOD score isn't
 *    confident.
 *
 * This service does not directly mutate `matchEndedAt` or `MatchResult` —
 * those transitions go through the existing `endMatch` / VOD analysis paths
 * so we don't bypass risk scoring or duplicate proof submissions.
 */
@Injectable()
export class MatchRoomDisconnectService {
  private readonly logger = new Logger(MatchRoomDisconnectService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: MatchGateway,
    private readonly notificationsService: NotificationsService,
    private readonly vodQueue: VodAnalysisQueueService,
    private readonly configService: ConfigService,
  ) {}

  async reportDisconnect(
    roomCode: string,
    userId: string,
    reason?: string | null,
  ): Promise<DisconnectReportResult> {
    const room = await this.prisma.matchRoom.findUnique({
      where: { roomCode },
      include: {
        match: {
          select: {
            id: true,
            player1Id: true,
            player2Id: true,
            mobileDailyMatch: { select: { matchId: true } },
            league: { select: { name: true } },
          },
        },
      },
    });
    if (!room) {
      throw new NotFoundException('Match room not found');
    }
    if (
      room.match.player1Id !== userId &&
      room.match.player2Id !== userId
    ) {
      throw new ForbiddenException('You are not a participant in this match');
    }
    if (!room.matchStartedAt) {
      throw new BadRequestException(
        'Match has not started yet — there is nothing to disconnect from.',
      );
    }
    if (room.matchEndedAt) {
      throw new BadRequestException(
        'Match already ended — submit your final score / proof in the normal flow.',
      );
    }
    if (room.disconnectReportedAt) {
      // Idempotent re-report: re-emit the existing decision so the client UI
      // can re-render without us double-counting (e.g. on retry after a flaky
      // network).
      return this.buildResultFromRoom({
        minutesElapsed: room.disconnectMinutesElapsed ?? 0,
        resolution: room.disconnectResolution!,
        leagueName: room.match.league.name,
      });
    }

    const now = new Date();
    const minutesElapsed = Math.max(
      0,
      Math.floor(
        (now.getTime() - room.matchStartedAt.getTime()) / 60_000,
      ),
    );
    const threshold = DISCONNECT_REGULATION_THRESHOLD_MINUTES;
    const pastThreshold = minutesElapsed >= threshold;

    const resolution: DisconnectResolution = pastThreshold
      ? DisconnectResolution.PENDING_VOD_ANALYSIS
      : DisconnectResolution.PENDING_REPLAY;

    const sanitisedReason = (reason ?? null)?.trim() || null;

    await this.prisma.matchRoom.update({
      where: { id: room.id },
      data: {
        disconnectReportedAt: now,
        disconnectReportedById: userId,
        disconnectMinutesElapsed: minutesElapsed,
        disconnectResolution: resolution,
        disconnectReason: sanitisedReason,
        disconnectResolutionSource: pastThreshold
          ? 'awaiting:vod-analysis'
          : 'awaiting:player-action',
      },
    });

    if (pastThreshold) {
      try {
        await this.vodQueue.enqueueForRoom(room.id);
      } catch (err) {
        this.logger.error(
          `Failed to enqueue VOD analysis for disconnect resolution (room=${room.id}): ${(err as Error).message}`,
        );
      }
    }

    // Notify the opponent in-app — disconnect events are always actionable
    // for the other side regardless of which way the policy lands.
    const opponentId =
      room.match.player1Id === userId
        ? room.match.player2Id
        : room.match.player1Id;
    try {
      const frontendUrl = this.configService.app.frontendUrl ?? '';
      await this.notificationsService.create({
        userId: opponentId,
        type: NotificationType.MATCH_DISCONNECT_REPORTED,
        title: 'Opponent reported a disconnect',
        body: pastThreshold
          ? `Your opponent in ${room.match.league.name} reported a disconnect after ${minutesElapsed} minutes. The platform will derive the final score from VOD.`
          : `Your opponent in ${room.match.league.name} reported a disconnect after ${minutesElapsed} minutes. You'll be offered replay, reschedule, or manual review.`,
        linkUrl: room.match.mobileDailyMatch
          ? mobileRoomUrl(roomCode)
          : `${frontendUrl}/dashboard/match-room?matchId=${room.match.id}`,
        metadata: {
          matchId: room.match.id,
          roomCode,
          minutesElapsed,
          resolution,
        },
      });
    } catch (err) {
      this.logger.warn(
        `Failed to notify opponent of disconnect (room=${room.id}): ${(err as Error).message}`,
      );
    }

    // Realtime push so both clients can pivot the UI immediately instead of
    // waiting for the next REST poll.
    try {
      this.gateway.emitToRoom(roomCode, 'room:disconnect-reported', {
        roomCode,
        matchId: room.match.id,
        reportedById: userId,
        minutesElapsed,
        resolution,
        reportedAt: now.toISOString(),
      });
    } catch (err) {
      this.logger.warn(
        `Failed to emit disconnect socket event (room=${room.id}): ${(err as Error).message}`,
      );
    }

    return this.buildResultFromRoom({
      minutesElapsed,
      resolution,
      leagueName: room.match.league.name,
    });
  }

  private buildResultFromRoom({
    minutesElapsed,
    resolution,
    leagueName,
  }: {
    minutesElapsed: number;
    resolution: DisconnectResolution;
    leagueName: string;
  }): DisconnectReportResult {
    const threshold = DISCONNECT_REGULATION_THRESHOLD_MINUTES;
    if (resolution === DisconnectResolution.PENDING_VOD_ANALYSIS) {
      return {
        resolution,
        minutesElapsed,
        thresholdMinutes: threshold,
        policyMessage: `Match in ${leagueName} disconnected after ${minutesElapsed} minutes — past the ${threshold}-minute regulation mark. The platform will derive the final score from VOD/OCD. Submit any proof screenshots you have to help corroborate.`,
        nextActions: ['WAIT_FOR_VOD_ANALYSIS', 'SUBMIT_PROOF_SCREENSHOT'],
      };
    }
    return {
      resolution,
      minutesElapsed,
      thresholdMinutes: threshold,
      policyMessage: `Match in ${leagueName} disconnected after ${minutesElapsed} minutes — under the ${threshold}-minute regulation mark. Agree on a replay with your opponent, raise a reschedule, or request manual review.`,
      nextActions: [
        'REPLAY_AGREED',
        'REQUEST_RESCHEDULE',
        'REQUEST_MANUAL_REVIEW',
      ],
    };
  }
}
