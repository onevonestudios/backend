import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { UserRole } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { ConfigService } from '../config/config.service';
import { EmailService } from '../common/email/email.service';
import { CronSchedule } from '../common/constants/cron-schedule';

/** A message must be unread for at least this long before we email about it. */
export const UNREAD_EMAIL_DELAY_MINUTES = 2;
/** Safety cap so a backlog can never block the scheduler for too long. */
const MAX_BATCH = 100;
const PREVIEW_LENGTH = 200;

const ADMIN_ROLES: ReadonlySet<UserRole> = new Set([
  UserRole.ADMIN,
  UserRole.SUPER_ADMIN,
]);

interface MatchPlayerInfo {
  email: string | null;
  role: UserRole;
  profile: { displayName: string | null } | null;
}

/**
 * Emails the players when a match chat message has gone unread for
 * {@link UNREAD_EMAIL_DELAY_MINUTES} minutes. Mirrors the cron + dedup pattern
 * used by `SupportNotificationService` and `MatchReminderService`: the
 * `unreadEmailSentAt` flag on each message provides idempotency, and the
 * stamp is only written *after* every recipient send succeeds, so a transient
 * email failure is retried on the next minute tick.
 *
 * Recipient rules (per product decision — see CHANGELOG):
 *  - **Players are the only email recipients.** Admins never receive a chat
 *    email no matter who sent the message — a defensive role check on the
 *    resolved recipient ensures an admin who somehow appears as `match.player*`
 *    is also filtered out.
 *  - **Sender-side, every role triggers emails to the non-sender player(s):**
 *      • Player 1 -> Player 2 sends email to Player 2.
 *      • Player 2 -> Player 1 sends email to Player 1.
 *      • Admin    -> match sends email to BOTH players.
 *  - Limitation with the single `readAt` column: if an admin sends a message
 *    and one player opens the chat before the 2-minute window expires,
 *    `readAt` is set and the cron skips the row entirely — so the *other*
 *    player will not get an email for that admin message. This is a known
 *    trade-off of the single-column read model (shared with support chat);
 *    if it becomes a real problem we can move to per-recipient read tracking.
 */
@Injectable()
export class MatchChatNotificationService {
  private readonly logger = new Logger(MatchChatNotificationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly emailService: EmailService,
  ) {}

  private isAdminRole(role: UserRole): boolean {
    return ADMIN_ROLES.has(role);
  }

