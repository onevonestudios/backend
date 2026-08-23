import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { ConfigService } from '../config/config.service';
import { EmailService } from '../common/email/email.service';
import { NotificationsService } from '../notifications/notifications.service';
import { Cron } from '@nestjs/schedule';
import { CronSchedule } from '../common/constants/cron-schedule';
import {
  MatchStatus,
  MatchReminderType,
  NotificationType,
  RescheduleRequestStatus,
} from '@prisma/client';
import { formatDateTimeForTimezone } from '../common/utils/timezone.util';

const TWENTY_FOUR_HOUR_MS = 24 * 60 * 60 * 1000;
const ONE_HOUR_MS = 60 * 60 * 1000;
const WINDOW_MINUTES = 15;

const REMINDER_TYPE_TO_NOTIFICATION: Record<MatchReminderType, NotificationType> = {
  [MatchReminderType.TWENTY_FOUR_HOUR]: NotificationType.MATCH_REMINDER_24H,
  [MatchReminderType.ONE_HOUR]: NotificationType.MATCH_REMINDER_1H,
  [MatchReminderType.FIFTEEN_MINUTES]: NotificationType.MATCH_REMINDER_15M,
  [MatchReminderType.FIVE_MINUTES]: NotificationType.MATCH_REMINDER_5M,
  [MatchReminderType.ONE_MINUTE]: NotificationType.MATCH_REMINDER_1M,
};

@Injectable()
export class MatchReminderService {
  private readonly logger = new Logger(MatchReminderService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly emailService: EmailService,
    private readonly notificationsService: NotificationsService,
  ) {}

  @Cron(CronSchedule.EVERY_15_MINUTES)
  async sendScheduledReminders() {
    const now = new Date();
    const windowMs = WINDOW_MINUTES * 60 * 1000;

    // 24h reminder: scheduledDate in [now+24h - window/2, now+24h + window/2]
    const twentyFourStart = new Date(now.getTime() + TWENTY_FOUR_HOUR_MS - windowMs / 2);
    const twentyFourEnd = new Date(now.getTime() + TWENTY_FOUR_HOUR_MS + windowMs / 2);

    // 1h reminder: scheduledDate in [now+1h - window/2, now+1h + window/2]
    const oneHourStart = new Date(now.getTime() + ONE_HOUR_MS - windowMs / 2);
    const oneHourEnd = new Date(now.getTime() + ONE_HOUR_MS + windowMs / 2);

    const frontendUrl = this.configService.app.frontendUrl;

    await this.sendRemindersInWindow(
      twentyFourStart,
      twentyFourEnd,
      MatchReminderType.TWENTY_FOUR_HOUR,
      false,
      frontendUrl,
    );
    await this.sendRemindersInWindow(
      oneHourStart,
      oneHourEnd,
      MatchReminderType.ONE_HOUR,
      true,
      frontendUrl,
    );
  }

