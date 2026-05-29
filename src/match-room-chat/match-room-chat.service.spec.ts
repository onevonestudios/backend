import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { MatchRoomChatService } from './match-room-chat.service';

describe('MatchRoomChatService', () => {
  const roomCode = 'ROOM12';
  const roomId = 'room-id-1';
  const player1 = 'user-player-1';
  const player2 = 'user-player-2';
  const adminId = 'user-admin-1';
  const outsiderId = 'user-outsider-1';

  const roomRecord = {
    id: roomId,
    roomCode,
    match: { player1Id: player1, player2Id: player2 },
  };

  const deps = () => {
    const prisma: any = {
      matchRoom: { findUnique: jest.fn().mockResolvedValue(roomRecord) },
      matchRoomChatMessage: {
        findFirst: jest.fn(),
        findMany: jest.fn(),
        create: jest.fn(),
      },
    };
    const gateway: any = { broadcastChatMessage: jest.fn() };
    const service = new MatchRoomChatService(prisma, gateway);
    return { service, prisma, gateway };
  };

  const createdRow = (over?: Record<string, unknown>) => ({
    id: 'msg-1',
    matchRoomId: roomId,
    text: 'hello there',
    senderId: player1,
    senderRole: UserRole.USER,
    createdAt: new Date('2026-05-29T10:00:00.000Z'),
    sender: { profile: { displayName: 'Striker' } },
    ...over,
  });

  describe('access control', () => {
    it('allows player 1 to send a message', async () => {
      const { service, prisma, gateway } = deps();
      prisma.matchRoomChatMessage.create.mockResolvedValue(createdRow());

      const result = await service.sendMessage(
        roomCode,
        { id: player1, role: UserRole.USER },
        'hello there',
      );

      expect(result.senderId).toBe(player1);
      expect(result.senderName).toBe('Striker');
      expect(result.isAdmin).toBe(false);
      expect(gateway.broadcastChatMessage).toHaveBeenCalledWith(
        roomCode,
        expect.objectContaining({ id: 'msg-1', text: 'hello there' }),
      );
    });

    it('allows an admin to send a message and flags it as admin', async () => {
      const { service, prisma, gateway } = deps();
      prisma.matchRoomChatMessage.create.mockResolvedValue(
        createdRow({
          id: 'msg-2',
          senderId: adminId,
          senderRole: UserRole.ADMIN,
          sender: { profile: { displayName: 'Mod Mike' } },
        }),
      );

      const result = await service.sendMessage(
        roomCode,
        { id: adminId, role: UserRole.ADMIN },
        'play fair',
      );

      expect(result.isAdmin).toBe(true);
      expect(result.senderRole).toBe(UserRole.ADMIN);
      expect(gateway.broadcastChatMessage).toHaveBeenCalled();
    });

    it('rejects a non-participant, non-admin user', async () => {
      const { service, prisma, gateway } = deps();

      await expect(
        service.sendMessage(
          roomCode,
          { id: outsiderId, role: UserRole.USER },
          'let me in',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.matchRoomChatMessage.create).not.toHaveBeenCalled();
      expect(gateway.broadcastChatMessage).not.toHaveBeenCalled();
    });

    it('throws NotFound when the room does not exist', async () => {
      const { service, prisma } = deps();
      prisma.matchRoom.findUnique.mockResolvedValue(null);

      await expect(
        service.listMessages(roomCode, { id: player1, role: UserRole.USER }, {}),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('normalizes the room code to upper case when looking up the room', async () => {
      const { service, prisma } = deps();
      prisma.matchRoomChatMessage.findMany.mockResolvedValue([]);

      await service.listMessages(
        'room12',
        { id: player2, role: UserRole.USER },
        {},
      );

      expect(prisma.matchRoom.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { roomCode: 'ROOM12' } }),
      );
    });
  });

  describe('sendMessage validation', () => {
    it('rejects an empty/whitespace-only message', async () => {
      const { service, prisma } = deps();

      await expect(
        service.sendMessage(roomCode, { id: player1, role: UserRole.USER }, '   '),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.matchRoomChatMessage.create).not.toHaveBeenCalled();
    });

    it('rejects a message that exceeds the max length', async () => {
      const { service } = deps();
      const tooLong = 'a'.repeat(2001);

      await expect(
        service.sendMessage(roomCode, { id: player1, role: UserRole.USER }, tooLong),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('listMessages', () => {
    it('returns messages in chronological order and reports hasMore', async () => {
      const { service, prisma } = deps();
      // Service requests take + 1 (3) to detect more; rows come back desc.
      prisma.matchRoomChatMessage.findMany.mockResolvedValue([
        createdRow({ id: 'm3', createdAt: new Date('2026-05-29T10:03:00Z') }),
        createdRow({ id: 'm2', createdAt: new Date('2026-05-29T10:02:00Z') }),
        createdRow({ id: 'm1', createdAt: new Date('2026-05-29T10:01:00Z') }),
      ]);

      const result = await service.listMessages(
        roomCode,
        { id: player1, role: UserRole.USER },
        { limit: 2 },
      );

      expect(result.hasMore).toBe(true);
      expect(result.messages.map((m) => m.id)).toEqual(['m2', 'm3']);
    });

    it('rejects an invalid before cursor', async () => {
      const { service, prisma } = deps();
      prisma.matchRoomChatMessage.findFirst.mockResolvedValue(null);

      await expect(
        service.listMessages(
          roomCode,
          { id: player1, role: UserRole.USER },
          { before: 'does-not-exist' },
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
