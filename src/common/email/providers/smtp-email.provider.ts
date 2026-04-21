import { Injectable, Logger } from '@nestjs/common';
import * as nodemailer from 'nodemailer';
import { Transporter } from 'nodemailer';
import { IEmailProvider, SendEmailOptions } from '../interfaces/email-provider.interface';

@Injectable()
export class SmtpEmailProvider implements IEmailProvider {
  private transporter?: Transporter;
  private readonly logger = new Logger(SmtpEmailProvider.name);

  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly user: string,
    private readonly password: string,
  ) {
    this.initialize();
  }

  private initialize() {
    if (this.host && this.user && this.password) {
      this.transporter = nodemailer.createTransport({
        host: this.host,
        port: this.port || 587,
        secure: this.port === 465,
        auth: {
          user: this.user,
          pass: this.password,
        },
      });
      this.logger.log('SMTP email provider initialized');
    } else {
      this.logger.warn('SMTP email configuration incomplete. Email service will log instead of sending.');
    }
  }

  isConfigured(): boolean {
    return !!this.transporter;
  }

  async sendEmail(options: SendEmailOptions): Promise<void> {
    if (!this.transporter) {
      this.logger.log(`Email would be sent to ${options.to}: ${options.subject}`);
      this.logger.debug(`HTML: ${options.html}`);
      return;
    }

    try {
      await this.transporter.sendMail({
        from: options.from,
        to: options.to,
        ...(options.cc ? { cc: options.cc } : {}),
        subject: options.subject,
        html: options.html,
        text: options.text,
      });
      this.logger.log(`Email sent via SMTP to ${options.to}: ${options.subject}`);
    } catch (error) {
      this.logger.error(`Failed to send email via SMTP to ${options.to}: ${error.message}`);
      throw error;
    }
  }
}
