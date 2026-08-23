import {
  MatchReminderType,
  MatchStatus,
  NotificationType,
  RescheduleRequestStatus,
} from '@prisma/client';
import { MatchReminderService } from './match-reminder.service';

describe('MatchReminderService.sendRescheduleResponseReminders', () => {
  const requesterId = 'user-requester';
  const opponentId = 'user-opponent';

  const buildRequest = (over?: Record<string, unknown>) => ({
    id: 'req-1',
    requestedById: requesterId,
    proposedScheduledDate: new Date('2026-06-02T18:00:00.000Z'),
    lastReminderSentAt: null,
    createdAt: new Date('2026-05-29T10:00:00.000Z'),
    match: {
      id: 'match-1',
      leagueId: 'league-1',
      player1Id: requesterId,
      player2Id: opponentId,
      scheduledDate: new Date('2026-06-01T18:00:00.000Z'),
      league: { name: 'Division 1' },
      player1: { id: requesterId, email: 'req@x.com', profile: { displayName: 'Requester', timezone: 'UTC' } },
      player2: { id: opponentId, email: 'opp@x.com', profile: { displayName: 'Opponent', timezone: 'UTC' } },
    },
    requestedBy: { id: requesterId, email: 'req@x.com', profile: { displayName: 'Requester' } },
    ...over,
  });

  const deps = (requests: any[]) => {
    const prisma: any = {
      matchRescheduleRequest: {
        findMany: jest.fn().mockResolvedValue(requests),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const configService: any = { app: { frontendUrl: 'https://app.test' } };
    const emailService: any = { sendRescheduleRequestEmail: jest.fn().mockResolvedValue(undefined) };
    const notificationsService: any = { create: jest.fn().mockResolvedValue({}) };
    const service = new MatchReminderService(prisma, configService, emailService, notificationsService);
    return { service, prisma, emailService, notificationsService };
  };

  it('emails and notifies the opponent (non-requester) and stamps lastReminderSentAt', async () => {
    const { service, prisma, emailService, notificationsService } = deps([buildRequest()]);

    await service.sendRescheduleResponseReminders();

    expect(emailService.sendRescheduleRequestEmail).toHaveBeenCalledWith(
      'opp@x.com',
      expect.objectContaining({
        requesterName: 'Requester',
        leagueName: 'Division 1',
        leagueUrl: 'https://app.test/league/league-1?tab=matches&matchId=match-1',
        isReminder: true,
      }),
    );
    expect(notificationsService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: opponentId,
        linkUrl: 'https://app.test/league/league-1?tab=matches&matchId=match-1',
        metadata: expect.objectContaining({ reminder: true }),
      }),
    );
    expect(prisma.matchRescheduleRequest.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'req-1' }, data: { lastReminderSentAt: expect.any(Date) } }),
    );
  });

  it('treats player1 as the opponent when player2 raised the request', async () => {
    const { service, emailService, notificationsService } = deps([
      buildRequest({
        requestedById: opponentId,
        requestedBy: { id: opponentId, email: 'opp@x.com', profile: { displayName: 'Opponent' } },
      }),
    ]);

    await service.sendRescheduleResponseReminders();

    // requester is now player2 (Opponent), so the email target is player1 (req@x.com)
    expect(emailService.sendRescheduleRequestEmail).toHaveBeenCalledWith(
      'req@x.com',
      expect.objectContaining({ requesterName: 'Opponent', isReminder: true }),
    );
    expect(notificationsService.create).toHaveBeenCalledWith(
      expect.objectContaining({ userId: requesterId }),
    );
  });

  it('still notifies but skips email when the opponent has no email', async () => {
    const req = buildRequest();
    (req.match.player2 as { email: string | null }).email = null;
    const { service, emailService, notificationsService, prisma } = deps([req]);

    await service.sendRescheduleResponseReminders();

    expect(emailService.sendRescheduleRequestEmail).not.toHaveBeenCalled();
    expect(notificationsService.create).toHaveBeenCalledTimes(1);
    expect(prisma.matchRescheduleRequest.update).toHaveBeenCalled();
  });

  it('only queries PENDING, still-upcoming requests that are due for a nudge', async () => {
    const { service, prisma } = deps([]);

    await service.sendRescheduleResponseReminders();

    const where = prisma.matchRescheduleRequest.findMany.mock.calls[0][0].where;
    expect(where.status).toBe(RescheduleRequestStatus.PENDING);
    expect(where.matchId).toEqual({ not: null });
    expect(where.match.status).toBe(MatchStatus.SCHEDULED);
    expect(where.OR).toHaveLength(2);
  });

  it('continues processing other requests when one fails', async () => {
    const failing = buildRequest({ id: 'req-bad' });
    const ok = buildRequest({ id: 'req-ok' });
    const { service, emailService } = deps([failing, ok]);
    emailService.sendRescheduleRequestEmail
      .mockRejectedValueOnce(new Error('smtp down'))
      .mockResolvedValueOnce(undefined);

    await expect(service.sendRescheduleResponseReminders()).resolves.toBeUndefined();
    expect(emailService.sendRescheduleRequestEmail).toHaveBeenCalledTimes(2);
  });
});

