import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ChampionsLeagueMatchStatus, MatchReminderType, NotificationType } from '@prisma/client';
import { ConfigService } from '../config/config.service';
import { PrismaService } from '../database/prisma.service';
import { EmailService } from '../common/email/email.service';
import { NotificationsService } from '../notifications/notifications.service';
import { CronSchedule } from '../common/constants/cron-schedule';
import { formatDateTimeForTimezone } from '../common/utils/timezone.util';

const TWENTY_FOUR_HOUR_MS = 24 * 60 * 60 * 1000;
const ONE_HOUR_MS = 60 * 60 * 1000;
const WINDOW_MINUTES = 15;
const ONE_MINUTE_MS = 60 * 1000;

const REMINDER_TYPE_TO_NOTIFICATION: Record<MatchReminderType, NotificationType> = {
  [MatchReminderType.TWENTY_FOUR_HOUR]: NotificationType.MATCH_REMINDER_24H,
  [MatchReminderType.ONE_HOUR]: NotificationType.MATCH_REMINDER_1H,
  [MatchReminderType.FIFTEEN_MINUTES]: NotificationType.MATCH_REMINDER_15M,
  [MatchReminderType.FIVE_MINUTES]: NotificationType.MATCH_REMINDER_5M,
  [MatchReminderType.ONE_MINUTE]: NotificationType.MATCH_REMINDER_1M,
};

@Injectable()
export class ChampionsLeagueReminderService {
  private readonly logger = new Logger(ChampionsLeagueReminderService.name);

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

    const twentyFourStart = new Date(now.getTime() + TWENTY_FOUR_HOUR_MS - windowMs / 2);
    const twentyFourEnd = new Date(now.getTime() + TWENTY_FOUR_HOUR_MS + windowMs / 2);
    const oneHourStart = new Date(now.getTime() + ONE_HOUR_MS - windowMs / 2);
    const oneHourEnd = new Date(now.getTime() + ONE_HOUR_MS + windowMs / 2);

