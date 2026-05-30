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

  const matchId = 'match-1';
  const matchRecord = {
    id: matchId,
    player1Id: player1,
    player2Id: player2,
    matchRoom: { id: roomId, roomCode },
  };

  const deps = () => {
    const prisma: any = {
      matchRoom: { findUnique: jest.fn().mockResolvedValue(roomRecord) },
      match: { findUnique: jest.fn().mockResolvedValue(matchRecord) },
      matchRoomChatMessage: {
        findFirst: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        count: jest.fn().mockResolvedValue(0),
        groupBy: jest.fn().mockResolvedValue([]),
      },
    };
    const gateway: any = { broadcastChatMessage: jest.fn() };
    const fileUploadService: any = {
      uploadImage: jest
        .fn()
        .mockResolvedValue('https://cdn.example.com/dev/uploads/2026-05-30/abc.jpg'),
    };
    const service = new MatchRoomChatService(prisma, gateway, fileUploadService);
    return { service, prisma, gateway, fileUploadService };
  };

  const createdRow = (over?: Record<string, unknown>) => ({
    id: 'msg-1',
    matchId,
    matchRoomId: roomId,
    text: 'hello there',
    imageUrl: null,
    senderId: player1,
    senderRole: UserRole.USER,
    createdAt: new Date('2026-05-29T10:00:00.000Z'),
    readAt: null,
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
    it('rejects an empty/whitespace-only message without an attachment', async () => {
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

  describe('image attachments', () => {
    const fakeFile = (): Express.Multer.File =>
      ({
        buffer: Buffer.from('not-a-real-image'),
        mimetype: 'image/png',
        originalname: 'screenshot.png',
        size: 1024,
      }) as unknown as Express.Multer.File;

    it('persists an image-only message and broadcasts via the gateway', async () => {
      const { service, prisma, gateway, fileUploadService } = deps();
      prisma.matchRoomChatMessage.create.mockResolvedValue(
        createdRow({
          id: 'msg-img',
          text: null,
          imageUrl: 'https://cdn.example.com/dev/uploads/2026-05-30/abc.jpg',
        }),
      );

      const result = await service.sendImageMessageByMatch(
        matchId,
        { id: player1, role: UserRole.USER },
        fakeFile(),
        undefined,
      );

      expect(fileUploadService.uploadImage).toHaveBeenCalledTimes(1);
      expect(result.text).toBeNull();
      expect(result.imageUrl).toBe(
        'https://cdn.example.com/dev/uploads/2026-05-30/abc.jpg',
      );
      // Persisted row shape: imageUrl set, text null.
      const createArgs = prisma.matchRoomChatMessage.create.mock.calls[0][0];
      expect(createArgs.data.text).toBeNull();
      expect(createArgs.data.imageUrl).toBe(
        'https://cdn.example.com/dev/uploads/2026-05-30/abc.jpg',
      );
      expect(gateway.broadcastChatMessage).toHaveBeenCalledWith(
        roomCode,
        expect.objectContaining({ id: 'msg-img', imageUrl: expect.any(String) }),
      );
    });

    it('persists a captioned image message (text + imageUrl)', async () => {
      const { service, prisma } = deps();
      prisma.matchRoomChatMessage.create.mockResolvedValue(
        createdRow({
          id: 'msg-cap',
          text: 'look at this',
          imageUrl: 'https://cdn.example.com/dev/uploads/2026-05-30/abc.jpg',
        }),
      );

      const result = await service.sendImageMessage(
        roomCode,
        { id: player1, role: UserRole.USER },
        fakeFile(),
        '  look at this  ',
      );

      const createArgs = prisma.matchRoomChatMessage.create.mock.calls[0][0];
      expect(createArgs.data.text).toBe('look at this');
      expect(createArgs.data.imageUrl).toBe(
        'https://cdn.example.com/dev/uploads/2026-05-30/abc.jpg',
      );
      expect(result.text).toBe('look at this');
      expect(result.imageUrl).toBeTruthy();
    });

    it('does not upload or persist when the caller is not a participant', async () => {
      const { service, prisma, fileUploadService } = deps();

      await expect(
        service.sendImageMessageByMatch(
          matchId,
          { id: outsiderId, role: UserRole.USER },
          fakeFile(),
          'sneaky',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      // Access check runs before the upload so the S3 PUT never fires.
      expect(fileUploadService.uploadImage).not.toHaveBeenCalled();
      expect(prisma.matchRoomChatMessage.create).not.toHaveBeenCalled();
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

    it('reports per-viewer unreadCount alongside the page', async () => {
      const { service, prisma } = deps();
      prisma.matchRoomChatMessage.findMany.mockResolvedValue([
        createdRow({ id: 'm1', senderId: player2, readAt: null }),
      ]);
      prisma.matchRoomChatMessage.count.mockResolvedValue(3);

      const result = await service.listMessages(
        roomCode,
        { id: player1, role: UserRole.USER },
        {},
      );

      expect(result.unreadCount).toBe(3);
      expect(prisma.matchRoomChatMessage.count).toHaveBeenCalledWith({
        where: { matchId, senderId: { not: player1 }, readAt: null },
      });
      expect(result.messages[0].isRead).toBe(false);
    });
  });

  describe('markChatRead / markChatReadByMatch', () => {
    it('stamps only non-self unread messages for the viewer (by match)', async () => {
      const { service, prisma } = deps();
      prisma.matchRoomChatMessage.count.mockResolvedValue(0);

      const result = await service.markChatReadByMatch(matchId, {
        id: player1,
        role: UserRole.USER,
      });

      expect(prisma.matchRoomChatMessage.updateMany).toHaveBeenCalledWith({
        where: { matchId, senderId: { not: player1 }, readAt: null },
        data: { readAt: expect.any(Date) },
      });
      expect(result.unreadCount).toBe(0);
    });

    it('rejects an outsider trying to mark another match thread as read', async () => {
      const { service, prisma } = deps();

      await expect(
        service.markChatReadByMatch(matchId, {
          id: outsiderId,
          role: UserRole.USER,
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.matchRoomChatMessage.updateMany).not.toHaveBeenCalled();
    });

    it('stamps only non-self unread messages for the viewer (by room code)', async () => {
      const { service, prisma } = deps();

      await service.markChatRead(roomCode, { id: player2, role: UserRole.USER });

      expect(prisma.matchRoomChatMessage.updateMany).toHaveBeenCalledWith({
        where: { matchId, senderId: { not: player2 }, readAt: null },
        data: { readAt: expect.any(Date) },
      });
    });
  });

  describe('getUnreadChatCountsForUser', () => {
    it('returns a flat { matchId -> count } map and scopes to the user as a player', async () => {
      const { service, prisma } = deps();
      prisma.matchRoomChatMessage.groupBy.mockResolvedValue([
        { matchId: 'match-a', _count: { _all: 2 } },
        { matchId: 'match-b', _count: { _all: 5 } },
      ]);

      const counts = await service.getUnreadChatCountsForUser(player1);

      expect(counts).toEqual({ 'match-a': 2, 'match-b': 5 });
      const args = prisma.matchRoomChatMessage.groupBy.mock.calls[0][0];
      expect(args.by).toEqual(['matchId']);
      expect(args.where.readAt).toBeNull();
      expect(args.where.senderId).toEqual({ not: player1 });
      // The OR scope ensures another user can't enumerate strangers' unread.
      expect(args.where.match.OR).toEqual([
        { player1Id: player1 },
        { player2Id: player1 },
      ]);
    });

    it('returns an empty object when the user has no unread fixtures', async () => {
      const { service, prisma } = deps();
      prisma.matchRoomChatMessage.groupBy.mockResolvedValue([]);

      const counts = await service.getUnreadChatCountsForUser(player1);

      expect(counts).toEqual({});
    });
  });
});
