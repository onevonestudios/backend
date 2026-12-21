import { EventEmitter2 } from '@nestjs/event-emitter';
import { RiskAction } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { RiskScoringService } from './risk-scoring.service';
import { RiskThresholdService } from './risk-threshold.service';

function setup() {
  const summary: Record<string, unknown> = {
    mobilePilot: true,
    validity: 'INCONCLUSIVE',
    reasonCodes: ['COVERAGE_GAP', 'REPORT_CONFLICT'],
    observations: {
      frames: [
        { index: 0, phase: 'KICKOFF', minute: 0, left: 0, right: 0 },
        { index: 1, phase: 'FT', minute: 90, left: 0, right: 2 },
      ],
    },
    scoreTimelineSamples: [],
    verificationCodeFound: false,
    kitColorAgentEnabled: true,
    kitColorMeetsRiskThreshold: true,
    kitColorDeclaredSidesMatch: false,
  };
  const stream = {
    id: 'stream',
    streamUrl: 'https://www.twitch.tv/videos/123456789',
    validationStatus: 'VALID',
    contentAnalysisStatus: 'COMPLETED',
    contentAnalysisSummary: summary,
    contentAnalysisError: '',
  };
  const room = {
    matchId: 'match',
    mobileStreamEvidence: {} as object | null,
    kickoffStreamTitleHadToken: false,
    match: {
      player1Id: 'a',
      player2Id: 'b',
      player1: { id: 'a', skillTier: 'ELITE', createdAt: new Date(0) },
      player2: { id: 'b', skillTier: 'ADVANCED', createdAt: new Date(0) },
    },
    proofs: [],
    streams: [stream],
  };
  const prisma = {
    matchRoom: { findUnique: jest.fn().mockResolvedValue(room) },
    match: { count: jest.fn().mockResolvedValue(0) },
    matchReview: { count: jest.fn().mockResolvedValue(0) },
    matchRiskAssessment: { upsert: jest.fn() },
  };
  const thresholds = {
    getActiveConfig: jest.fn().mockResolvedValue({ factorWeights: {} }),
    resolveAction: jest.fn().mockReturnValue(RiskAction.AUTO_APPROVE),
  };
  const service = new RiskScoringService(
    prisma as unknown as PrismaService,
    new EventEmitter2(),
    thresholds as unknown as RiskThresholdService,
  );
  return { room, stream, summary, assess: () => service.assessMatch('room') };
}

describe('RiskScoringService live footage', () => {
  it('keeps a readable disputed mobile 0:2 under review without console penalties', async () => {
    const { assess } = setup();
    expect(await assess()).toMatchObject({
      action: RiskAction.HARD_FLAG,
      totalScore: 0,
      factors: [],
    });
  });

  it('recognizes mapped mobile samples without raw frames or a kickoff snapshot', async () => {
    const { assess, summary, room } = setup();
    room.mobileStreamEvidence = null;
    delete summary.observations;
    summary.scoreTimelineSamples = [{ offsetMs: 5000, homeScore: 0, awayScore: 2 }];
    expect(await assess()).toMatchObject({ action: RiskAction.HARD_FLAG, factors: [] });
  });

  it('rejects unreadable mobile scores even with a console sample count', async () => {
    const { assess, summary } = setup();
    summary.timelineSampleCount = 3;
    summary.observations = { frames: [{ left: null, right: 2 }] };
    summary.scoreTimelineSamples = [null, {}];
    expect((await assess()).factors.map((f) => f.type)).toEqual(['STREAM_CONTENT_MISMATCH']);
  });

  it('flags missing mobile footage after a failed analysis', async () => {
    const { assess, stream } = setup();
    stream.contentAnalysisStatus = 'FAILED';
    stream.contentAnalysisError = 'MISSING_FOOTAGE';
    expect((await assess()).factors.map((f) => f.type)).toEqual(['STREAM_CONTENT_MISMATCH']);
  });

  it('keeps identity, timeline, validation and account penalties', async () => {
    const { assess, summary, room, stream } = setup();
    room.match.player1.createdAt = new Date();
    stream.validationStatus = 'INVALID';
    summary.reasonCodes = ['IDENTITY_CONFLICT', 'SCORE_REGRESSION'];
    summary.dualStreamDivergent = true;
    expect((await assess()).factors.map((f) => f.type)).toEqual(
      expect.arrayContaining([
        'NEW_ACCOUNT',
        'STREAM_INVALID',
        'OVERHEAD_ID_MISMATCH',
        'SCORE_MONOTONICITY_VIOLATED',
        'DUAL_STREAM_DIVERGENT',
      ]),
    );
  });

  it('still applies the console title, side, HUD and code checks', async () => {
    const { assess, summary, room } = setup();
    room.mobileStreamEvidence = null;
    delete summary.mobilePilot;
    expect((await assess()).factors.map((f) => f.type).sort()).toEqual([
      'KIT_COLOR_CONFLICTS_DECLARED_SIDES',
      'METADATA_MISMATCH',
      'SIDE_UNSET',
      'STREAM_CONTENT_MISMATCH',
      'STREAM_VERIFICATION_MISSING',
    ]);
  });
});
