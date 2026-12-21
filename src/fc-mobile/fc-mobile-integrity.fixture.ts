import type { IntegrityMatch } from './fc-mobile-integrity';

export function mobileFixture(p1 = 2, p2 = 1): IntegrityMatch {
  return {
    id: 'dm1',
    matchId: 'm1',
    pairedAt: new Date('2026-12-15T10:00:00Z'),
    player1Id: 'p1',
    player2Id: 'p2',
    pointsAwardedAt: new Date('2026-12-15T10:20:00Z'),
    awardedNoContest: false,
    awardedP1Score: p1,
    awardedP2Score: p2,
    match: {
      status: 'COMPLETED',
      player1Id: 'p1',
      player2Id: 'p2',
      result: {
        status: 'CONFIRMED',
        player1Score: p1,
        player2Score: p2,
        confirmedBy: 'p2',
        confirmedBySystem: false,
        dispute: null,
      },
      matchRoom: {
        mobileEvidenceMode: null,
        mobileStreamEvidence: null,
        forfeitType: 'NONE',
        forfeitWinnerId: null,
        scoreAgreementStatus: 'PENDING',
        player1ConfirmedP1Score: null,
        player1ConfirmedP2Score: null,
        player2ConfirmedP1Score: null,
        player2ConfirmedP2Score: null,
        review: null,
      },
    },
  };
}

export const approval = {
  decision: 'APPROVED' as const,
  reviewerId: 'admin',
  reviewedAt: new Date('2026-12-15T10:19:00Z'),
  closedReason: null,
};