    const frontendUrl = this.configService.app?.frontendUrl ?? '';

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
    const matches = await this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL timezone = 'UTC'");
        return tx.championsLeagueMatch.findMany({
          where: {
            status: ChampionsLeagueMatchStatus.SCHEDULED,
            scheduledDate: { gte: windowStart, lte: windowEnd },
            player1Id: { not: null },
            player2Id: { not: null },
            reminderSent: { none: { type } },
          },
          include: {
            player1: { include: { profile: true } },
            player2: { include: { profile: true } },
            championsLeague: { select: { name: true } },
          },
        });
      },
      { timeout: 15_000 },
    );

    for (const match of matches) {
      if (!match.scheduledDate || !match.player1Id || !match.player2Id) {
        continue;
      }
      try {
        const leagueName = match.championsLeague.name;
        const bracketUrl = `${frontendUrl}/champions-league/bracket?championsLeagueId=${match.championsLeagueId}`;
        const scheduledAtPlayer1 = formatDateTimeForTimezone(
          match.scheduledDate,
          match.player1?.profile?.timezone,
        );
        const scheduledAtPlayer2 = formatDateTimeForTimezone(
          match.scheduledDate,
          match.player2?.profile?.timezone,
        );
        const opponentName1 = match.player2?.profile?.displayName ?? (match.player2 as { email?: string })?.email ?? 'Opponent';
        const opponentName2 = match.player1?.profile?.displayName ?? (match.player1 as { email?: string })?.email ?? 'Opponent';

        const p1 = match.player1 as { email?: string } | null;
        const p2 = match.player2 as { email?: string } | null;
        if (p1?.email) {
          await this.emailService.sendMatchReminderEmail(p1.email, {
            leagueName,
            opponentName: opponentName1,
            scheduledAt: scheduledAtPlayer1,
            leagueUrl: bracketUrl,
            isOneHour,
          });
        }
        if (p2?.email) {
          await this.emailService.sendMatchReminderEmail(p2.email, {
            leagueName,
            opponentName: opponentName2,
            scheduledAt: scheduledAtPlayer2,
            leagueUrl: bracketUrl,
            isOneHour,
          });
        }

        await this.prisma.championsLeagueReminderSent.createMany({
          data: [{ championsLeagueMatchId: match.id, type }],
          skipDuplicates: true,
        });

        const notifType = REMINDER_TYPE_TO_NOTIFICATION[type];
        const title = isOneHour ? 'Champions League match in 1 hour' : 'Champions League match in 24 hours';
        await this.notificationsService.create({
          userId: match.player1Id,
          type: notifType,
          title,
          body: `Your match vs ${opponentName1} in ${leagueName} is at ${scheduledAtPlayer1}.`,
          linkUrl: bracketUrl,
          metadata: { matchId: match.id, championsLeagueId: match.championsLeagueId },
        });
        await this.notificationsService.create({
          userId: match.player2Id,
          type: notifType,
          title,
          body: `Your match vs ${opponentName2} in ${leagueName} is at ${scheduledAtPlayer2}.`,
          linkUrl: bracketUrl,
          metadata: { matchId: match.id, championsLeagueId: match.championsLeagueId },
        });

        this.logger.log(
          `Champions League reminder (${isOneHour ? '1h' : '24h'}) sent for match ${match.id}`,
        );
      } catch (err: unknown) {
        this.logger.error(
          `Failed to send CL reminder for match ${match.id}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  @Cron(CronSchedule.EVERY_MINUTE)
  async sendKickOffReminders() {
    const now = new Date();
    this.logger.log(
      `Champions League kick-off reminders (15/5/1 min): running (now=${now.toISOString()})`,
    );
    const frontendUrl = this.configService.app?.frontendUrl ?? '';

    const WINDOW_HALF_SEC = 30;
    for (const minutes of [15, 5, 1] as const) {
      const windowStart = new Date(Math.floor((now.getTime() + (minutes * 60 - WINDOW_HALF_SEC) * 1000) / 1000) * 1000);
      const windowEnd = new Date(Math.floor((now.getTime() + (minutes * 60 + WINDOW_HALF_SEC) * 1000) / 1000) * 1000);
      const type =
        minutes === 15
          ? MatchReminderType.FIFTEEN_MINUTES
          : minutes === 5
            ? MatchReminderType.FIVE_MINUTES
            : MatchReminderType.ONE_MINUTE;

      await this.sendShortRemindersInWindow(windowStart, windowEnd, type, minutes, frontendUrl);
    }
  }

  private async sendShortRemindersInWindow(
    windowStart: Date,
    windowEnd: Date,
    type: MatchReminderType,
    minutesBefore: number,
    frontendUrl: string,
  ) {
    const matches = await this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL timezone = 'UTC'");
        return tx.championsLeagueMatch.findMany({
          where: {
            status: ChampionsLeagueMatchStatus.SCHEDULED,
            scheduledDate: { gte: windowStart, lt: windowEnd },
            player1Id: { not: null },
            player2Id: { not: null },
            reminderSent: { none: { type } },
          },
          include: {
            player1: { include: { profile: true } },
            player2: { include: { profile: true } },
            championsLeague: { select: { name: true } },
          },
        });
      },
      { timeout: 15_000 },
    );

    this.logger.log(
      `Champions League ${minutesBefore}m window: ${matches.length} match(es) (window [${windowStart.toISOString()}, ${windowEnd.toISOString()}))`,
    );

    for (const match of matches) {
      if (!match.scheduledDate || !match.player1Id || !match.player2Id) {
        continue;
      }
      try {
        const leagueName = match.championsLeague.name;
        const bracketUrl = `${frontendUrl}/champions-league/bracket?championsLeagueId=${match.championsLeagueId}`;
        const scheduledAtPlayer1 = formatDateTimeForTimezone(
          match.scheduledDate,
          match.player1?.profile?.timezone,
        );
        const scheduledAtPlayer2 = formatDateTimeForTimezone(
          match.scheduledDate,
          match.player2?.profile?.timezone,
        );
        const opponentName1 = match.player2?.profile?.displayName ?? (match.player2 as { email?: string })?.email ?? 'Opponent';
        const opponentName2 = match.player1?.profile?.displayName ?? (match.player1 as { email?: string })?.email ?? 'Opponent';

        const p1 = match.player1 as { email?: string } | null;
        const p2 = match.player2 as { email?: string } | null;
        if (p1?.email) {
          await this.emailService.sendMatchReminderEmail(p1.email, {
            leagueName,
            opponentName: opponentName1,
            scheduledAt: scheduledAtPlayer1,
            leagueUrl: bracketUrl,
            isOneHour: false,
            minutesBefore,
          });
        }
        if (p2?.email) {
          await this.emailService.sendMatchReminderEmail(p2.email, {
            leagueName,
            opponentName: opponentName2,
            scheduledAt: scheduledAtPlayer2,
            leagueUrl: bracketUrl,
            isOneHour: false,
            minutesBefore,
          });
        }

        await this.prisma.championsLeagueReminderSent.createMany({
          data: [{ championsLeagueMatchId: match.id, type }],
          skipDuplicates: true,
        });

        const notifType = REMINDER_TYPE_TO_NOTIFICATION[type];
        const title = `Champions League match in ${minutesBefore} minutes`;
        await this.notificationsService.create({
          userId: match.player1Id,
          type: notifType,
          title,
          body: `Your match vs ${opponentName1} in ${leagueName} kicks off at ${scheduledAtPlayer1}.`,
          linkUrl: bracketUrl,
          metadata: { matchId: match.id, championsLeagueId: match.championsLeagueId },
        });
        await this.notificationsService.create({
          userId: match.player2Id,
          type: notifType,
          title,
          body: `Your match vs ${opponentName2} in ${leagueName} kicks off at ${scheduledAtPlayer2}.`,
          linkUrl: bracketUrl,
          metadata: { matchId: match.id, championsLeagueId: match.championsLeagueId },
        });

        this.logger.log(`Champions League reminder (${minutesBefore}m) sent for match ${match.id}`);
      } catch (err: unknown) {
        this.logger.error(
          `Failed to send CL ${minutesBefore}m reminder for match ${match.id}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }
}
