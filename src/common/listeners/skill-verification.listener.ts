import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { SkillVerificationSubmittedEvent } from '../events';
import { PrismaService } from '../../database/prisma.service';
import { EmailService } from '../email/email.service';
import { ConfigService } from '../../config/config.service';

@Injectable()
export class SkillVerificationListener {
  private readonly logger = new Logger(SkillVerificationListener.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly emailService: EmailService,
    private readonly configService: ConfigService,
  ) {}

  @OnEvent('skill.verification.submitted')
  async handleSkillVerificationSubmitted(event: SkillVerificationSubmittedEvent) {
    this.logger.log(`Handling skill.verification.submitted event for verification ${event.verificationId}`);

    try {
      const admins = await this.prisma.user.findMany({
        where: { role: { in: ['ADMIN', 'SUPER_ADMIN'] }, email: { not: null } },
        select: { email: true },
      });

      const frontendUrl = this.configService.app?.frontendUrl ?? 'https://app.example.com';
      const verifyUrl = `${frontendUrl}/admin/skill-verification`;
      const subject = 'New skill verification submitted';
      const html = `
        <p>A new skill verification has been submitted.</p>
        <ul>
          <li>Verification ID: ${event.verificationId}</li>
          <li>User ID: ${event.userId}</li>
          <li>Game version: ${event.gameVersion}</li>
        </ul>
        <p><a href="${verifyUrl}">Review skill verifications</a></p>
      `;

      for (const admin of admins) {
        if (admin.email) {
          try {
            await this.emailService.sendEmail(admin.email, subject, html);
          } catch (err) {
            this.logger.warn(`Failed to send skill verification notification to ${admin.email}: ${err?.message}`);
          }
        }
      }

      this.logger.log(`Skill verification ${event.verificationId} submitted by user ${event.userId}; notified ${admins.length} admin(s)`);
    } catch (error) {
      this.logger.error(`Failed to handle skill.verification.submitted: ${error.message}`);
    }
  }
}

