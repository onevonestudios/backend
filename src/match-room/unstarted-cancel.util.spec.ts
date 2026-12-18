import { RoomForfeitType } from '@prisma/client';
import { unstartedCancelForfeit } from './unstarted-cancel.util';

const ids = { player1Id: 'p1', player2Id: 'p2' };

describe('unstartedCancelForfeit', () => {
  it('awards a 3-0 no-show when the canceller joined and the opponent did not', () => {
    expect(
      unstartedCancelForfeit({
        cancellerIsPlayer1: true,
        playerAJoined: true,
        playerBJoined: false,
        ...ids,
      }),
    ).toMatchObject({
      forfeitType: RoomForfeitType.OPPONENT_NO_SHOW,
      player1Score: 3,
      player2Score: 0,
      forfeitWinnerId: 'p1',
      forfeitKind: 'opponent_no_show',
    });
  });

  it('awards the opponent 3-0 when the canceller never joined', () => {
    expect(
      unstartedCancelForfeit({
        cancellerIsPlayer1: true,
        playerAJoined: false,
        playerBJoined: true,
        ...ids,
      }),
    ).toMatchObject({
      forfeitType: RoomForfeitType.OPPONENT_NO_SHOW,
      player1Score: 0,
      player2Score: 3,
      forfeitWinnerId: 'p2',
    });
  });

  it('records a 0-0 no contest when both players had already joined', () => {
    expect(
      unstartedCancelForfeit({
        cancellerIsPlayer1: false,
        playerAJoined: true,
        playerBJoined: true,
        ...ids,
      }),
    ).toMatchObject({
      forfeitType: RoomForfeitType.MUTUAL_KICKOFF_DEADLINE,
      player1Score: 0,
      player2Score: 0,
      forfeitWinnerId: null,
      forfeitKind: 'mutual_kickoff_deadline',
    });
  });

  it('records a mutual no-show when nobody joined', () => {
    expect(
      unstartedCancelForfeit({
        cancellerIsPlayer1: false,
        playerAJoined: false,
        playerBJoined: false,
        ...ids,
      }),
    ).toMatchObject({
      forfeitType: RoomForfeitType.MUTUAL_NO_SHOW,
      forfeitKind: 'mutual',
    });
  });
});
