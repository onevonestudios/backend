import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { MatchStatus, MobileQueueStatus } from '@prisma/client';
import { FcMobileQueueService } from './fc-mobile-queue.service';

const NOW = new Date('2026-12-15T10:00:00Z');
const TODAY = new Date('2026-12-15T00:00:00Z');

function createHarness() {
  const entries = new Map<string, any>();
  const matches: any[] = [];
  const dailyMatches: any[] = [];
  let openRooms = 0;
  let seq = 1;

  const prisma: any = {
    $queryRaw: jest.fn(async () => [{ locked: '' }]),
    mobileQueueEntry: {
      findUnique: jest.fn(async ({ where }: any) =>
        entries.has(where.userId) ? { ...entries.get(where.userId) } : null,
      ),
      upsert: jest.fn(async ({ where, create, update }: any) => {
        const row = entries.has(where.userId)
          ? { ...entries.get(where.userId), ...update }
          : { ...create, createdAt: NOW };
        entries.set(where.userId, row);
        return row;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const ids: string[] = where.userId?.in ?? [where.userId];
        let count = 0;
        for (const id of ids) {
          const row = entries.get(id);
          if (row && (!where.status || row.status === where.status)) {
            entries.set(id, { ...row, ...data });
            count++;
          }
        }
        return { count };
      }),
      findMany: jest.fn(async ({ where }: any) =>
        [...entries.values()]
          .filter(
            (e) =>
              e.status === where.status &&
              e.day.getTime() === where.day.getTime() &&
              e.lastSeenAt >= where.lastSeenAt.gte &&
              e.userId !== where.userId.not,
          )
          .sort((a, b) => a.createdAt - b.createdAt),
      ),
    },
    match: {
      create: jest.fn(async ({ data }: any) => {
        const row = { id: `match-${seq++}`, ...data };
        matches.push(row);
        return row;
      }),
      findUnique: jest.fn(async ({ where }: any) => {
        const m = matches.find((x) => x.id === where.id);
        if (!m) return null;
        return {
          ...m,
          matchRoom: { roomCode: 'ROOM1' },
          player1: {
            profile: { displayName: m.player1Id.toUpperCase() },
            gamingPlatformLinks: [{ platformId: `${m.player1Id}-fc` }],
          },
          player2: {
            profile: { displayName: m.player2Id.toUpperCase() },
            gamingPlatformLinks: [{ platformId: `${m.player2Id}-fc` }],
          },
        };
      }),
      count: jest.fn(async () => openRooms),
    },
    mobileDailyMatch: {
      create: jest.fn(async ({ data }: any) => {
        dailyMatches.push(data);
        return data;
      }),
    },
    $transaction: jest.fn(async (fn: any) => fn(prisma)),
  };

  const access: any = {
    requireProfile: jest.fn(async () => ({
      platform: 'ANDROID',
      inGameName: 'x',
    })),
    hasDayPass: jest.fn(async () => true),
    hasStreamLinked: jest.fn(async () => true),
  };
  const systemLeague: any = {
    ensure: jest.fn(async () => ({
      leagueId: 'sys-league',
      seasonId: 'sys-season',
    })),
  };
  const matchRooms: any = {
    createRoom: jest.fn(async () => ({
      roomCode: 'ROOM1',
      matchRoomId: 'room-1',
    })),
  };

  const service = new FcMobileQueueService(
    prisma,
    access,
    systemLeague,
    matchRooms,
  );
  return {
    service,
    prisma,
    access,
    matchRooms,
    entries,
    matches,
    dailyMatches,
    setOpenRooms: (n: number) => (openRooms = n),
    seed: (userId: string, over: Partial<any> = {}) =>
      entries.set(userId, {
        userId,
        day: TODAY,
        status: MobileQueueStatus.SEARCHING,
        matchId: null,
        lastSeenAt: NOW,
        createdAt: new Date(NOW.getTime() - 5000),
        ...over,
      }),
  };
}

