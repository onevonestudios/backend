import { Injectable, Logger } from '@nestjs/common';
import { SESClient, SendEmailCommand } from '@aws-sdk/client-ses';
import { IEmailProvider, SendEmailOptions } from '../interfaces/email-provider.interface';

@Injectable()
export class AwsSesEmailProvider implements IEmailProvider {
  private sesClient?: SESClient;
  private readonly logger = new Logger(AwsSesEmailProvider.name);

  constructor(
    private readonly region: string,
    private readonly accessKeyId: string,
    private readonly secretAccessKey: string,
  ) {
    this.initialize();
  }

  private initialize() {
    if (this.accessKeyId && this.secretAccessKey) {
      this.sesClient = new SESClient({
        region: this.region,
        credentials: {
          accessKeyId: this.accessKeyId,
          secretAccessKey: this.secretAccessKey,
        },
      });
      this.logger.log('AWS SES email provider initialized');
    } else {
      this.logger.warn('AWS SES configuration incomplete. Email service will log instead of sending.');
    }
  }

  isConfigured(): boolean {
    return !!this.sesClient;
  }

  async sendEmail(options: SendEmailOptions): Promise<void> {
    if (!this.sesClient) {
      this.logger.log(`Email would be sent to ${options.to}: ${options.subject}`);
      this.logger.debug(`HTML: ${options.html}`);
      return;
    }

    try {
      const ccList = options.cc
        ? (Array.isArray(options.cc) ? options.cc : [options.cc]).filter(Boolean)
        : [];

      const command = new SendEmailCommand({
        Source: options.from,
        Destination: {
          ToAddresses: [options.to],
          ...(ccList.length ? { CcAddresses: ccList } : {}),
        },
        Message: {
          Subject: {
            Data: options.subject,
            Charset: 'UTF-8',
          },
          Body: {
            Html: {
              Data: options.html,
              Charset: 'UTF-8',
            },
            Text: {
              Data: options.text,
              Charset: 'UTF-8',
            },
          },
        },
      });

      await this.sesClient.send(command);
      this.logger.log(`Email sent via AWS SES to ${options.to}: ${options.subject}`);
    } catch (error) {
      this.logger.error(`Failed to send email via AWS SES to ${options.to}: ${error.message}`);
      throw error;
    }
  }
}
