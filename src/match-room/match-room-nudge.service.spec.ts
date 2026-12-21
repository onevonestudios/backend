import { MatchRoomStatus, MatchStatus, NotificationType } from '@prisma/client';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  MatchRoomNudgeService,
  NUDGE_COOLDOWN_MS,
} from './match-room-nudge.service';

describe('MatchRoomNudgeService.nudgeOpponent', () => {
  const senderId = 'user-sender';
  const opponentId = 'user-opponent';

  const buildRoom = (over?: Record<string, unknown>) => ({
    id: 'room-1',
    roomCode: 'ABC123',
    status: MatchRoomStatus.WAITING,
    matchEndedAt: null as Date | null,
    match: {
      id: 'match-1',
      player1Id: senderId,
      player2Id: opponentId,
      status: MatchStatus.SCHEDULED,
      league: { name: 'Division 1' },
      player1: { profile: { displayName: 'Sender' } },
      player2: { profile: { displayName: 'Opponent' } },
    },
    ...over,
  });

  const makeDeps = (over?: { room?: ReturnType<typeof buildRoom> | null }) => {
    const prisma: any = {
      matchRoom: {
        findUnique: jest
          .fn()
          .mockResolvedValue(over?.room === undefined ? buildRoom() : over.room),
      },
    };
    const gateway: any = {
      isUserInMatchSocketRoom: jest.fn().mockResolvedValue(false),
      isUserConnected: jest.fn().mockReturnValue(false),
      emitToRoom: jest.fn(),
      emitToUser: jest.fn(),
    };
    const notifications: any = { create: jest.fn().mockResolvedValue({}) };
    const configService: any = { app: { frontendUrl: 'https://app.test' } };
    const service = new MatchRoomNudgeService(
      prisma,
      gateway,
      notifications,
      configService,
    );
    return { service, prisma, gateway, notifications };
  };

  it('links mobile nudges to the paired room on the mobile frontend', async () => {
    const room = buildRoom();
    Object.assign(room.match, { mobileDailyMatch: { matchId: room.match.id } });
    const { service, notifications } = makeDeps({ room });
    await service.nudgeOpponent('abc123', senderId);
    expect(notifications.create).toHaveBeenCalledWith(
      expect.objectContaining({ linkUrl: expect.stringMatching(/\/match\/ABC123$/) }),
    );
  });

  it('creates a notification and reports `notification_only` when the opponent is fully offline', async () => {
    const { service, notifications, gateway } = makeDeps();

    const result = await service.nudgeOpponent('abc123', senderId);

    expect(result).toEqual({
      sent: true,
      retryAfterSeconds: 0,
      reachedVia: 'notification_only',
    });
    expect(notifications.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: opponentId,
        type: NotificationType.MATCH_ROOM_OPPONENT_NUDGE,
        linkUrl: 'https://app.test/dashboard/match-room?matchId=match-1',
        metadata: expect.objectContaining({
          matchId: 'match-1',
          roomCode: 'ABC123',
          senderId,
        }),
      }),
    );
    expect(gateway.emitToRoom).not.toHaveBeenCalled();
    expect(gateway.emitToUser).not.toHaveBeenCalled();
  });

  it('pushes via the room socket channel when the opponent is already there', async () => {
    const { service, gateway } = makeDeps();
    gateway.isUserInMatchSocketRoom.mockResolvedValue(true);

    const result = await service.nudgeOpponent('abc123', senderId);

    expect(result.reachedVia).toBe('socket');
    expect(gateway.emitToRoom).toHaveBeenCalledWith(
      'ABC123',
      'room:opponent-nudge',
      expect.objectContaining({
        targetUserId: opponentId,
        senderUserId: senderId,
        senderName: 'Sender',
      }),
    );
    expect(gateway.emitToUser).not.toHaveBeenCalled();
  });

  it('falls back to a per-user push when the opponent is online but not in the room', async () => {
    const { service, gateway } = makeDeps();
    gateway.isUserInMatchSocketRoom.mockResolvedValue(false);
    gateway.isUserConnected.mockReturnValue(true);

    const result = await service.nudgeOpponent('abc123', senderId);

    expect(result.reachedVia).toBe('dashboard');
    expect(gateway.emitToUser).toHaveBeenCalledWith(
      opponentId,
      'room:opponent-nudge',
      expect.objectContaining({
        linkUrl: 'https://app.test/dashboard/match-room?matchId=match-1',
      }),
    );
    expect(gateway.emitToRoom).not.toHaveBeenCalled();
  });

  it('rejects callers who are not match participants', async () => {
    const { service } = makeDeps();
    await expect(
      service.nudgeOpponent('abc123', 'someone-else'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects when the room is not found', async () => {
    const { service } = makeDeps({ room: null });
    await expect(
      service.nudgeOpponent('zzz999', senderId),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects nudges once the match has ended', async () => {
    const { service } = makeDeps({
      room: buildRoom({ matchEndedAt: new Date() }),
    });
    await expect(
      service.nudgeOpponent('abc123', senderId),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects nudges on expired rooms (unless still in PENDING_PROOF)', async () => {
    const { service } = makeDeps({
      room: buildRoom({
        status: MatchRoomStatus.EXPIRED,
        match: {
          ...buildRoom().match,
          status: MatchStatus.COMPLETED,
        },
      }),
    });
    await expect(
      service.nudgeOpponent('abc123', senderId),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('enforces the per-sender per-room cooldown without burning the notification budget', async () => {
    const { service, notifications } = makeDeps();

    // First nudge: sends.
    const first = await service.nudgeOpponent('abc123', senderId);
    expect(first.sent).toBe(true);

    // Second nudge in the same window: rate-limited. No new notification row.
    const second = await service.nudgeOpponent('abc123', senderId);
    expect(second.sent).toBe(false);
    expect(second.retryAfterSeconds).toBeGreaterThan(0);
    expect(second.retryAfterSeconds).toBeLessThanOrEqual(
      Math.ceil(NUDGE_COOLDOWN_MS / 1000),
    );
    expect(notifications.create).toHaveBeenCalledTimes(1);
  });

  it("does not let one sender's cooldown affect the other player", async () => {
    const { service, notifications } = makeDeps();
    await service.nudgeOpponent('abc123', senderId);
    // Opponent (player2) nudging back should be independent.
    const opponentNudge = await service.nudgeOpponent('abc123', opponentId);
    expect(opponentNudge.sent).toBe(true);
    expect(notifications.create).toHaveBeenCalledTimes(2);
  });

  it('rate-limits per room, so the same sender in a different room is not blocked', async () => {
    const room1 = buildRoom();
    const room2 = buildRoom({ id: 'room-2', roomCode: 'XYZ789' });
    const prisma: any = {
      matchRoom: {
        findUnique: jest
          .fn()
          .mockResolvedValueOnce(room1)
          .mockResolvedValueOnce(room2),
      },
    };
    const gateway: any = {
      isUserInMatchSocketRoom: jest.fn().mockResolvedValue(false),
      isUserConnected: jest.fn().mockReturnValue(false),
      emitToRoom: jest.fn(),
      emitToUser: jest.fn(),
    };
    const notifications: any = { create: jest.fn().mockResolvedValue({}) };
    const configService: any = { app: { frontendUrl: 'https://app.test' } };
    const service = new MatchRoomNudgeService(
      prisma,
      gateway,
      notifications,
      configService,
    );

    const first = await service.nudgeOpponent('abc123', senderId);
    const second = await service.nudgeOpponent('xyz789', senderId);

    expect(first.sent).toBe(true);
    expect(second.sent).toBe(true);
    expect(notifications.create).toHaveBeenCalledTimes(2);
  });
});
