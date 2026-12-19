import type { MatchRoom, Prisma } from '@prisma/client';

/** Only submission timestamps are public while an independent report is outstanding. */
export function redactSealedScores<T extends MatchRoom>(room: T): T {
  if (
    room.mobileStreamEvidence == null ||
    !room.matchEndedAt ||
    (room.player1ScoreConfirmedAt && room.player2ScoreConfirmedAt) ||
    (room.scoreConfirmationDeadline && room.scoreConfirmationDeadline.getTime() <= Date.now())
  ) return room;

  return {
    ...room,
    player1ConfirmedP1Score: null,
    player1ConfirmedP2Score: null,
    player2ConfirmedP1Score: null,
    player2ConfirmedP2Score: null,
  };
}

/** Preserve any reviewer notes or decisions already recorded by the evidence pipeline. */
export async function holdMobileScore(
  tx: Prisma.TransactionClient,
  matchRoomId: string,
  reason: string,
) {
  await tx.matchReview.upsert({
    where: { matchRoomId },
    create: { matchRoomId, decision: 'PENDING', reason },
    update: { autoApproveAt: null },
  });
}
