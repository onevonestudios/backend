import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { MatchGateway } from '../gateway/match.gateway';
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
  text: string;
  senderId: string;
  senderName: string;
  senderRole: UserRole;
  isAdmin: boolean;
  createdAt: string;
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
    text: string;
    senderId: string;
    senderRole: UserRole;
    createdAt: Date;
    sender: { profile: { displayName: string | null } | null } | null;
  }): MatchRoomChatMessagePayload {
    const isAdmin = this.isAdmin(message.senderRole);
    const displayName = message.sender?.profile?.displayName?.trim();
    return {
      id: message.id,
      matchId: message.matchId,
      matchRoomId: message.matchRoomId,
      text: message.text,
      senderId: message.senderId,
      senderName: displayName || (isAdmin ? 'Admin' : 'Player'),
      senderRole: message.senderRole,
      isAdmin,
      createdAt: message.createdAt.toISOString(),
    };
  }

  private async listMessagesByMatchInternal(
    matchId: string,
    query: { limit?: number; before?: string },
  ): Promise<{ messages: MatchRoomChatMessagePayload[]; hasMore: boolean }> {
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

    const rows = await this.prisma.matchRoomChatMessage.findMany({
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
        senderId: true,
        senderRole: true,
        createdAt: true,
        sender: { select: { profile: { select: { displayName: true } } } },
      },
    });

    const hasMore = rows.length > take;
    const slice = hasMore ? rows.slice(0, take) : rows;
    return {
      messages: slice.map((m) => this.toPayload(m)).reverse(),
      hasMore,
    };
  }

  async listMessagesByMatch(
    matchId: string,
    actor: ChatActor,
    query: { limit?: number; before?: string },
  ): Promise<{ messages: MatchRoomChatMessagePayload[]; hasMore: boolean }> {
    const access = await this.requireChatAccessByMatch(matchId, actor);
    return this.listMessagesByMatchInternal(access.matchId, query);
  }

  async listMessages(
    roomCode: string,
    actor: ChatActor,
    query: { limit?: number; before?: string },
  ): Promise<{ messages: MatchRoomChatMessagePayload[]; hasMore: boolean }> {
    const access = await this.requireChatAccessByRoomCode(roomCode, actor);
    return this.listMessagesByMatchInternal(access.matchId, query);
  }

  async sendMessageByMatch(
    matchId: string,
    actor: ChatActor,
    rawText: string,
  ): Promise<MatchRoomChatMessagePayload> {
    const access = await this.requireChatAccessByMatch(matchId, actor);
    return this.sendMessageInternal(access, actor, rawText);
  }

  private async sendMessageInternal(
    access: { matchId: string; roomId: string | null; roomCode: string | null },
    actor: ChatActor,
    rawText: string,
  ): Promise<MatchRoomChatMessagePayload> {
    const { roomId, roomCode: normalizedCode, matchId } = access;

    const text = (rawText ?? '').trim();
    if (!text) {
      throw new BadRequestException('Message cannot be empty');
    }
    if (text.length > MATCH_ROOM_CHAT_MAX_LENGTH) {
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
      },
      select: {
        id: true,
        matchId: true,
        matchRoomId: true,
        text: true,
        senderId: true,
        senderRole: true,
        createdAt: true,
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
    return this.sendMessageInternal(access, actor, rawText);
  }
}