describe('FcMobileQueueService', () => {
  afterEach(() => jest.restoreAllMocks());

  it('restores a participant’s active daily room before pending results', async () => {
    const { service, prisma } = createHarness();
    const findFirst = jest.fn().mockResolvedValue({ roomCode: 'ACTIVE' });
    Object.assign(prisma, { matchRoom: { findFirst } });
    expect(await service.resume('u1', NOW)).toEqual({ roomCode: 'ACTIVE', status: 'ACTIVE' });
    expect(findFirst).toHaveBeenCalledTimes(1);
    expect(findFirst.mock.calls[0][0].where.match).toMatchObject({
      OR: [{ player1Id: 'u1' }, { player2Id: 'u1' }],
      mobileDailyMatch: { isNot: null },
    });
  });

  it('returns a pending link or no destination without requeueing', async () => {
    const { service, prisma } = createHarness();
    const findFirst = jest.fn().mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ roomCode: 'PAST' }).mockResolvedValue(null);
    Object.assign(prisma, { matchRoom: { findFirst } });
    expect(await service.resume('u2')).toEqual({ roomCode: 'PAST', status: 'PENDING' });
    expect(await service.resume('u2')).toEqual({ roomCode: null, status: null });
  });

  it('waits in the queue when nobody else is searching', async () => {
    const { service, matches } = createHarness();
    await expect(service.join('u1', NOW)).resolves.toMatchObject({
      state: 'SEARCHING',
    });
    expect(matches).toHaveLength(0);
  });

  it('pairs two searchers, creates the match on the system league, and opens a room', async () => {
    const { service, seed, matches, dailyMatches, entries, matchRooms } =
      createHarness();
    seed('u2');
    const state = await service.join('u1', NOW);

    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({
      leagueId: 'sys-league',
      seasonId: 'sys-season',
      player1Id: 'u2',
      player2Id: 'u1',
      status: MatchStatus.SCHEDULED,
      scheduledDate: NOW,
    });
    expect(dailyMatches[0]).toMatchObject({
      matchId: matches[0].id,
      player1Id: 'u2',
      player2Id: 'u1',
    });
    expect(entries.get('u1')).toMatchObject({
      status: MobileQueueStatus.MATCHED,
      matchId: matches[0].id,
    });
    expect(entries.get('u2')).toMatchObject({
      status: MobileQueueStatus.MATCHED,
      matchId: matches[0].id,
    });
    expect(matchRooms.createRoom).toHaveBeenCalledWith(matches[0].id);
    expect(state).toMatchObject({
      state: 'MATCHED',
      roomCode: 'ROOM1',
      opponent: { id: 'u2', displayName: 'u2-fc' },
    });
  });

  it('picks the opponent at random from fresh searchers', async () => {
    const { service, seed, matches } = createHarness();
    seed('u2', { createdAt: new Date(NOW.getTime() - 9000) });
    seed('u3', { createdAt: new Date(NOW.getTime() - 8000) });
    seed('u4', { createdAt: new Date(NOW.getTime() - 7000) });
    jest.spyOn(Math, 'random').mockReturnValue(0.99);
    await service.join('u1', NOW);
    expect(matches[0].player1Id).toBe('u4');
  });

  it('ignores searchers who stopped sending heartbeats or are on another day', async () => {
    const { service, seed, matches } = createHarness();
    seed('stale', { lastSeenAt: new Date(NOW.getTime() - 60_000) });
    seed('yesterday', { day: new Date('2026-12-14T00:00:00Z') });
    await expect(service.join('u1', NOW)).resolves.toMatchObject({
      state: 'SEARCHING',
    });
    expect(matches).toHaveLength(0);
  });

  it('never pairs a player with themselves', async () => {
    const { service, matches } = createHarness();
    await service.join('u1', NOW);
    await service.poll('u1', new Date(NOW.getTime() + 5000));
    expect(matches).toHaveLength(0);
  });

  it('blocks searching without today’s pass or with an open match room', async () => {
    const h = createHarness();
    h.access.hasDayPass.mockResolvedValueOnce(false);
    await expect(h.service.join('u1', NOW)).rejects.toThrow('pass');

    h.setOpenRooms(1);
    await expect(h.service.join('u1', NOW)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(h.entries.has('u1')).toBe(false);
  });

  it('lets a player search without a linked stream', async () => {
    const { service, access } = createHarness();
    access.hasStreamLinked.mockResolvedValue(false);
    await expect(service.join('u1', NOW)).resolves.toMatchObject({
      state: 'SEARCHING',
    });
  });

  it('returns the existing match instead of searching again while paired', async () => {
    const { service, seed, matches, access } = createHarness();
    seed('u2');
    await service.join('u1', NOW);
    access.hasDayPass.mockClear();
    const again = await service.join('u1', NOW);
    expect(again).toMatchObject({ state: 'MATCHED' });
    expect(matches).toHaveLength(1);
    expect(access.hasDayPass).not.toHaveBeenCalled();
  });

  it('drops a search left over from before midnight', async () => {
    const { service, seed, entries } = createHarness();
    seed('u1', { day: new Date('2026-12-14T00:00:00Z') });
    await expect(service.poll('u1', NOW)).resolves.toEqual({ state: 'IDLE' });
    expect(entries.get('u1').status).toBe(MobileQueueStatus.CANCELLED);
  });

  it('cancels a search, but not after being paired', async () => {
    const { service, seed, entries } = createHarness();
    seed('u1');
    await expect(service.cancel('u1')).resolves.toEqual({ state: 'IDLE' });
    expect(entries.get('u1').status).toBe(MobileQueueStatus.CANCELLED);

    seed('u1');
    seed('u2');
    await service.poll('u1', NOW);
    await expect(service.cancel('u1')).rejects.toThrow('already been paired');
  });

  it('retries only the paired match and returns a concurrent winner’s room', async () => {
    const { service, seed, matchRooms, matches } = createHarness();
    seed('u2');
    const paired = await service.join('u1', NOW);
    if (paired.state !== 'MATCHED') throw new Error('Expected a pairing');
    const missing = { ...paired, roomCode: null };
    const state = jest.spyOn(service, 'state').mockResolvedValue(missing);
    matchRooms.createRoom.mockClear();
    await expect(service.retryRoom('u1')).resolves.toEqual(paired);
    expect(matchRooms.createRoom).toHaveBeenCalledWith(paired.matchId);
    matchRooms.createRoom.mockRejectedValueOnce(new Error('unique constraint'));
    state.mockResolvedValueOnce(missing).mockResolvedValueOnce(paired);
    await expect(service.retryRoom('u1')).resolves.toEqual(paired);
    matchRooms.createRoom.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(service.retryRoom('u1')).rejects.toThrow(/pairing is saved/);
    expect(matches).toHaveLength(1);
  });

  it('does not requeue an idle player or recreate a ready room', async () => {
    const { service, seed, matchRooms } = createHarness();
    await expect(service.retryRoom('u1')).resolves.toEqual({ state: 'IDLE' });
    seed('u2');
    const paired = await service.join('u1', NOW);
    await expect(service.retryRoom('u1')).resolves.toEqual(paired);
    expect(matchRooms.createRoom).toHaveBeenCalledTimes(1);
  });

  it('keeps the pairing when room creation fails so the lifecycle cron can retry', async () => {
    const { service, seed, matchRooms, matches } = createHarness();
    matchRooms.createRoom.mockRejectedValueOnce(new Error('boom'));
    seed('u2');
    await expect(service.join('u1', NOW)).resolves.toMatchObject({
      state: 'MATCHED',
    });
    expect(matches).toHaveLength(1);
  });

  it('reports a finished match as idle so the player can search again', async () => {
    const { service, seed, matches } = createHarness();
    seed('u2');
    await service.join('u1', NOW);
    matches[0].status = MatchStatus.COMPLETED;
    await expect(service.poll('u1', NOW)).resolves.toEqual({
      state: 'IDLE',
      lastMatchId: matches[0].id,
    });
  });
});
