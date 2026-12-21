import { checkOutcome, periodIntegrity } from './fc-mobile-integrity';
import { approval, mobileFixture } from './fc-mobile-integrity.fixture';

const end = new Date('2026-12-15T23:00:00Z');

describe('FC Mobile settlement integrity', () => {
  it('blocks missing live evidence and never rewards private footage, even on override', () => {
    const dm = mobileFixture();
    const room = dm.match.matchRoom!;
    room.review = approval;
    dm.match.result!.confirmedBy = 'admin';
    dm.match.result!.status = 'ADMIN_OVERRIDE';
    room.mobileEvidenceMode = 'LIVE_STREAM';
    expect(checkOutcome(dm)).toBe('HUMAN_REVIEW_REQUIRED');
    room.mobileEvidenceMode = 'PRIVATE_RECORDING';
    expect(checkOutcome(dm)).toBe('VOID');
  });

  it('blocks missing results, unfinished matches and inconsistent confirmations', () => {
    const dm = mobileFixture();
    const room = dm.match.matchRoom!;
    room.scoreAgreementStatus = 'AGREED';
    expect(checkOutcome(dm)).toBe('SCORE_MISMATCH');
    room.scoreAgreementStatus = 'DISPUTED';
    expect(checkOutcome(dm)).toBe('SCORE_DISPUTED');
    room.review = approval;
    dm.match.result!.confirmedBy = approval.reviewerId;
    expect(checkOutcome(dm)).toBe('SCORED');
    dm.match.result = null;
    expect(checkOutcome(dm)).toBe('MISSING_RESULT');
    dm.match.status = 'IN_PROGRESS';
    expect(checkOutcome(dm)).toBe('UNFINISHED');
  });

  it('never mistakes a system approval for a pilot review, but accepts reviewed corrections', () => {
    const dm = mobileFixture();
    const room = dm.match.matchRoom!;
    room.mobileStreamEvidence = false;
    room.review = { ...approval, closedReason: 'SUPERSEDED_BY_AUTO_APPROVE' };
    const result = dm.match.result!;
    result.confirmedBy = 'admin';
    expect(checkOutcome(dm)).toBe('HUMAN_REVIEW_REQUIRED');
    room.review = approval;
    result.confirmedBySystem = true;
    expect(checkOutcome(dm)).toBe('HUMAN_REVIEW_REQUIRED');
    result.status = 'ADMIN_OVERRIDE';
    result.confirmedBy = 'resolver';
    result.dispute = { status: 'RESOLVED', resolvedBy: 'resolver' };
    expect(checkOutcome(dm)).toBe('SCORED');
  });

  it.each(['cancelled', 'rejected', 'mutual'] as const)(
    'permits %s matches only without stale points',
    (kind) => {
      const dm = mobileFixture(0, 0);
      const room = dm.match.matchRoom!;
      if (kind === 'mutual') {
        dm.match.result!.status = 'FORFEIT';
        room.forfeitType = 'MUTUAL_KICKOFF_DEADLINE';
      } else {
        dm.match.result = null;
        if (kind === 'cancelled') dm.match.status = 'CANCELLED';
        else room.review = { ...approval, decision: 'REJECTED' };
      }
      expect(periodIntegrity([dm], [], end).blocked).toBe(true);
      dm.awardedP1Score = dm.awardedP2Score = null;
      dm.awardedNoContest = kind === 'mutual';
      if (!dm.awardedNoContest) dm.pointsAwardedAt = null;
      expect(periodIntegrity([dm], [], end).blocked).toBe(false);
    },
  );

  it('flags concentrated and reciprocal late wins across seating orders without sanctioning players', () => {
    const matches = [mobileFixture(), mobileFixture(), mobileFixture()];
    matches.forEach((dm, i) => {
      dm.matchId = `m${i}`;
      dm.pairedAt = new Date(end.getTime() - (i + 1) * 15 * 60_000);
    });
    const reversed = matches[1];
    reversed.player1Id = reversed.match.player1Id = 'p2';
    reversed.player2Id = reversed.match.player2Id = 'p1';
    const standings = [
      {
        userId: 'p1',
        played: 3,
        wins: 2,
        draws: 0,
        losses: 1,
        points: 6,
        goalsFor: 5,
        goalsAgainst: 4,
      },
      {
        userId: 'p2',
        played: 3,
        wins: 1,
        draws: 0,
        losses: 2,
        points: 3,
        goalsFor: 4,
        goalsAgainst: 5,
      },
    ];
    const report = () => periodIntegrity(matches, standings, end);
    expect(report()).toMatchObject({
      blocked: false,
      riskSignals: [
        { reason: 'OPPONENT_CONCENTRATION' },
        { reason: 'RECIPROCAL_WINS_NEAR_CLOSE' },
      ],
    });
    for (const dm of matches) dm.match.matchRoom!.review = approval;
    expect(report().riskSignals).toEqual([]);
    standings[0].goalsAgainst++;
    expect(report().mismatchedUserIds).toEqual(['p1']);
  });
});
