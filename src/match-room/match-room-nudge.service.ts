import { mobileRoomUrl } from './mobile-room-url';
import {
  Injectable,
  Logger,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { NotificationType, MatchStatus, MatchRoomStatus } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { MatchGateway } from '../gateway/match.gateway';
import { NotificationsService } from '../notifications/notifications.service';
import { ConfigService } from '../config/config.service';

/**
 * Cooldown between nudges from the *same* sender for the *same* room. 60s
 * is short enough to feel responsive when an opponent is genuinely AFK, long
 * enough to avoid the obvious abuse case of mashing the button to spam pushes.
 */
export const NUDGE_COOLDOWN_MS = 60_000;

export interface NudgeOpponentResult {
  /** True if a notification + socket event were dispatched this call. */
  sent: boolean;
  /** Seconds the caller must wait before they can nudge again. 0 when `sent`. */
  retryAfterSeconds: number;
  /**
   * Where we managed to reach the opponent — useful for the UI toast.
   * `socket` means they're currently in the match room socket channel (most
   * direct), `dashboard` means they're connected to the app but not in the
   * room, `notification_only` means they're fully offline and will only see
   * the in-app notification when they next open the app.
   */
  reachedVia: 'socket' | 'dashboard' | 'notification_only';
}

@Injectable()
export class MatchRoomNudgeService {
  private readonly logger = new Logger(MatchRoomNudgeService.name);
  /**
   * In-memory rate-limit window. Key = `${senderUserId}:${roomCode}`.
   *
   * In-memory is fine for the single-pod dev/prod setup we ship today. If we
   * later run more than one API replica, swap this for Redis (see
   * `support-notification.service` / `match-reminder.service` for the existing
   * shared-DB rate-limit pattern using a column on the row instead of memory).
   */
  private readonly lastSentAt = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: MatchGateway,
    private readonly notifications: NotificationsService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * Send a "you're needed in the match room" prompt to the *other* player.
   *
   * Behavior:
   * 1. Verify the caller is a participant and the room is in a state where
   *    nudging makes sense (not COMPLETED / EXPIRED, match not ended).
   * 2. Enforce a per-sender, per-room cooldown so the button can't be spammed.
   * 3. Always create an in-app notification (so the opponent sees it whenever
   *    they next open the app), then layer realtime channels on top: a
   *    targeted socket emit to the opponent's user-id sockets, and — if they
   *    happen to already be in the match-room socket channel — an in-room
   *    push too.
   */
  async nudgeOpponent(
    roomCode: string,
    senderUserId: string,
  ): Promise<NudgeOpponentResult> {
    const room = await this.prisma.matchRoom.findUnique({
      where: { roomCode: roomCode.trim().toUpperCase() },
      include: {
        match: {
          select: {
            id: true,
            player1Id: true,
            player2Id: true,
            status: true,
            mobileDailyMatch: { select: { matchId: true } },
            league: { select: { name: true } },
            player1: {
              select: { profile: { select: { displayName: true } } },
            },
            player2: {
              select: { profile: { select: { displayName: true } } },
            },
          },
        },
      },
    });

    if (!room) throw new NotFoundException('Match room not found');

    const { match } = room;
    if (
      match.player1Id !== senderUserId &&
      match.player2Id !== senderUserId
    ) {
      throw new ForbiddenException('You are not a participant in this match');
    }

    if (
      room.status === MatchRoomStatus.COMPLETED ||
      match.status === MatchStatus.COMPLETED
    ) {
      throw new BadRequestException(
        'This match is already complete — there is nothing to nudge about.',
      );
    }
    if (room.matchEndedAt) {
      throw new BadRequestException(
        'The match has already ended — nudges are disabled.',
      );
    }
    if (
      room.status === MatchRoomStatus.EXPIRED &&
      match.status !== MatchStatus.PENDING_PROOF
    ) {
      throw new BadRequestException(
        'This match room has expired — nudges are disabled.',
      );
    }

    const rateKey = `${senderUserId}:${room.roomCode}`;
    const now = Date.now();
    const last = this.lastSentAt.get(rateKey);
    if (last != null && now - last < NUDGE_COOLDOWN_MS) {
      const remainingMs = NUDGE_COOLDOWN_MS - (now - last);
      return {
        sent: false,
        retryAfterSeconds: Math.ceil(remainingMs / 1000),
        reachedVia: 'notification_only',
      };
    }
    this.lastSentAt.set(rateKey, now);

    const isSenderPlayer1 = match.player1Id === senderUserId;
    const opponentId = isSenderPlayer1 ? match.player2Id : match.player1Id;
    const senderName =
      (isSenderPlayer1
        ? match.player1.profile?.displayName
        : match.player2.profile?.displayName) ?? 'Your opponent';

    const frontendUrl = this.configService.app?.frontendUrl ?? '';
    const linkUrl = match.mobileDailyMatch
      ? mobileRoomUrl(room.roomCode)
      : `${frontendUrl}/dashboard/match-room?matchId=${match.id}`;

    try {
      await this.notifications.create({
        userId: opponentId,
        type: NotificationType.MATCH_ROOM_OPPONENT_NUDGE,
        title: `${senderName} is waiting for you in the match room`,
        body: `Your match in ${match.league.name} is ready. Open the match room to join.`,
        linkUrl,
        metadata: {
          matchId: match.id,
          roomCode: room.roomCode,
          senderId: senderUserId,
        },
      });
    } catch (err) {
      // We don't want a missing notification row to silently leave the user
      // with no feedback; surface the error to the controller. The cooldown
      // is already burned so they won't be able to retry immediately, which
      // is fine — the failure was logged by NotificationsService too.
      this.logger.error(
        `Nudge notification failed for room ${room.roomCode}: ${(err as Error).message}`,
      );
      throw err;
    }

    let reachedVia: NudgeOpponentResult['reachedVia'] = 'notification_only';
    const opponentInRoomSocket = await this.gateway.isUserInMatchSocketRoom(
      opponentId,
      room.roomCode,
    );
    if (opponentInRoomSocket) {
      this.gateway.emitToRoom(room.roomCode, 'room:opponent-nudge', {
        roomCode: room.roomCode,
        matchId: match.id,
        targetUserId: opponentId,
        senderUserId,
        senderName,
      });
      reachedVia = 'socket';
    } else if (this.gateway.isUserConnected(opponentId)) {
      this.gateway.emitToUser(opponentId, 'room:opponent-nudge', {
        roomCode: room.roomCode,
        matchId: match.id,
        senderUserId,
        senderName,
        linkUrl,
      });
      reachedVia = 'dashboard';
    }

    this.logger.log(
      `Nudge sent by ${senderUserId} → ${opponentId} in room ${room.roomCode} (via ${reachedVia})`,
    );

    return {
      sent: true,
      retryAfterSeconds: 0,
      reachedVia,
    };
  }

  /** Test-only escape hatch so specs can reset the in-memory cooldown table. */
  resetRateLimits(): void {
    this.lastSentAt.clear();
  }
}
