import { MatchRoomStreamGateService } from './match-room-stream-gate.service';
import { StreamValidationService } from '../match-proof/stream-validation.service';

const first = { playerId: 'p1', platform: 'TWITCH', subject: 'alice', videoId: '101' };
const second = { playerId: 'p2', platform: 'YOUTUBE', subject: 'UCbob', videoId: 'abcdefghijk' };
const start = new Date('2026-01-01T10:00:00Z');

function setup(inPlay = false) {
  const room = {
    mobileMatchdayV2: false,
    id: 'id',
    roomCode: 'ROOM',
    verificationCode: 'TOKEN',
    status: 'ACTIVE',
    match: { player1Id: 'p1', player2Id: 'p2', status: 'IN_PROGRESS' },
    matchStartedAt: inPlay ? start : null,
    matchEndedAt: null as Date | null,
    streamSetupDeadlineAt: inPlay ? start : null,
    streamLastProbeAt: start,
    streamGateConsecutiveLive: 0,
    player1StreamPlatform: first.platform,
    player1StreamSubject: first.subject,
    player1StreamActivatedAt: start as Date | null,
    player2StreamPlatform: second.platform,
    player2StreamSubject: second.subject,
    player2StreamActivatedAt: start as Date | null,
    mobileStreamEvidence: inPlay
      ? { startedAt: start.toISOString(), streams: [first], gaps: [] }
      : null,
  };
  const matchRoom = {
    findUnique: jest.fn().mockResolvedValue(room),
    findMany: jest.fn().mockResolvedValue([room]),
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
  };
  const validation = {
    isTwitchUserLive: jest.fn().mockResolvedValue({ isLive: true, streamId: first.videoId }),
    isYouTubeChannelLive: jest.fn().mockResolvedValue({ isLive: true, videoId: second.videoId }),
  };
  const oAuthAccount = { findUnique: jest.fn().mockResolvedValue({ username: 'ALICE' }) };
  const gate = new MatchRoomStreamGateService(
    { matchRoom, oAuthAccount } as never,
    validation as never,
    { get: () => true } as never,
  );
  return { gate, room, matchRoom, validation };
}

describe('mobile stream gate', () => {
  it('blocks a late kickoff even with both streams live', async () => {
    const { gate, room } = setup();
    room.streamSetupDeadlineAt = new Date(0);
    await expect(gate.assertMobileKickoffAllowed('ROOM')).rejects.toMatchObject({
      response: { code: 'STREAM_SETUP_DEADLINE' },
    });
  });

  it('binds both live broadcasts immediately despite console stability and title rules', async () => {
    const { gate } = setup();
    await expect(gate.assertMobileKickoffAllowed('ROOM')).resolves.toEqual({
      streamTitleHadRoomOrVerificationToken: false,
      streams: [first, second],
    });
    await expect(gate.assertKickoffAllowed('ROOM')).rejects.toMatchObject({
      response: { code: 'STREAM_NOT_STABLE' },
    });
  });

  it('uses fresh live results only, ignoring cached and unactivated streams', async () => {
    const { gate, room, validation } = setup();
    room.player1StreamActivatedAt = null;
    validation.isYouTubeChannelLive.mockResolvedValueOnce({ isLive: false, title: 'ROOM' })
      .mockResolvedValueOnce({ isLive: true, title: 'token', videoId: second.videoId });
    await expect(gate.assertMobileKickoffAllowed('ROOM')).rejects.toMatchObject({
      response: { code: 'STREAM_NOT_LIVE' },
    });
    await expect(gate.assertMobileKickoffAllowed('ROOM')).resolves.toEqual({
      streamTitleHadRoomOrVerificationToken: true,
      streams: [second],
    });
    room.player2StreamActivatedAt = null;
    await expect(gate.assertMobileKickoffAllowed('ROOM')).rejects.toMatchObject({
      response: { code: 'STREAM_ACTIVATION_INCOMPLETE' },
    });
    expect(validation.isTwitchUserLive).not.toHaveBeenCalled();
  });

  it('only permits in-play reconnect for active pilot participants', async () => {
    const { gate, room } = setup(true);
    await expect(gate.activateStream('ROOM', 'p1', 'TWITCH')).resolves.toMatchObject({ subject: 'alice' });
    await expect(gate.activateStream('ROOM', 'visitor', 'TWITCH')).rejects.toThrow('participant');
    room.matchEndedAt = new Date();
    await expect(gate.activateStream('ROOM', 'p1', 'TWITCH')).rejects.toThrow('started');
    room.matchEndedAt = null;
    room.mobileStreamEvidence = null;
    await expect(gate.activateStream('ROOM', 'p1', 'TWITCH')).rejects.toThrow('started');
  });

  it('opens one gap, then closes it when the other player starts broadcasting', async () => {
    const { gate, room, validation, matchRoom } = setup(true);
    validation.isTwitchUserLive.mockResolvedValue({ isLive: false });
    validation.isYouTubeChannelLive.mockResolvedValueOnce({ isLive: false })
      .mockResolvedValueOnce({ isLive: false });
    await gate.probeByRoomCode('ROOM');
    const open = matchRoom.updateMany.mock.calls[0][0].data.mobileStreamEvidence;
    expect(open.gaps).toEqual([{ from: expect.any(String), to: null }]);
    room.mobileStreamEvidence = open;
    await gate.probeByRoomCode('ROOM');
    expect(matchRoom.updateMany.mock.calls[1][0].data.mobileStreamEvidence).toBeUndefined();
    await gate.probeByRoomCode('ROOM');
    expect(matchRoom.updateMany.mock.calls[2][0].data.mobileStreamEvidence).toEqual({
      ...open, streams: [first, second], gaps: [{ from: open.gaps[0].from, to: expect.any(String) }],
    });
  });

  it('bounds overlapping background checks and guards against stale writes', async () => {
    const { gate, matchRoom, room, validation } = setup(true);
    validation.isTwitchUserLive.mockResolvedValue({ isLive: true, streamId: '202' });
    matchRoom.updateMany.mockResolvedValue({ count: 0 });
    await Promise.all([gate.monitorMobileStreams(), gate.monitorMobileStreams()]);
    expect(matchRoom.findMany).toHaveBeenCalledTimes(1);
    expect(matchRoom.findMany.mock.calls[0][0]).toMatchObject({
      take: 8, where: { status: 'ACTIVE', matchEndedAt: null, match: { status: 'IN_PROGRESS' } },
    });
    expect(matchRoom.updateMany).toHaveBeenCalledTimes(1);
    expect(matchRoom.updateMany.mock.calls[0][0]).toMatchObject({
      where: {
        streamLastProbeAt: start,
        player1StreamActivatedAt: start,
        mobileStreamEvidence: { equals: room.mobileStreamEvidence },
        matchEndedAt: null,
      },
      data: { mobileStreamEvidence: { streams: [{ ...first, videoId: '202' }, second] } },
    });
  });
});

