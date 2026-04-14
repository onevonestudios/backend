import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../database/prisma.service';
import { MatchRoomService } from '../match-room/match-room.service';
import { MatchStatus, ScoreAgreementStatus } from '@prisma/client';
import { CronSchedule } from '../common/constants/cron-schedule';
import { MATCH_ROOM_JOIN_WINDOW_MINUTES } from '../common/constants/match-room.constants';

/** Proof grace period in minutes after the initial proof deadline. */
const PROOF_GRACE_MINUTES = 20;

@Injectable()
export class MatchLifecycleService {
  private readonly logger = new Logger(MatchLifecycleService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly matchRoomService: MatchRoomService,
  ) {}

  /**
   * Every minute: move match status by time.
   * - SCHEDULED + no room: create match room when kickoff is within MATCH_ROOM_JOIN_WINDOW_MINUTES
   *   (match stays SCHEDULED until scheduledDate; players can join early)
   * - SCHEDULED → IN_PROGRESS when scheduledDate <= now
   *   (also creates match rooms if missing)
   *
   * Matches are not auto-marked COMPLETED from kickoff/expired-room heuristics; completion
   * comes from the match room flow (forfeit, endMatch / proof / review, etc.).
   */
  @Cron(CronSchedule.EVERY_MINUTE)
  async updateMatchStatusByTime() {
    const now = new Date();
    const joinWindowMs = MATCH_ROOM_JOIN_WINDOW_MINUTES * 60 * 1000;
    const joinWindowEnd = new Date(now.getTime() + joinWindowMs);

    const earlyRoomMatches = await this.prisma.match.findMany({
      where: {
        status: MatchStatus.SCHEDULED,
        scheduledDate: { gt: now, lte: joinWindowEnd },
        matchRoom: null,
      },
      select: { id: true },
    });

    for (const match of earlyRoomMatches) {
      try {
        await this.matchRoomService.createRoom(match.id);
        this.logger.log(
          `Early match room created for match ${match.id} (${MATCH_ROOM_JOIN_WINDOW_MINUTES}m before kickoff window)`,
        );
      } catch (err) {
        this.logger.error(
          `Failed early room create for match ${match.id}: ${(err as Error).message}`,
        );
      }
    }

    const scheduledMatches = await this.prisma.match.findMany({
      where: {
        status: MatchStatus.SCHEDULED,
        scheduledDate: { lte: now },
      },
      select: { id: true, player1Id: true, player2Id: true },
    });

    if (scheduledMatches.length > 0) {
      await this.prisma.match.updateMany({
        where: { id: { in: scheduledMatches.map((m) => m.id) } },
        data: { status: MatchStatus.IN_PROGRESS },
      });

      for (const match of scheduledMatches) {
        try {
          await this.matchRoomService.createRoom(match.id);
        } catch (err) {
          this.logger.error(
            `Failed to create room for match ${match.id}: ${(err as Error).message}`,
          );
        }
      }
    }

    const proofGraceCutoff = new Date(now.getTime() - PROOF_GRACE_MINUTES * 60 * 1000);
    const proofExpired = await this.prisma.match.updateMany({
      where: {
        status: MatchStatus.PENDING_PROOF,
        matchRoom: {
          proofDeadline: { lte: proofGraceCutoff },
          vodAnalysisJobs: {
            none: { status: { in: ['PENDING', 'PROCESSING'] } },
          },
          streams: {
            none: {
              validationStatus: 'VALID',
              platform: { in: ['TWITCH', 'YOUTUBE'] },
              contentAnalysisStatus: { in: ['PENDING', 'RUNNING'] },
            },
          },
        },
      },
      data: { status: MatchStatus.COMPLETED },
    });

    if (
      earlyRoomMatches.length > 0 ||
      scheduledMatches.length > 0 ||
      proofExpired.count > 0
    ) {
      this.logger.log(
        `Match lifecycle: ${earlyRoomMatches.length} early rooms, ${scheduledMatches.length} → IN_PROGRESS (rooms created), ${proofExpired.count} → COMPLETED (proof grace expired)`,
      );
    }

    const staleConfirmations = await this.prisma.matchRoom.findMany({
      where: {
        scoreAgreementStatus: ScoreAgreementStatus.PENDING,
        scoreConfirmationDeadline: { lte: now },
        matchEndedAt: { not: null },
      },
      select: {
        id: true,
        roomCode: true,
        scoreAgreementStatus: true,
        scoreConfirmationDeadline: true,
      },
    });

    for (const staleRoom of staleConfirmations) {
      try {
        await this.matchRoomService.expireScoreConfirmationIfNeeded(staleRoom);
      } catch (err) {
        this.logger.error(
          `Failed score confirmation expiry for room ${staleRoom.roomCode}: ${(err as Error).message}`,
        );
      }
    }
  }
}
