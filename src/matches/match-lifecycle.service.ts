import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../database/prisma.service';
import { MatchRoomService } from '../match-room/match-room.service';
import { MatchStatus } from '@prisma/client';
import { CronSchedule } from '../common/constants/cron-schedule';

/** Maximum fixture duration in minutes; after this, match is marked COMPLETED by cron. */
const FIXTURE_DURATION_MINUTES = 8;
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
   * - SCHEDULED → IN_PROGRESS when scheduledDate <= now
   *   (also creates match rooms for newly live matches)
   * - IN_PROGRESS / ROOM_ACTIVE → COMPLETED when scheduledDate + fixture duration <= now
   *   and the match has no room or the room is EXPIRED
   */
  @Cron(CronSchedule.EVERY_MINUTE)
  async updateMatchStatusByTime() {
    const now = new Date();
    const windowEnd = new Date(now.getTime() - FIXTURE_DURATION_MINUTES * 60 * 1000);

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

    const toCompleted = await this.prisma.match.updateMany({
      where: {
        status: { in: [MatchStatus.IN_PROGRESS, MatchStatus.ROOM_ACTIVE] },
        scheduledDate: { lte: windowEnd },
        OR: [
          { matchRoom: null },
          { matchRoom: { status: 'EXPIRED' } },
        ],
      },
      data: { status: MatchStatus.COMPLETED },
    });

    const proofGraceCutoff = new Date(now.getTime() - PROOF_GRACE_MINUTES * 60 * 1000);
    const proofExpired = await this.prisma.match.updateMany({
      where: {
        status: MatchStatus.PENDING_PROOF,
        matchRoom: {
          proofDeadline: { lte: proofGraceCutoff },
        },
      },
      data: { status: MatchStatus.COMPLETED },
    });

    const totalCompleted = toCompleted.count + proofExpired.count;
    if (scheduledMatches.length > 0 || totalCompleted > 0) {
      this.logger.log(
        `Match lifecycle: ${scheduledMatches.length} → IN_PROGRESS (rooms created), ${toCompleted.count} → COMPLETED (expired), ${proofExpired.count} → COMPLETED (proof grace expired)`,
      );
    }
  }
}
