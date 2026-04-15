import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ResultStatus } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { VodAuthoritativeScoresService } from './vod-authoritative-scores.service';
import { MatchVodNoResultEvent } from '../common/events';

/**
 * Checks whether a VOD analysis run produced a positive result (authoritative scores)
 * or whether the match already has a confirmed result. If neither, escalates to admin
 * review by emitting `match.vod.no-result` so an admin can confirm the final result.
 */
@Injectable()
export class VodEscalationService {
  private readonly logger = new Logger(VodEscalationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly vodAuthoritativeScores: VodAuthoritativeScoresService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async checkAndEscalateIfNoResult(matchRoomId: string): Promise<void> {
    try {
      const room = await this.prisma.matchRoom.findUnique({
        where: { id: matchRoomId },
        select: {
          match: {
            select: {
              id: true,
              result: { select: { status: true } },
            },
          },
        },
      });

      if (!room) return;

      const matchId = room.match.id;

      if (room.match.result?.status === ResultStatus.CONFIRMED) {
        this.logger.debug(
          `Room ${matchRoomId}: result already confirmed — skipping VOD escalation`,
        );
        return;
      }

      const vodScores = await this.vodAuthoritativeScores.resolveForRoom(matchRoomId);
      if (vodScores !== null) {
        this.logger.debug(
          `Room ${matchRoomId}: VOD produced authoritative scores — auto-approve path will handle result`,
        );
        return;
      }

      this.logger.warn(
        `Room ${matchRoomId}: VOD analysis produced no authoritative result and match is unconfirmed — escalating to admin review`,
      );

      this.eventEmitter.emit(
        'match.vod.no-result',
        new MatchVodNoResultEvent(matchRoomId, matchId),
      );
    } catch (err) {
      this.logger.error(
        `Failed to check VOD escalation for room ${matchRoomId}: ${(err as Error).message}`,
      );
    }
  }
}
