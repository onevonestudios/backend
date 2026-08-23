import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '../../config/config.service';
import { IEmailProvider } from './interfaces/email-provider.interface';
import { SmtpEmailProvider } from './providers/smtp-email.provider';
import { AwsSesEmailProvider } from './providers/aws-ses-email.provider';
import { ResendEmailProvider } from './providers/resend-email.provider';
import { TemplateService } from './services/template.service';

type EmailProvider = 'smtp' | 'aws-ses' | 'resend';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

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
  private readonly emailEnabled: boolean;
  private readonly emailProvider: IEmailProvider;

  constructor(
    private configService: ConfigService,
    private templateService: TemplateService,
  ) {
    const emailConfig = this.configService.email;
    this.emailEnabled = emailConfig.enabled;
    this.provider = (emailConfig.provider || 'resend') as EmailProvider;
    this.fromEmail = emailConfig.from || 'noreply@touchlinehq.com';
    this.fromName = emailConfig.fromName;

    this.emailProvider = this.createEmailProvider(emailConfig as EmailConfig);

    if (!this.emailEnabled) {
      this.logger.warn('EMAIL_ENABLED is false — all outbound email will be skipped.');
    }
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

  async sendEmail(
    to: string,
    subject: string,
    html: string,
    text?: string,
    cc?: string | string[],
  ): Promise<void> {
    if (!this.emailEnabled) {
      this.logger.log(`Email skipped (EMAIL_ENABLED=false): to=${to} subject=${subject}`);
      return;
    }

    const fromAddress = this.fromName 
      ? `${this.fromName} <${this.fromEmail}>`
      : this.fromEmail;

    await this.emailProvider.sendEmail({
      to,
      from: fromAddress,
      subject,
      html,
      text: text || this.templateService.stripHtml(html),
      ...(cc !== undefined &&
      cc !== '' &&
      !(Array.isArray(cc) && cc.length === 0)
        ? { cc }
        : {}),
    });
  }

  async sendVerificationEmail(email: string, otp: string): Promise<void> {
    const subject = 'Your oneVoneStudios verification code';
    const html = this.templateService.renderTemplate('verification-email', {
      title: subject,
      otp,
      email,
    });

    await this.sendEmail(email, subject, html);
  }

  async sendWithdrawalConfirmationEmail(email: string, otp: string): Promise<void> {
    const subject = 'Confirm your wallet withdrawal — oneVoneStudios';
    const html = this.templateService.renderTemplate('withdrawal-confirmation-email', {
      title: subject,
      otp,
      email,
    });

    await this.sendEmail(email, subject, html);
  }

  async sendMarketplaceListingOtpEmail(
    email: string,
    otp: string,
    cardLabel: string,
    priceCents: number,
  ): Promise<void> {
    const priceDollars = (priceCents / 100).toFixed(2);
    const subject = 'Confirm your listing — oneVoneStudios marketplace';
    const html = this.templateService.renderTemplate('marketplace-listing-otp', {
      title: subject,
      otp,
      email,
      cardLabel,
      priceDollars,
    });

    await this.sendEmail(email, subject, html);
  }

  async sendMarketplaceBuyOtpEmail(
    email: string,
    otp: string,
    cardLabel: string,
    priceCents: number,
  ): Promise<void> {
    const priceDollars = (priceCents / 100).toFixed(2);
    const subject = 'Confirm your purchase — oneVoneStudios marketplace';
    const html = this.templateService.renderTemplate('marketplace-buy-otp', {
      title: subject,
      otp,
      email,
      cardLabel,
      priceDollars,
    });

    await this.sendEmail(email, subject, html);
  }

  async sendPasswordResetEmail(email: string, token: string): Promise<void> {
    const frontendUrl = this.configService.app.frontendUrl;
    const resetUrl = `${frontendUrl}/reset-password?token=${token}`;

    const subject = 'Reset your password — oneVoneStudios';
    const html = this.templateService.renderTemplate('password-reset', {
      title: subject,
      resetUrl,
      frontendUrl,
    });

    await this.sendEmail(email, subject, html);
  }

  async sendAdminInvitationEmail(email: string, firstName: string, token: string): Promise<void> {
    const frontendUrl = this.configService.app.frontendUrl;
    const inviteUrl = `${frontendUrl}/auth/invite?token=${token}`;

    const subject = "You're invited — oneVone Admin";
    const html = this.templateService.renderTemplate('admin-invitation', {
      title: subject,
      firstName,
      inviteUrl,
      frontendUrl,
    });

    await this.sendEmail(email, subject, html);
  }

  async sendSkillVerificationNotification(email: string, status: 'approved' | 'rejected', notes?: string): Promise<void> {
    const frontendUrl = this.configService.app.frontendUrl;
    const subject =
      status === 'approved'
        ? 'Your skill verification was approved'
        : 'Update on your skill verification';
    const html = this.templateService.renderTemplate('skill-verification', {
      title: subject,
      status,
      notes,
      frontendUrl,
    });

    await this.sendEmail(email, subject, html);
  }

  async sendMatchResultConfirmationRequest(email: string, opponentName: string, score: string): Promise<void> {
    const frontendUrl = this.configService.app.frontendUrl;
    const subject = 'Confirm your match result — oneVoneStudios';
    const html = this.templateService.renderTemplate('match-confirmation', {
      title: subject,
      opponentName,
      score,
      frontendUrl,
    });

    await this.sendEmail(email, subject, html);
  }

  async sendPromotionRelegationNotification(
    email: string,
    type: 'promotion' | 'relegation',
    currentPlacementLabel: string,
    nextSeasonPlacement?: string,
    eligibilitySeasonName?: string,
  ): Promise<void> {
    const frontendUrl = this.configService.app.frontendUrl;
    const subject =
      type === 'promotion'
        ? "You're promoted — next season is set"
        : 'Your league placement for next season';

    const html = this.templateService.renderTemplate('promotion-relegation', {
      title: subject,
      type,
      currentPlacementLabel,
      frontendUrl,
      nextSeasonPlacement: nextSeasonPlacement ?? null,
      eligibilitySeasonName: eligibilitySeasonName ?? null,
    });

    await this.sendEmail(email, subject, html);
  }

  async sendMatchReminderEmail(
    email: string,
    options: {
      leagueName: string;
      opponentName: string;
      scheduledAt: string;
      /**
       * Target URL for the email CTA. For 24h/1h reminders this is the league page;
       * for 15m/5m reminders the caller passes a `/dashboard/match-room?matchId=…`
       * deep link and also sets `isMatchRoomLink: true` so the button reads
       * "OPEN MATCH ROOM" instead of "VIEW LEAGUE".
       */
      leagueUrl: string;
      isOneHour: boolean;
      minutesBefore?: number;
      isMatchRoomLink?: boolean;
    },
  ): Promise<void> {
    const subject = options.minutesBefore
      ? `Match in ${options.minutesBefore} minutes — oneVoneStudios`
      : options.isOneHour
        ? 'Match in 1 hour — oneVoneStudios'
        : 'Match in 24 hours — oneVoneStudios';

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
    const subject = 'Match time updated — oneVoneStudios';
    const html = this.templateService.renderTemplate('match-schedule-updated', {
      title: subject,
      ...options,
    });

    await this.sendEmail(email, subject, html);
  }

  async sendRescheduleRequestEmail(
    email: string,
    options: {
      requesterName: string;
      leagueName: string;
      currentDate: string;
      proposedDate: string;
      leagueUrl: string;
      isReminder?: boolean;
    },
  ): Promise<void> {
    const subject = options.isReminder
      ? 'Reminder: a reschedule request needs your response — oneVoneStudios'
      : 'Reschedule request for your match — oneVoneStudios';

    const html = this.templateService.renderTemplate('match-reschedule-request', {
      title: subject,
      ...options,
    });

    await this.sendEmail(email, subject, html);
  }

  async sendMatchForfeitEmail(
    email: string,
    options: {
      title: string;
      body: string;
      score: string;
      leagueName: string;
      leagueUrl: string;
    },
  ): Promise<void> {
    const subject = `Match forfeited — oneVoneStudios`;
    const html = this.templateService.renderTemplate('match-forfeit', {
      ...options,
    });

    await this.sendEmail(email, subject, html);
  }

  /**
   * Sent to the support inbox when a user's message has gone unread by staff for
   * a while (see SupportNotificationService).
   */
  async sendSupportUnreadStaffNotification(
    to: string,
    options: {
      userName: string;
      messagePreview: string;
      minutesUnread: number;
    },
  ): Promise<void> {
    const supportUrl = `${this.configService.app.frontendUrl}/admin/support`;
    const subject = `Unread support message from ${options.userName} — oneVoneStudios`;
    const html = `
      <p>A support message from <strong>${escapeHtml(options.userName)}</strong> has been waiting for a reply for ${options.minutesUnread} minutes.</p>
      <blockquote style="margin:16px 0;padding:8px 16px;border-left:3px solid #ccc;color:#555">${escapeHtml(options.messagePreview)}</blockquote>
      <p><a href="${supportUrl}">Open the support inbox</a> to reply.</p>
    `;
    await this.sendEmail(to, subject, html);
  }

  /**
   * Sent to the end user when a staff reply has gone unread by them for a while.
   */
  async sendSupportUnreadUserNotification(
    to: string,
    options: {
      messagePreview: string;
      minutesUnread: number;
    },
  ): Promise<void> {
    const supportUrl = `${this.configService.app.frontendUrl}/support`;
    const subject = 'You have a new reply from oneVoneStudios Support';
    const html = `
      <p>Our support team replied to you ${options.minutesUnread} minutes ago and you haven't seen it yet:</p>
      <blockquote style="margin:16px 0;padding:8px 16px;border-left:3px solid #ccc;color:#555">${escapeHtml(options.messagePreview)}</blockquote>
      <p><a href="${supportUrl}">Open support chat</a> to read the full reply and respond.</p>
    `;
    await this.sendEmail(to, subject, html);
  }

  /**
   * Sent to a match participant when a chat message addressed to them has gone
   * unread for the configured delay (see `MatchChatNotificationService`).
   *
   * `leagueFixtureUrl` should deep-link to the fixture card in the league
   * page (e.g. `/league/<id>/<slug>?tab=matches&matchId=<matchId>`), which the
   * league page is already wired to scroll to and auto-open chat for.
   */
  async sendMatchChatUnreadNotification(
    to: string,
    options: {
      senderName: string;
      opponentName: string;
      leagueName: string;
      messagePreview: string;
      minutesUnread: number;
      leagueFixtureUrl: string;
    },
  ): Promise<void> {
    const subject = `New chat from ${options.senderName} for your ${options.leagueName} match — oneVoneStudios`;
    const html = `
      <p><strong>${escapeHtml(options.senderName)}</strong> sent you a message about your <strong>${escapeHtml(options.leagueName)}</strong> match against ${escapeHtml(options.opponentName)} ${options.minutesUnread} minutes ago and you haven't read it yet:</p>
      <blockquote style="margin:16px 0;padding:8px 16px;border-left:3px solid #ccc;color:#555">${escapeHtml(options.messagePreview)}</blockquote>
      <p><a href="${options.leagueFixtureUrl}">Open the fixture</a> to read and reply.</p>
    `;
    await this.sendEmail(to, subject, html);
  }

  async sendPilotApplicationConfirmationEmail(
    email: string,
    options: {
      fullName: string;
      platformLabel: string;
      skillLevelLabel: string;
      gamertag: string;
      country: string;
      excitementNote: string | null;
    },
  ): Promise<void> {
    const frontendUrl = this.configService.app.frontendUrl;
    const subject = 'We received your pilot application — oneVone Studios';
    const html = this.templateService.renderTemplate('pilot-application-confirmation', {
      title: subject,
      frontendUrl,
      ...options,
    });

    await this.sendEmail(email, subject, html);
  }
}
