import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../database/prisma.service';
import { ConfigService } from '../config/config.service';
import { EmailService } from '../common/email/email.service';
import { CronSchedule } from '../common/constants/cron-schedule';

/** A message must be unread for at least this long before we email about it. */
export const UNREAD_EMAIL_DELAY_MINUTES = 5;
/** Safety cap so a backlog can never block the scheduler for too long. */
const MAX_BATCH = 100;
const PREVIEW_LENGTH = 200;

/**
 * Emails the relevant party when a support message has gone unread for
 * {@link UNREAD_EMAIL_DELAY_MINUTES} minutes:
 *  - a user's message unread by staff  -> notify the support inbox
 *  - a staff reply unread by the user   -> notify the user
 *
 * Uses the `unreadEmailSentAt` flag on each message for idempotency, mirroring
 * the cron + dedup pattern used by MatchReminderService.
 */
@Injectable()
export class SupportNotificationService {
  private readonly logger = new Logger(SupportNotificationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly emailService: EmailService,
  ) {}

  @Cron(CronSchedule.EVERY_MINUTE)
  async notifyUnreadMessages(): Promise<void> {
    const cutoff = new Date(Date.now() - UNREAD_EMAIL_DELAY_MINUTES * 60 * 1000);

    const messages = await this.prisma.supportMessage.findMany({
      where: {
        readAt: null,
        unreadEmailSentAt: null,
        createdAt: { lte: cutoff },
      },
      orderBy: { createdAt: 'asc' },
      take: MAX_BATCH,
      include: {
        conversation: {
          select: {
            userId: true,
            user: {
              select: {
                email: true,
                profile: { select: { displayName: true } },
              },
            },
          },
        },
      },
    });

    for (const message of messages) {
      try {
        const minutesUnread = Math.max(
          UNREAD_EMAIL_DELAY_MINUTES,
          Math.round((Date.now() - message.createdAt.getTime()) / 60000),
        );
        const preview =
          message.body.length > PREVIEW_LENGTH
            ? `${message.body.slice(0, PREVIEW_LENGTH)}…`
            : message.body;
        const isFromUser = message.senderId === message.conversation.userId;

        if (isFromUser) {
          const supportInbox = this.configService.contactForm.to;
          if (supportInbox) {
            const userName =
              message.conversation.user.profile?.displayName ??
              message.conversation.user.email ??
              'A user';
            await this.emailService.sendSupportUnreadStaffNotification(
              supportInbox,
              { userName, messagePreview: preview, minutesUnread },
            );
          } else {
            this.logger.warn(
              'CONTACT_FORM_TO_EMAIL is not configured; skipping unread support notification to staff.',
            );
          }
        } else {
          const userEmail = message.conversation.user.email;
          if (userEmail) {
            await this.emailService.sendSupportUnreadUserNotification(userEmail, {
              messagePreview: preview,
              minutesUnread,
            });
          } else {
            this.logger.warn(
              `User for conversation ${message.conversationId} has no email; skipping unread reply notification.`,
            );
          }
        }

        await this.prisma.supportMessage.update({
          where: { id: message.id },
          data: { unreadEmailSentAt: new Date() },
        });
        this.logger.log(`Unread support notification sent for message ${message.id}`);
      } catch (err: unknown) {
        this.logger.error(
          `Failed to send unread support notification for message ${message.id}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
  }
}
