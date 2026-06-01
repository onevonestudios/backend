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
   * - At/after kickoff: ensure a room exists, but DO NOT auto-promote the match to IN_PROGRESS.
   *   Matches transition to ROOM_ACTIVE only when both players join, and to IN_PROGRESS only when
   *   {@link MatchRoomService.startMatch} runs (which requires both joined + stream gate passing).
   *   Forfeit cron handles the kickoff-passed-but-no-one-joined case separately.
   *
   * Auto-promoting at kickoff caused "live match" badges/embeds to fire when no players had
   * actually joined the room, leading to misleading streams-feed and "live" pills on the
   * dashboard / league pages. Driving status from real player actions fixes that class of bug.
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

    const scheduledMatchesAtKickoff = await this.prisma.match.findMany({
      where: {
        status: MatchStatus.SCHEDULED,
        scheduledDate: { lte: now },
        matchRoom: null,
      },
      select: { id: true },
    });

    for (const match of scheduledMatchesAtKickoff) {
      try {
        await this.matchRoomService.createRoom(match.id);
      } catch (err) {
        this.logger.error(
          `Failed to create room for match ${match.id}: ${(err as Error).message}`,
        );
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
      scheduledMatchesAtKickoff.length > 0 ||
      proofExpired.count > 0
    ) {
      this.logger.log(
        `Match lifecycle: ${earlyRoomMatches.length} early rooms, ${scheduledMatchesAtKickoff.length} kickoff rooms (status untouched — driven by player actions), ${proofExpired.count} → COMPLETED (proof grace expired)`,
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
