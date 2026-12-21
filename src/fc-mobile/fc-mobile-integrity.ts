import { Prisma } from '@prisma/client';
import { StandingDelta, standingDelta } from './fc-mobile.helpers';

export const integritySelect = {
  id: true,
  matchId: true,
  pairedAt: true,
  player1Id: true,
  player2Id: true,
  pointsAwardedAt: true,
  awardedNoContest: true,
  awardedP1Score: true,
  awardedP2Score: true,
  match: {
    select: {
      status: true,
      player1Id: true,
      player2Id: true,
      result: {
        select: {
          status: true,
          player1Score: true,
          player2Score: true,
          confirmedBy: true,
          confirmedBySystem: true,
          dispute: { select: { status: true, resolvedBy: true } },
        },
      },
      matchRoom: {
        select: {
          mobileEvidenceMode: true,
          mobileStreamEvidence: true,
          forfeitType: true,
          forfeitWinnerId: true,
          scoreAgreementStatus: true,
          player1ConfirmedP1Score: true,
          player1ConfirmedP2Score: true,
          player2ConfirmedP1Score: true,
          player2ConfirmedP2Score: true,
          review: {
            select: {
              decision: true,
              reviewerId: true,
              reviewedAt: true,
              closedReason: true,
            },
          },
        },
      },
    },
  },
} satisfies Prisma.MobileDailyMatchSelect;

export type IntegrityMatch = Prisma.MobileDailyMatchGetPayload<{
  select: typeof integritySelect;
}>;

function humanDecision({ match }: IntegrityMatch) {
  const review = match.matchRoom?.review;
  return review?.reviewerId && review.reviewedAt && !review.closedReason
    ? review.decision
    : null;
}

/** The event and the stored award must both agree with the current DB outcome. */
export function checkOutcome(row: IntegrityMatch) {
  const { match, player1Id, player2Id } = row;
  const { result, matchRoom: room } = match;
  const review = room?.review;
  const dispute = result?.dispute;
  const decision = humanDecision(row);
  if (dispute?.status === 'PENDING' || result?.status === 'DISPUTED')
    return 'DISPUTED';
  if (review && !['APPROVED', 'REJECTED'].includes(review.decision))
    return 'REVIEW_OPEN';
  if (match.status === 'CANCELLED') return 'VOID';
  if (room?.mobileEvidenceMode === 'PRIVATE_RECORDING') return 'VOID';
  if (match.status !== 'COMPLETED') return 'UNFINISHED';
  // Rejection completes the room without emitting a result. Never pay an old award.
  if (decision === 'REJECTED') return 'VOID';
  if (review?.decision === 'REJECTED') return 'REVIEW_OPEN';
  if (room?.mobileEvidenceMode === 'LIVE_STREAM' && room.mobileStreamEvidence == null)
    return 'HUMAN_REVIEW_REQUIRED';
  if (
    match.player1Id !== player1Id ||
    match.player2Id !== player2Id ||
    player1Id === player2Id
  )
    return 'PLAYER_MISMATCH';
  if (!result) return 'MISSING_RESULT';
  if (result.status === 'PENDING') return 'RESULT_PENDING';
  if (result.status === 'ADMIN_OVERRIDE' && !result.confirmedBy)
    return 'RESULT_PENDING';
  const { player1Score: p1, player2Score: p2 } = result;
  if (![p1, p2].every((s) => Number.isInteger(s) && s >= 0))
    return 'INVALID_SCORE';
  if (result.status === 'FORFEIT') {
    if (
      room?.forfeitType === 'MUTUAL_NO_SHOW' ||
      room?.forfeitType === 'MUTUAL_KICKOFF_DEADLINE'
    )
      return !room.forfeitWinnerId && p1 === 0 && p2 === 0
        ? 'NO_CONTEST'
        : 'INVALID_FORFEIT';
    if (
      room?.forfeitType !== 'OPPONENT_NO_SHOW' ||
      !(
        (room.forfeitWinnerId === player1Id && p1 === 3 && p2 === 0) ||
        (room.forfeitWinnerId === player2Id && p2 === 3 && p1 === 0)
      )
    )
      return 'INVALID_FORFEIT';
  }
  const override = result.status === 'ADMIN_OVERRIDE' && !!result.confirmedBy;
  if (
    room?.mobileStreamEvidence != null &&
    (decision !== 'APPROVED' ||
      (!override &&
        (result.confirmedBySystem ||
          result.confirmedBy !== review?.reviewerId)))
  )
    return 'HUMAN_REVIEW_REQUIRED';
  if (!override && decision !== 'APPROVED' && !dispute?.resolvedBy) {
    if (room?.scoreAgreementStatus === 'DISPUTED') return 'SCORE_DISPUTED';
    if (
      room?.scoreAgreementStatus === 'AGREED' &&
      (room.player1ConfirmedP1Score !== p1 ||
        room.player2ConfirmedP1Score !== p1 ||
        room.player1ConfirmedP2Score !== p2 ||
        room.player2ConfirmedP2Score !== p2)
    )
      return 'SCORE_MISMATCH';
  }
  return 'SCORED';
}

