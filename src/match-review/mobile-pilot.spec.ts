import { MatchReviewService } from './match-review.service';
import { RiskAssessmentOutcomeService } from './risk-assessment-outcome.service';
import { MatchesService } from '../matches/matches.service';

function setup() {
  const matchRoom = {
    matchId: 'm',
    mobileStreamEvidence: {},
    matchEndedAt: new Date(),
    vodAnalysisJobs: [{ status: 'COMPLETED' }],
    match: { player1Id: 'a', player2Id: 'b' },
  };
  const review = { matchRoom, decision: 'PENDING' };
  const db: any = {
    matchReview: {
      findUnique: async () => review,
      findMany: async () => [review],
      update: jest.fn().mockResolvedValue({ decision: 'APPROVED' }),
    },
    matchRoom: { findUnique: async () => matchRoom, update: jest.fn() },
    match: { update: jest.fn() },
    user: { findMany: async () => [] },
    matchResult: {
      upsert: jest.fn(),
      update: jest.fn(),
      findMany: async () => [{ match: { matchRoom } }],
    },
    emit: jest.fn(),
    broadcastToScoresFeed: jest.fn(),
    skipVodForResolvedScores: jest.fn(),
    resolveForRoom: jest.fn().mockResolvedValue(null),
    $transaction: (fn: (client: unknown) => unknown) => fn(db),
  };
  const service = new MatchReviewService(db, db, db, db, db, db, db, db, db);
  return { service, db, matchRoom };
}

