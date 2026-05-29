import { MatchStatus, RescheduleRequestStatus } from '@prisma/client';
import { MatchesService } from './matches.service';

describe('MatchesService.createRescheduleRequest (opponent email)', () => {
  const requesterId = 'user-requester';
  const opponentId = 'user-opponent';
  const matchId = 'match-1';

  const futureMatch = (over?: Record<string, unknown>) => {
    const scheduledDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000); // 30 days out
    return {
      id: matchId,
      leagueId: 'league-1',
      status: MatchStatus.SCHEDULED,
      scheduledDate,
      player1Id: requesterId,
      player2Id: opponentId,
      player1: { id: requesterId, email: 'req@x.com', profile: { displayName: 'Requester', timezone: 'UTC' } },
      player2: { id: opponentId, email: 'opp@x.com', profile: { displayName: 'Opponent', timezone: 'UTC' } },
      league: {
        name: 'Division 1',
        seasonStartDate: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000),
        seasonEndDate: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
      },
      rescheduleRequests: [],
      ...over,
    };
  };

  const deps = (match: any) => {
    const prisma: any = {
      match: { findUnique: jest.fn().mockResolvedValue(match) },
      matchRescheduleRequest: {
        create: jest.fn().mockResolvedValue({
          id: 'req-1',
          requestedBy: { id: requesterId, profile: { displayName: 'Requester' } },
        }),
      },
    };
    const configService: any = { app: { frontendUrl: 'https://app.test' } };
    const emailService: any = { sendRescheduleRequestEmail: jest.fn().mockResolvedValue(undefined) };
    const notificationsService: any = { create: jest.fn().mockResolvedValue({}) };
    const noop: any = {};
    const service = new MatchesService(
      prisma,
      noop, // fileUploadService
      noop, // scoreScannerService
      noop, // eventEmitter
      noop, // audit
      configService,
      emailService,
      notificationsService,
      noop, // statisticsRecalculationService
      noop, // riskThresholdService
      noop, // matchRoomService
    );
    return { service, prisma, emailService, notificationsService };
  };

  const proposedInTwoWeeks = () =>
    new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();

  it('sends a reschedule request email to the opponent', async () => {
    const { service, emailService } = deps(futureMatch());

    await service.createRescheduleRequest(matchId, requesterId, {
      proposedScheduledDate: proposedInTwoWeeks(),
    } as any);

    expect(emailService.sendRescheduleRequestEmail).toHaveBeenCalledWith(
      'opp@x.com',
      expect.objectContaining({
        requesterName: 'Requester',
        leagueName: 'Division 1',
        leagueUrl: 'https://app.test/league/league-1?tab=matches&matchId=match-1',
      }),
    );
    // The initial email must NOT be flagged as a reminder.
    expect(emailService.sendRescheduleRequestEmail.mock.calls[0][1].isReminder).toBeUndefined();
  });

  it('targets the requester counterpart when player2 raises the request', async () => {
    const { service, emailService } = deps(futureMatch());

    await service.createRescheduleRequest(matchId, opponentId, {
      proposedScheduledDate: proposedInTwoWeeks(),
    } as any);

    expect(emailService.sendRescheduleRequestEmail).toHaveBeenCalledWith(
      'req@x.com',
      expect.any(Object),
    );
  });

  it('does not attempt email when the opponent has no email on file', async () => {
    const match = futureMatch();
    (match.player2 as { email: string | null }).email = null;
    const { service, emailService, notificationsService } = deps(match);

    await service.createRescheduleRequest(matchId, requesterId, {
      proposedScheduledDate: proposedInTwoWeeks(),
    } as any);

    expect(emailService.sendRescheduleRequestEmail).not.toHaveBeenCalled();
    expect(notificationsService.create).toHaveBeenCalled();
  });

  it('still returns the created request if the email send fails', async () => {
    const { service, emailService } = deps(futureMatch());
    emailService.sendRescheduleRequestEmail.mockRejectedValue(new Error('smtp down'));

    const result = await service.createRescheduleRequest(matchId, requesterId, {
      proposedScheduledDate: proposedInTwoWeeks(),
    } as any);

    expect(result).toEqual(expect.objectContaining({ id: 'req-1' }));
  });
});
