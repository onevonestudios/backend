import {
  Injectable,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { SupportConversationStatus, UserRole } from '@prisma/client';

const LAST_MESSAGE_PREVIEW_LENGTH = 80;

const CONVERSATION_INCLUDE = {
  messages: {
    orderBy: { createdAt: 'asc' as const },
    include: {
      sender: {
        select: {
          id: true,
          role: true,
          profile: { select: { displayName: true } },
        },
      },
    },
  },
};

type Viewer = 'user' | 'staff';

@Injectable()
export class SupportService {
  constructor(private readonly prisma: PrismaService) {}

  async getOrCreateConversation(userId: string) {
    let conv = await this.prisma.supportConversation.findUnique({
      where: { userId },
      include: CONVERSATION_INCLUDE,
    });
    if (!conv) {
      conv = await this.prisma.supportConversation.create({
        data: { userId, status: SupportConversationStatus.OPEN },
        include: CONVERSATION_INCLUDE,
      });
    }
    return this.toConversationWithMessages(conv, 'user');
  }

  async getConversationForUser(userId: string) {
    const conv = await this.prisma.supportConversation.findUnique({
      where: { userId },
      include: CONVERSATION_INCLUDE,
    });
    if (!conv) {
      return null;
    }
    return this.toConversationWithMessages(conv, 'user');
  }

  async sendMessageAsUser(userId: string, body: string) {
    const conv = await this.getOrCreateConversation(userId);
    if (conv.status === 'CLOSED') {
      throw new ForbiddenException('This support conversation is closed');
    }
    await this.prisma.supportMessage.create({
      data: {
        conversationId: conv.id,
        senderId: userId,
        body,
      },
    });
    await this.prisma.supportConversation.update({
      where: { id: conv.id },
      data: { updatedAt: new Date() },
    });
    return this.getConversationForUser(userId);
  }

  /**
   * Marks every message the *user* has not yet seen (i.e. staff replies) as read.
   * Returns the refreshed conversation, or null if the user has no conversation.
   */
  async markConversationReadByUser(userId: string) {
    const conv = await this.prisma.supportConversation.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!conv) {
      return null;
    }
    await this.prisma.supportMessage.updateMany({
      where: { conversationId: conv.id, senderId: { not: userId }, readAt: null },
      data: { readAt: new Date() },
    });
    return this.getConversationForUser(userId);
  }

  async listConversationsForAdmin(params: {
    page?: number;
    limit?: number;
    status?: SupportConversationStatus;
  }) {
    const page = Math.max(1, params.page ?? 1);
    const limit = Math.min(50, Math.max(1, params.limit ?? 20));
    const skip = (page - 1) * limit;
    const where = params.status ? { status: params.status } : {};

    const [items, total] = await Promise.all([
      this.prisma.supportConversation.findMany({
        where,
        orderBy: { updatedAt: 'desc' },
        skip,
        take: limit,
        include: {
          user: {
            select: {
              id: true,
              email: true,
              profile: { select: { displayName: true } },
            },
          },
          messages: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { body: true, createdAt: true },
          },
        },
      }),
      this.prisma.supportConversation.count({ where }),
    ]);

    const unreadByConversation = await this.countUnreadFromUsers(items);

    return {
      items: items.map((c) => ({
        id: c.id,
        userId: c.userId,
        status: c.status,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        userDisplayName:
          c.user.profile?.displayName ??
          c.user.email ??
          `User ${c.userId.slice(0, 8)}`,
        lastMessagePreview: c.messages[0]
          ? c.messages[0].body.slice(0, LAST_MESSAGE_PREVIEW_LENGTH) +
            (c.messages[0].body.length > LAST_MESSAGE_PREVIEW_LENGTH ? '…' : '')
          : null,
        lastMessageAt: c.messages[0]?.createdAt ?? null,
        unreadCount: unreadByConversation.get(c.id) ?? 0,
      })),
      total,
      page,
      limit,
    };
  }

  async getConversationForAdmin(conversationId: string) {
    const conv = await this.prisma.supportConversation.findUnique({
      where: { id: conversationId },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            profile: { select: { displayName: true } },
          },
        },
        ...CONVERSATION_INCLUDE,
      },
    });
    if (!conv) {
      throw new NotFoundException('Conversation not found');
    }
    return this.toConversationWithMessages(conv, 'staff');
  }

  async replyAsAdmin(conversationId: string, adminId: string, body: string) {
    const conv = await this.prisma.supportConversation.findUnique({
      where: { id: conversationId },
    });
    if (!conv) {
      throw new NotFoundException('Conversation not found');
    }
    await this.prisma.supportMessage.create({
      data: {
        conversationId,
        senderId: adminId,
        body,
      },
    });
    await this.prisma.supportConversation.update({
      where: { id: conversationId },
      data: { updatedAt: new Date() },
    });
    return this.getConversationForAdmin(conversationId);
  }

  /**
   * Marks every message *staff* has not yet seen (i.e. the user's own messages)
   * as read. Returns the refreshed conversation.
   */
  async markConversationReadByStaff(conversationId: string) {
    const conv = await this.prisma.supportConversation.findUnique({
      where: { id: conversationId },
      select: { id: true, userId: true },
    });
    if (!conv) {
      throw new NotFoundException('Conversation not found');
    }
    await this.prisma.supportMessage.updateMany({
      where: { conversationId: conv.id, senderId: conv.userId, readAt: null },
      data: { readAt: new Date() },
    });
    return this.getConversationForAdmin(conversationId);
  }

  /**
   * For a page of admin conversations, counts the messages sent *by each user*
   * that staff has not read yet. A message is "from the user" when its sender is
   * the conversation owner; everything else is a staff reply.
   */
  private async countUnreadFromUsers(
    conversations: Array<{ id: string; userId: string }>,
  ): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    if (conversations.length === 0) {
      return result;
    }
    const ownerByConversation = new Map(
      conversations.map((c) => [c.id, c.userId]),
    );
    const groups = await this.prisma.supportMessage.groupBy({
      by: ['conversationId', 'senderId'],
      where: {
        conversationId: { in: conversations.map((c) => c.id) },
        readAt: null,
      },
      _count: { _all: true },
    });
    for (const group of groups) {
      if (ownerByConversation.get(group.conversationId) === group.senderId) {
        result.set(
          group.conversationId,
          (result.get(group.conversationId) ?? 0) + group._count._all,
        );
      }
    }
    return result;
  }

  private toConversationWithMessages(
    conv: {
      id: string;
      userId: string;
      status: SupportConversationStatus;
      createdAt: Date;
      updatedAt: Date;
      messages: Array<{
        id: string;
        body: string;
        createdAt: Date;
        readAt: Date | null;
        senderId: string;
        sender: {
          id: string;
          role: UserRole;
          profile: { displayName: string } | null;
        };
      }>;
      user?: {
        id: string;
        email: string | null;
        profile: { displayName: string } | null;
      };
    },
    viewer: Viewer,
  ) {
    const messages = conv.messages.map((m) => {
      const isFromStaff = m.senderId !== conv.userId;
      return {
        id: m.id,
        body: m.body,
        createdAt: m.createdAt,
        senderId: m.senderId,
        isFromStaff,
        senderDisplayName: m.sender.profile?.displayName ?? null,
        readAt: m.readAt,
        isRead: m.readAt !== null,
      };
    });

    // Unread for the user = staff replies they haven't read.
    // Unread for staff = the user's own messages staff haven't read.
    const unreadCount = messages.filter((m) =>
      viewer === 'user'
        ? m.isFromStaff && !m.isRead
        : !m.isFromStaff && !m.isRead,
    ).length;

    return {
      id: conv.id,
      userId: conv.userId,
      status: conv.status,
      createdAt: conv.createdAt,
      updatedAt: conv.updatedAt,
      unreadCount,
      userDisplayName: conv.user
        ? conv.user.profile?.displayName ?? conv.user.email ?? null
        : undefined,
      messages,
    };
  }
}
