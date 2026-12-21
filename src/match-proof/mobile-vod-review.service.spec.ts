import { MobileVodReviewService } from './mobile-vod-review.service';
import { DualStreamFusionService } from './dual-stream-fusion.service';
import { VodAnalysisQueueService } from './vod-analysis-queue.service';
import { VodAuthoritativeScoresService } from './vod-authoritative-scores.service';
import { VodAnalysisProcessor } from './vod-analysis.processor';
import { VodScoreVisionService } from './vod-score-vision.service';
import sharp from 'sharp';
import { evaluateMobileRead, mobilePrompt, mobileRead } from './mobile-vod.util';

const start = new Date('2026-01-01T00:00:00Z');

describe('FC Mobile full-time evidence regression', () => {
  const offsets = [0, 8, 20, 70, 154, 257, 350, 420, 452, 461];
  const room = {
    match: { player1Id: 'a', player2Id: 'b' },
    player1Side: 'AWAY' as const, player2Side: 'HOME' as const,
    player1KitColor: 'Black', player2KitColor: 'Red',
  };
  const fixture = () => mobileRead.parse({
    mode: 'FC_MOBILE_H2H', broadcaster: 'LEFT', home: 'RIGHT',
    leftName: 'Chidi', rightName: 'edidiong', leftKit: 'Red', rightKit: 'Black',
    confidence: 0.91, issues: [],
    frames: [
      { index: 0, phase: 'PLAY', minute: 0, left: 0, right: 0 },
      { index: 1, phase: 'PLAY', minute: 0, left: 0, right: 0 },
      { index: 3, phase: 'PLAY', minute: 4, left: 0, right: 0 },
      { index: 5, phase: 'KICKOFF', minute: 45, left: 0, right: 1 },
      { index: 6, phase: 'PLAY', minute: 76, left: 0, right: 1 },
      { index: 7, phase: 'FT', minute: 90, left: 0, right: 2 },
      { index: 8, phase: 'FT', minute: 90, left: 0, right: 2 },
      { index: 9, phase: 'PLAY', minute: 0, left: 0, right: 0 },
    ],
  });
  const assess = (observations: ReturnType<typeof fixture>, samples = offsets) =>
    evaluateMobileRead(observations, room, 'b', new Map([['a', 'edidiong'], ['b', 'chidi']]),
      samples, 0, 467, 0.6);

  it('treats repeated opening observations as one kickoff, never a later restart at zero', () => {
    const samples = [0, 8, 20, 30, 40, 50, 60, 70, 154, 257, 350, 420, 452, 461];
    const raw = fixture();
    raw.confidence = 0.93;
    raw.frames = [
      { index: 0, phase: 'KICKOFF', minute: 0, left: 0, right: 0 },
      { index: 1, phase: 'KICKOFF', minute: 0, left: 0, right: 0 },
      { index: 6, phase: 'KICKOFF', minute: 1, left: 0, right: 0 },
      { index: 7, phase: 'PLAY', minute: 4, left: 0, right: 0 },
      { index: 9, phase: 'PLAY', minute: 45, left: 0, right: 1 },
      { index: 10, phase: 'PLAY', minute: 76, left: 0, right: 1 },
      { index: 11, phase: 'FT', minute: 90, left: 0, right: 2 },
      { index: 12, phase: 'FT', minute: 90, left: 0, right: 2 },
    ];
    expect(assess(raw, samples)).toMatchObject({
      reasons: [], scores: { player1Score: 2, player2Score: 0 },
    });
    raw.frames.splice(4, 0, { index: 8, phase: 'KICKOFF', minute: 0, left: 0, right: 0 });
    expect(assess(raw, samples).reasons).toContain('PHASE_CONFLICT');
  });

  it('maps mirrored jerseys and names through a halftime restart and trailing menu reset', () => {
    expect(assess(fixture())).toMatchObject({
      reasons: [], scores: { player1Score: 2, player2Score: 0 },
    });
    expect(mobilePrompt(offsets, [])).toContain('normal in-game goal replays');
  });

  it('does not dismiss the original replay and incomplete warnings or an unexplained clock reset', () => {
    const raw = fixture();
    raw.issues = ['REPLAY', 'INCOMPLETE'];
    raw.frames.splice(3, 0, { index: 4, phase: 'PLAY', minute: 0, left: 0, right: 1 });
    expect(assess(raw).reasons).toEqual(expect.arrayContaining(['REPLAY', 'INCOMPLETE', 'PHASE_CONFLICT']));
  });

  it('requires both kits to override a home-side contradiction', () => {
    const raw = fixture();
    raw.leftKit = null;
    expect(assess(raw).reasons).toContain('UNCLEAR_MAPPING');
  });

  it('holds conflicting finals, resumed gameplay and a reset after just one result', () => {
    const raw = fixture();
    raw.frames[6].right = 3;
    expect(assess(raw).reasons).toContain('PHASE_CONFLICT');
    raw.frames[6].right = 2;
    raw.frames[7].minute = 1;
    expect(assess(raw).reasons).toContain('SCORE_REGRESSION');
    raw.frames[7].minute = 0;
    raw.frames.splice(6, 1);
    expect(assess(raw).reasons).toContain('MISSING_FT');
  });
});
function read(reverse = false) {
  return {
    mode: 'FC_MOBILE_H2H',
    confidence: 0.94,
    issues: [] as string[],
    broadcaster: 'LEFT',
    home: reverse ? 'RIGHT' : 'LEFT',
    leftName: reverse ? 'Bob' : 'Ann',
    rightName: reverse ? 'Ann' : 'Bob',
    leftKit: null,
    rightKit: null,
    frames: [
      { index: 1, phase: 'KICKOFF', minute: 0, left: 0, right: 0 },
      { index: 6, phase: 'PLAY', minute: 29, left: 0, right: 0 },
      { index: 8, phase: 'PLAY', minute: 72, left: 1, right: 1 },
      { index: 12, phase: 'FT', minute: null, left: reverse ? 1 : 2, right: reverse ? 2 : 1 },
    ],
  };
}

