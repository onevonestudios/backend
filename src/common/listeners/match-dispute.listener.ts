import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { MatchDisputeFiledEvent } from '../events';
import { PrismaService } from '../../database/prisma.service';

@Injectable()
export class MatchDisputeListener {
  private readonly logger = new Logger(MatchDisputeListener.name);

  constructor(private readonly prisma: PrismaService) {}

  @OnEvent('match.dispute.filed')
  async handleMatchDisputeFiled(event: MatchDisputeFiledEvent) {
    this.logger.log(`Handling match.dispute.filed event for dispute ${event.disputeId}`);

    try {
      // TODO: Notify admins of dispute
      // This could be done via:
      // - Email to admin group
      // - Push notification
      // - Webhook
      // - Database notification
      
      this.logger.log(`Match dispute ${event.disputeId} filed by user ${event.filedBy} for match ${event.matchId}`);
      
      // Example: Could fetch admin users and send notifications
      // const admins = await this.prisma.user.findMany({
      //   where: { role: { in: ['ADMIN', 'SUPER_ADMIN'] } },
      // });
      // ... send notifications
    } catch (error) {
      this.logger.error(`Failed to handle match.dispute.filed: ${error.message}`);
    }
  }
}

