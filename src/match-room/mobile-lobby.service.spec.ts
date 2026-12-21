import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { MobileLobbyController } from './mobile-lobby.controller';
import type { MatchRoomService } from './match-room.service';
import {
  MobileLobbyService,
  type MobileLobbyCommand,
} from './mobile-lobby.service';

const claimed = {
  hostId: 'p2',
  code: null,
  url: null,
  expiresAt: new Date('2031-01-01'),
};
const shared = {
  ...claimed,
  code: 'Ab-12',
  url: 'https://s.fcm.ea.com/abc',
  expiresAt: null,
};
const ready = { action: 'ready', revision: 3, side: 'HOME', kitColor: ' Blue ' } as const;

function setup(invite: typeof claimed | typeof shared | null = null) {
  const room = {
    id: 'room',
    status: 'ACTIVE',
    playerAJoinedAt: new Date(),
    playerBJoinedAt: new Date(),
    mobileMatchdayV2: false,
    streamSetupDeadlineAt: new Date(Date.now() + 60_000),
    match: {
      player1Id: 'p1',
      player2Id: 'p2',
      status: 'ROOM_ACTIVE',
      mobileDailyMatch: { matchId: 'm' },
    },
    matchStartedAt: null,
    mobileLobbyRevision: 3,
    mobileLobbyConfirmedP1: false,
    mobileLobbyConfirmedP2: false,
    mobileLobby: invite,
  };
  const tx = {
    $queryRaw: jest.fn(),
    matchRoom: {
      findUnique: jest.fn().mockResolvedValue(room),
      findFirst: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue(room),
    },
    mobileLobby: { deleteMany: jest.fn() },
  };
  const prisma = { ...tx, $transaction: jest.fn((run) => run(tx)) };
  const service = new MobileLobbyService(prisma as unknown as PrismaService);
  const post = (command: Partial<MobileLobbyCommand>, user = 'p2') =>
    service.update('ROOM01', user, {
      action: 'share',
      revision: 3,
      ...command,
    } as MobileLobbyCommand);
  const tryQuickKickoff = jest.fn();
  const controller = new MobileLobbyController(service, { tryQuickKickoff } as unknown as MatchRoomService);
  return { tx, room, service, post, controller, tryQuickKickoff };
}

