import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { CronSchedule } from '../common/constants/cron-schedule';
import { AuditAction } from '@prisma/client';

const GRACE_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

@Injectable()
export class AccountDeletionService {
  private readonly logger = new Logger(AccountDeletionService.name);

  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
  ) {}

  @Cron(CronSchedule.EVERY_DAY)
  async anonymizeUsersPastGracePeriod(): Promise<void> {
    this.logger.log(
      'Account deletion cron: running (checking for users past 7-day grace period)',
    );

    const now = new Date();
    const cutoff = new Date(now.getTime() - GRACE_DAYS_MS);
    this.logger.log(
      `Account deletion cron: only users who requested deletion on or before ${cutoff.toISOString()} (7+ days ago) are processed; now=${now.toISOString()}`,
    );

    const users = await this.prisma.user.findMany({
      where: {
        deleteRequestedAt: { not: null, lte: cutoff },
        deletedAt: null,
      },
      include: { profile: true },
    });

    if (users.length > 0) {
      this.logger.log(
        `Account deletion cron: anonymizing ${users.length} user(s) past grace period`,
      );
    }

    for (const user of users) {
      await this.anonymizeUser(user.id);
    }

    this.logger.log(
      `Account deletion cron: finished (processed ${users.length} user(s))`,
    );
  }

  private async anonymizeUser(userId: string): Promise<void> {
    const deletedAt = new Date();

    await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({
        where: { id: userId },
        include: { profile: true },
      });

      if (!user || user.deletedAt) {
        return;
      }

      await tx.user.update({
        where: { id: userId },
        data: {
          email: null,
          password: null,
          firstName: null,
          lastName: null,
          phone: null,
          emailVerificationToken: null,
          passwordResetToken: null,
          passwordResetExpires: null,
          deletedAt,
        },
      });

      if (user.profile) {
        await tx.profile.update({
          where: { id: user.profile.id },
          data: {
            displayName: `del_${userId.replace(/-/g, '').slice(0, 44)}`,
            avatarUrl: null,
            bio: null,
          },
        });
      }

      await tx.oAuthAccount.deleteMany({
        where: { userId },
      });
    });

    await this.audit.log({
      actorId: userId,
      action: AuditAction.ACCOUNT_DELETION_COMPLETED,
      entityType: 'User',
      entityId: userId,
      details: { deletedAt: deletedAt.toISOString() },
    });
  }
}
