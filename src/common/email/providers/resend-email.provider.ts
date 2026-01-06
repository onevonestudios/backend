import { Injectable, Logger } from '@nestjs/common';
import { Resend } from 'resend';
import { IEmailProvider, SendEmailOptions } from '../interfaces/email-provider.interface';

@Injectable()
export class ResendEmailProvider implements IEmailProvider {
  private resendClient?: Resend;
  private readonly logger = new Logger(ResendEmailProvider.name);

  constructor(private readonly apiKey: string) {
    this.initialize();
  }

  private initialize() {
    if (this.apiKey) {
      this.resendClient = new Resend(this.apiKey);
      this.logger.log('Resend email provider initialized');
    } else {
      this.logger.warn('Resend configuration incomplete. Email service will log instead of sending.');
    }
  }

  isConfigured(): boolean {
    return !!this.resendClient;
  }

  async sendEmail(options: SendEmailOptions): Promise<void> {
    if (!this.resendClient) {
      this.logger.log(`Email would be sent to ${options.to}: ${options.subject}`);
      this.logger.debug(`HTML: ${options.html}`);
      return;
    }

    try {
      await this.resendClient.emails.send({
        from: options.from,
        to: options.to,
        subject: options.subject,
        html: options.html,
        text: options.text,
      });
      this.logger.log(`Email sent via Resend to ${options.to}: ${options.subject}`);
    } catch (error) {
      this.logger.error(`Failed to send email via Resend to ${options.to}: ${error.message}`);
      throw error;
    }
  }
}