// --- Kickoff (15m / 5m) reminder link behavior --------------------------------

describe('MatchReminderService.sendKickOffReminders', () => {
  const player1Id = 'user-p1';
  const player2Id = 'user-p2';

  const buildMatch = (over?: Record<string, unknown>) => ({
    id: 'match-42',
    leagueId: 'league-7',
    player1Id,
    player2Id,
    scheduledDate: new Date('2026-06-01T18:00:00.000Z'),
    league: { name: 'Premier' },
    player1: {
      id: player1Id,
      email: 'p1@x.com',
      profile: { displayName: 'P1', timezone: 'UTC' },
    },
    player2: {
      id: player2Id,
      email: 'p2@x.com',
      profile: { displayName: 'P2', timezone: 'UTC' },
    },
    ...over,
  });

  const deps = (matches: any[]) => {
    const prisma: any = {
      // sendShortRemindersInWindow uses `prisma.$transaction(async (tx) => …)`
      // and returns `tx.match.findMany(...)`. We pipe the tx through so the
      // first call resolves with our fixtures, then subsequent windows return [].
      $transaction: jest
        .fn()
        .mockImplementationOnce(async (cb: (tx: any) => Promise<any>) =>
          cb({
            $executeRawUnsafe: jest.fn().mockResolvedValue(undefined),
            match: { findMany: jest.fn().mockResolvedValue(matches) },
          }),
        )
        .mockImplementationOnce(async (cb: (tx: any) => Promise<any>) =>
          cb({
            $executeRawUnsafe: jest.fn().mockResolvedValue(undefined),
            match: { findMany: jest.fn().mockResolvedValue([]) },
          }),
        ),
      matchReminderSent: { createMany: jest.fn().mockResolvedValue({}) },
    };
    const configService: any = { app: { frontendUrl: 'https://app.test' } };
    const emailService: any = {
      sendMatchReminderEmail: jest.fn().mockResolvedValue(undefined),
    };
    const notificationsService: any = { create: jest.fn().mockResolvedValue({}) };
    const service = new MatchReminderService(
      prisma,
      configService,
      emailService,
      notificationsService,
    );
    return { service, prisma, emailService, notificationsService };
  };

  it('deep-links short reminders to the match room (not the league page)', async () => {
    const { service, emailService, notificationsService } = deps([buildMatch()]);

    await service.sendKickOffReminders();

    const expectedDeepLink =
      'https://app.test/dashboard/match-room?matchId=match-42';

    expect(emailService.sendMatchReminderEmail).toHaveBeenCalledTimes(2);
    expect(emailService.sendMatchReminderEmail.mock.calls[0][1]).toEqual(
      expect.objectContaining({
        leagueUrl: expectedDeepLink,
        isMatchRoomLink: true,
        minutesBefore: 15,
        isOneHour: false,
      }),
    );
    expect(emailService.sendMatchReminderEmail.mock.calls[1][1]).toEqual(
      expect.objectContaining({
        leagueUrl: expectedDeepLink,
        isMatchRoomLink: true,
        minutesBefore: 15,
      }),
    );

    // Notifications should mirror the deep-link target and tag it as a match-room link
    // so frontend can decide on copy/icon (and so analytics can split it out).
    expect(notificationsService.create).toHaveBeenCalledTimes(2);
    expect(notificationsService.create.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        userId: player1Id,
        type: NotificationType.MATCH_REMINDER_15M,
        linkUrl: expectedDeepLink,
        metadata: expect.objectContaining({
          matchId: 'match-42',
          deepLink: 'match-room',
        }),
      }),
    );
  });

  it('skips email but still notifies a player without an address', async () => {
    const match = buildMatch();
    (match.player2 as { email: string | null }).email = null;
    const { service, emailService, notificationsService } = deps([match]);

    await service.sendKickOffReminders();

    expect(emailService.sendMatchReminderEmail).toHaveBeenCalledTimes(1);
    expect(emailService.sendMatchReminderEmail.mock.calls[0][0]).toBe('p1@x.com');
    // Both players still get the in-app push — the email is the only thing skipped.
    expect(notificationsService.create).toHaveBeenCalledTimes(2);
  });

  it('records the reminder type so it is not re-sent next minute', async () => {
    const { service, prisma } = deps([buildMatch()]);

    await service.sendKickOffReminders();

    expect(prisma.matchReminderSent.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [{ matchId: 'match-42', type: MatchReminderType.FIFTEEN_MINUTES }],
        skipDuplicates: true,
      }),
    );
  });
});