describe('human-only mobile decisions', () => {
  it.each([true, false])('blocks automatic risk paths and approval crons with evidence=%s', async present => {
    const { service, db, matchRoom } = setup();
    if (!present) Object.assign(matchRoom, { mobileStreamEvidence: null, mobileEvidenceMode: 'LIVE_STREAM' });
    const outcome = new RiskAssessmentOutcomeService(db, db, db, db, db, db, db, db);
    await outcome.handleOutcome('r', 'm', 0, 'AUTO_APPROVE');
    await outcome.handleOutcome('r', 'm', 1, 'SOFT_FLAG');
    await service.autoApproveSoftFlags();
    await MatchesService.prototype.autoConfirmPendingResults.call({
      prisma: db,
      riskThresholdService: { getActiveConfig: async () => ({}) },
    });
    expect(db.matchReview.update).not.toHaveBeenCalled();
    expect(db.matchResult.upsert).not.toHaveBeenCalled();
    expect(db.matchResult.update).not.toHaveBeenCalled();
    expect(db.emit).not.toHaveBeenCalled();
  });

  it('exposes an independent recommendation on a disputed mobile room and only saves explicit approval', async () => {
    const { service, db, matchRoom } = setup();
    db.getReplayLinksForAdminMatchReview = async () => null;
    const gaps = [
      { from: '2026-12-21T00:54:12Z', to: '2026-12-21T00:57:42Z' },
      { from: '2026-12-21T01:05:17Z', to: null },
    ];
    const summary = {
      mobilePilot: true, validity: 'INCONCLUSIVE', archiveId: '2964531453',
      model: 'claude-sonnet-4-6', reasonCodes: ['COVERAGE_GAP', 'REPORT_CONFLICT'],
      dualStreamDivergent: false, resolvedPlayer1Score: null, resolvedPlayer2Score: null,
      vodKickoffOffsetSec: 0, evidenceOffsetsSec: [60, 257, 350, 461],
      observations: {
        mode: 'FC_MOBILE_H2H', broadcaster: 'LEFT', home: 'RIGHT', confidence: 0.95,
        leftName: 'Chidi', rightName: 'edidiong', leftKit: 'Red', rightKit: 'Black', issues: [],
        frames: [
          { index: 0, phase: 'KICKOFF', left: 0, right: 0, minute: 0 },
          { index: 1, phase: 'PLAY', left: 0, right: 1, minute: 45 },
          { index: 2, phase: 'PLAY', left: 0, right: 1, minute: 75 },
          { index: 3, phase: 'FT', left: 0, right: 2, minute: 90 },
        ],
      },
      scoreTimelineSamples: [{ offsetMs: 461000, homeScore: 2, awayScore: 0 }],
    };
    Object.assign(matchRoom.match, { league: { gameVersion: 'FC_MOBILE' } });
    Object.assign(matchRoom, {
      scoreAgreementStatus: 'DISPUTED',
      player1ConfirmedP1Score: 2, player1ConfirmedP2Score: 0,
      player2ConfirmedP1Score: 0, player2ConfirmedP2Score: 2,
      mobileStreamEvidence: {
        startedAt: '2026-12-21T00:50:50Z', gaps,
        streams: [{ playerId: 'b', platform: 'TWITCH', subject: 'profchydon' }],
      },
      streams: [{
        playerId: 'b', platform: 'TWITCH', streamId: summary.archiveId,
        streamStartedAt: new Date('2026-12-21T00:57:19Z'),
        validationStatus: 'VALID', contentAnalysisStatus: 'COMPLETED', contentAnalysisSummary: summary,
      }],
    });
    const read = async () => (await service.getAdminMatchRoomPipeline('r')).matchRoom.mobileReview;
    expect(await read()).toMatchObject({
      player1Score: 2, player2Score: 0, confidence: 0.95, coverage: 'OUTSIDE_PLAY',
      recommendation: 'REVIEW_SCORE', reasons: ['COVERAGE_GAP', 'REPORT_CONFLICT'],
    });
    expect(summary.resolvedPlayer1Score).toBeNull();
    gaps[1].from = '2026-12-21T01:03:17Z';
    expect(await read()).toMatchObject({ player1Score: 2, coverage: 'UNCERTAIN', recommendation: 'MANUAL_REVIEW' });
    summary.archiveId = 'different';
    expect(await read()).toBeNull();
    summary.archiveId = '2964531453';
    summary.scoreTimelineSamples = [];
    expect(await read()).toMatchObject({ player1Score: null, recommendation: 'MANUAL_REVIEW' });
    matchRoom.vodAnalysisJobs[0].status = 'PROCESSING';
    expect(await read()).toBeNull();
    matchRoom.vodAnalysisJobs[0].status = 'COMPLETED';
    expect(db.matchResult.upsert).not.toHaveBeenCalled();
    await service.makeDecision('r', 'admin', 'APPROVED', 'Verified replay', 2, 0);
    expect(db.matchResult.upsert.mock.calls[0][0].create).toMatchObject({
      player1Score: 2, player2Score: 0, confirmedBy: 'admin', confirmedBySystem: false,
    });
  });

  it('never infers scores for mobile approval from a missing stream or a default live score', async () => {
    const { service, db, matchRoom } = setup();
    Object.assign(matchRoom, { mobileStreamEvidence: null, mobileEvidenceMode: 'LIVE_STREAM' });
    for (const value of [undefined, -1, 1.5, 31]) {
      await expect(service.makeDecision('r', 'admin', 'APPROVED', '', value, 0)).rejects.toThrow('both verified scores');
    }
    expect(db.matchResult.upsert).not.toHaveBeenCalled();
  });

  it('does not silently approve 0-0 or close a review before analysis', async () => {
    const { service, db, matchRoom } = setup();
    await expect(service.makeDecision('r', 'admin', 'APPROVED')).rejects.toThrow(
      'both verified scores',
    );
    matchRoom.vodAnalysisJobs[0].status = 'PROCESSING';
    await expect(service.makeDecision('r', 'admin', 'APPROVED', '', 2, 1)).rejects.toThrow('Wait');
    expect(db.matchReview.update).not.toHaveBeenCalled();
  });

  it('permits a verified human override after recording failure', async () => {
    const { service, db, matchRoom } = setup();
    matchRoom.vodAnalysisJobs[0].status = 'FAILED';
    await service.makeDecision('r', 'admin', 'APPROVED', 'Reviewed evidence', 2, 1);
    expect(db.matchResult.upsert.mock.calls[0][0].create).toMatchObject({
      confirmedBy: 'admin',
      confirmedBySystem: false,
      player1Score: 2,
      player2Score: 1,
    });
    expect(db.emit).toHaveBeenCalledWith('match.result.confirmed', expect.anything());
  });
});
