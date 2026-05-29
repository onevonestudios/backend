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
  matchRoomId: string;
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

  /**
   * Loads the room (by code) and verifies the actor may participate in its chat:
   * either one of the two match players, or an admin/super-admin.
   */
  private async requireChatAccess(
    roomCode: string,
    actor: ChatActor,
  ): Promise<{ roomId: string; roomCode: string }> {
    const room = await this.prisma.matchRoom.findUnique({
      where: { roomCode: roomCode.trim().toUpperCase() },
      select: {
        id: true,
        roomCode: true,
        match: { select: { player1Id: true, player2Id: true } },
      },
    });

    if (!room) {
      throw new NotFoundException('Match room not found');
    }

    const isPlayer =
      room.match.player1Id === actor.id || room.match.player2Id === actor.id;

    if (!isPlayer && !this.isAdmin(actor.role)) {
      throw new ForbiddenException(
        'Only the two match players and admins can access this chat',
      );
    }

    return { roomId: room.id, roomCode: room.roomCode };
  }

  private toPayload(message: {
    id: string;
    matchRoomId: string;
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
      matchRoomId: message.matchRoomId,
      text: message.text,
      senderId: message.senderId,
      senderName: displayName || (isAdmin ? 'Admin' : 'Player'),
      senderRole: message.senderRole,
      isAdmin,
      createdAt: message.createdAt.toISOString(),
    };
  }

  async listMessages(
    roomCode: string,
    actor: ChatActor,
    query: { limit?: number; before?: string },
  ): Promise<{ messages: MatchRoomChatMessagePayload[]; hasMore: boolean }> {
    const { roomId } = await this.requireChatAccess(roomCode, actor);
    const take = Math.min(Math.max(query.limit ?? 50, 1), 100);

    let cursorDate: Date | undefined;
    if (query.before) {
      const ref = await this.prisma.matchRoomChatMessage.findFirst({
        where: { id: query.before, matchRoomId: roomId },
        select: { createdAt: true },
      });
      if (!ref) {
        throw new BadRequestException('Invalid before cursor');
      }
      cursorDate = ref.createdAt;
    }

    const rows = await this.prisma.matchRoomChatMessage.findMany({
      where: {
        matchRoomId: roomId,
        ...(cursorDate ? { createdAt: { lt: cursorDate } } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: take + 1,
      select: {
        id: true,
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

  async sendMessage(
    roomCode: string,
    actor: ChatActor,
    rawText: string,
  ): Promise<MatchRoomChatMessagePayload> {
    const { roomId, roomCode: normalizedCode } = await this.requireChatAccess(
      roomCode,
      actor,
    );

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
        matchRoomId: roomId,
        senderId: actor.id,
        senderRole: actor.role,
        text,
      },
      select: {
        id: true,
        matchRoomId: true,
        text: true,
        senderId: true,
        senderRole: true,
        createdAt: true,
        sender: { select: { profile: { select: { displayName: true } } } },
      },
    });

    const payload = this.toPayload(created);
    this.gateway.broadcastChatMessage(normalizedCode, {
      ...payload,
    });
    return payload;
  }
}
