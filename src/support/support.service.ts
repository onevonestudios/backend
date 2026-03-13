import {
  Injectable,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { SupportConversationStatus, UserRole } from '@prisma/client';

const LAST_MESSAGE_PREVIEW_LENGTH = 80;

@Injectable()
export class SupportService {
  constructor(private readonly prisma: PrismaService) {}

  async getOrCreateConversation(userId: string) {
    let conv = await this.prisma.supportConversation.findUnique({
      where: { userId },
      include: {
        messages: {
          orderBy: { createdAt: 'asc' },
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
      },
    });
    if (!conv) {
      conv = await this.prisma.supportConversation.create({
        data: { userId, status: SupportConversationStatus.OPEN },
        include: {
          messages: {
            orderBy: { createdAt: 'asc' },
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
        },
      });
    }
    return this.toConversationWithMessages(conv);
  }

  async getConversationForUser(userId: string) {
    const conv = await this.prisma.supportConversation.findUnique({
      where: { userId },
      include: {
        messages: {
          orderBy: { createdAt: 'asc' },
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
      },
    });
    if (!conv) {
      return null;
    }
    return this.toConversationWithMessages(conv);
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
        messages: {
          orderBy: { createdAt: 'asc' },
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
      },
    });
    if (!conv) {
      throw new NotFoundException('Conversation not found');
    }
    return this.toConversationWithMessages(conv);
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

  private toConversationWithMessages(conv: {
    id: string;
    userId: string;
    status: SupportConversationStatus;
    createdAt: Date;
    updatedAt: Date;
    messages: Array<{
      id: string;
      body: string;
      createdAt: Date;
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
  }) {
    return {
      id: conv.id,
      userId: conv.userId,
      status: conv.status,
      createdAt: conv.createdAt,
      updatedAt: conv.updatedAt,
      userDisplayName: conv.user
        ? conv.user.profile?.displayName ?? conv.user.email ?? null
        : undefined,
      messages: conv.messages.map((m) => ({
        id: m.id,
        body: m.body,
        createdAt: m.createdAt,
        senderId: m.sender.id,
        isFromStaff: m.sender.role === UserRole.ADMIN || m.sender.role === UserRole.SUPER_ADMIN,
        senderDisplayName: m.sender.profile?.displayName ?? null,
      })),
    };
  }
}
