import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  MatchAvailabilityStatus,
  MatchStatus,
  NotificationType,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ConfigService } from '../config/config.service';

export interface AvailabilityConfirmationDto {
  matchId: string;
  userId: string;
  status: MatchAvailabilityStatus;
  note: string | null;
  updatedAt: Date;
}

export interface MatchAvailabilityPair {
  match: { id: string; scheduledDate: Date };
  player1: AvailabilityConfirmationDto | null;
  player2: AvailabilityConfirmationDto | null;
}

/**
 * Handles per-(match, user) availability self-reports so the opponent and the
 * dashboard match cards can show "Confirmed", "Running late", etc. Trigger
 * points:
 *   • Reminder CTAs (24h / 1h email + notification deep-link)
 *   • Player-facing match card / current-game popup
 *   • Match-room waiting state
 *
 * Writes are idempotent — we upsert by `(matchId, userId)` so a player can
 * change their mind (e.g. "Available" → "Running late") right up to kickoff.
 */
@Injectable()
export class MatchAvailabilityService {
  private readonly logger = new Logger(MatchAvailabilityService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationsService: NotificationsService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * Public entry point used by the controller. Validates that `userId` is a
   * participant of `matchId`, then upserts the confirmation. Notifies the
   * opponent in-app (no email — opponents will see the confirmation in the
   * card / room without us adding inbox noise).
   */
  async setConfirmation(params: {
    matchId: string;
    userId: string;
    status: MatchAvailabilityStatus;
    note?: string | null;
  }): Promise<AvailabilityConfirmationDto> {
    const { matchId, userId, status } = params;
    const note = (params.note ?? null)?.trim() || null;

    const match = await this.prisma.match.findUnique({
      where: { id: matchId },
      select: {
        id: true,
        player1Id: true,
        player2Id: true,
        status: true,
        scheduledDate: true,
        league: { select: { name: true } },
      },
    });
    if (!match) {
      throw new NotFoundException('Match not found');
    }
    if (match.player1Id !== userId && match.player2Id !== userId) {
      throw new ForbiddenException('You are not a participant of this match');
    }
    // Past matches / matches already in progress / completed are not eligible
    // for availability confirmation — there's nothing actionable left to say.
    if (
      match.status !== MatchStatus.SCHEDULED &&
      match.status !== MatchStatus.ROOM_ACTIVE
    ) {
      throw new BadRequestException(
        'Availability can only be set for upcoming matches.',
      );
    }

    const confirmation = await this.prisma.matchAvailabilityConfirmation.upsert(
      {
        where: { matchId_userId: { matchId, userId } },
        create: { matchId, userId, status, note },
        update: { status, note },
      },
    );

    // Notify the opponent — but only when the message is actionable. The
    // typical "I'm available" confirmation is reassuring; running-late /
    // tentative / unavailable updates are urgent and the opponent needs to
    // see them straight away.
    const opponentId =
      match.player1Id === userId ? match.player2Id : match.player1Id;
    if (opponentId && status !== MatchAvailabilityStatus.AVAILABLE) {
      try {
        const frontendUrl = this.configService.app.frontendUrl ?? '';
        const linkUrl = `${frontendUrl}/dashboard/match-room?matchId=${matchId}`;
        await this.notificationsService.create({
          userId: opponentId,
          type: NotificationType.MATCH_AVAILABILITY_OPPONENT_UPDATE,
          title: 'Opponent updated availability',
          body: this.describeStatus(status, match.league.name),
          linkUrl,
          metadata: { matchId, status },
        });
      } catch (err) {
        this.logger.warn(
          `Failed to notify opponent of availability update (match=${matchId}): ${(err as Error).message}`,
        );
      }
    }

    return this.toDto(confirmation);
  }

  /** Returns both confirmations for a match — used by the room / card UI. */
  async getForMatch(matchId: string): Promise<MatchAvailabilityPair> {
    const match = await this.prisma.match.findUnique({
      where: { id: matchId },
      select: { id: true, scheduledDate: true, player1Id: true, player2Id: true },
    });
    if (!match) {
      throw new NotFoundException('Match not found');
    }
    const confirmations = await this.prisma.matchAvailabilityConfirmation.findMany({
      where: { matchId },
    });
    const byUser = new Map(confirmations.map((c) => [c.userId, c]));
    return {
      match: { id: match.id, scheduledDate: match.scheduledDate },
      player1: byUser.has(match.player1Id)
        ? this.toDto(byUser.get(match.player1Id)!)
        : null,
      player2: byUser.has(match.player2Id)
        ? this.toDto(byUser.get(match.player2Id)!)
        : null,
    };
  }

  private describeStatus(
    status: MatchAvailabilityStatus,
    leagueName: string,
  ): string {
    switch (status) {
      case MatchAvailabilityStatus.RUNNING_LATE:
        return `Your opponent in ${leagueName} flagged they will be running late. Stay near the room.`;
      case MatchAvailabilityStatus.TENTATIVE:
        return `Your opponent in ${leagueName} is tentative about kickoff. Consider checking in.`;
      case MatchAvailabilityStatus.UNAVAILABLE:
        return `Your opponent in ${leagueName} marked themselves unavailable. You may want to raise a reschedule request.`;
      default:
        return `Your opponent in ${leagueName} updated their availability.`;
    }
  }

  private toDto(c: {
    matchId: string;
    userId: string;
    status: MatchAvailabilityStatus;
    note: string | null;
    updatedAt: Date;
  }): AvailabilityConfirmationDto {
    return {
      matchId: c.matchId,
      userId: c.userId,
      status: c.status,
      note: c.note,
      updatedAt: c.updatedAt,
    };
  }
}
