import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { PostHog } from 'posthog-node';
import { ConfigService } from '../config/config.service';

/**
 * Server-side product analytics (PostHog). No-ops when POSTHOG_API_KEY is unset.
 */
@Injectable()
export class AnalyticsService implements OnModuleDestroy {
  private readonly logger = new Logger(AnalyticsService.name);
  private readonly client: PostHog | null;

  constructor(private readonly config: ConfigService) {
    const apiKey = this.config.analytics.posthogApiKey?.trim();
    const host = this.config.analytics.posthogHost;
    const prod = this.config.app.nodeEnv === 'production';
    if (apiKey && prod) {
      this.client = new PostHog(apiKey, {
        host,
        flushAt: 20,
        flushInterval: 10_000,
      });
      this.logger.log('PostHog analytics enabled');
    } else {
      this.client = null;
      if (apiKey && !prod) {
        this.logger.log('PostHog key set but NODE_ENV is not production; analytics disabled');
      }
    }
  }

  /**
   * Capture a product event. Use internal user id as distinctId when known.
   */
  capture(
    distinctId: string,
    event: string,
    properties?: Record<string, unknown>,
  ): void {
    if (!this.client) return;
    try {
      this.client.capture({
        distinctId,
        event,
        properties,
      });
    } catch (err) {
      this.logger.warn(
        `Analytics capture failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.client) {
      await this.client.shutdown();
    }
  }
}