describe('MatchReminderService.sendScheduledReminders (24h / 1h)', () => {
  const buildMatch = (over?: Record<string, unknown>) => ({
    id: 'match-100',
    leagueId: 'league-9',
    player1Id: 'p1',
    player2Id: 'p2',
    scheduledDate: new Date('2026-06-02T12:00:00.000Z'),
    league: { name: 'Champions' },
    player1: { id: 'p1', email: 'p1@x.com', profile: { displayName: 'P1', timezone: 'UTC' } },
    player2: { id: 'p2', email: 'p2@x.com', profile: { displayName: 'P2', timezone: 'UTC' } },
    ...over,
  });

  it('keeps the 24h/1h CTA pointing at the league page (rooms not open yet)', async () => {
    const prisma: any = {
      // 24h window returns our match, 1h window returns nothing.
      $transaction: jest
        .fn()
        .mockImplementationOnce(async (cb: (tx: any) => Promise<any>) =>
          cb({
            $executeRawUnsafe: jest.fn().mockResolvedValue(undefined),
            match: { findMany: jest.fn().mockResolvedValue([buildMatch()]) },
          }),
        )
        .mockImplementationOnce(async (cb: (tx: any) => Promise<any>) =>
          cb({
            $executeRawUnsafe: jest.fn().mockResolvedValue(undefined),
            match: { findMany: jest.fn().mockResolvedValue([]) },
          }),
        ),
      matchReminderSent: { createMany: jest.fn().mockResolvedValue({}) },
    };
    const configService: any = { app: { frontendUrl: 'https://app.test' } };
    const emailService: any = {
      sendMatchReminderEmail: jest.fn().mockResolvedValue(undefined),
    };
    const notificationsService: any = { create: jest.fn().mockResolvedValue({}) };
    const service = new MatchReminderService(
      prisma,
      configService,
      emailService,
      notificationsService,
    );

    await service.sendScheduledReminders();

    expect(emailService.sendMatchReminderEmail).toHaveBeenCalledTimes(2);
    for (const call of emailService.sendMatchReminderEmail.mock.calls) {
      expect(call[1]).toEqual(
        expect.objectContaining({
          leagueUrl: 'https://app.test/league/league-9',
        }),
      );
      // The legacy 24h/1h flow must NOT promise a match-room link
      // because the room isn't created until ~10 minutes before kickoff.
      expect(call[1]).not.toHaveProperty('isMatchRoomLink', true);
    }
  });
});
