import {
  SupportNotificationService,
  UNREAD_EMAIL_DELAY_MINUTES,
} from './support-notification.service';

describe('SupportNotificationService', () => {
  const userId = 'user-1';
  const adminId = 'admin-1';
  const convId = 'conv-1';
  const supportInbox = 'support@onevone.test';

  const sixMinutesAgo = () => new Date(Date.now() - 6 * 60 * 1000);

  const deps = (overrides?: { contactTo?: string }) => {
    const prisma: any = {
      supportMessage: {
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const configService: any = {
      contactForm: { to: overrides?.contactTo ?? supportInbox, cc: undefined },
      app: { frontendUrl: 'https://onevone.test' },
    };
    const emailService: any = {
      sendSupportUnreadStaffNotification: jest.fn().mockResolvedValue(undefined),
      sendSupportUnreadUserNotification: jest.fn().mockResolvedValue(undefined),
    };
    const service = new SupportNotificationService(prisma, configService, emailService);
    return { service, prisma, configService, emailService };
  };

  const userMessageRow = (over?: Record<string, unknown>) => ({
    id: 'm-user',
    body: 'I still need help with my withdrawal',
    createdAt: sixMinutesAgo(),
    senderId: userId,
    conversationId: convId,
    conversation: {
      userId,
      user: { email: 'striker@example.com', profile: { displayName: 'Striker' } },
    },
    ...over,
  });

  const staffMessageRow = (over?: Record<string, unknown>) => ({
    id: 'm-staff',
    body: 'We have refunded you, please check.',
    createdAt: sixMinutesAgo(),
    senderId: adminId,
    conversationId: convId,
    conversation: {
      userId,
      user: { email: 'striker@example.com', profile: { displayName: 'Striker' } },
    },
    ...over,
  });

  it('emails the support inbox for an unread user message and marks it notified', async () => {
    const { service, prisma, emailService } = deps();
    prisma.supportMessage.findMany.mockResolvedValue([userMessageRow()]);

    await service.notifyUnreadMessages();

    expect(emailService.sendSupportUnreadStaffNotification).toHaveBeenCalledWith(
      supportInbox,
      expect.objectContaining({
        userName: 'Striker',
        minutesUnread: expect.any(Number),
      }),
    );
    expect(emailService.sendSupportUnreadUserNotification).not.toHaveBeenCalled();
    expect(prisma.supportMessage.update).toHaveBeenCalledWith({
      where: { id: 'm-user' },
      data: { unreadEmailSentAt: expect.any(Date) },
    });
  });

  it('emails the user for an unread staff reply and marks it notified', async () => {
    const { service, prisma, emailService } = deps();
    prisma.supportMessage.findMany.mockResolvedValue([staffMessageRow()]);

    await service.notifyUnreadMessages();

    expect(emailService.sendSupportUnreadUserNotification).toHaveBeenCalledWith(
      'striker@example.com',
      expect.objectContaining({ minutesUnread: expect.any(Number) }),
    );
    expect(emailService.sendSupportUnreadStaffNotification).not.toHaveBeenCalled();
    expect(prisma.supportMessage.update).toHaveBeenCalledWith({
      where: { id: 'm-staff' },
      data: { unreadEmailSentAt: expect.any(Date) },
    });
  });

  it('queries only messages unread + un-notified + older than the delay window', async () => {
    const { service, prisma } = deps();
    await service.notifyUnreadMessages();

    const where = prisma.supportMessage.findMany.mock.calls[0][0].where;
    expect(where.readAt).toBeNull();
    expect(where.unreadEmailSentAt).toBeNull();
    expect(where.createdAt.lte).toBeInstanceOf(Date);
    // cutoff should be ~UNREAD_EMAIL_DELAY_MINUTES in the past.
    const cutoffAgoMs = Date.now() - where.createdAt.lte.getTime();
    expect(cutoffAgoMs).toBeGreaterThanOrEqual(
      UNREAD_EMAIL_DELAY_MINUTES * 60 * 1000 - 2000,
    );
  });

  it('still marks the message notified when no support inbox is configured', async () => {
    const { service, prisma, emailService } = deps({ contactTo: '' });
    prisma.supportMessage.findMany.mockResolvedValue([userMessageRow()]);

    await service.notifyUnreadMessages();

    expect(emailService.sendSupportUnreadStaffNotification).not.toHaveBeenCalled();
    expect(prisma.supportMessage.update).toHaveBeenCalledWith({
      where: { id: 'm-user' },
      data: { unreadEmailSentAt: expect.any(Date) },
    });
  });

  it('skips sending (but does not crash) when the user has no email and still marks notified', async () => {
    const { service, prisma, emailService } = deps();
    prisma.supportMessage.findMany.mockResolvedValue([
      staffMessageRow({
        conversation: { userId, user: { email: null, profile: { displayName: 'Striker' } } },
      }),
    ]);

    await service.notifyUnreadMessages();

    expect(emailService.sendSupportUnreadUserNotification).not.toHaveBeenCalled();
    expect(prisma.supportMessage.update).toHaveBeenCalled();
  });

  it('does not mark notified when the email send fails (so it retries next run)', async () => {
    const { service, prisma, emailService } = deps();
    prisma.supportMessage.findMany.mockResolvedValue([userMessageRow()]);
    emailService.sendSupportUnreadStaffNotification.mockRejectedValue(new Error('smtp down'));

    await service.notifyUnreadMessages();

    expect(prisma.supportMessage.update).not.toHaveBeenCalled();
  });
});
