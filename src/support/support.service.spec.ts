import { NotFoundException } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { SupportService } from './support.service';

describe('SupportService — read/unread', () => {
  const userId = 'user-1';
  const adminId = 'admin-1';
  const convId = 'conv-1';

  const userMessage = (over?: Record<string, unknown>) => ({
    id: 'm-user',
    body: 'I need help',
    createdAt: new Date('2026-05-29T10:00:00.000Z'),
    readAt: null,
    senderId: userId,
    sender: { id: userId, role: UserRole.USER, profile: { displayName: 'Striker' } },
    ...over,
  });

  const staffMessage = (over?: Record<string, unknown>) => ({
    id: 'm-staff',
    body: 'Here is the answer',
    createdAt: new Date('2026-05-29T10:05:00.000Z'),
    readAt: null,
    senderId: adminId,
    sender: { id: adminId, role: UserRole.ADMIN, profile: { displayName: 'Mod Mike' } },
    ...over,
  });

  const conversation = (messages: Array<Record<string, unknown>>) => ({
    id: convId,
    userId,
    status: 'OPEN',
    createdAt: new Date('2026-05-29T09:59:00.000Z'),
    updatedAt: new Date('2026-05-29T10:05:00.000Z'),
    user: { id: userId, email: 'striker@example.com', profile: { displayName: 'Striker' } },
    messages,
  });

  const deps = () => {
    const prisma: any = {
      supportConversation: {
        findUnique: jest.fn(),
        findMany: jest.fn(),
        count: jest.fn(),
        update: jest.fn(),
      },
      supportMessage: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        groupBy: jest.fn().mockResolvedValue([]),
      },
    };
    const service = new SupportService(prisma);
    return { service, prisma };
  };

  describe('getConversationForUser', () => {
    it('flags staff messages, exposes read state, and counts staff replies the user has not read', async () => {
      const { service, prisma } = deps();
      prisma.supportConversation.findUnique.mockResolvedValue(
        conversation([userMessage(), staffMessage()]),
      );

      const result = await service.getConversationForUser(userId);

      expect(result).not.toBeNull();
      expect(result!.messages[0].isFromStaff).toBe(false);
      expect(result!.messages[1].isFromStaff).toBe(true);
      expect(result!.messages[1].isRead).toBe(false);
      // From the user's perspective only the unread staff reply counts.
      expect(result!.unreadCount).toBe(1);
    });

    it('returns 0 unread once the staff reply has a readAt', async () => {
      const { service, prisma } = deps();
      prisma.supportConversation.findUnique.mockResolvedValue(
        conversation([
          userMessage(),
          staffMessage({ readAt: new Date('2026-05-29T10:06:00.000Z') }),
        ]),
      );

      const result = await service.getConversationForUser(userId);
      expect(result!.unreadCount).toBe(0);
      expect(result!.messages[1].isRead).toBe(true);
    });

    it('returns null when the user has no conversation', async () => {
      const { service, prisma } = deps();
      prisma.supportConversation.findUnique.mockResolvedValue(null);
      expect(await service.getConversationForUser(userId)).toBeNull();
    });
  });

  describe('getConversationForAdmin', () => {
    it('counts the user messages staff has not read yet', async () => {
      const { service, prisma } = deps();
      prisma.supportConversation.findUnique.mockResolvedValue(
        conversation([userMessage(), staffMessage()]),
      );

      const result = await service.getConversationForAdmin(convId);
      // For staff, only the unread user message counts.
      expect(result.unreadCount).toBe(1);
    });

    it('throws NotFound for an unknown conversation', async () => {
      const { service, prisma } = deps();
      prisma.supportConversation.findUnique.mockResolvedValue(null);
      await expect(service.getConversationForAdmin('missing')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('markConversationReadByUser', () => {
    it('marks only the non-user (staff) messages as read', async () => {
      const { service, prisma } = deps();
      prisma.supportConversation.findUnique
        .mockResolvedValueOnce({ id: convId }) // lookup in markConversationReadByUser
        .mockResolvedValueOnce(conversation([userMessage(), staffMessage()])); // refetch

      await service.markConversationReadByUser(userId);

      expect(prisma.supportMessage.updateMany).toHaveBeenCalledWith({
        where: { conversationId: convId, senderId: { not: userId }, readAt: null },
        data: { readAt: expect.any(Date) },
      });
    });

    it('returns null and does not update when there is no conversation', async () => {
      const { service, prisma } = deps();
      prisma.supportConversation.findUnique.mockResolvedValueOnce(null);

      expect(await service.markConversationReadByUser(userId)).toBeNull();
      expect(prisma.supportMessage.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('markConversationReadByStaff', () => {
    it('marks only the conversation owner (user) messages as read', async () => {
      const { service, prisma } = deps();
      prisma.supportConversation.findUnique
        .mockResolvedValueOnce({ id: convId, userId }) // lookup
        .mockResolvedValueOnce(conversation([userMessage(), staffMessage()])); // refetch

      await service.markConversationReadByStaff(convId);

      expect(prisma.supportMessage.updateMany).toHaveBeenCalledWith({
        where: { conversationId: convId, senderId: userId, readAt: null },
        data: { readAt: expect.any(Date) },
      });
    });

    it('throws NotFound for an unknown conversation', async () => {
      const { service, prisma } = deps();
      prisma.supportConversation.findUnique.mockResolvedValueOnce(null);
      await expect(service.markConversationReadByStaff('missing')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.supportMessage.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('listConversationsForAdmin', () => {
    it('attaches an unread count of the user messages per conversation', async () => {
      const { service, prisma } = deps();
      prisma.supportConversation.findMany.mockResolvedValue([
        {
          id: convId,
          userId,
          status: 'OPEN',
          createdAt: new Date(),
          updatedAt: new Date(),
          user: { id: userId, email: 'striker@example.com', profile: { displayName: 'Striker' } },
          messages: [{ body: 'I need help', createdAt: new Date() }],
        },
      ]);
      prisma.supportConversation.count.mockResolvedValue(1);
      prisma.supportMessage.groupBy.mockResolvedValue([
        { conversationId: convId, senderId: userId, _count: { _all: 2 } },
        { conversationId: convId, senderId: adminId, _count: { _all: 5 } },
      ]);

      const result = await service.listConversationsForAdmin({});

      // Only the messages whose sender is the conversation owner count.
      expect(result.items[0].unreadCount).toBe(2);
    });
  });
});
