import { Injectable, Logger } from '@nestjs/common';
import { Resend } from 'resend';
import { IEmailProvider, SendEmailOptions } from '../interfaces/email-provider.interface';

@Injectable()
export class ResendEmailProvider implements IEmailProvider {
  private resendClient?: Resend;
  private readonly logger = new Logger(ResendEmailProvider.name);
  private readonly apiKey: string;

  constructor(apiKey: string) {
    this.apiKey = (apiKey ?? '').trim();
    this.initialize();
  }

  private initialize() {
    if (this.apiKey) {
      this.resendClient = new Resend(this.apiKey);
      this.logger.log('Resend email provider initialized');
    } else {
      this.logger.warn(
        'RESEND_API_KEY is missing or empty. Email service will log instead of sending. Set RESEND_API_KEY and EMAIL_PROVIDER=resend.',
      );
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
      // Resend returns { data, error } and does not throw on API errors — must check `error`.
      const { data, error } = await this.resendClient.emails.send({
        from: options.from,
        to: options.to,
        subject: options.subject,
        html: options.html,
        text: options.text?.trim() ? options.text : undefined,
      });

      if (error) {
        const detail = `${error.name}: ${error.message}`;
        this.logger.error(
          `Resend API rejected email (to=${options.to}, from=${options.from}): ${detail}`,
        );
        throw new Error(`Resend: ${detail}`);
      }

      this.logger.log(
        `Email sent via Resend to ${options.to}: ${options.subject} (id=${data?.id ?? 'n/a'})`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to send email via Resend to ${options.to}: ${message}`);
      throw err;
    }
  }
}