  @Cron(CronSchedule.EVERY_MINUTE)
  async notifyUnreadMessages(): Promise<void> {
    const cutoff = new Date(Date.now() - UNREAD_EMAIL_DELAY_MINUTES * 60 * 1000);

    const messages = await this.prisma.matchRoomChatMessage.findMany({
      where: {
        readAt: null,
        unreadEmailSentAt: null,
        createdAt: { lte: cutoff },
      },
      orderBy: { createdAt: 'asc' },
      take: MAX_BATCH,
      include: {
        sender: {
          select: {
            profile: { select: { displayName: true } },
          },
        },
        match: {
          select: {
            id: true,
            leagueId: true,
            player1Id: true,
            player2Id: true,
            league: { select: { name: true } },
            player1: {
              select: {
                email: true,
                role: true,
                profile: { select: { displayName: true } },
              },
            },
            player2: {
              select: {
                email: true,
                role: true,
                profile: { select: { displayName: true } },
              },
            },
          },
        },
      },
    });

    for (const message of messages) {
      try {
        const match = message.match;
        const senderIsAdmin = this.isAdminRole(message.senderRole);

        // Build the recipient list. Admins are filtered out as recipients
        // (`isPlayerRecipient`) so they never receive a chat email — even if
        // a User with admin role is registered as `match.player1`/`player2`.
        const recipients: Array<{ email: string; name: string | null }> = [];
        if (senderIsAdmin) {
          this.addPlayerRecipient(recipients, match.player1);
          this.addPlayerRecipient(recipients, match.player2);
        } else {
          const isFromPlayer1 = message.senderId === match.player1Id;
          const opponentPlayer = isFromPlayer1 ? match.player2 : match.player1;
          this.addPlayerRecipient(recipients, opponentPlayer);
        }

        if (recipients.length === 0) {
          // No emailable player recipient (missing email or all candidates are
          // admins). Stamp so we never reconsider this row.
          this.logger.warn(
            `Match chat message ${message.id} has no emailable player recipient; stamping to avoid retries.`,
          );
          await this.stampNotified(message.id);
          continue;
        }

        const senderName = this.resolveSenderName(message, match, senderIsAdmin);
        const leagueName = match.league?.name?.trim() || 'league';
        const minutesUnread = Math.max(
          UNREAD_EMAIL_DELAY_MINUTES,
          Math.round((Date.now() - message.createdAt.getTime()) / 60000),
        );
        const preview = this.buildPreview(message.text, message.imageUrl);
        const leagueFixtureUrl = `${this.configService.app.frontendUrl}/league/${match.leagueId}?tab=matches&matchId=${match.id}`;

        // Send to every recipient. If ANY send fails we re-throw so the outer
        // try/catch logs and skips stamping — the next cron tick will retry
        // all recipients, accepting a possible duplicate for the ones that
        // already succeeded (same trade-off SupportNotificationService makes).
        const failures: unknown[] = [];
        for (const recipient of recipients) {
          try {
            await this.emailService.sendMatchChatUnreadNotification(
              recipient.email,
              {
                senderName,
                opponentName: recipient.name || 'You',
                leagueName,
                messagePreview: preview,
                minutesUnread,
                leagueFixtureUrl,
              },
            );
          } catch (err: unknown) {
            failures.push(err);
            this.logger.error(
              `Failed to send unread match-chat notification for message ${message.id} to ${recipient.email}: ${
                err instanceof Error ? err.message : String(err)
              }`,
            );
          }
        }

        if (failures.length > 0) {
          // Leave unstamped so we retry. We rethrow to share the outer
          // catch path's "no-stamp on failure" guarantee with the
          // per-recipient logger above.
          throw failures[0];
        }

        await this.stampNotified(message.id);
        this.logger.log(
          `Unread match-chat notification sent for message ${message.id} to ${recipients.length} recipient(s)`,
        );
      } catch {
        // Already logged per-recipient above (or it's a downstream stamp
        // failure). Intentionally NOT stamping unreadEmailSentAt so the next
        // cron tick retries this row. Mirrors SupportNotificationService.
      }
    }
  }

  /**
   * Adds the given match player to `out` if they exist, have an email, and are
   * a non-admin role. Admins are never recipients of match-chat emails.
   */
  private addPlayerRecipient(
    out: Array<{ email: string; name: string | null }>,
    player: MatchPlayerInfo | null | undefined,
  ): void {
    if (!player) return;
    if (!player.email) return;
    if (this.isAdminRole(player.role)) return;
    out.push({
      email: player.email,
      name: player.profile?.displayName?.trim() || null,
    });
  }

  /**
   * Builds the email preview snippet. Image-only messages substitute a
   * "📷 Image attachment" label; image-with-caption messages prefix the
   * caption with the camera glyph so the recipient knows there's media.
   */
  private buildPreview(
    text: string | null,
    imageUrl: string | null,
  ): string {
    const hasImage = !!imageUrl;
    const trimmed = (text ?? '').trim();
    if (!trimmed) {
      return hasImage ? '📷 Image attachment' : '';
    }
    const truncated =
      trimmed.length > PREVIEW_LENGTH
        ? `${trimmed.slice(0, PREVIEW_LENGTH)}…`
        : trimmed;
    return hasImage ? `📷 ${truncated}` : truncated;
  }

  private resolveSenderName(
    message: { sender: { profile: { displayName: string | null } | null } | null },
    match: { player1: MatchPlayerInfo | null; player2: MatchPlayerInfo | null },
    senderIsAdmin: boolean,
  ): string {
    const fromSender = message.sender?.profile?.displayName?.trim();
    if (fromSender) return senderIsAdmin ? `Admin (${fromSender})` : fromSender;
    if (senderIsAdmin) return 'oneVoneStudios Admin';
    return (
      match.player1?.profile?.displayName?.trim() ||
      match.player2?.profile?.displayName?.trim() ||
      'Your opponent'
    );
  }

  private async stampNotified(messageId: string): Promise<void> {
    await this.prisma.matchRoomChatMessage.update({
      where: { id: messageId },
      data: { unreadEmailSentAt: new Date() },
    });
  }
}
