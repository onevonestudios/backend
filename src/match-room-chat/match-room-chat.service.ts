import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { MatchGateway } from '../gateway/match.gateway';
import { FileUploadService } from '../common/file-upload/file-upload.service';
import {
  MATCH_ROOM_CHAT_MAX_LENGTH,
} from './dto/send-chat-message.dto';

export interface ChatActor {
  id: string;
  role: UserRole;
}

export interface MatchRoomChatMessagePayload {
  id: string;
  matchId: string;
  matchRoomId: string | null;
  /** Message body. Null for image-only messages. */
  text: string | null;
  /** Public URL of the attached image (S3/R2). Null for text-only messages. */
  imageUrl: string | null;
  senderId: string;
  senderName: string;
  senderRole: UserRole;
  isAdmin: boolean;
  createdAt: string;
  /** ISO timestamp of when a non-sender player first opened the chat. Null = unread. */
  readAt: string | null;
  /** Convenience flag mirroring `readAt !== null` for client read-receipt UI. */
  isRead: boolean;
}

export interface MatchChatListResult {
  messages: MatchRoomChatMessagePayload[];
  hasMore: boolean;
  /** Number of messages from non-viewers still unread by the requesting viewer in this match. */
  unreadCount: number;
}

const ADMIN_ROLES: ReadonlySet<UserRole> = new Set([
  UserRole.ADMIN,
  UserRole.SUPER_ADMIN,
]);