function settlementBlocker(row: IntegrityMatch) {
  const outcome = checkOutcome(row);
  if (outcome === 'VOID' || outcome === 'NO_CONTEST') {
    return row.awardedP1Score != null ||
      row.awardedP2Score != null ||
      (row.pointsAwardedAt && !row.awardedNoContest)
      ? 'STALE_AWARD'
      : null;
  }
  if (outcome !== 'SCORED') return outcome;
  if (!row.pointsAwardedAt || row.awardedNoContest) return 'MISSING_AWARD';
  if (
    row.awardedP1Score !== row.match.result?.player1Score ||
    row.awardedP2Score !== row.match.result?.player2Score
  )
    return 'AWARD_MISMATCH';
  return null;
}

/** Advisory only. Count both seating orders; never reopen human decisions. */
function riskSignals(matches: IntegrityMatch[], endsAt: Date) {
  const pairs = new Map<string, IntegrityMatch[]>();
  const games = new Map<string, number>();
  for (const row of matches) {
    if (
      row.match.status === 'CANCELLED' ||
      humanDecision(row) === 'REJECTED' ||
      row.match.matchRoom?.forfeitType === 'MUTUAL_NO_SHOW' ||
      row.match.matchRoom?.forfeitType === 'MUTUAL_KICKOFF_DEADLINE'
    )
      continue;
    const players = [row.player1Id, row.player2Id].sort();
    for (const id of players) games.set(id, (games.get(id) ?? 0) + 1);
    const key = JSON.stringify(players);
    const pair = pairs.get(key) ?? [];
    pair.push(row);
    pairs.set(key, pair);
  }
  const signals: { reason: string; playerIds: string[]; matchIds: string[] }[] =
    [];
  for (const pair of pairs.values()) {
    const playerIds = [pair[0].player1Id, pair[0].player2Id];
    const signal = (reason: string, rows: IntegrityMatch[]) => {
      const matchIds = rows
        .filter(
          (r) =>
            !humanDecision(r) &&
            !r.match.result?.dispute?.resolvedBy &&
            r.match.result?.status !== 'ADMIN_OVERRIDE',
        )
        .map((r) => r.matchId);
      if (matchIds.length) signals.push({ reason, playerIds, matchIds });
    };
    if (
      pair.length >= 3 &&
      playerIds.some((id) => pair.length * 2 >= games.get(id)!)
    )
      signal('OPPONENT_CONCENTRATION', pair);
    const late = pair.filter(
      (r) => endsAt.getTime() - r.pairedAt.getTime() <= 3600000,
    );
    const winners = new Set<string>();
    for (const r of late) {
      if (!r.match.result) continue;
      const { player1Score, player2Score } = r.match.result;
      if (player1Score !== player2Score)
        winners.add(player1Score > player2Score ? r.player1Id : r.player2Id);
    }
    if (winners.size === 2) signal('RECIPROCAL_WINS_NEAR_CLOSE', late);
  }
  return signals;
}

export function periodIntegrity(
  matches: IntegrityMatch[],
  standings: (StandingDelta & { userId: string })[],
  endsAt: Date,
) {
  const blockers: { matchId: string; reason: string }[] = [];
  const totals = new Map<string, StandingDelta>();
  const add = (id: string, delta: StandingDelta) => {
    const total = totals.get(id);
    if (!total) return totals.set(id, delta);
    for (const key of Object.keys(delta) as (keyof StandingDelta)[])
      total[key] += delta[key];
  };
  for (const row of matches) {
    const reason = settlementBlocker(row);
    if (reason) blockers.push({ matchId: row.matchId, reason });
    else if (row.pointsAwardedAt && !row.awardedNoContest) {
      const { awardedP1Score: p1, awardedP2Score: p2 } = row;
      add(row.player1Id, standingDelta(p1!, p2!));
      add(row.player2Id, standingDelta(p2!, p1!));
    }
  }
  // Rebuild only additive stats. Corrections make lastPointsAt non-reconstructible.
  const mismatchedUserIds: string[] = [];
  if (!blockers.length) {
    const keys = Object.keys(standingDelta(0, 0)) as (keyof StandingDelta)[];
    for (const standing of standings) {
      const expected = totals.get(standing.userId);
      if (keys.some((k) => standing[k] !== (expected?.[k] ?? 0)))
        mismatchedUserIds.push(standing.userId);
      totals.delete(standing.userId);
    }
    for (const id of totals.keys()) mismatchedUserIds.push(id);
  }
  return {
    blocked: !!(blockers.length || mismatchedUserIds.length),
    blockers,
    mismatchedUserIds,
    pendingDisputes: matches.filter(
      (r) => r.match.result?.dispute?.status === 'PENDING',
    ).length,
    riskSignals: riskSignals(matches, endsAt),
  };
}
