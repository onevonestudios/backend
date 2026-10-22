import { EventEmitter2 } from '@nestjs/event-emitter';
import { MatchStatus, MatchRoomStatus, NotificationType } from '@prisma/client';
import { MatchRoomService } from './match-room.service';
import { MatchRoomBothJoinedEvent } from '../common/events';

describe('MatchRoomService — joinRoom opponent nudge', () => {
  const p1 = 'user-player-1';
  const p2 = 'user-player-2';
  const roomCode = 'ROOM12';
  const roomId = 'room-id-1';
  const matchId = 'match-id-1';
  const leagueId = 'league-1';

  const baseRoom = (over?: Partial<Record<string, unknown>>) =>
    ({
      id: roomId,
      roomCode,
      status: MatchRoomStatus.WAITING,
      playerAJoinedAt: new Date('2024-01-01T00:00:00Z'),
      playerBJoinedAt: null,
      matchStartedAt: null,
      matchEndedAt: null,
      review: null,
      match: {
        id: matchId,
        player1Id: p1,
        player2Id: p2,
        status: MatchStatus.SCHEDULED,
        leagueId,
      },
      ...over,
    }) as any;

  const deps = () => {
    const prisma: any = {
      matchRoom: { findUnique: jest.fn(), update: jest.fn() },
      match: { update: jest.fn() },
    };
    const gateway: any = {
      emitToRoom: jest.fn(),
      isUserInMatchSocketRoom: jest.fn().mockResolvedValue(true),
      isUserConnected: jest.fn().mockReturnValue(false),
      emitToUser: jest.fn(),
    };
    const eventEmitter = { emit: jest.fn() } as unknown as EventEmitter2;
    const streamValidation: any = {};
    const streamGate: any = {};
    const vodAnalysisQueue: any = {};
    const analytics: any = { capture: jest.fn() };
    const configService: any = {
      app: { frontendUrl: 'https://app.test' },
    };
    const notifications: any = {
      create: jest.fn().mockResolvedValue({ id: 'n1' }),
    };
    const matchRoomFeedbackService: any = {};

    const service = new MatchRoomService(
      prisma,
      gateway,
      eventEmitter,
      streamValidation,
      streamGate,
      vodAnalysisQueue,
      analytics,
      configService,
      notifications,
      matchRoomFeedbackService,
    );

    return { service, prisma, gateway, eventEmitter, analytics, notifications };
  };

  it('when second join completes, creates MATCH_ROOM_OPPONENT_JOINED for opponent not in the match socket room', async () => {
    const { service, prisma, gateway, eventEmitter, notifications } = deps();
    prisma.matchRoom.findUnique.mockResolvedValue(baseRoom());
    prisma.matchRoom.update.mockResolvedValue({
      id: roomId,
      roomCode,
      status: MatchRoomStatus.ACTIVE,
      streamSetupDeadlineAt: new Date(),
    });
    prisma.match.update.mockResolvedValue({ id: matchId, status: MatchStatus.ROOM_ACTIVE });
    gateway.isUserInMatchSocketRoom.mockResolvedValue(false);

    await service.joinRoom(roomCode, p2);

    expect(gateway.isUserInMatchSocketRoom).toHaveBeenCalledWith(p1, roomCode);
    expect(notifications.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: p1,
        type: NotificationType.MATCH_ROOM_OPPONENT_JOINED,
        title: 'Opponent is ready in the match room',
        linkUrl: 'https://app.test/dashboard/match-room?code=ROOM12',
        metadata: { roomCode, matchId, joinerId: p2 },
      }),
    );
    expect(eventEmitter.emit).toHaveBeenCalledWith(
      'match.room.both_joined',
      expect.any(MatchRoomBothJoinedEvent),
    );
  });

  it('skips the nudge when opponent is present in the match socket room', async () => {
    const { service, prisma, gateway, notifications } = deps();
    prisma.matchRoom.findUnique.mockResolvedValue(baseRoom());
    prisma.matchRoom.update.mockResolvedValue({ id: roomId });
    prisma.match.update.mockResolvedValue({ id: matchId });
    gateway.isUserInMatchSocketRoom.mockResolvedValue(true);

    await service.joinRoom(roomCode, p2);

    expect(notifications.create).not.toHaveBeenCalled();
    expect(gateway.emitToUser).not.toHaveBeenCalled();
  });

  it('emits room:opponent-joined when away opponent is online (elsewhere)', async () => {
    const { service, prisma, gateway, notifications } = deps();
    prisma.matchRoom.findUnique.mockResolvedValue(baseRoom());
    prisma.matchRoom.update.mockResolvedValue({ id: roomId });
    prisma.match.update.mockResolvedValue({ id: matchId });
    gateway.isUserInMatchSocketRoom.mockResolvedValue(false);
    gateway.isUserConnected.mockReturnValue(true);

    await service.joinRoom(roomCode, p2);

    expect(notifications.create).toHaveBeenCalled();
    expect(gateway.emitToUser).toHaveBeenCalledWith(
      p1,
      'room:opponent-joined',
      expect.objectContaining({
        roomCode,
        matchId,
        linkUrl: 'https://app.test/dashboard/match-room?code=ROOM12',
      }),
    );
  });
});
