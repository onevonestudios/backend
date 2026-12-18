import { RoomForfeitType } from '@prisma/client';
import type { ForfeitOutcome } from '../common/events/match-result-confirmed.event';

export type UnstartedCancelForfeit = {
  forfeitType: RoomForfeitType;
  player1Score: number;
  player2Score: number;
  forfeitWinnerId: string | null;
  forfeitKind: ForfeitOutcome['kind'];
};

/**
 * Pre-kickoff cancel for FC Mobile: end the pairing so nobody is stuck.
 * Opponent never showed → present player wins 3-0. Both (or neither) in the
 * room without a start → 0-0 no contest.
 */
export function unstartedCancelForfeit(args: {
  cancellerIsPlayer1: boolean;
  playerAJoined: boolean;
  playerBJoined: boolean;
  player1Id: string;
  player2Id: string;
}): UnstartedCancelForfeit {
  const meJoined = args.cancellerIsPlayer1 ? args.playerAJoined : args.playerBJoined;
  const theyJoined = args.cancellerIsPlayer1 ? args.playerBJoined : args.playerAJoined;

  if (meJoined && !theyJoined) {
    return {
      forfeitType: RoomForfeitType.OPPONENT_NO_SHOW,
      player1Score: args.cancellerIsPlayer1 ? 3 : 0,
      player2Score: args.cancellerIsPlayer1 ? 0 : 3,
      forfeitWinnerId: args.cancellerIsPlayer1 ? args.player1Id : args.player2Id,
      forfeitKind: 'opponent_no_show',
    };
  }

  if (!meJoined && theyJoined) {
    return {
      forfeitType: RoomForfeitType.OPPONENT_NO_SHOW,
      player1Score: args.cancellerIsPlayer1 ? 0 : 3,
      player2Score: args.cancellerIsPlayer1 ? 3 : 0,
      forfeitWinnerId: args.cancellerIsPlayer1 ? args.player2Id : args.player1Id,
      forfeitKind: 'opponent_no_show',
    };
  }

  if (meJoined && theyJoined) {
    return {
      forfeitType: RoomForfeitType.MUTUAL_KICKOFF_DEADLINE,
      player1Score: 0,
      player2Score: 0,
      forfeitWinnerId: null,
      forfeitKind: 'mutual_kickoff_deadline',
    };
  }

  return {
    forfeitType: RoomForfeitType.MUTUAL_NO_SHOW,
    player1Score: 0,
    player2Score: 0,
    forfeitWinnerId: null,
    forfeitKind: 'mutual',
  };
}
