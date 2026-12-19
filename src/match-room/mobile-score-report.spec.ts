import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { MatchRoomService } from './match-room.service';
import { redactSealedScores } from './mobile-score-report';

function setup(overrides: Record<string, unknown> = {}) {
  const room = {
    id: 'r', roomCode: 'ROOM', status: 'ACTIVE',
    match: { id: 'm', player1Id: 'one', player2Id: 'two', result: null },
    mobileStreamEvidence: { kickoff: true }, streams: [],
    matchStartedAt: new Date(), matchEndedAt: null,
    scoreAgreementStatus: 'PENDING', scoreConfirmationDeadline: null,
    player1ScoreConfirmedAt: null, player2ScoreConfirmedAt: null,
    livePlayer1Score: 0, livePlayer2Score: 0, ...overrides,
  };
  const matchRoom = {
    findMany: jest.fn(async () => [room]),
    findUnique: jest.fn(async () => ({ ...room })),
    findUniqueOrThrow: jest.fn(async () => room),
    updateMany: jest.fn(async ({ where, data }) => {
      if (where.matchEndedAt === null && room.matchEndedAt) return { count: 0 };
      if (where.scoreAgreementStatus && room.scoreAgreementStatus !== where.scoreAgreementStatus) {
        return { count: 0 };
      }
      Object.assign(room, data);
      return { count: 1 };
    }),
    update: jest.fn(),
  };
  const tx = {
    matchRoom, match: { update: jest.fn() }, matchReview: { upsert: jest.fn() },
    matchStream: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn(), create: jest.fn() },
  };
  const prisma = { ...tx, $transaction: (fn: (client: typeof tx) => unknown) => fn(tx) };
  const gateway = { emitToRoom: jest.fn(), broadcastToScoresFeed: jest.fn() };
  const events = { emit: jest.fn() };
  const queue = { enqueueForRoom: jest.fn(), skipVodForResolvedScores: jest.fn() };
  const service = new MatchRoomService(
    prisma as never, gateway as never, events as never, {} as never, {} as never,
    queue as never, {} as never, {} as never, {} as never, {} as never,
  );
  return { service, room, tx, gateway, events, queue };
}

describe('independent mobile reports', () => {
  it('sends an unreported game to review once instead of expiring it', async () => {
    const { service, room, tx, events } = setup({ matchStartedAt: new Date(0) });
    await service.expireStaleRooms();
    expect(room).toMatchObject({ matchEndedAt: expect.any(Date), scoreAgreementStatus: 'DISPUTED' });
    expect(tx.matchReview.upsert).toHaveBeenCalledTimes(1);
    expect(events.emit).toHaveBeenCalledWith('match.room.ended', expect.anything());
    expect(tx.matchRoom.update).not.toHaveBeenCalled();
  });

  it('seals P2’s report on both room reads and sockets but still starts recording review', async () => {
    const { service, room, tx, gateway, events } = setup({
      player2StreamPlatform: 'TWITCH', player2StreamSubject: 'player_two',
    });
    await service.endMatch('ROOM', 'two', 8, 3);
    expect(room).toMatchObject({
      player2ConfirmedP1Score: 8, player2ConfirmedP2Score: 3,
      livePlayer1Score: 0, livePlayer2Score: 0,
    });
    for (const view of [await service.getRoomByCode('ROOM'), await service.getRoomByMatchId('m')]) {
      expect(view).toMatchObject({
        player2ConfirmedP1Score: null, player2ConfirmedP2Score: null,
        player2ScoreConfirmedAt: expect.any(Date),
      });
    }
    expect(gateway.emitToRoom.mock.calls[0][2]).not.toHaveProperty('player2ConfirmedP1Score');
    expect(gateway.emitToRoom.mock.calls[0][2]).not.toHaveProperty('player1Score');
    expect(gateway.broadcastToScoresFeed).toHaveBeenCalledWith('scores:match-ended', { matchId: 'm' });
    expect(tx.matchStream.create).toHaveBeenCalledTimes(1);
    expect(events.emit).toHaveBeenCalledWith('match.room.ended', expect.objectContaining({ matchRoomId: 'r' }));
    await expect(service.endMatch('ROOM', 'two', 1, 1)).rejects.toThrow(BadRequestException);
    await expect(service.confirmScoreForRoom('ROOM', 'other', 8, 3)).rejects.toThrow(ForbiddenException);
  });

  it.each([[3, 'AGREED'], [4, 'DISPUTED']] as const)(
    'handles simultaneous end requests once and holds %s goals for review (%s)',
    async (p2, status) => {
      const { service, tx, room, events, queue } = setup();
      await Promise.all([service.endMatch('ROOM', 'one', 2, 3), service.endMatch('ROOM', 'two', 2, p2)]);
      expect(room).toMatchObject({
        scoreAgreementStatus: status, player1ConfirmedP2Score: 3, player2ConfirmedP2Score: p2,
      });
      expect(await service.getRoomByMatchId('m')).toMatchObject({ player1ConfirmedP2Score: 3 });
      expect(tx.matchReview.upsert).toHaveBeenCalledWith(expect.objectContaining({
        create: expect.objectContaining({ decision: 'PENDING' }), update: { autoApproveAt: null },
      }));
      expect(events.emit).toHaveBeenCalledTimes(1);
      expect(queue.skipVodForResolvedScores).not.toHaveBeenCalled();
      expect(tx.match.update).toHaveBeenCalledTimes(1);
      expect(tx.match.update).toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'PENDING_PROOF' } }));
    },
  );

  it('rejects late reports and holds the original evidence only once even with a stale cron read', async () => {
    const { service, room, tx } = setup();
    await service.endMatch('ROOM', 'one', 2, 1);
    Object.assign(room, { scoreConfirmationDeadline: new Date(0) });
    const stale = { ...room, scoreAgreementStatus: 'PENDING' as const };
    await expect(service.confirmScoreForRoom('ROOM', 'two', 2, 1)).rejects.toThrow(BadRequestException);
    await service.expireScoreConfirmationIfNeeded(stale);
    expect(tx.matchReview.upsert).toHaveBeenCalledTimes(1);
    expect(await service.getRoomByMatchId('m')).toMatchObject({
      player1ConfirmedP1Score: 2, player2ScoreConfirmedAt: null, scoreAgreementStatus: 'DISPUTED',
    });
  });

  it('keeps console score broadcasts and reads unchanged', async () => {
    const { service, room, gateway } = setup({ mobileStreamEvidence: null });
    await service.endMatch('ROOM', 'one', 2, 3);
    expect(gateway.emitToRoom).toHaveBeenCalledWith('ROOM', 'room:match-ended', expect.objectContaining({
      player1Score: 2, player2Score: 3,
    }));
    expect(redactSealedScores(room as never)).toBe(room);
  });
});
