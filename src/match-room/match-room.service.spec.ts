import { EventEmitter2 } from '@nestjs/event-emitter';
import { MatchStatus, MatchRoomStatus, NotificationType } from '@prisma/client';
import { MatchRoomService } from './match-room.service';
import { MatchRoomStreamGateService } from './match-room-stream-gate.service';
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
      matchRoom: { findUnique: jest.fn(), update: jest.fn(), create: jest.fn() },
      match: { update: jest.fn(), findUnique: jest.fn() },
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

  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['true', true, true],
    ['false', true, false],
    ['true', false, false],
  ] as const)('pins quick setup on creation (flag=%s, mobile=%s)', async (flag, mobile, expected) => {
    jest.replaceProperty(process, 'env', { ...process.env, FC_MOBILE_MATCHDAY_V2: flag });
    const { service, prisma } = deps();
    prisma.match.findUnique.mockResolvedValue({
      ...baseRoom().match, scheduledDate: new Date(), mobileDailyMatch: mobile ? { matchId } : null,
    });
    prisma.matchRoom.create.mockResolvedValue(baseRoom());
    await service.createRoom(matchId);
    expect(prisma.matchRoom.create.mock.calls[0][0].data.mobileMatchdayV2).toBe(expected);
    prisma.matchRoom.findUnique.mockResolvedValue(baseRoom({ mobileMatchdayV2: !expected }));
    await service.createRoom(matchId);
    expect(prisma.matchRoom.create).toHaveBeenCalledTimes(1);
    expect(prisma.matchRoom.update).not.toHaveBeenCalled();
  });

  it('activates once if both v2 first visits initially saw an empty room', async () => {
    const { service, prisma, gateway } = deps();
    const empty = baseRoom({ mobileMatchdayV2: true, playerAJoinedAt: null });
    const joined = { ...empty, playerAJoinedAt: new Date(), playerBJoinedAt: new Date() };
    prisma.$transaction = jest.fn(run => run(prisma));
    prisma.matchRoom.findUnique.mockResolvedValue(empty);
    prisma.matchRoom.updateMany = jest.fn().mockResolvedValueOnce({ count: 1 }).mockResolvedValue({ count: 0 });
    prisma.matchRoom.findUniqueOrThrow = jest.fn().mockResolvedValue(joined);
    prisma.matchRoom.update.mockResolvedValue({ ...joined, status: 'ACTIVE' });
    await expect(service.joinRoom(roomCode, p2)).resolves.toMatchObject({ bothReady: true });
    await expect(service.joinRoom(roomCode, p2)).resolves.toMatchObject({ alreadyJoined: true });
    expect(prisma.match.update).toHaveBeenCalledTimes(1);
    expect(gateway.emitToRoom).toHaveBeenCalledTimes(2);
  });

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

  it('sets and broadcasts the FC Mobile stream deadline on the second join', async () => {
    jest.replaceProperty(process, 'env', { ...process.env, MOBILE_FRONTEND_URL: 'https://mobile.test/' });
    const { service, prisma, gateway, notifications } = deps();
    gateway.isUserInMatchSocketRoom.mockResolvedValue(false);
    const room = baseRoom();
    room.match.mobileDailyMatch = { matchId };
    prisma.matchRoom.findUnique.mockResolvedValue(room);
    const beforeJoin = Date.now();

    await service.joinRoom(roomCode, p2);

    const { streamSetupDeadlineAt } = prisma.matchRoom.update.mock.calls[0][0].data;
    expect(streamSetupDeadlineAt.getTime()).toBeGreaterThan(beforeJoin);
    expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({
      linkUrl: 'https://mobile.test/match/ROOM12',
    }));
    expect(gateway.emitToRoom).toHaveBeenCalledWith(roomCode, 'room:both-ready', {
      roomCode,
      matchId,
      streamSetupDeadlineAt: streamSetupDeadlineAt.toISOString(),
    });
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

describe('MatchRoomService — startMatch', () => {
  const p1 = 'user-player-1';
  const p2 = 'user-player-2';
  const roomCode = 'ROOM12';

  const activeRoom = (over?: Record<string, unknown>) =>
    ({
      id: 'room-id-1',
      roomCode,
      status: MatchRoomStatus.ACTIVE,
      matchStartedAt: null,
      mobileLobbyRevision: 2,
      mobileLobbyConfirmedP1: true,
      mobileLobbyConfirmedP2: true,
      player1Side: 'HOME',
      player2Side: 'AWAY',
      player1KitColor: '#FFFFFF',
      player2KitColor: '#000000',
      match: { id: 'match-id-1', player1Id: p1, player2Id: p2 },
      ...over,
    }) as any;

  const deps = () => {
    const prisma: any = {
      matchRoom: {
        findUnique: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      match: { update: jest.fn().mockResolvedValue({}) },
      mobileDailyMatch: { findUnique: jest.fn().mockResolvedValue(null) },
    };
    const gateway: any = {
      emitToRoom: jest.fn(),
      broadcastToScoresFeed: jest.fn(),
    };
    const eventEmitter = { emit: jest.fn() } as unknown as EventEmitter2;
    const streamGate = new MatchRoomStreamGateService(
      prisma,
      {} as any,
      { get: jest.fn() } as any,
    );
    prisma.$transaction = jest.fn(fn => fn(prisma));
    const snapshot = {
      atLeastOneActivated: true,
      atLeastOneLive: true,
      liveCount: 1,
      streamStable: true,
      streamSetupExpired: false,
      streamTitleContainsRoomOrVerificationToken: true,
    };
    const probe = jest.spyOn(streamGate, 'probeByRoomCode').mockResolvedValue(snapshot as any);
    jest.spyOn(streamGate, 'assertKickoffAllowed');
    const service = new MatchRoomService(
      prisma,
      gateway,
      eventEmitter,
      {} as any,
      streamGate,
      {} as any,
      { capture: jest.fn() } as any,
      { app: { frontendUrl: 'https://app.test' } } as any,
      { create: jest.fn() } as any,
      {} as any,
    );
    return { service, prisma, streamGate, probe, snapshot };
  };

  it('blocks manual start and separate presentation on pinned quick rooms', async () => {
    const { service, prisma, streamGate } = deps();
    prisma.matchRoom.findUnique.mockResolvedValue(activeRoom({ mobileMatchdayV2: true }));
    await expect(service.startMatch(roomCode, p1, 2)).rejects.toThrow(/automatically/);
    await expect(service.setStreamPresentationForRoom(roomCode, p1, {
      side: 'HOME', kitColor: 'Red', mobileLobbyRevision: 2,
    })).rejects.toThrow(/ready/);
    expect(streamGate.assertKickoffAllowed).not.toHaveBeenCalled();
    expect(prisma.matchRoom.updateMany).not.toHaveBeenCalled();
  });

  it('requires home/away and jersey colour before kickoff', async () => {
    const { service, prisma, streamGate } = deps();
    prisma.matchRoom.findUnique.mockResolvedValue(
      activeRoom({ player2KitColor: null }),
    );
    await expect(service.startMatch(roomCode, p1)).rejects.toThrow(
      /home\/away side and jersey colour/,
    );
    expect(streamGate.assertKickoffAllowed).not.toHaveBeenCalled();
  });

  it.each([
    ['STREAM_ACTIVATION_INCOMPLETE', { atLeastOneActivated: false }],
    ['STREAM_NOT_LIVE', { atLeastOneLive: false }],
    ['STREAM_NOT_STABLE', { streamStable: false }],
    ['STREAM_SETUP_DEADLINE', { streamSetupExpired: true }],
  ] as const)('blocks console kickoff on %s', async (code, override) => {
    const { service, prisma, probe, snapshot } = deps();
    prisma.matchRoom.findUnique.mockResolvedValue(activeRoom());
    probe.mockResolvedValueOnce({ ...snapshot, ...override } as any);

    await expect(service.startMatch(roomCode, p1)).rejects.toMatchObject({
      response: { code },
    });
    expect(prisma.matchRoom.updateMany).not.toHaveBeenCalled();
    expect(prisma.match.update).not.toHaveBeenCalled();
  });

  it.each([undefined, 1])('rejects stale or missing revision %s before probing', async revision => {
    const { service, prisma } = deps();
    prisma.matchRoom.findUnique.mockResolvedValue(activeRoom());
    prisma.mobileDailyMatch.findUnique.mockResolvedValue({ matchId: 'match-id-1' });
    await expect(service.startMatch(roomCode, p1, revision)).rejects.toThrow(/invitation/);
    expect(prisma.matchRoom.updateMany).not.toHaveBeenCalled();
  });

  it('requires both confirmations for mobile side selection and guards concurrent changes', async () => {
    const { service, prisma } = deps();
    const room = activeRoom({ player1Side: null });
    room.match.mobileDailyMatch = { matchId: room.match.id };
    prisma.matchRoom.findUnique.mockResolvedValue(room);
    const save = () => service.setStreamPresentationForRoom(roomCode, p1, { kitColor: 'Blue', mobileLobbyRevision: 2 });
    room.mobileLobbyConfirmedP2 = false;
    await expect(save()).rejects.toThrow(/invitation/);
    room.mobileLobbyConfirmedP2 = true;
    prisma.matchRoom.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(save()).rejects.toThrow(/changed/);
    await expect(save()).resolves.toEqual({ updated: true });
  });

  it('starts FC Mobile on one live stream and records evidence only for the probed revision', async () => {
    const { service, prisma, streamGate } = deps();
    const streams = [{ playerId: p2, platform: 'TWITCH' as const, subject: 'player', videoId: null }];
    jest.spyOn(streamGate, 'assertMobileKickoffAllowed').mockResolvedValue({
      streamTitleHadRoomOrVerificationToken: true, streams,
    });
    prisma.matchRoom.findUnique.mockResolvedValue(activeRoom());
    prisma.mobileDailyMatch.findUnique.mockResolvedValue({ matchId: 'match-id-1' });
    prisma.matchRoom.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(service.startMatch(roomCode, p1, 2)).rejects.toThrow(/changed/);
    expect(prisma.match.update).not.toHaveBeenCalled();
    await expect(service.startMatch(roomCode, p1, 2)).resolves.toEqual(
      expect.objectContaining({ startedAt: expect.any(Date) }),
    );
    expect(streamGate.assertKickoffAllowed).not.toHaveBeenCalled();
    expect(prisma.matchRoom.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: 'room-id-1', matchStartedAt: null, mobileLobbyRevision: 2 }),
      data: { matchStartedAt: expect.any(Date), kickoffStreamTitleHadToken: true,
        mobileEvidenceMode: 'LIVE_STREAM',
        mobileStreamEvidence: { streams, gaps: [], startedAt: expect.any(String) } },
    });
  });

  it('still runs the stream gate for console matches', async () => {
    const { service, prisma, streamGate } = deps();
    prisma.matchRoom.findUnique.mockResolvedValue(activeRoom());
    await service.startMatch(roomCode, p1);
    expect(streamGate.assertKickoffAllowed).toHaveBeenCalledWith(roomCode);
  });
});

