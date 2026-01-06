import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { SkillVerificationSubmittedEvent } from '../events';
import { PrismaService } from '../../database/prisma.service';

@Injectable()
export class SkillVerificationListener {
  private readonly logger = new Logger(SkillVerificationListener.name);

  constructor(private readonly prisma: PrismaService) {}

  @OnEvent('skill.verification.submitted')
  async handleSkillVerificationSubmitted(event: SkillVerificationSubmittedEvent) {
    this.logger.log(`Handling skill.verification.submitted event for verification ${event.verificationId}`);

    try {
      // TODO: Notify admins of new verification
      // This could be done via:
      // - Email to admin group
      // - Push notification
      // - Webhook
      // - Database notification
      
      this.logger.log(`Skill verification ${event.verificationId} submitted by user ${event.userId}`);
      
      // Example: Could fetch admin users and send notifications
      // const admins = await this.prisma.user.findMany({
      //   where: { role: { in: ['ADMIN', 'SUPER_ADMIN'] } },
      // });
      // ... send notifications
    } catch (error) {
      this.logger.error(`Failed to handle skill.verification.submitted: ${error.message}`);
    }
  }
}

