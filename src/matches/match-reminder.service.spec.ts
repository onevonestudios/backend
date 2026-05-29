import { MatchStatus, RescheduleRequestStatus } from '@prisma/client';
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