describe('MatchRoomService — cancelUnstartedMatch', () => {
  const p1 = 'user-player-1';
  const p2 = 'user-player-2';
  const roomCode = 'ROOM12';

  const room = (over?: Record<string, unknown>) =>
    ({
      id: 'room-id-1',
      roomCode,
      status: MatchRoomStatus.ACTIVE,
      matchStartedAt: null,
      playerAJoinedAt: new Date(),
      playerBJoinedAt: null,
      match: {
        id: 'match-id-1',
        player1Id: p1,
        player2Id: p2,
        leagueId: 'lg',
        seasonId: 'ss',
        status: MatchStatus.ROOM_ACTIVE,
        result: null,
      },
      ...over,
    }) as any;

  const deps = () => {
    const tx = {
      matchRoom: { update: jest.fn() },
      matchResult: { create: jest.fn().mockResolvedValue({ id: 'res-1' }) },
      match: { update: jest.fn() },
      auditLog: { create: jest.fn() },
    };
    const prisma: any = {
      matchRoom: { findUnique: jest.fn() },
      mobileDailyMatch: { findUnique: jest.fn().mockResolvedValue({ matchId: 'match-id-1' }) },
      $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const gateway: any = { emitToRoom: jest.fn() };
    const eventEmitter = { emit: jest.fn() } as unknown as EventEmitter2;
    const service = new MatchRoomService(
      prisma,
      gateway,
      eventEmitter,
      {} as any,
      {} as any,
      {} as any,
      { capture: jest.fn() } as any,
      { app: { frontendUrl: 'https://app.test' } } as any,
      { create: jest.fn() } as any,
      {} as any,
    );
    return { service, prisma, tx, gateway, eventEmitter };
  };

  it('rejects cancel after kickoff and for console matches', async () => {
    const { service, prisma } = deps();
    prisma.matchRoom.findUnique.mockResolvedValue(room({ matchStartedAt: new Date() }));
    await expect(service.cancelUnstartedMatch(roomCode, p1)).rejects.toThrow(/after the match has started/);

    prisma.matchRoom.findUnique.mockResolvedValue(room());
    prisma.mobileDailyMatch.findUnique.mockResolvedValueOnce(null);
    await expect(service.cancelUnstartedMatch(roomCode, p1)).rejects.toThrow(/FC Mobile/);
  });

  it('forfeits an unstarted FC Mobile match so the canceller can leave', async () => {
    const { service, prisma, tx, gateway, eventEmitter } = deps();
    prisma.matchRoom.findUnique.mockResolvedValue(room());
    await expect(service.cancelUnstartedMatch(roomCode, p1)).resolves.toMatchObject({
      cancelled: true,
      player1Score: 3,
      player2Score: 0,
    });
    expect(tx.match.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: MatchStatus.COMPLETED }),
      }),
    );
    expect(gateway.emitToRoom).toHaveBeenCalledWith(
      roomCode,
      'room:forfeit',
      expect.objectContaining({ forfeitWinnerId: p1 }),
    );
    expect(eventEmitter.emit).toHaveBeenCalledWith(
      'match.result.confirmed',
      expect.anything(),
    );
  });
});
