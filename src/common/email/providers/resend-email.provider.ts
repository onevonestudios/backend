import { Injectable, Logger } from '@nestjs/common';
import { Resend } from 'resend';
import {
  IEmailProvider,
  SendEmailOptions,
} from '../interfaces/email-provider.interface';
import {
  isResendRateLimitError,
  RESEND_MIN_SEND_INTERVAL_MS,
  RESEND_RATE_LIMIT_BACKOFF_MS,
  sleep,
} from './resend-rate-limit';

@Injectable()
export class ResendEmailProvider implements IEmailProvider {
  private resendClient?: Resend;
  private readonly logger = new Logger(ResendEmailProvider.name);
  private readonly apiKey: string;

  /** Serialize all sends so bursts (e.g. match reminders) cannot exceed Resend limits. */
  private sendQueue: Promise<void> = Promise.resolve();

  /** Next time a Resend API call may start (after pacing from previous completion). */
  private nextAllowedSendAt = 0;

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
      this.logger.log(
        `Email would be sent to ${options.to}: ${options.subject}`,
      );
      this.logger.debug(`HTML: ${options.html}`);
      return;
    }

    const run = this.sendQueue.then(() =>
      this.sendWithThrottleAndRetry(options),
    );
    this.sendQueue = run.catch(() => undefined);
    return run;
  }

  private async sendWithThrottleAndRetry(
    options: SendEmailOptions,
  ): Promise<void> {
    const waitMs = Math.max(0, this.nextAllowedSendAt - Date.now());
    if (waitMs > 0) {
      await sleep(waitMs);
    }

    const client = this.resendClient!;

    try {
      const maxAttempts = 1 + RESEND_RATE_LIMIT_BACKOFF_MS.length;

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (attempt > 0) {
          const backoff = RESEND_RATE_LIMIT_BACKOFF_MS[attempt - 1];
          this.logger.warn(
            `Resend rate limited for ${options.to}, retrying in ${backoff}ms (attempt ${attempt + 1}/${maxAttempts})`,
          );
          await sleep(backoff);
        }

        const { data, error } = await client.emails.send({
          from: options.from,
          to: options.to,
          ...(options.cc
            ? {
                cc: Array.isArray(options.cc) ? options.cc : [options.cc],
              }
            : {}),
          subject: options.subject,
          html: options.html,
          text: options.text?.trim() ? options.text : undefined,
        });

        this.nextAllowedSendAt = Date.now() + RESEND_MIN_SEND_INTERVAL_MS;

        if (!error) {
          this.logger.log(
            `Email sent via Resend to ${options.to}: ${options.subject} (id=${data?.id ?? 'n/a'})`,
          );
          return;
        }

        if (isResendRateLimitError(error) && attempt < maxAttempts - 1) {
          this.logger.error(
            `Resend API rate limit (to=${options.to}, from=${options.from}): ${error.name}: ${error.message}`,
          );
          continue;
        }

        const detail = `${error.name}: ${error.message}`;
        this.logger.error(
          `Resend API rejected email (to=${options.to}, from=${options.from}): ${detail}`,
        );
        throw new Error(`Resend: ${detail}`);
      }
    } catch (err) {
      this.nextAllowedSendAt = Date.now() + RESEND_MIN_SEND_INTERVAL_MS;
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `Failed to send email via Resend to ${options.to}: ${message}`,
      );
      throw err;
    }
  }
}
