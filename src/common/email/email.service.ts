import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '../../config/config.service';
import { IEmailProvider } from './interfaces/email-provider.interface';
import { SmtpEmailProvider } from './providers/smtp-email.provider';
import { AwsSesEmailProvider } from './providers/aws-ses-email.provider';
import { ResendEmailProvider } from './providers/resend-email.provider';
import { TemplateService } from './services/template.service';

type EmailProvider = 'smtp' | 'aws-ses' | 'resend';

type EmailConfig = {
  provider?: 'smtp' | 'aws-ses' | 'resend';
  from?: string;
  fromName?: string;
  host?: string;
  port?: number;
  user?: string;
  password?: string;
  awsSesRegion?: string;
  awsSesAccessKeyId?: string;
  awsSesSecretAccessKey?: string;
  resendApiKey?: string;
};

@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);
  private readonly provider: EmailProvider;
  private readonly fromEmail: string;
  private readonly fromName?: string;
  private readonly emailProvider: IEmailProvider;

  constructor(
    private configService: ConfigService,
    private templateService: TemplateService,
  ) {
    const emailConfig: EmailConfig = this.configService.email;
    this.provider = (emailConfig.provider || 'resend') as EmailProvider;
    this.fromEmail = emailConfig.from || 'noreply@touchlinehq.com';
    this.fromName = emailConfig.fromName;

    this.emailProvider = this.createEmailProvider(emailConfig);
  }

  private createEmailProvider(emailConfig: EmailConfig): IEmailProvider {
    switch (this.provider) {
      case 'resend':
        return new ResendEmailProvider(emailConfig.resendApiKey || '');
      case 'aws-ses':
        return new AwsSesEmailProvider(
          emailConfig.awsSesRegion || 'us-east-1',
          emailConfig.awsSesAccessKeyId || '',
          emailConfig.awsSesSecretAccessKey || '',
        );
      case 'smtp':
      default:
        return new SmtpEmailProvider(
          emailConfig.host || '',
          emailConfig.port || 587,
          emailConfig.user || '',
          emailConfig.password || '',
        );
    }
  }

  async sendEmail(to: string, subject: string, html: string, text?: string): Promise<void> {
    const fromAddress = this.fromName 
      ? `${this.fromName} <${this.fromEmail}>`
      : this.fromEmail;

    await this.emailProvider.sendEmail({
      to,
      from: fromAddress,
      subject,
      html,
      text: text || this.templateService.stripHtml(html),
    });
  }

  async sendVerificationEmail(email: string, otp: string): Promise<void> {
    const html = this.templateService.renderTemplate('verification-email', {
      title: 'Verify your oneVone account',
      otp,
      email,
    });

    await this.sendEmail(email, 'Verify your oneVone account', html);
  }

  async sendWithdrawalConfirmationEmail(email: string, otp: string): Promise<void> {
    const html = this.templateService.renderTemplate('withdrawal-confirmation-email', {
      title: 'Confirm your withdrawal',
      otp,
      email,
    });

    await this.sendEmail(email, 'Confirm your withdrawal', html);
  }

  async sendMarketplaceListingOtpEmail(
    email: string,
    otp: string,
    cardLabel: string,
    priceCents: number,
  ): Promise<void> {
    const priceDollars = (priceCents / 100).toFixed(2);
    const html = this.templateService.renderTemplate('marketplace-listing-otp', {
      title: 'Confirm your marketplace listing',
      otp,
      email,
      cardLabel,
      priceDollars,
    });

    await this.sendEmail(email, 'Confirm your marketplace listing', html);
  }

  async sendMarketplaceBuyOtpEmail(
    email: string,
    otp: string,
    cardLabel: string,
    priceCents: number,
  ): Promise<void> {
    const priceDollars = (priceCents / 100).toFixed(2);
    const html = this.templateService.renderTemplate('marketplace-buy-otp', {
      title: 'Confirm your marketplace purchase',
      otp,
      email,
      cardLabel,
      priceDollars,
    });

    await this.sendEmail(email, 'Confirm your marketplace purchase', html);
  }

  async sendPasswordResetEmail(email: string, token: string): Promise<void> {
    const frontendUrl = this.configService.app.frontendUrl;
    const resetUrl = `${frontendUrl}/reset-password?token=${token}`;

    const html = this.templateService.renderTemplate('password-reset', {
      title: 'Reset your oneVone password',
      resetUrl,
      frontendUrl,
    });

    await this.sendEmail(email, 'Reset your oneVone password', html);
  }

  async sendAdminInvitationEmail(email: string, firstName: string, token: string): Promise<void> {
    const frontendUrl = this.configService.app.frontendUrl;
    const inviteUrl = `${frontendUrl}/auth/invite?token=${token}`;

    const html = this.templateService.renderTemplate('admin-invitation', {
      title: 'You have been invited to join oneVone',
      firstName,
      inviteUrl,
      frontendUrl,
    });

    await this.sendEmail(email, 'Invitation to join oneVone Admin', html);
  }

  async sendSkillVerificationNotification(email: string, status: 'approved' | 'rejected', notes?: string): Promise<void> {
    const frontendUrl = this.configService.app.frontendUrl;
    const html = this.templateService.renderTemplate('skill-verification', {
      title: `Skill Verification ${status === 'approved' ? 'Approved' : 'Rejected'}`,
      status,
      notes,
      frontendUrl,
    });

    await this.sendEmail(email, `Skill Verification ${status === 'approved' ? 'Approved' : 'Rejected'}`, html);
  }

  async sendMatchResultConfirmationRequest(email: string, opponentName: string, score: string): Promise<void> {
    const frontendUrl = this.configService.app.frontendUrl;
    const html = this.templateService.renderTemplate('match-confirmation', {
      title: 'Match Result Confirmation Required',
      opponentName,
      score,
      frontendUrl,
    });

    await this.sendEmail(email, 'Match Result Confirmation Required', html);
  }

  async sendPromotionRelegationNotification(
    email: string,
    type: 'promotion' | 'relegation',
    currentPlacementLabel: string,
    nextSeasonPlacement?: string,
    eligibilitySeasonName?: string,
  ): Promise<void> {
    const frontendUrl = this.configService.app.frontendUrl;
    const subject = type === 'promotion' ? 'Promotion' : 'Relegation';

    const html = this.templateService.renderTemplate('promotion-relegation', {
      title: `${subject} Notice`,
      type,
      currentPlacementLabel,
      frontendUrl,
      nextSeasonPlacement: nextSeasonPlacement ?? null,
      eligibilitySeasonName: eligibilitySeasonName ?? null,
    });

    await this.sendEmail(email, `${subject} Notice`, html);
  }

  async sendMatchReminderEmail(
    email: string,
    options: {
      leagueName: string;
      opponentName: string;
      scheduledAt: string;
      leagueUrl: string;
      isOneHour: boolean;
      minutesBefore?: number;
    },
  ): Promise<void> {
    const subject = options.minutesBefore
      ? `Match in ${options.minutesBefore} minutes – oneVoneStudios`
      : options.isOneHour
        ? 'Match in 1 hour – oneVoneStudios'
        : 'Match in 24 hours – oneVoneStudios';

    const html = this.templateService.renderTemplate('match-reminder', {
      title: subject,
      ...options,
    });

    await this.sendEmail(email, subject, html);
  }

  async sendMatchScheduleUpdatedEmail(
    email: string,
    options: {
      leagueName: string;
      opponentName: string;
      oldDate: string;
      newDate: string;
      leagueUrl: string;
    },
  ): Promise<void> {
    const subject = `Match Schedule Updated – oneVoneStudios`;
    const html = this.templateService.renderTemplate('match-schedule-updated', {
      title: subject,
      ...options,
    });

    await this.sendEmail(email, subject, html);
  }
}
