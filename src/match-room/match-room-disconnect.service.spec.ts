import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  DisconnectResolution,
  NotificationType,
} from '@prisma/client';
import { MatchRoomDisconnectService } from './match-room-disconnect.service';
import { DISCONNECT_REGULATION_THRESHOLD_MINUTES } from '../common/constants/match-room.constants';

describe('MatchRoomDisconnectService.reportDisconnect', () => {
  const roomCode = 'ABC123';
  const player1Id = 'user-1';
  const player2Id = 'user-2';
  const matchId = 'match-1';

  type RoomOverrides = Partial<{
    matchStartedAt: Date | null;
    matchEndedAt: Date | null;
    disconnectReportedAt: Date | null;
    disconnectResolution: DisconnectResolution | null;
    disconnectMinutesElapsed: number | null;
  }>;

  const buildRoom = (over: RoomOverrides = {}) => ({
    id: 'room-1',
    roomCode,
    // Use `in` semantics so callers can intentionally pass `null` to override
    // the default — `??` would swallow that and replace it with the default.
    matchStartedAt:
      'matchStartedAt' in over
        ? over.matchStartedAt
        : new Date('2026-06-01T10:00:00.000Z'),
    matchEndedAt: 'matchEndedAt' in over ? over.matchEndedAt : null,
    disconnectReportedAt:
      'disconnectReportedAt' in over ? over.disconnectReportedAt : null,
    disconnectResolution:
      'disconnectResolution' in over ? over.disconnectResolution : null,
    disconnectMinutesElapsed:
      'disconnectMinutesElapsed' in over ? over.disconnectMinutesElapsed : null,
    match: {
      id: matchId,
      player1Id,
      player2Id,
      league: { name: 'Division 1' },
    },
  });

  const makeDeps = (room: ReturnType<typeof buildRoom> | null) => {
    const prisma: any = {
      matchRoom: {
        findUnique: jest.fn().mockResolvedValue(room),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const gateway: any = { emitToRoom: jest.fn() };
    const notificationsService: any = {
      create: jest.fn().mockResolvedValue({}),
    };
    const vodQueue: any = {
      enqueueForRoom: jest.fn().mockResolvedValue({ ok: true }),
    };
    const configService: any = { app: { frontendUrl: 'https://app.test' } };
    const service = new MatchRoomDisconnectService(
      prisma,
      gateway,
      notificationsService,
      vodQueue,
      configService,
    );
    return { service, prisma, gateway, notificationsService, vodQueue };
  };

  it('links mobile disconnect notices to the paired mobile room', async () => {
    const room = buildRoom({ matchStartedAt: new Date() });
    Object.assign(room.match, { mobileDailyMatch: { matchId } });
    const { service, notificationsService } = makeDeps(room);
    await service.reportDisconnect(roomCode, player1Id);
    expect(notificationsService.create).toHaveBeenCalledWith(
      expect.objectContaining({ linkUrl: expect.stringMatching(/\/match\/ABC123$/) }),
    );
  });

  it('404s on unknown room', async () => {
    const { service } = makeDeps(null);
    await expect(
      service.reportDisconnect(roomCode, player1Id),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects non-participants', async () => {
    const { service } = makeDeps(buildRoom());
    await expect(
      service.reportDisconnect(roomCode, 'stranger'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects when match has not started yet', async () => {
    const { service } = makeDeps(buildRoom({ matchStartedAt: null }));
    await expect(
      service.reportDisconnect(roomCode, player1Id),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects when match already ended (use the normal score flow)', async () => {
    const { service } = makeDeps(
      buildRoom({ matchEndedAt: new Date('2026-06-01T11:00:00.000Z') }),
    );
    await expect(
      service.reportDisconnect(roomCode, player1Id),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  describe('before regulation threshold', () => {
    const startedAt = new Date('2026-06-01T10:00:00.000Z');
    const earlyDisconnectAt = new Date(
      startedAt.getTime() + 25 * 60_000, // 25 minutes in
    );

    beforeEach(() => {
      jest.useFakeTimers().setSystemTime(earlyDisconnectAt);
    });
    afterEach(() => {
      jest.useRealTimers();
    });

    it('returns PENDING_REPLAY, does NOT enqueue VOD, and offers replay/reschedule/manual review', async () => {
      const { service, prisma, vodQueue, notificationsService, gateway } =
        makeDeps(buildRoom({ matchStartedAt: startedAt }));

      const result = await service.reportDisconnect(roomCode, player1Id, '   ');

      expect(result.resolution).toBe(DisconnectResolution.PENDING_REPLAY);
      expect(result.minutesElapsed).toBe(25);
      expect(result.thresholdMinutes).toBe(
        DISCONNECT_REGULATION_THRESHOLD_MINUTES,
      );
      expect(result.nextActions).toEqual([
        'REPLAY_AGREED',
        'REQUEST_RESCHEDULE',
        'REQUEST_MANUAL_REVIEW',
      ]);
      expect(vodQueue.enqueueForRoom).not.toHaveBeenCalled();
      expect(prisma.matchRoom.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'room-1' },
          data: expect.objectContaining({
            disconnectReportedAt: earlyDisconnectAt,
            disconnectReportedById: player1Id,
            disconnectMinutesElapsed: 25,
            disconnectResolution: DisconnectResolution.PENDING_REPLAY,
            disconnectReason: null,
            disconnectResolutionSource: 'awaiting:player-action',
          }),
        }),
      );
      expect(notificationsService.create).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: player2Id,
          type: NotificationType.MATCH_DISCONNECT_REPORTED,
        }),
      );
      expect(gateway.emitToRoom).toHaveBeenCalledWith(
        roomCode,
        'room:disconnect-reported',
        expect.objectContaining({
          minutesElapsed: 25,
          resolution: DisconnectResolution.PENDING_REPLAY,
        }),
      );
    });
  });

  describe('at or after regulation threshold', () => {
    const startedAt = new Date('2026-06-01T10:00:00.000Z');
    const lateDisconnectAt = new Date(
      startedAt.getTime() +
        (DISCONNECT_REGULATION_THRESHOLD_MINUTES + 5) * 60_000,
    );

    beforeEach(() => {
      jest.useFakeTimers().setSystemTime(lateDisconnectAt);
    });
    afterEach(() => {
      jest.useRealTimers();
    });

    it('returns PENDING_VOD_ANALYSIS, enqueues VOD, and offers wait/proof actions', async () => {
      const { service, prisma, vodQueue } = makeDeps(
        buildRoom({ matchStartedAt: startedAt }),
      );

      const result = await service.reportDisconnect(
        roomCode,
        player2Id,
        'ISP outage',
      );

      expect(result.resolution).toBe(
        DisconnectResolution.PENDING_VOD_ANALYSIS,
      );
      expect(result.minutesElapsed).toBe(
        DISCONNECT_REGULATION_THRESHOLD_MINUTES + 5,
      );
      expect(result.nextActions).toEqual([
        'WAIT_FOR_VOD_ANALYSIS',
        'SUBMIT_PROOF_SCREENSHOT',
      ]);
      expect(vodQueue.enqueueForRoom).toHaveBeenCalledWith('room-1');
      expect(prisma.matchRoom.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            disconnectReason: 'ISP outage',
            disconnectResolution:
              DisconnectResolution.PENDING_VOD_ANALYSIS,
            disconnectResolutionSource: 'awaiting:vod-analysis',
          }),
        }),
      );
    });

    it('does not blow up the request if VOD enqueue fails', async () => {
      const { service, vodQueue } = makeDeps(
        buildRoom({ matchStartedAt: startedAt }),
      );
      vodQueue.enqueueForRoom.mockRejectedValueOnce(new Error('redis down'));
      const result = await service.reportDisconnect(roomCode, player1Id);
      expect(result.resolution).toBe(
        DisconnectResolution.PENDING_VOD_ANALYSIS,
      );
    });
  });

  it('is idempotent: re-reporting returns the existing decision without touching VOD/notifications', async () => {
    const { service, prisma, vodQueue, notificationsService } = makeDeps(
      buildRoom({
        disconnectReportedAt: new Date('2026-06-01T11:00:00.000Z'),
        disconnectResolution: DisconnectResolution.PENDING_VOD_ANALYSIS,
        disconnectMinutesElapsed: 80,
      }),
    );

    const result = await service.reportDisconnect(roomCode, player1Id);

    expect(result.resolution).toBe(DisconnectResolution.PENDING_VOD_ANALYSIS);
    expect(result.minutesElapsed).toBe(80);
    expect(prisma.matchRoom.update).not.toHaveBeenCalled();
    expect(vodQueue.enqueueForRoom).not.toHaveBeenCalled();
    expect(notificationsService.create).not.toHaveBeenCalled();
  });

  it('does not throw when the opponent notification fails (the report still succeeds)', async () => {
    const startedAt = new Date('2026-06-01T10:00:00.000Z');
    jest
      .useFakeTimers()
      .setSystemTime(new Date(startedAt.getTime() + 30 * 60_000));
    try {
      const { service, notificationsService } = makeDeps(
        buildRoom({ matchStartedAt: startedAt }),
      );
      notificationsService.create.mockRejectedValueOnce(
        new Error('notifications db down'),
      );
      await expect(
        service.reportDisconnect(roomCode, player1Id),
      ).resolves.toMatchObject({
        resolution: DisconnectResolution.PENDING_REPLAY,
      });
    } finally {
      jest.useRealTimers();
    }
  });
});
