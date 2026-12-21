import { MobileVodReviewService } from './mobile-vod-review.service';
import { DualStreamFusionService } from './dual-stream-fusion.service';
import { VodAnalysisQueueService } from './vod-analysis-queue.service';
import { VodAuthoritativeScoresService } from './vod-authoritative-scores.service';
import { VodAnalysisProcessor } from './vod-analysis.processor';
import { VodScoreVisionService } from './vod-score-vision.service';
import sharp from 'sharp';

const start = new Date('2026-01-01T00:00:00Z');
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
      { index: 4, phase: 'PLAY', minute: 29, left: 0, right: 0 },
      { index: 6, phase: 'PLAY', minute: 72, left: 1, right: 1 },
      { index: 10, phase: 'FT', minute: null, left: reverse ? 1 : 2, right: reverse ? 2 : 1 },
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
    { grabVodFrame: async () => Buffer.from('frame') } as any,
    vision,
    new DualStreamFusionService(),
  );
  const scores = new VodAuthoritativeScoresService(db, config);
  return { service, scores, first, second, validation, db, room, vision, config };
}

describe('mobile recorded-stream review', () => {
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
    first.frames[1].index = 3; // 15% of the recording
    first.frames[2].index = 4; // 33%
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