function setup(dual = false) {
  const streams = (dual ? ['a', 'b'] : ['a']).map((playerId, i) => ({
    id: playerId,
    playerId,
    streamId: `${100 + i}`,
    platform: 'TWITCH',
    streamStartedAt: start,
    vodAvailable: true,
  }));
  const room: any = {
    id: 'r',
    matchStartedAt: start,
    matchEndedAt: new Date(+start + 300000),
    match: { player1Id: 'a', player2Id: 'b' },
    player1Side: 'HOME',
    player2Side: 'AWAY',
    mobileStreamEvidence: {
      startedAt: start.toISOString(),
      streams: streams.map((s) => ({ ...s, subject: s.id })),
      gaps: [],
    },
    scoreAgreementStatus: 'AGREED',
    streams,
  };
  const db: any = {
    matchRoom: { findUnique: async () => room, findUniqueOrThrow: async () => room },
    matchReview: { updateMany: jest.fn(), upsert: jest.fn() },
    vodAnalysisJob: { upsert: jest.fn(), findUnique: async () => ({ status: 'COMPLETED' }) },
    $transaction: jest.fn(),
    gamingPlatformLink: {
      findMany: async () => [
        { userId: 'a', platformId: 'Ann' },
        { userId: 'b', platformId: 'Bob' },
      ],
    },
    matchStream: {
      findUniqueOrThrow: async ({ where }: any) => streams.find((s) => s.id === where.id),
      findMany: async () => streams,
      update: jest.fn(({ where, data }) =>
        Object.assign(streams.find((s) => s.id === where.id)!, data),
      ),
    },
  };
  const validation: any = {
    syncTwitchStreamRecording: jest.fn(),
    validateStream: jest.fn().mockResolvedValue({ isValid: true }),
    matchesMobileBroadcast: jest.fn().mockResolvedValue(true),
    resolveTwitchVodPlaylistUrlForFfmpeg: async () => 'hls',
  };
  const first = read();
  const second = read(true);
  const vision: any = {
    reviewMobileFrames: jest
      .fn()
      .mockResolvedValueOnce({ read: first, model: 'test' })
      .mockResolvedValueOnce({ read: second, model: 'test' }),
  };
  const config: any = { get: () => 0.8 };
  const service = new MobileVodReviewService(
    db,
    config,
    validation,
    {
      grabVodFrame: async () => Buffer.from('frame'),
      grabVodFramesRange: async () => [],
    } as any,
    vision,
    new DualStreamFusionService(),
  );
  const scores = new VodAuthoritativeScoresService(db, config);
  return { service, scores, first, second, validation, db, room, vision, config };
}

