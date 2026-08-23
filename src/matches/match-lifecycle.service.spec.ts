import { MatchStatus } from '@prisma/client';
import { MatchLifecycleService } from './match-lifecycle.service';

/**
 * The kickoff-time auto-promote of SCHEDULED → IN_PROGRESS used to fire even when no
 * players had joined the match room, causing "live match" UI to display for empty rooms.
 * Match status must now be driven by real player actions (join → ROOM_ACTIVE, start →
 * IN_PROGRESS) or the forfeit cron — never by a wall-clock kickoff timer alone.
 */
describe('MatchLifecycleService.updateMatchStatusByTime', () => {
  const buildDeps = (overrides?: {
    earlyRoomMatches?: Array<{ id: string }>;
    scheduledMatchesAtKickoff?: Array<{ id: string }>;
  }) => {
    const earlyRoomMatches = overrides?.earlyRoomMatches ?? [];
    const scheduledMatchesAtKickoff = overrides?.scheduledMatchesAtKickoff ?? [];

    const findManyCalls: Array<unknown> = [];
    const prisma: any = {
      match: {
        findMany: jest.fn().mockImplementation((args: any) => {
          findManyCalls.push(args);
          if (args.where?.status === MatchStatus.SCHEDULED && args.where?.scheduledDate?.gt) {
            return Promise.resolve(earlyRoomMatches);
          }
          if (args.where?.status === MatchStatus.SCHEDULED && args.where?.matchRoom === null) {
            return Promise.resolve(scheduledMatchesAtKickoff);
          }
          return Promise.resolve([]);
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      matchRoom: {
        findMany: jest.fn().mockResolvedValue([]),
      },
    };

    const matchRoomService = {
      createRoom: jest.fn().mockResolvedValue({ roomCode: 'ABCDEF', matchRoomId: 'r1' }),
      expireScoreConfirmationIfNeeded: jest.fn(),
    };

    const service = new MatchLifecycleService(prisma, matchRoomService as any);
    return { service, prisma, matchRoomService, findManyCalls };
  };

  it('creates match rooms for matches inside the early join window without changing match status', async () => {
    const { service, prisma, matchRoomService } = buildDeps({
      earlyRoomMatches: [{ id: 'm-early-1' }, { id: 'm-early-2' }],
    });

    await service.updateMatchStatusByTime();

    expect(matchRoomService.createRoom).toHaveBeenCalledWith('m-early-1');
    expect(matchRoomService.createRoom).toHaveBeenCalledWith('m-early-2');
    expect(prisma.match.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: MatchStatus.IN_PROGRESS } }),
    );
  });

  it('ensures a room exists at kickoff but does NOT auto-promote the match to IN_PROGRESS', async () => {
    const { service, prisma, matchRoomService } = buildDeps({
      scheduledMatchesAtKickoff: [{ id: 'm-kickoff-1' }],
    });

    await service.updateMatchStatusByTime();

    expect(matchRoomService.createRoom).toHaveBeenCalledWith('m-kickoff-1');
    // The previous implementation called updateMany({ data: { status: IN_PROGRESS } })
    // for every match whose scheduledDate had passed. That behaviour is now forbidden.
    const updateManyCalls = (prisma.match.updateMany as jest.Mock).mock.calls;
    for (const [args] of updateManyCalls) {
      expect(args?.data?.status).not.toBe(MatchStatus.IN_PROGRESS);
    }
  });

  it('only queries kickoff candidates that have no matchRoom yet (no duplicate room creation)', async () => {
    const { service, findManyCalls } = buildDeps();

    await service.updateMatchStatusByTime();

    const kickoffQuery = findManyCalls.find(
      (q: any) =>
        q?.where?.status === MatchStatus.SCHEDULED &&
        q?.where?.scheduledDate?.lte != null &&
        q?.where?.matchRoom === null,
    );
    expect(kickoffQuery).toBeDefined();
  });

  it('continues lifecycle work (room create) even if a single createRoom call throws', async () => {
    const { service, matchRoomService } = buildDeps({
      scheduledMatchesAtKickoff: [{ id: 'm-ok' }, { id: 'm-fail' }, { id: 'm-also-ok' }],
    });
    matchRoomService.createRoom
      .mockResolvedValueOnce({ roomCode: 'AAA111', matchRoomId: 'r1' })
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ roomCode: 'BBB222', matchRoomId: 'r3' });

    await expect(service.updateMatchStatusByTime()).resolves.not.toThrow();
    expect(matchRoomService.createRoom).toHaveBeenCalledTimes(3);
  });
});