describe('MobileLobbyService', () => {
  beforeEach(() => jest.useFakeTimers().setSystemTime(new Date('2030-01-01')));
  afterEach(() => {
    jest.useRealTimers();
  });

  it('returns only the private contract in the standard response', async () => {
    const { controller } = setup(shared);
    const result = await controller.get('ROOM01', {
      id: 'p1',
    });
    expect(result).toEqual({
      status: true,
      message: 'Mobile lobby',
      data: {
        ...shared,
        revision: 3,
        takeoverInSeconds: null,
        confirmedPlayer1: false,
        confirmedPlayer2: false,
      },
    });
  });

  it('writes each side, kit and confirmation under lock, then attempts kickoff after both are ready', async () => {
    const { room, tx, controller, tryQuickKickoff } = setup(shared);
    room.mobileMatchdayV2 = true;
    tx.matchRoom.update.mockImplementation(({ data }) => Object.assign(room, data));
    await controller.update('ROOM01', { id: 'p1' }, ready);
    expect(tx.matchRoom.update.mock.calls[0][0].data).toEqual({
      player1Side: 'HOME', player1KitColor: 'Blue', mobileLobbyConfirmedP1: true,
    });
    expect(tryQuickKickoff).not.toHaveBeenCalled();
    await expect(controller.update('ROOM01', { id: 'p2' }, ready)).rejects.toThrow(/taken/);
    await controller.update('ROOM01', { id: 'p2' }, { ...ready, side: 'AWAY', kitColor: 'Red' });
    expect(tx.$queryRaw.mock.calls[0][0].join('')).toContain('FOR UPDATE');
    expect(tx.matchRoom.update.mock.calls[1][0].data).toEqual({
      player2Side: 'AWAY', player2KitColor: 'Red', mobileLobbyConfirmedP2: true,
    });
    expect(tryQuickKickoff).toHaveBeenCalledWith('ROOM01');
    expect(tryQuickKickoff).toHaveBeenCalledTimes(1);
  });

  it('rejects legacy and quick command crossover, stale invitations and missing joins', async () => {
    const { room, tx, post } = setup(shared);
    await expect(post(ready)).rejects.toThrow(BadRequestException);
    room.mobileMatchdayV2 = true;
    await expect(post({ action: 'confirm' })).rejects.toThrow(BadRequestException);
    await expect(post({ ...ready, revision: 2 })).rejects.toThrow(ConflictException);
    for (const override of [{ streamSetupDeadlineAt: new Date() }, { playerAJoinedAt: null }, { playerBJoinedAt: null }, { mobileLobby: claimed }, { matchStartedAt: new Date() }]) {
      tx.matchRoom.findUnique.mockResolvedValueOnce({ ...room, ...override });
      await expect(post(ready)).rejects.toThrow(ConflictException);
    }
    expect(tx.matchRoom.update).not.toHaveBeenCalled();
  });

  it.each([{ kitColor: ' ' }, { kitColor: 'a'.repeat(65) }, { side: 'OTHER' }, { code: 'x' }, { side: undefined }])(
    'rejects malformed ready fields %j before taking the lock', async (invalid) => {
      const { tx, post } = setup(shared);
      await expect(post({ ...ready, ...invalid } as MobileLobbyCommand)).rejects.toThrow(BadRequestException);
      expect(tx.$queryRaw).not.toHaveBeenCalled();
    },
  );

  it('denies nonparticipants, non-mobile and closed rooms', async () => {
    const { service, post, tx, room } = setup(shared);
    await expect(service.get('ROOM01', 'observer')).rejects.toThrow(
      ForbiddenException,
    );
    await expect(post({ action: 'confirm' }, 'observer')).rejects.toThrow(
      ForbiddenException,
    );
    tx.matchRoom.findUnique.mockResolvedValueOnce({
      ...room,
      match: { ...room.match, mobileDailyMatch: null },
    });
    await expect(service.get('ROOM01', 'p1')).rejects.toThrow(
      NotFoundException,
    );
    tx.matchRoom.findUnique.mockResolvedValueOnce(null);
    await expect(post({ action: 'release' })).rejects.toThrow(
      NotFoundException,
    );
    expect(tx.matchRoom.update).not.toHaveBeenCalled();
  });

  it.each(['p1', 'p2'])(
    'lets %s claim an expired reservation before cron runs',
    async (hostId) => {
      const { service, tx, post, room } = setup({
        ...claimed,
        expiresAt: new Date(),
      });
      expect((await service.get('ROOM01', hostId)).hostId).toBeNull();
      await expect(post({ code: 'ab' })).rejects.toThrow(ConflictException);
      const claim = { hostId, expiresAt: new Date(Date.now() + 300000) };
      tx.matchRoom.update.mockResolvedValueOnce({
        ...room,
        mobileLobbyRevision: 4,
        mobileLobby: claim,
      });
      await expect(post({ action: 'claim' }, hostId)).resolves.toMatchObject({
        hostId,
        revision: 4,
        expiresAt: claim.expiresAt.toISOString(),
      });
      expect(
        tx.matchRoom.update.mock.calls[0][0].data.mobileLobby.upsert,
      ).toEqual({ create: claim, update: claim });
    },
  );

  it('allows only the opponent to take over an unshared claim after 60 seconds', async () => {
    const { service, tx, post, room } = setup({ ...claimed, expiresAt: new Date(Date.now() + 300000) });
    jest.advanceTimersByTime(59999);
    expect((await service.get('ROOM01', 'p1')).takeoverInSeconds).toBe(1);
    await expect(post({ action: 'takeover' }, 'p1')).rejects.toThrow(ConflictException);
    jest.advanceTimersByTime(1);
    await expect(post({ action: 'takeover' }, 'p2')).rejects.toThrow(ConflictException);
    const next = { hostId: 'p1', expiresAt: new Date(Date.now() + 300000) };
    tx.matchRoom.update.mockResolvedValueOnce({
      ...room, mobileLobbyRevision: 4, mobileLobby: { ...claimed, ...next },
    });
    await expect(post({ action: 'takeover' }, 'p1')).resolves.toMatchObject({
      hostId: 'p1', revision: 4, takeoverInSeconds: 60,
    });
    expect(tx.matchRoom.update.mock.calls[0][0].data).toMatchObject({
      mobileLobbyRevision: { increment: 1 }, mobileLobby: { upsert: { update: next } },
    });
  });

  it('rejects takeover after sharing or a competing revision change', async () => {
    const { post, tx } = setup(shared);
    await expect(post({ action: 'takeover' }, 'p1')).rejects.toThrow(ConflictException);
    await expect(post({ action: 'takeover', revision: 2 }, 'p1')).rejects.toThrow(ConflictException);
    expect(tx.matchRoom.update).not.toHaveBeenCalled();
  });

  it('rejects competing hosts, non-host writes and premature confirmations', async () => {
    const { post } = setup(claimed);
    await expect(post({ action: 'claim' }, 'p1')).rejects.toThrow(
      ConflictException,
    );
    await expect(post({ action: 'release' }, 'p1')).rejects.toThrow(
      ForbiddenException,
    );
    await expect(post({ code: 'xyz' }, 'p1')).rejects.toThrow(
      ForbiddenException,
    );
    await expect(post({ action: 'confirm' })).rejects.toThrow(
      ConflictException,
    );
  });

  it('locks the room and writes only each confirming player’s flag at the same revision', async () => {
    const { post, tx } = setup(shared);
    await Promise.all(
      ['p1', 'p2'].map((id) => post({ action: 'confirm' }, id)),
    );
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    expect(tx.$queryRaw.mock.calls[0][0].join('')).toContain('FOR UPDATE');
    expect(tx.matchRoom.update.mock.calls.map(([args]) => args.data)).toEqual([
      { mobileLobbyConfirmedP1: true },
      { mobileLobbyConfirmedP2: true },
    ]);
  });

  it('invalidates confirmations and presentation atomically on replacement or handoff', async () => {
    const { tx, post } = setup(shared);
    await post({ code: '  X-27  ' });
    await post({ action: 'release' });
    const reset = {
      mobileLobbyRevision: { increment: 1 },
      mobileLobbyConfirmedP1: false,
      mobileLobbyConfirmedP2: false,
      player1Side: null,
      player2Side: null,
      player1KitColor: null,
      player2KitColor: null,
    };
    expect(tx.matchRoom.update.mock.calls.map(([args]) => args.data)).toEqual([
      {
        ...reset,
        mobileLobby: {
          update: { code: 'X-27', codeKey: 'X-27', url: null, expiresAt: null },
        },
      },
      { ...reset, mobileLobby: { delete: true } },
    ]);
  });

  it.each([undefined, 'a-1'])(
    'shares an official link with optional code %s and no lease',
    async (code) => {
      const { post, tx } = setup(claimed);
      const url = 'https://s.fcm.ea.com/Any/opaque?token=abc';
      await post({ code, url });
      expect(
        tx.matchRoom.update.mock.calls[0][0].data.mobileLobby.update,
      ).toEqual({
        code: code ?? null,
        codeKey: code?.toUpperCase() ?? null,
        url,
        expiresAt: null,
      });
    },
  );

  it.each([
    {},
    { code: ' ' },
    { code: 'https://wrong.example/' },
    { code: 'bad\ncode' },
    { url: 'https://s.fcm.ea.com/' },
    { url: 'https://s.fcm.ea.com/%20' },
    { url: 'https://s.fcm.ea.com.evil.example/x' },
    { url: 'https://u@s.fcm.ea.com/x' },
    { url: 'https://s.fcm.ea.com:443/x' },
    { url: 'http://s.fcm.ea.com/x' },
    { url: 'https://s.fcm.ea.com/../' },
    { url: 'https://s.fcm.ea.com/\\x' },
    { code: 'abc', revision: -1 },
    { code: 'abc', revision: 0.1 },
  ])('rejects invalid command %j', async (input) => {
    const { post } = setup(claimed);
    await expect(post(input)).rejects.toThrow(BadRequestException);
  });

  it('checks room and stream tokens and handles database uniqueness races', async () => {
    const { tx, post } = setup(claimed);
    tx.matchRoom.findFirst.mockResolvedValueOnce({ id: 'another' });
    await expect(post({ code: 'stream' })).rejects.toThrow(BadRequestException);
    expect(tx.matchRoom.findFirst.mock.calls[0][0].where.OR).toEqual([
      { roomCode: 'STREAM' },
      { verificationCode: 'STREAM' },
    ]);
    tx.matchRoom.update.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('duplicate', {
        code: 'P2002',
        clientVersion: '6',
      }),
    );
    await expect(post({ url: shared.url })).rejects.toThrow(ConflictException);
    tx.matchRoom.update.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('expired', {
        code: 'P2025',
        clientVersion: '6',
      }),
    );
    await expect(post({ code: 'abc' })).rejects.toThrow(ConflictException);
  });

  it('rejects stale revisions and all mutations after kickoff', async () => {
    const { tx, room, post } = setup(shared);
    await expect(post({ revision: 2, action: 'confirm' })).rejects.toThrow(
      ConflictException,
    );
    tx.matchRoom.findUnique.mockResolvedValue({
      ...room,
      matchStartedAt: new Date(),
    });
    for (const action of ['claim', 'share', 'confirm', 'release'] as const) {
      await expect(post({ action })).rejects.toThrow(ConflictException);
    }
    expect(tx.matchRoom.update).not.toHaveBeenCalled();
  });

  it('deletes expired claims and closed-room secrets', async () => {
    const { service, tx } = setup();
    await service.cleanup();
    const [expired, closed] =
      tx.mobileLobby.deleteMany.mock.calls[0][0].where.OR;
    expect(expired).toEqual({ expiresAt: { lte: new Date() } });
    expect(closed.matchRoom.OR).toContainEqual({
      status: { in: ['EXPIRED', 'COMPLETED'] },
    });
  });
});
