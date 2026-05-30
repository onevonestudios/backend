import { UserRole } from '@prisma/client';
import {
  MatchChatNotificationService,
  UNREAD_EMAIL_DELAY_MINUTES,
} from './match-chat-notification.service';

describe('MatchChatNotificationService', () => {
  const matchId = 'match-1';
  const leagueId = 'league-1';
  const player1Id = 'user-p1';
  const player2Id = 'user-p2';
  const adminId = 'user-admin';

  const threeMinutesAgo = () => new Date(Date.now() - 3 * 60 * 1000);

  const deps = () => {
    const prisma: any = {
      matchRoomChatMessage: {
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const configService: any = {
      app: { frontendUrl: 'https://app.test' },
    };
    const emailService: any = {
      sendMatchChatUnreadNotification: jest.fn().mockResolvedValue(undefined),
    };
    const service = new MatchChatNotificationService(prisma, configService, emailService);
    return { service, prisma, configService, emailService };
  };

  const baseMatch = () => ({
    id: matchId,
    leagueId,
    player1Id,
    player2Id,
    league: { name: 'Premier FC26' },
    player1: {
      email: 'p1@example.com',
      role: UserRole.USER,
      profile: { displayName: 'Striker' },
    },
    player2: {
      email: 'p2@example.com',
      role: UserRole.USER,
      profile: { displayName: 'Keeper' },
    },
  });

  const playerToPlayerMessageRow = (over?: Record<string, unknown>) => ({
    id: 'msg-1',
    matchId,
    senderId: player1Id,
    senderRole: UserRole.USER,
    text: 'Are we still on for kickoff?',
    createdAt: threeMinutesAgo(),
    sender: { profile: { displayName: 'Striker' } },
    match: baseMatch(),
    ...over,
  });

  const adminMessageRow = (over?: Record<string, unknown>) => ({
    id: 'msg-admin',
    matchId,
    senderId: adminId,
    senderRole: UserRole.ADMIN,
    text: 'Please follow the rules.',
    createdAt: threeMinutesAgo(),
    sender: { profile: { displayName: 'Mod Mike' } },
    match: baseMatch(),
    ...over,
  });

  it('queries unread + un-notified + older than the delay window (now includes admin senders)', async () => {
    const { service, prisma } = deps();
    await service.notifyUnreadMessages();

    const where = prisma.matchRoomChatMessage.findMany.mock.calls[0][0].where;
    expect(where.readAt).toBeNull();
    expect(where.unreadEmailSentAt).toBeNull();
    expect(where.createdAt.lte).toBeInstanceOf(Date);
    // Admin senders are now included; emails are filtered by RECIPIENT role
    // inside the loop so players still get notified about admin messages.
    expect(where.senderRole).toBeUndefined();

    const cutoffAgoMs = Date.now() - where.createdAt.lte.getTime();
    expect(cutoffAgoMs).toBeGreaterThanOrEqual(
      UNREAD_EMAIL_DELAY_MINUTES * 60 * 1000 - 2000,
    );
  });

  describe('player-to-player messages', () => {
    it('emails the opponent when player 1 sent and player 2 has not read', async () => {
      const { service, prisma, emailService } = deps();
      prisma.matchRoomChatMessage.findMany.mockResolvedValue([
        playerToPlayerMessageRow(),
      ]);

      await service.notifyUnreadMessages();

      expect(emailService.sendMatchChatUnreadNotification).toHaveBeenCalledTimes(1);
      expect(emailService.sendMatchChatUnreadNotification).toHaveBeenCalledWith(
        'p2@example.com',
        expect.objectContaining({
          senderName: 'Striker',
          opponentName: 'Keeper',
          leagueName: 'Premier FC26',
          minutesUnread: expect.any(Number),
          leagueFixtureUrl: `https://app.test/league/${leagueId}?tab=matches&matchId=${matchId}`,
        }),
      );
      expect(prisma.matchRoomChatMessage.update).toHaveBeenCalledWith({
        where: { id: 'msg-1' },
        data: { unreadEmailSentAt: expect.any(Date) },
      });
    });

    it('emails the other direction (player 2 -> player 1) correctly', async () => {
      const { service, prisma, emailService } = deps();
      prisma.matchRoomChatMessage.findMany.mockResolvedValue([
        playerToPlayerMessageRow({
          id: 'msg-from-p2',
          senderId: player2Id,
          sender: { profile: { displayName: 'Keeper' } },
        }),
      ]);

      await service.notifyUnreadMessages();

      expect(emailService.sendMatchChatUnreadNotification).toHaveBeenCalledTimes(1);
      expect(emailService.sendMatchChatUnreadNotification).toHaveBeenCalledWith(
        'p1@example.com',
        expect.objectContaining({ senderName: 'Keeper', opponentName: 'Striker' }),
      );
    });

    it('stamps (without sending) when the opponent has no email so we never retry', async () => {
      const { service, prisma, emailService } = deps();
      const match = baseMatch();
      match.player2 = {
        email: null,
        role: UserRole.USER,
        profile: { displayName: 'Keeper' },
      } as any;
      prisma.matchRoomChatMessage.findMany.mockResolvedValue([
        playerToPlayerMessageRow({ match }),
      ]);

      await service.notifyUnreadMessages();

      expect(emailService.sendMatchChatUnreadNotification).not.toHaveBeenCalled();
      expect(prisma.matchRoomChatMessage.update).toHaveBeenCalledWith({
        where: { id: 'msg-1' },
        data: { unreadEmailSentAt: expect.any(Date) },
      });
    });
  });

  describe('admin-sent messages', () => {
    it('emails BOTH players when an admin sends and labels the sender as admin', async () => {
      const { service, prisma, emailService } = deps();
      prisma.matchRoomChatMessage.findMany.mockResolvedValue([adminMessageRow()]);

      await service.notifyUnreadMessages();

      expect(emailService.sendMatchChatUnreadNotification).toHaveBeenCalledTimes(2);
      const recipientsCalled = emailService.sendMatchChatUnreadNotification.mock.calls.map(
        (c: [string, unknown]) => c[0],
      );
      expect(recipientsCalled.sort()).toEqual(['p1@example.com', 'p2@example.com']);
      expect(emailService.sendMatchChatUnreadNotification.mock.calls[0][1]).toMatchObject({
        senderName: expect.stringMatching(/^Admin/),
      });
      expect(prisma.matchRoomChatMessage.update).toHaveBeenCalledTimes(1);
      expect(prisma.matchRoomChatMessage.update).toHaveBeenCalledWith({
        where: { id: 'msg-admin' },
        data: { unreadEmailSentAt: expect.any(Date) },
      });
    });

    it('skips the player whose email is missing but still emails the other (admin -> player2 only)', async () => {
      const { service, prisma, emailService } = deps();
      const match = baseMatch();
      match.player1 = {
        email: null,
        role: UserRole.USER,
        profile: { displayName: 'Striker' },
      } as any;
      prisma.matchRoomChatMessage.findMany.mockResolvedValue([
        adminMessageRow({ match }),
      ]);

      await service.notifyUnreadMessages();

      expect(emailService.sendMatchChatUnreadNotification).toHaveBeenCalledTimes(1);
      expect(emailService.sendMatchChatUnreadNotification).toHaveBeenCalledWith(
        'p2@example.com',
        expect.any(Object),
      );
    });

    it('NEVER emails a player slot whose role is admin (defense-in-depth filter)', async () => {
      const { service, prisma, emailService } = deps();
      const match = baseMatch();
      // Pathological: player1 record is actually an admin user.
      match.player1 = {
        email: 'shouldnotbeused@example.com',
        role: UserRole.ADMIN,
        profile: { displayName: 'Mod Admin' },
      } as any;
      prisma.matchRoomChatMessage.findMany.mockResolvedValue([
        adminMessageRow({ match }),
      ]);

      await service.notifyUnreadMessages();

      const recipientsCalled = emailService.sendMatchChatUnreadNotification.mock.calls.map(
        (c: [string, unknown]) => c[0],
      );
      expect(recipientsCalled).not.toContain('shouldnotbeused@example.com');
      // Only player2 (a regular USER) should be emailed.
      expect(recipientsCalled).toEqual(['p2@example.com']);
    });

    it('stamps (without sending) when no player has an email', async () => {
      const { service, prisma, emailService } = deps();
      const match = baseMatch();
      match.player1 = { email: null, role: UserRole.USER, profile: null } as any;
      match.player2 = { email: null, role: UserRole.USER, profile: null } as any;
      prisma.matchRoomChatMessage.findMany.mockResolvedValue([
        adminMessageRow({ match }),
      ]);

      await service.notifyUnreadMessages();

      expect(emailService.sendMatchChatUnreadNotification).not.toHaveBeenCalled();
      expect(prisma.matchRoomChatMessage.update).toHaveBeenCalledWith({
        where: { id: 'msg-admin' },
        data: { unreadEmailSentAt: expect.any(Date) },
      });
    });
  });

  it('does NOT stamp when ANY recipient send fails so the cron retries next minute', async () => {
    const { service, prisma, emailService } = deps();
    prisma.matchRoomChatMessage.findMany.mockResolvedValue([adminMessageRow()]);
    // First recipient succeeds, second fails -> message must be left unstamped.
    emailService.sendMatchChatUnreadNotification
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('smtp down'));

    await service.notifyUnreadMessages();

    expect(emailService.sendMatchChatUnreadNotification).toHaveBeenCalledTimes(2);
    expect(prisma.matchRoomChatMessage.update).not.toHaveBeenCalled();
  });

  it('reports at least UNREAD_EMAIL_DELAY_MINUTES of unread even for borderline-fresh messages', async () => {
    const { service, prisma, emailService } = deps();
    prisma.matchRoomChatMessage.findMany.mockResolvedValue([
      playerToPlayerMessageRow({ createdAt: new Date(Date.now() - 30 * 1000) }),
    ]);

    await service.notifyUnreadMessages();

    const args = emailService.sendMatchChatUnreadNotification.mock.calls[0][1];
    expect(args.minutesUnread).toBeGreaterThanOrEqual(UNREAD_EMAIL_DELAY_MINUTES);
  });

  describe('image attachment previews', () => {
    it('substitutes a camera-glyph preview for image-only messages (text is null)', async () => {
      const { service, prisma, emailService } = deps();
      prisma.matchRoomChatMessage.findMany.mockResolvedValue([
        playerToPlayerMessageRow({
          id: 'msg-img-only',
          text: null,
          imageUrl: 'https://cdn.example.com/dev/uploads/2026-05-30/x.jpg',
        }),
      ]);

      await service.notifyUnreadMessages();

      const args = emailService.sendMatchChatUnreadNotification.mock.calls[0][1];
      expect(args.messagePreview).toBe('📷 Image attachment');
    });

    it('prefixes a captioned image message with the camera glyph', async () => {
      const { service, prisma, emailService } = deps();
      prisma.matchRoomChatMessage.findMany.mockResolvedValue([
        playerToPlayerMessageRow({
          id: 'msg-img-caption',
          text: 'check the scoreboard',
          imageUrl: 'https://cdn.example.com/dev/uploads/2026-05-30/x.jpg',
        }),
      ]);

      await service.notifyUnreadMessages();

      const args = emailService.sendMatchChatUnreadNotification.mock.calls[0][1];
      expect(args.messagePreview).toBe('📷 check the scoreboard');
    });
  });
});
