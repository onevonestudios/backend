import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { MatchDisputeFiledEvent } from '../events';
import { PrismaService } from '../../database/prisma.service';
import { EmailService } from '../email/email.service';
import { ConfigService } from '../../config/config.service';

@Injectable()
export class MatchDisputeListener {
  private readonly logger = new Logger(MatchDisputeListener.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly emailService: EmailService,
    private readonly configService: ConfigService,
  ) {}

  @OnEvent('match.dispute.filed')
  async handleMatchDisputeFiled(event: MatchDisputeFiledEvent) {
    this.logger.log(`Handling match.dispute.filed event for dispute ${event.disputeId}`);

    try {
      const admins = await this.prisma.user.findMany({
        where: { role: { in: ['ADMIN', 'SUPER_ADMIN'] }, email: { not: null } },
        select: { email: true },
      });

      const frontendUrl = this.configService.app?.frontendUrl ?? 'https://app.example.com';
      const disputesUrl = `${frontendUrl}/admin/disputes`;
      const subject = 'New match dispute filed';
      const html = `
        <p>A new match dispute has been filed.</p>
        <ul>
          <li>Dispute ID: ${event.disputeId}</li>
          <li>Match ID: ${event.matchId}</li>
          <li>Filed by user: ${event.filedBy}</li>
          <li>Reason: ${event.reason || '—'}</li>
        </ul>
        <p><a href="${disputesUrl}">Review disputes</a></p>
      `;

      for (const admin of admins) {
        if (admin.email) {
          try {
            await this.emailService.sendEmail(admin.email, subject, html);
          } catch (err) {
            this.logger.warn(`Failed to send dispute notification to ${admin.email}: ${err?.message}`);
          }
        }
      }

      this.logger.log(`Match dispute ${event.disputeId} filed by user ${event.filedBy} for match ${event.matchId}; notified ${admins.length} admin(s)`);
    } catch (error) {
      this.logger.error(`Failed to handle match.dispute.filed: ${error.message}`);
    }
  }
}

