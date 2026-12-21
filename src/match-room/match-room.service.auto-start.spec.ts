import { EventEmitter2 } from '@nestjs/event-emitter';
import { MatchStatus } from '@prisma/client';
import { MatchRoomService } from './match-room.service';

describe('MatchRoomService.autoStartReadyRooms', () => {
  const roomCode = 'AUTO12';
  const roomId = 'room-auto-1';
  const matchId = 'match-auto-1';

  const makeRoom = (over?: Partial<Record<string, unknown>>) =>
    ({
      id: roomId,
      mobileLobbyRevision: 2,
      mobileLobbyConfirmedP1: true,
      mobileLobbyConfirmedP2: true,
      roomCode,
      playerAJoinedAt: new Date('2026-06-01T10:00:00.000Z'),
      playerBJoinedAt: new Date('2026-06-01T10:01:00.000Z'),
      streamGateLiveSince: new Date('2026-06-01T10:01:00.000Z'),
      streamSetupDeadlineAt: new Date('2026-06-01T11:01:00.000Z'),
      player1Side: 'HOME',
      player2Side: 'AWAY',
      player1KitColor: 'Blue',
      player2KitColor: 'Red',
      match: { id: matchId, status: MatchStatus.ROOM_ACTIVE, mobileDailyMatch: null },
      ...over,
    }) as any;

  const deps = () => {
    const prisma: any = {
      matchRoom: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      match: {
        update: jest.fn().mockResolvedValue({}),
      },
    };
    prisma.$transaction = jest.fn(fn => fn(prisma));
    const gateway: any = {
      emitToRoom: jest.fn(),
      broadcastToScoresFeed: jest.fn(),
      isUserInMatchSocketRoom: jest.fn(),
      isUserConnected: jest.fn(),
      emitToUser: jest.fn(),
    };
    const eventEmitter = { emit: jest.fn() } as unknown as EventEmitter2;
    const streamValidation: any = {};
    const streamGate: any = {
      assertMobileKickoffAllowed: jest.fn().mockResolvedValue({
        streamTitleHadRoomOrVerificationToken: true,
        streams: [{ playerId: 'p1', platform: 'TWITCH', subject: 'player' }],
      }),
      assertKickoffAllowed: jest
        .fn()
        .mockResolvedValue({ streamTitleHadRoomOrVerificationToken: true }),
    };
    const vodAnalysisQueue: any = {};
    const analytics: any = { capture: jest.fn() };
    const configService: any = { app: { frontendUrl: 'https://app.test' } };
    const notifications: any = { create: jest.fn() };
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
    return { service, prisma, gateway, streamGate, eventEmitter, notifications };
  };

  afterEach(() => {
    jest.useRealTimers();
  });

  const quickRoom = () => makeRoom({
    mobileMatchdayV2: true,
    match: { id: matchId, player1Id: 'p1', player2Id: 'p2' },
    playerBJoinedAt: new Date(),
    player1StreamActivatedAt: new Date(),
    player1StreamSubject: 'player',
    player1StreamPlatform: 'TWITCH',
    player2StreamActivatedAt: null,
  });

  it('retries a bounded batch immediately, committing once across a worker/ready race', async () => {
    const { service, prisma, streamGate, gateway, notifications } = deps();
    const room = quickRoom();
    prisma.matchRoom.findMany.mockResolvedValue([{ roomCode }]);
    prisma.matchRoom.findUnique.mockResolvedValue(room);
    prisma.matchRoom.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    await Promise.all([service.retryQuickKickoffs(), service.tryQuickKickoff(roomCode)]);
    expect(prisma.matchRoom.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ mobileMatchdayV2: true, mobileLobbyConfirmedP1: true, mobileLobbyConfirmedP2: true }),
      take: 8,
    }));
    expect(streamGate.assertMobileKickoffAllowed).toHaveBeenCalledTimes(1);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    // Another replica can still race and lose the database comparison.
    await service.tryQuickKickoff(roomCode);
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(prisma.matchRoom.updateMany.mock.calls[0][0].where).toMatchObject({
      matchStartedAt: null, status: 'ACTIVE', mobileMatchdayV2: true, mobileLobbyRevision: 2,
      playerAJoinedAt: room.playerAJoinedAt, playerBJoinedAt: room.playerBJoinedAt,
      player1Side: 'HOME', player2Side: 'AWAY', player1KitColor: 'Blue', player2KitColor: 'Red',
      player1StreamActivatedAt: room.player1StreamActivatedAt, player2StreamActivatedAt: null,
      player1StreamSubject: 'player', player1StreamPlatform: 'TWITCH',
    });
    expect(prisma.match.update).toHaveBeenCalledTimes(1);
    expect(gateway.emitToRoom).toHaveBeenCalledTimes(1);
    expect(notifications.create.mock.calls.map(([notice]) => notice.userId)).toEqual(['p1', 'p2']);
  });

  it.each([{ mobileMatchdayV2: false }, { playerAJoinedAt: null }, { mobileLobbyConfirmedP2: false },
    { player1KitColor: ' ' }, { player2Side: 'HOME' }])('does not probe an ineligible quick room %j', async override => {
    const { service, prisma, streamGate } = deps();
    prisma.matchRoom.findUnique.mockResolvedValue({ ...quickRoom(), ...override });
    await service.tryQuickKickoff(roomCode);
    expect(streamGate.assertMobileKickoffAllowed).not.toHaveBeenCalled();
    expect(prisma.matchRoom.updateMany).not.toHaveBeenCalled();
  });

  it('does not fall back to console kickoff on a failed or empty mobile probe', async () => {
    const { service, prisma, streamGate } = deps();
    prisma.matchRoom.findUnique.mockResolvedValue(quickRoom());
    streamGate.assertMobileKickoffAllowed.mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ streams: [] }).mockResolvedValueOnce(null);
    for (let i = 0; i < 3; i++) await service.tryQuickKickoff(roomCode);
    expect(streamGate.assertKickoffAllowed).not.toHaveBeenCalled();
    expect(prisma.matchRoom.updateMany).not.toHaveBeenCalled();
  });

  it('auto-starts an eligible room after the 3-minute ready delay', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-06-01T10:05:00.000Z'));
    const { service, prisma, gateway, streamGate, eventEmitter } = deps();
    prisma.matchRoom.findMany.mockResolvedValue([makeRoom()]);

    await service.autoStartReadyRooms();

    expect(streamGate.assertKickoffAllowed).toHaveBeenCalledWith(roomCode);
    expect(prisma.matchRoom.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: roomId, matchStartedAt: null },
      }),
    );
    expect(prisma.match.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: matchId },
        data: { status: MatchStatus.IN_PROGRESS },
      }),
    );
    expect(gateway.emitToRoom).toHaveBeenCalledWith(
      roomCode,
      'room:match-started',
      expect.objectContaining({ roomCode, matchId }),
    );
    expect(eventEmitter.emit).toHaveBeenCalledWith(
      'match.room.started',
      expect.anything(),
    );
  });

  it('does not auto-start before delay threshold', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-06-01T10:02:00.000Z'));
    const { service, prisma, streamGate } = deps();
    // latest readiness anchor is 10:01 => 2 minutes elapsed, under 3m threshold
    prisma.matchRoom.findMany.mockResolvedValue([makeRoom()]);

    await service.autoStartReadyRooms();

    expect(streamGate.assertKickoffAllowed).not.toHaveBeenCalled();
    expect(prisma.matchRoom.updateMany).not.toHaveBeenCalled();
  });

  it('skips rooms with incomplete stream presentation setup', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-06-01T10:06:00.000Z'));
    const { service, prisma, streamGate } = deps();
    prisma.matchRoom.findMany.mockResolvedValue([
      makeRoom({ player2KitColor: null }),
    ]);

    await service.autoStartReadyRooms();

    expect(streamGate.assertKickoffAllowed).not.toHaveBeenCalled();
    expect(prisma.matchRoom.updateMany).not.toHaveBeenCalled();
  });

  it('swallows gate failures (room remains unstarted, cron keeps running)', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-06-01T10:06:00.000Z'));
    const { service, prisma, streamGate } = deps();
    prisma.matchRoom.findMany.mockResolvedValue([makeRoom()]);
    streamGate.assertKickoffAllowed.mockRejectedValueOnce(
      new Error('STREAM_NOT_STABLE'),
    );

    await expect(service.autoStartReadyRooms()).resolves.toBeUndefined();
    expect(prisma.matchRoom.updateMany).not.toHaveBeenCalled();
  });

  it('never auto-starts an unconfirmed mobile lobby', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-06-01T10:05:00.000Z'));
    const { service, prisma } = deps();
    prisma.matchRoom.findMany.mockResolvedValue([
      makeRoom({ mobileLobbyConfirmedP2: false, match: { id: matchId, mobileDailyMatch: { matchId } } }),
    ]);
    await service.autoStartReadyRooms();
    expect(prisma.matchRoom.updateMany).not.toHaveBeenCalled();
  });

  it.each(['STREAM_NOT_LIVE', 'STREAM_ACTIVATION_INCOMPLETE', 'STREAM_SETUP_DEADLINE'])(
    'skips FC Mobile auto-start on %s',
    async (code) => {
      jest.useFakeTimers().setSystemTime(new Date('2026-06-01T10:05:00.000Z'));
      const { service, prisma, streamGate } = deps();
      prisma.matchRoom.findMany.mockResolvedValue([
        makeRoom({ match: { id: matchId, mobileDailyMatch: { matchId } } }),
      ]);
      streamGate.assertMobileKickoffAllowed.mockRejectedValueOnce(new Error(code));

      await service.autoStartReadyRooms();

      expect(streamGate.assertMobileKickoffAllowed).toHaveBeenCalledWith(roomCode);
      expect(prisma.matchRoom.updateMany).not.toHaveBeenCalled();
      expect(prisma.match.update).not.toHaveBeenCalled();
    },
  );

  it('auto-starts FC Mobile after the ready delay when the stream gate passes', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-06-01T10:05:00.000Z'));
    const { service, prisma, streamGate } = deps();
    prisma.matchRoom.findMany.mockResolvedValue([
      makeRoom({
        match: {
          id: matchId,
          status: MatchStatus.ROOM_ACTIVE,
          mobileDailyMatch: { matchId },
        },
      }),
    ]);

    await service.autoStartReadyRooms();

    expect(streamGate.assertMobileKickoffAllowed).toHaveBeenCalledWith(roomCode);
    expect(prisma.matchRoom.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: roomId, matchStartedAt: null, mobileLobbyRevision: 2 }),
      data: expect.objectContaining({ matchStartedAt: expect.any(Date), mobileStreamEvidence: expect.any(Object) }),
    });
  });
});

