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
  it('blocks both automatic risk paths and both approval crons', async () => {
    const { service, db } = setup();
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