describe('quick setup stream verification', () => {
  function quick() {
    const fixture = setup();
    fixture.room.mobileMatchdayV2 = true;
    fixture.room.match.status = 'ROOM_ACTIVE';
    return fixture;
  }

  afterEach(() => { jest.useRealTimers(); });

  it('polls opted-in pregame rooms without a client and shares strict observations with viewers', async () => {
    const { gate, matchRoom, room, validation } = quick();
    matchRoom.findMany.mockResolvedValue([room, { ...room, id: 'other' }]);
    await Promise.all([gate.monitorQuickSetupStreams(), gate.monitorQuickSetupStreams()]);
    expect(matchRoom.findMany).toHaveBeenCalledTimes(1);
    expect(matchRoom.findMany.mock.calls[0][0]).toMatchObject({
      where: {
        mobileMatchdayV2: true, matchStartedAt: null, matchEndedAt: null,
        NOT: { mobileLobbyConfirmedP1: true, mobileLobbyConfirmedP2: true },
      },
      take: 8,
    });
    expect(matchRoom.updateMany).toHaveBeenCalledTimes(2);
    await expect(gate.probeByRoomCode('ROOM', null)).resolves.toMatchObject({
      verificationCode: '', liveCount: 2, streamTitleTokenValid: true,
    });
    expect(validation.isYouTubeChannelLive).toHaveBeenCalledWith(second.subject, true, expect.any(AbortSignal));
    expect(validation.isYouTubeChannelLive).toHaveBeenCalledTimes(1);
    expect(validation.isTwitchUserLive).toHaveBeenCalledTimes(1);
  });

  it('allows a linked participant to opt in before going live', async () => {
    const { gate, validation, matchRoom } = quick();
    await expect(gate.activateStream('ROOM', 'p1', 'TWITCH')).resolves.toMatchObject({
      activated: true, subject: first.subject,
    });
    expect(validation.isTwitchUserLive).not.toHaveBeenCalled();
    expect(matchRoom.updateMany.mock.calls[0][0].data).toMatchObject({
      player1StreamSubject: first.subject, streamLastProbeAt: null,
    });
  });

  it('always rechecks at kickoff and replaces a cached live observation with offline', async () => {
    const { gate, room, validation, matchRoom } = quick();
    room.player2StreamActivatedAt = null;
    await gate.monitorQuickSetupStreams();
    validation.isTwitchUserLive.mockResolvedValue({ isLive: false });
    await expect(gate.assertMobileKickoffAllowed('ROOM')).rejects.toMatchObject({
      response: { code: 'STREAM_NOT_LIVE' },
    });
    const snapshot = await gate.probeByRoomCode('ROOM');
    expect(snapshot.providerError).toBeFalsy();
    expect(snapshot.liveCount).toBe(0);
    expect(matchRoom.updateMany.mock.calls[1][0].data).toMatchObject({
      streamFeaturedTwitchLogin: null, streamGateLiveSince: null, streamGateConsecutiveLive: 0,
    });
    expect(validation.isTwitchUserLive).toHaveBeenCalledTimes(2);
    expect(validation.isYouTubeChannelLive).not.toHaveBeenCalled();
  });

  it('times out hung providers, aborts I/O and retries after the cache expires', async () => {
    jest.useFakeTimers();
    const { gate, validation } = quick();
    validation.isTwitchUserLive.mockImplementationOnce(() => new Promise(() => {}));
    validation.isYouTubeChannelLive.mockRejectedValueOnce(new Error('provider down'));
    const probe = gate.probeByRoomCode('ROOM');
    await jest.advanceTimersByTimeAsync(7_000);
    await expect(probe).resolves.toMatchObject({ providerError: true, atLeastOneLive: false });
    expect(validation.isTwitchUserLive.mock.calls[0][1].aborted).toBe(true);
    await jest.advanceTimersByTimeAsync(3_000);
    await expect(gate.probeByRoomCode('ROOM')).resolves.toMatchObject({ liveCount: 2 });
  });

  it('does not join an in-flight background check at kickoff or cache its late live result', async () => {
    const { gate, room, validation } = quick();
    room.player2StreamActivatedAt = null;
    let finish!: (value: { isLive: boolean; streamId: string }) => void;
    validation.isTwitchUserLive.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce({ isLive: false });
    const background = gate.monitorQuickSetupStreams();
    await Promise.resolve();
    await expect(gate.assertMobileKickoffAllowed('ROOM')).rejects.toMatchObject({
      response: { code: 'STREAM_NOT_LIVE' },
    });
    finish({ isLive: true, streamId: '101' });
    await background;
    await expect(gate.probeByRoomCode('ROOM')).resolves.toMatchObject({ liveCount: 0 });
    expect(validation.isTwitchUserLive).toHaveBeenCalledTimes(2);
  });

  it('accepts one verified participant even when another provider is unavailable', async () => {
    const { gate, validation } = quick();
    validation.isYouTubeChannelLive.mockResolvedValue({ isLive: false, providerError: true });
    await expect(gate.assertMobileKickoffAllowed('ROOM')).resolves.toMatchObject({ streams: [first] });
    validation.isTwitchUserLive.mockRejectedValue(new Error('unavailable'));
    await expect(gate.assertMobileKickoffAllowed('ROOM')).rejects.toMatchObject({
      response: { code: 'STREAM_PROVIDER_ERROR' },
    });
  });

  it('reports provider failure when the keyless channel and feed are unreachable', async () => {
    const service = new StreamValidationService({} as never, { get: () => 'keyless' } as never);
    Object.assign(service, { youtubeFetchPublicResponse: async () => null });
    await expect(service.isYouTubeChannelLive('UCbob', true)).resolves.toMatchObject({
      isLive: false, providerError: true,
    });
  });
});

describe('mobile keyless YouTube confirmation', () => {
  it.each([
    ['UCbob', false, false],
    ['UCother', true, false],
    ['UCbob', true, true],
  ] as const)('channel %s, live now %s', async (channelId, isLiveNow, expected) => {
    const validation = new StreamValidationService({} as never, { get: () => 'keyless' } as never);
    const data = `var ytInitialPlayerResponse = ${JSON.stringify({
      videoDetails: { videoId: second.videoId, channelId, isLiveContent: true },
      microformat: { playerMicroformatRenderer: { liveBroadcastDetails: { isLiveNow } } },
    })};`;
    Object.assign(validation, {
      youtubeFetchPublicResponse: async () => ({ data }),
      youtubeFetchPublicText: async () => data,
      youtubeRecentVideoIdsFromChannelFeed: async () => [],
    });
    await expect(validation.isYouTubeChannelLive('UCbob', true)).resolves.toMatchObject({
      isLive: expected,
    });
  });
});