  private async sendRemindersInWindow(
    windowStart: Date,
    windowEnd: Date,
    type: MatchReminderType,
    isOneHour: boolean,
    frontendUrl: string,
  ) {
    const matches = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL timezone = 'UTC'");
      return tx.match.findMany({
        where: {
          status: MatchStatus.SCHEDULED,
          scheduledDate: { gte: windowStart, lte: windowEnd },
          reminderSent: {
            none: { type },
          },
        },
        include: {
          player1: { include: { profile: true } },
          player2: { include: { profile: true } },
          league: true,
        },
      });
    });

    for (const match of matches) {
      try {
        const leagueUrl = `${frontendUrl}/league/${match.leagueId}`;
        const leagueName = match.league.name;
        const scheduledAtPlayer1 = formatDateTimeForTimezone(
          match.scheduledDate,
          match.player1.profile?.timezone,
        );
        const scheduledAtPlayer2 = formatDateTimeForTimezone(
          match.scheduledDate,
          match.player2.profile?.timezone,
        );

        const opponentName1 = match.player2.profile?.displayName ?? match.player2.email ?? 'Opponent';
        const opponentName2 = match.player1.profile?.displayName ?? match.player1.email ?? 'Opponent';

        if (match.player1.email) {
          await this.emailService.sendMatchReminderEmail(match.player1.email, {
            leagueName,
            opponentName: opponentName1,
            scheduledAt: scheduledAtPlayer1,
            leagueUrl,
            isOneHour,
          });
        }
        if (match.player2.email) {
          await this.emailService.sendMatchReminderEmail(match.player2.email, {
            leagueName,
            opponentName: opponentName2,
            scheduledAt: scheduledAtPlayer2,
            leagueUrl,
            isOneHour,
          });
        }

        await this.prisma.matchReminderSent.createMany({
          data: [{ matchId: match.id, type }],
          skipDuplicates: true,
        });

        const notifType = REMINDER_TYPE_TO_NOTIFICATION[type];
        const title = isOneHour ? 'Match in 1 hour' : 'Match in 24 hours';
        await this.notificationsService.create({
          userId: match.player1Id,
          type: notifType,
          title,
          body: `Your match vs ${opponentName1} in ${leagueName} is at ${scheduledAtPlayer1}.`,
          linkUrl: leagueUrl,
          metadata: { matchId: match.id },
        });
        await this.notificationsService.create({
          userId: match.player2Id,
          type: notifType,
          title,
          body: `Your match vs ${opponentName2} in ${leagueName} is at ${scheduledAtPlayer2}.`,
          linkUrl: leagueUrl,
          metadata: { matchId: match.id },
        });

        this.logger.log(
          `Match reminder (${isOneHour ? '1h' : '24h'}) sent for match ${match.id}`,
        );
      } catch (err: unknown) {
        this.logger.error(
          `Failed to send match reminder for match ${match.id}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  /**
   * Sends an hourly nudge to the opponent while a reschedule request is still
   * PENDING. The first email goes out at request creation; this cron follows up
   * every hour (based on createdAt, then lastReminderSentAt) until the opponent
   * approves/rejects, the original kick-off passes, or the proposed time lapses.
   */
  @Cron(CronSchedule.EVERY_HOUR)
  async sendRescheduleResponseReminders() {
    const now = new Date();
    const dueBefore = new Date(now.getTime() - ONE_HOUR_MS);
    const frontendUrl = this.configService.app.frontendUrl ?? '';

    const requests = await this.prisma.matchRescheduleRequest.findMany({
      where: {
        status: RescheduleRequestStatus.PENDING,
        matchId: { not: null },
        proposedScheduledDate: { gt: now },
        match: {
          status: MatchStatus.SCHEDULED,
          scheduledDate: { gt: now },
        },
        OR: [
          { lastReminderSentAt: null, createdAt: { lte: dueBefore } },
          { lastReminderSentAt: { lte: dueBefore } },
        ],
      },
      include: {
        match: {
          include: {
            player1: { include: { profile: true } },
            player2: { include: { profile: true } },
            league: true,
          },
        },
        requestedBy: { include: { profile: true } },
      },
    });

    for (const request of requests) {
      const match = request.match;
      if (!match) {
        continue;
      }

      try {
        // The opponent is the participant who did NOT raise the request.
        const opponent =
          match.player1Id === request.requestedById ? match.player2 : match.player1;
        const requesterName =
          request.requestedBy.profile?.displayName ??
          request.requestedBy.email ??
          'Your opponent';
        // Deep link straight to the exact fixture on the league's Matches tab.
        const leagueUrl = `${frontendUrl}/league/${match.leagueId}?tab=matches&matchId=${match.id}`;
        const leagueName = match.league.name;
        const currentDate = formatDateTimeForTimezone(
          match.scheduledDate,
          opponent.profile?.timezone,
        );
        const proposedDate = formatDateTimeForTimezone(
          request.proposedScheduledDate,
          opponent.profile?.timezone,
        );

        if (opponent.email) {
          await this.emailService.sendRescheduleRequestEmail(opponent.email, {
            requesterName,
            leagueName,
            currentDate,
            proposedDate,
            leagueUrl,
            isReminder: true,
          });
        }

        await this.notificationsService.create({
          userId: opponent.id,
          type: NotificationType.MATCH_RESCHEDULE_REQUESTED,
          title: 'Reschedule request awaiting your response',
          body: `${requesterName} is still waiting for you to approve or reject the new time (${proposedDate}).`,
          linkUrl: leagueUrl,
          metadata: { matchId: match.id, requestId: request.id, reminder: true },
        });

        await this.prisma.matchRescheduleRequest.update({
          where: { id: request.id },
          data: { lastReminderSentAt: now },
        });

        this.logger.log(
          `Reschedule response reminder sent for request ${request.id} (match ${match.id})`,
        );
      } catch (err: unknown) {
        this.logger.error(
          `Failed to send reschedule reminder for request ${request.id}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  @Cron(CronSchedule.EVERY_MINUTE)
  async sendKickOffReminders() {
    const now = new Date();
    this.logger.log(
      `League kick-off reminders (15/5 min): running (now=${now.toISOString()})`,
    );
    const frontendUrl = this.configService.app.frontendUrl ?? '';

    const WINDOW_HALF_SEC = 30;
    for (const minutes of [15, 5] as const) {
      const windowStart = new Date(Math.floor((now.getTime() + (minutes * 60 - WINDOW_HALF_SEC) * 1000) / 1000) * 1000);
      const windowEnd = new Date(Math.floor((now.getTime() + (minutes * 60 + WINDOW_HALF_SEC) * 1000) / 1000) * 1000);
      const type =
        minutes === 15 ? MatchReminderType.FIFTEEN_MINUTES : MatchReminderType.FIVE_MINUTES;

      await this.sendShortRemindersInWindow(windowStart, windowEnd, type, minutes, frontendUrl);
    }
  }

  /**
   * Build the canonical "open this match room" deep link. We use `matchId` not `roomCode`
   * because the match-room page resolves rooms by `matchId` and auto-creates the room when
   * inside the join window — so the link works whether or not the room row exists yet.
   */
  private buildMatchRoomDeepLink(frontendUrl: string, matchId: string): string {
    return `${frontendUrl}/dashboard/match-room?matchId=${matchId}`;
  }

  private async sendShortRemindersInWindow(
    windowStart: Date,
    windowEnd: Date,
    type: MatchReminderType,
    minutesBefore: number,
    frontendUrl: string,
  ) {
    const matches = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL timezone = 'UTC'");
      return tx.match.findMany({
        where: {
          status: MatchStatus.SCHEDULED,
          scheduledDate: { gte: windowStart, lt: windowEnd },
          reminderSent: { none: { type } },
        },
        include: {
          player1: { include: { profile: true } },
          player2: { include: { profile: true } },
          league: true,
        },
      });
    });

    this.logger.log(
      `League ${minutesBefore}m window: ${matches.length} match(es) (window [${windowStart.toISOString()}, ${windowEnd.toISOString()}))`,
    );

    for (const match of matches) {
      try {
        // Short reminders deep-link straight to the match room (room is open by 15m / 5m
        // out, since `match-lifecycle.service` creates it within MATCH_ROOM_JOIN_WINDOW_MINUTES).
        const leagueUrl = this.buildMatchRoomDeepLink(frontendUrl, match.id);
        const leagueName = match.league.name;
        const scheduledAtPlayer1 = formatDateTimeForTimezone(
          match.scheduledDate,
          match.player1.profile?.timezone,
        );
        const scheduledAtPlayer2 = formatDateTimeForTimezone(
          match.scheduledDate,
          match.player2.profile?.timezone,
        );
        const opponentName1 =
          match.player2.profile?.displayName ?? match.player2.email ?? 'Opponent';
        const opponentName2 =
          match.player1.profile?.displayName ?? match.player1.email ?? 'Opponent';

        if (match.player1.email) {
          await this.emailService.sendMatchReminderEmail(match.player1.email, {
            leagueName,
            opponentName: opponentName1,
            scheduledAt: scheduledAtPlayer1,
            leagueUrl,
            isOneHour: false,
            minutesBefore,
            isMatchRoomLink: true,
          });
        }
        if (match.player2.email) {
          await this.emailService.sendMatchReminderEmail(match.player2.email, {
            leagueName,
            opponentName: opponentName2,
            scheduledAt: scheduledAtPlayer2,
            leagueUrl,
            isOneHour: false,
            minutesBefore,
            isMatchRoomLink: true,
          });
        }

        const notifType = REMINDER_TYPE_TO_NOTIFICATION[type];
        const title = `Match in ${minutesBefore} minutes`;
        await this.notificationsService.create({
          userId: match.player1Id,
          type: notifType,
          title,
          body: `Your match vs ${opponentName1} in ${leagueName} kicks off at ${scheduledAtPlayer1}. Open your match room to join.`,
          linkUrl: leagueUrl,
          metadata: { matchId: match.id, deepLink: 'match-room' },
        });
        await this.notificationsService.create({
          userId: match.player2Id,
          type: notifType,
          title,
          body: `Your match vs ${opponentName2} in ${leagueName} kicks off at ${scheduledAtPlayer2}. Open your match room to join.`,
          linkUrl: leagueUrl,
          metadata: { matchId: match.id, deepLink: 'match-room' },
        });

        await this.prisma.matchReminderSent.createMany({
          data: [{ matchId: match.id, type }],
          skipDuplicates: true,
        });

        this.logger.log(`Match reminder (${minutesBefore}m) sent for match ${match.id}`);
      } catch (err: unknown) {
        this.logger.error(
          `Failed to send ${minutesBefore}m reminder for match ${match.id}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }
}