describe('mobile recorded-stream review', () => {
  it('uses a batch extract when individual HLS seeks return no frames', async () => {
    const { db, config, validation, vision, room } = setup();
    const content = {
      grabVodFrame: async () => null,
      grabVodFramesRange: jest
        .fn()
        .mockResolvedValue(Array.from({ length: 16 }, () => Buffer.from('frame'))),
    };
    const service = new MobileVodReviewService(
      db,
      config,
      validation,
      content as any,
      vision,
      new DualStreamFusionService(),
    );
    expect(await service.review(room)).toBe(false);
    expect(content.grabVodFramesRange).toHaveBeenCalled();
    expect(room.streams[0].contentAnalysisError).not.toBe('MISSING_FOOTAGE');
  });

  it('accepts visible IGN matches and advancing short clocks across the recording', async () => {
    const { service, first, room, scores } = setup();
    first.leftName = ' ANN ';
    first.frames[1].minute = 2;
    first.frames[2].minute = 6;
    await service.review(room);
    expect(await scores.resolveForRoom('r')).toEqual({ player1Score: 2, player2Score: 1 });
  });

  it.each([
    ['', 'IGN_UNVERIFIED'],
    ['Other', 'IDENTITY_CONFLICT'],
  ])('holds incomplete or conflicting IGN evidence (%s)', async (name, reason) => {
    const { service, first, room, scores } = setup();
    first.leftName = name;
    await service.review(room);
    expect(room.streams[0].contentAnalysisSummary.reasonCodes).toContain(reason);
    expect(await scores.resolveForRoom('r')).toBeNull();
  });

  it.each([true, false])('identical IGNs require independent side evidence (home visible=%s)', async visible => {
    const { service, first, room, scores, db } = setup();
    db.gamingPlatformLink.findMany = async () => ['a', 'b'].map(userId => ({ userId, platformId: 'Ann' }));
    first.rightName = 'Ann';
    if (!visible) Object.assign(first, { home: null });
    await service.review(room);
    expect(await scores.resolveForRoom('r')).toEqual(visible ? { player1Score: 2, player2Score: 1 } : null);
  });

  it('holds a rising clock sampled only in the first half of the recording', async () => {
    const { service, first, room } = setup();
    first.frames[1].index = 5; // 15% of the recording
    first.frames[2].index = 6; // 33%
    await service.review(room);
    expect(room.streams[0].contentAnalysisSummary.reasonCodes).toContain('CLOCK_UNVERIFIED');
  });

  it.each([true, false])(
    'normalizes mirrored perspectives before comparison (dual=%s)',
    async (dual) => {
      const { service, room, scores } = setup(dual);
      expect(await service.review(room)).toBe(false);
      expect(room.streams[0].contentAnalysisSummary).toMatchObject({
        validity: 'VALID',
        model: 'test',
        outcome: 'PLAYER_1',
      });
      expect(await scores.resolveForRoom('r')).toEqual({ player1Score: 2, player2Score: 1 });
      room.player2ConfirmedP1Score = 4;
      expect(await scores.resolveForRoom('r')).toBeNull();
      expect(await scores.previewStreamDerivedScoresForRoom('r')).toBeNull();
    },
  );

  it.each([
    'STREAM_CONFLICT',
    'CLOCK_UNVERIFIED',
    'LOW_CONFIDENCE',
    'UNCLEAR_MAPPING',
    'MISSING_FT',
    'REPORT_CONFLICT',
    'REPLAY',
    'COVERAGE_GAP',
    'WRONG_MODE',
  ])('holds %s', async (reason) => {
    const { service, room, first, second, scores } = setup(true);
    if (reason === 'STREAM_CONFLICT') second.frames[3].right = 3;
    if (reason === 'CLOCK_UNVERIFIED') first.frames[2].minute = 5;
    if (reason === 'LOW_CONFIDENCE') first.confidence = 0.1;
    if (reason === 'UNCLEAR_MAPPING') first.broadcaster = 'RIGHT';
    if (reason === 'MISSING_FT') first.frames.pop();
    if (reason === 'REPORT_CONFLICT') room.player1ConfirmedP2Score = 4;
    if (reason === 'REPLAY') first.issues.push('REPLAY');
    if (reason === 'COVERAGE_GAP')
      room.mobileStreamEvidence.gaps.push({ from: start.toISOString(), to: null });
    if (reason === 'WRONG_MODE') first.mode = reason;
    await service.review(room);
    expect(room.streams[0].contentAnalysisSummary.reasonCodes).toContain(reason);
    expect(await scores.resolveForRoom('r', { disputeContext: true })).toBeNull();
  });

  it('retries a missing second recording without trusting the other alone', async () => {
    const { service, room, validation, scores } = setup(true);
    validation.matchesMobileBroadcast.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await service.review(room)).toBe(true);
    expect(room.streams[1].contentAnalysisError).toBe('BROADCAST_MISMATCH');
    expect(await scores.resolveForRoom('r')).toBeNull();
  });

  it('queues without resetting an existing job and analyzes even agreed reports', async () => {
    const { db, config, room, service, vision } = setup();
    const queue = new VodAnalysisQueueService(db, config);
    const event = { matchRoomId: 'r', roomCode: 'abc', matchId: 'm' };
    await queue.onMatchEnded(event);
    expect(db.vodAnalysisJob.upsert).toHaveBeenCalledWith(expect.objectContaining({ update: {} }));
    const risk = { assessMatch: jest.fn() };
    const processor = new VodAnalysisProcessor(
      db,
      config,
      db,
      db,
      db,
      db,
      risk as any,
      queue,
      db,
      db,
      db,
      service,
    );
    await processor['runAnalysisForRoom']('r');
    expect(vision.reviewMobileFrames).toHaveBeenCalledTimes(1);
    expect(risk.assessMatch).toHaveBeenCalledWith('r');
    room.mobileStreamEvidence = null;
    await queue.onMatchEnded(event);
    expect(db.vodAnalysisJob.upsert).toHaveBeenCalledTimes(1);
  });

  it('recovers missed events and bounds delayed recording retries by time and attempts', async () => {
    const { db } = setup();
    db.matchRoom.findMany = async () => [{ id: 'r' }];
    db.vodAnalysisJob.updateMany = jest.fn();
    const queue = new VodAnalysisQueueService(db, { get: () => 5 } as any);
    const now = Date.now();
    await queue.recoverMobileReviews();
    expect(db.vodAnalysisJob.upsert).toHaveBeenCalledTimes(1);
    const retry = db.vodAnalysisJob.updateMany.mock.calls[1][0];
    expect(retry).toMatchObject({
      where: { status: 'FAILED', attempts: { lt: 5 } },
      data: { status: 'PENDING' },
    });
    expect(+retry.where.matchRoom.matchEndedAt.gte).toBeGreaterThanOrEqual(now - 300000);
    expect(+retry.where.updatedAt.lte).toBeLessThanOrEqual(Date.now() - 300000);
  });

  it('sends full frames to mobile vision and rejects invalid model output', async () => {
    const frame = await sharp({
      create: { width: 20, height: 10, channels: 3, background: 'blue' },
    })
      .png()
      .toBuffer();
    const ollama = {
      isConfigured: () => true,
      reviewMobileFrames: jest
        .fn()
        .mockResolvedValueOnce({ model: 'local', raw: JSON.stringify(read()) })
        .mockResolvedValueOnce({ model: 'local', raw: '{}' }),
    };
    const vision = new VodScoreVisionService(
      { get: (key: string) => (key === 'VOD_SCORE_AGENT_ENABLED' ? true : 0) } as any,
      ollama as any,
    );
    await expect(vision.reviewMobileFrames([frame], [10], [])).resolves.toMatchObject({
      model: 'local',
    });
    expect(ollama.reviewMobileFrames).toHaveBeenCalledWith(expect.stringContaining('FC Mobile'), [
      expect.any(String),
    ]);
    await expect(vision.reviewMobileFrames([frame], [10], [])).rejects.toThrow(
      'INVALID_VISION_RESPONSE',
    );
  });
});