@Injectable()
export class MatchRoomChatService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: MatchGateway,
    private readonly fileUploadService: FileUploadService,
  ) {}

  private isAdmin(role: UserRole): boolean {
    return ADMIN_ROLES.has(role);
  }

  private async requireChatAccessByMatch(
    matchId: string,
    actor: ChatActor,
  ): Promise<{ matchId: string; roomId: string | null; roomCode: string | null }> {
    const match = await this.prisma.match.findUnique({
      where: { id: matchId },
      select: {
        id: true,
        player1Id: true,
        player2Id: true,
        matchRoom: { select: { id: true, roomCode: true } },
      },
    });

    if (!match) {
      throw new NotFoundException('Match not found');
    }

    const isPlayer =
      match.player1Id === actor.id || match.player2Id === actor.id;

    if (!isPlayer && !this.isAdmin(actor.role)) {
      throw new ForbiddenException(
        'Only the two match players and admins can access this chat',
      );
    }

    return {
      matchId: match.id,
      roomId: match.matchRoom?.id ?? null,
      roomCode: match.matchRoom?.roomCode ?? null,
    };
  }

  private async requireChatAccessByRoomCode(
    roomCode: string,
    actor: ChatActor,
  ): Promise<{ matchId: string; roomId: string | null; roomCode: string | null }> {
    const room = await this.prisma.matchRoom.findUnique({
      where: { roomCode: roomCode.trim().toUpperCase() },
      select: { match: { select: { id: true } } },
    });
    if (!room) {
      throw new NotFoundException('Match room not found');
    }
    return this.requireChatAccessByMatch(room.match.id, actor);
  }

  private toPayload(message: {
    id: string;
    matchId: string;
    matchRoomId: string | null;
    text: string | null;
    imageUrl: string | null;
    senderId: string;
    senderRole: UserRole;
    createdAt: Date;
    readAt: Date | null;
    sender: { profile: { displayName: string | null } | null } | null;
  }): MatchRoomChatMessagePayload {
    const isAdmin = this.isAdmin(message.senderRole);
    const displayName = message.sender?.profile?.displayName?.trim();
    return {
      id: message.id,
      matchId: message.matchId,
      matchRoomId: message.matchRoomId,
      text: message.text,
      imageUrl: message.imageUrl,
      senderId: message.senderId,
      senderName: displayName || (isAdmin ? 'Admin' : 'Player'),
      senderRole: message.senderRole,
      isAdmin,
      createdAt: message.createdAt.toISOString(),
      readAt: message.readAt ? message.readAt.toISOString() : null,
      isRead: message.readAt !== null,
    };
  }

  private async listMessagesByMatchInternal(
    matchId: string,
    viewerId: string,
    query: { limit?: number; before?: string },
  ): Promise<MatchChatListResult> {
    const take = Math.min(Math.max(query.limit ?? 50, 1), 100);

    let cursorDate: Date | undefined;
    if (query.before) {
      const ref = await this.prisma.matchRoomChatMessage.findFirst({
        where: { id: query.before, matchId },
        select: { createdAt: true },
      });
      if (!ref) {
        throw new BadRequestException('Invalid before cursor');
      }
      cursorDate = ref.createdAt;
    }

    const [rows, unreadCount] = await Promise.all([
      this.prisma.matchRoomChatMessage.findMany({
        where: {
          matchId,
          ...(cursorDate ? { createdAt: { lt: cursorDate } } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: take + 1,
        select: {
          id: true,
          matchId: true,
          matchRoomId: true,
          text: true,
          imageUrl: true,
          senderId: true,
          senderRole: true,
          createdAt: true,
          readAt: true,
          sender: { select: { profile: { select: { displayName: true } } } },
        },
      }),
      this.countUnreadForViewer(matchId, viewerId),
    ]);

    const hasMore = rows.length > take;
    const slice = hasMore ? rows.slice(0, take) : rows;
    return {
      messages: slice.map((m) => this.toPayload(m)).reverse(),
      hasMore,
      unreadCount,
    };
  }

  async listMessagesByMatch(
    matchId: string,
    actor: ChatActor,
    query: { limit?: number; before?: string },
  ): Promise<MatchChatListResult> {
    const access = await this.requireChatAccessByMatch(matchId, actor);
    return this.listMessagesByMatchInternal(access.matchId, actor.id, query);
  }

  async listMessages(
    roomCode: string,
    actor: ChatActor,
    query: { limit?: number; before?: string },
  ): Promise<MatchChatListResult> {
    const access = await this.requireChatAccessByRoomCode(roomCode, actor);
    return this.listMessagesByMatchInternal(access.matchId, actor.id, query);
  }

  /**
   * Marks every message from non-`viewerId` senders as read. Used when the
   * viewer opens the chat dialog or the in-room chat panel. Mirrors the support
   * chat pattern (`SupportService.markConversationReadBy*`): a scalar
   * `updateMany` where the viewer is excluded so the sender can later see
   * "Read" receipts on their own bubbles.
   *
   * NOTE on 3-party semantics (player + player + admin): `readAt` records "any
   * non-sender player has read this." When player A opens, all messages where
   * `senderId !== A` get stamped, including admin messages — so an admin
   * message that has already been seen by A will not separately stamp for B
   * via this path. The viewer's badge count remains correct because it filters
   * on `senderId !== viewerId AND readAt IS NULL`; messages with `readAt` set
   * by the other player will no longer count toward B's badge. This is the
   * same trade-off support chat makes with a single `readAt` column.
   */
  async markChatReadByMatch(
    matchId: string,
    actor: ChatActor,
  ): Promise<{ unreadCount: number }> {
    const access = await this.requireChatAccessByMatch(matchId, actor);
    return this.markChatReadInternal(access.matchId, actor);
  }

  /** Room-code parallel to {@link markChatReadByMatch}; same semantics. */
  async markChatRead(
    roomCode: string,
    actor: ChatActor,
  ): Promise<{ unreadCount: number }> {
    const access = await this.requireChatAccessByRoomCode(roomCode, actor);
    return this.markChatReadInternal(access.matchId, actor);
  }

  private async markChatReadInternal(
    matchId: string,
    actor: ChatActor,
  ): Promise<{ unreadCount: number }> {
    await this.prisma.matchRoomChatMessage.updateMany({
      where: {
        matchId,
        senderId: { not: actor.id },
        readAt: null,
      },
      data: { readAt: new Date() },
    });
    const unreadCount = await this.countUnreadForViewer(matchId, actor.id);
    return { unreadCount };
  }

  private async countUnreadForViewer(
    matchId: string,
    viewerId: string,
  ): Promise<number> {
    return this.prisma.matchRoomChatMessage.count({
      where: {
        matchId,
        senderId: { not: viewerId },
        readAt: null,
      },
    });
  }

  /**
   * Returns the viewer's unread chat count for every match they're a player
   * in, keyed by `matchId`. Empty entries are omitted so the frontend can
   * cheaply derive "has unread badge?" with `count > 0`.
   *
   * Single round-trip via `groupBy` on `match_room_chat_messages`. We restrict
   * to matches where the viewer is a participant so an attacker can't enumerate
   * other players' unread counts by spamming this endpoint.
   */
  async getUnreadChatCountsForUser(
    userId: string,
  ): Promise<Record<string, number>> {
    const groups = await this.prisma.matchRoomChatMessage.groupBy({
      by: ['matchId'],
      where: {
        readAt: null,
        senderId: { not: userId },
        match: {
          OR: [{ player1Id: userId }, { player2Id: userId }],
        },
      },
      _count: { _all: true },
    });
    const result: Record<string, number> = {};
    for (const group of groups) {
      result[group.matchId] = group._count._all;
    }
    return result;
  }

  async sendMessageByMatch(
    matchId: string,
    actor: ChatActor,
    rawText: string,
  ): Promise<MatchRoomChatMessagePayload> {
    const access = await this.requireChatAccessByMatch(matchId, actor);
    return this.sendMessageInternal(access, actor, { rawText });
  }

  /**
   * Uploads `file` via {@link FileUploadService.uploadImage} (S3 + sharp
   * pipeline shared with match-proof screenshots: PNG/JPG validated, resized
   * to fit 1920x1080, JPEG-encoded) and persists a chat message whose
   * `imageUrl` is the resulting public URL. `rawText` is treated as an
   * optional caption — pass an empty string for image-only.
   */
  async sendImageMessageByMatch(
    matchId: string,
    actor: ChatActor,
    file: Express.Multer.File,
    rawText: string | undefined,
  ): Promise<MatchRoomChatMessagePayload> {
    const access = await this.requireChatAccessByMatch(matchId, actor);
    const imageUrl = await this.fileUploadService.uploadImage(file);
    return this.sendMessageInternal(access, actor, { rawText, imageUrl });
  }

  /** Room-code parallel to {@link sendImageMessageByMatch}; same semantics. */
  async sendImageMessage(
    roomCode: string,
    actor: ChatActor,
    file: Express.Multer.File,
    rawText: string | undefined,
  ): Promise<MatchRoomChatMessagePayload> {
    const access = await this.requireChatAccessByRoomCode(roomCode, actor);
    const imageUrl = await this.fileUploadService.uploadImage(file);
    return this.sendMessageInternal(access, actor, { rawText, imageUrl });
  }

  private async sendMessageInternal(
    access: { matchId: string; roomId: string | null; roomCode: string | null },
    actor: ChatActor,
    body: { rawText?: string | null; imageUrl?: string | null },
  ): Promise<MatchRoomChatMessagePayload> {
    const { roomId, roomCode: normalizedCode, matchId } = access;

    const trimmedText = (body.rawText ?? '').trim();
    const text = trimmedText.length > 0 ? trimmedText : null;
    const imageUrl = body.imageUrl ?? null;

    if (!text && !imageUrl) {
      throw new BadRequestException(
        'Message must include text or an image attachment',
      );
    }
    if (text && text.length > MATCH_ROOM_CHAT_MAX_LENGTH) {
      throw new BadRequestException(
        `Message must be at most ${MATCH_ROOM_CHAT_MAX_LENGTH} characters`,
      );
    }

    const created = await this.prisma.matchRoomChatMessage.create({
      data: {
        matchId,
        matchRoomId: roomId ?? undefined,
        senderId: actor.id,
        senderRole: actor.role,
        text,
        imageUrl,
      },
      select: {
        id: true,
        matchId: true,
        matchRoomId: true,
        text: true,
        imageUrl: true,
        senderId: true,
        senderRole: true,
        createdAt: true,
        readAt: true,
        sender: { select: { profile: { select: { displayName: true } } } },
      },
    });

    const payload = this.toPayload(created);
    if (normalizedCode) {
      this.gateway.broadcastChatMessage(normalizedCode, {
        ...payload,
      });
    }
    return payload;
  }

  async sendMessage(
    roomCode: string,
    actor: ChatActor,
    rawText: string,
  ): Promise<MatchRoomChatMessagePayload> {
    const access = await this.requireChatAccessByRoomCode(roomCode, actor);
    return this.sendMessageInternal(access, actor, { rawText });
  }
}
