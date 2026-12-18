import { Injectable } from '@nestjs/common';
import { ConfigSchema, configSchema } from './config.schema';

@Injectable()
export class ConfigService {
  private readonly config: ConfigSchema;

  constructor() {
    this.config = configSchema.parse(process.env);
  }

  get<T extends keyof ConfigSchema>(key: T): ConfigSchema[T] {
    return this.config[key];
  }

  get database() {
    return {
      url: this.get('DATABASE_URL'),
      user: this.get('POSTGRES_USER'),
      password: this.get('POSTGRES_PASSWORD'),
      db: this.get('POSTGRES_DB'),
      port: this.get('POSTGRES_PORT'),
    };
  }

  get app() {
    return {
      nodeEnv: this.get('NODE_ENV'),
      port: parseInt(this.get('PORT'), 10),
      frontendUrl: this.get('FRONTEND_URL'),
    };
  }

  get jwt() {
    return {
      secret: this.get('JWT_SECRET'),
      refreshSecret: this.get('JWT_REFRESH_SECRET'),
      expiration: this.get('JWT_EXPIRATION'),
      refreshExpiration: this.get('JWT_REFRESH_EXPIRATION'),
    };
  }

  get email() {
    const emailPort = this.get('EMAIL_PORT');
    return {
      enabled: this.get('EMAIL_ENABLED') === 'true',
      provider: this.get('EMAIL_PROVIDER'),
      from: this.get('EMAIL_FROM'),
      fromName: this.get('EMAIL_FROM_NAME'),
      // SMTP
      host: this.get('EMAIL_HOST'),
      port: emailPort ? parseInt(emailPort, 10) : undefined,
      user: this.get('EMAIL_USER'),
      password: this.get('EMAIL_PASSWORD'),
      // AWS SES
      awsSesRegion: this.get('AWS_SES_REGION') || this.get('AWS_REGION'),
      awsSesAccessKeyId: this.get('AWS_SES_ACCESS_KEY_ID') || this.get('AWS_ACCESS_KEY_ID'),
      awsSesSecretAccessKey: this.get('AWS_SES_SECRET_ACCESS_KEY') || this.get('AWS_SECRET_ACCESS_KEY'),
      // Resend
      resendApiKey: this.get('RESEND_API_KEY'),
    };
  }

  get contactForm() {
    return {
      to: this.get('CONTACT_FORM_TO_EMAIL'),
      cc: this.get('CONTACT_FORM_CC_EMAIL'),
    };
  }

  get aws() {
    const nodeEnv = this.get('NODE_ENV');
    const s3Prefix = nodeEnv === 'production' ? 'prod' : 'dev';
    return {
      accessKeyId: this.get('AWS_ACCESS_KEY_ID') || this.get('AWS_SES_ACCESS_KEY_ID'),
      secretAccessKey: this.get('AWS_SECRET_ACCESS_KEY') || this.get('AWS_SES_SECRET_ACCESS_KEY'),
      region: this.get('AWS_REGION'),
      s3Bucket: this.get('AWS_S3_BUCKET') || 'onevonestudios',
      s3PublicBaseUrl: this.get('AWS_S3_PUBLIC_BASE_URL'),
      /** S3 key prefix: dev for non-production, prod for production */
      s3UploadPrefix: s3Prefix,
    };
  }

  get cloudflareR2() {
    return {
      accountId: this.get('CLOUDFLARE_R2_ACCOUNT_ID'),
      accessKeyId: this.get('CLOUDFLARE_R2_ACCESS_KEY_ID'),
      secretAccessKey: this.get('CLOUDFLARE_R2_SECRET_ACCESS_KEY'),
      bucket: this.get('CLOUDFLARE_R2_BUCKET'),
      publicBaseUrl: this.get('CLOUDFLARE_R2_PUBLIC_BASE_URL'),
    };
  }

  get fileUpload() {
    return {
      maxFileSize: parseInt(this.get('MAX_FILE_SIZE'), 10),
      uploadDest: this.get('UPLOAD_DEST'),
    };
  }

  get throttle() {
    return {
      ttl: parseInt(this.get('THROTTLE_TTL'), 10),
      limit: parseInt(this.get('THROTTLE_LIMIT'), 10),
    };
  }

  get swagger() {
    return {
      enabled: this.get('SWAGGER_ENABLED') === 'true',
    };
  }

  get stripe() {
    return {
      secretKey: this.get('STRIPE_SECRET_KEY'),
      webhookSecret: this.get('STRIPE_WEBHOOK_SECRET'),
      publishableKey: this.get('STRIPE_PUBLISHABLE_KEY'),
    };
  }

  /** Withdrawal limits in kobo (₦1 = 100 kobo = 1 coin). */
  get withdrawal() {
    const kobo = (primary?: string, fallback?: string, def = '0') =>
      parseInt(primary || fallback || def, 10);
    return {
      dailyLimitUnverifiedKobo: kobo(
        this.get('WITHDRAWAL_DAILY_LIMIT_UNVERIFIED_KOBO'),
        this.get('WITHDRAWAL_DAILY_LIMIT_UNVERIFIED_CENTS'),
        '5000000',
      ),
      dailyLimitVerifiedKobo: kobo(
        this.get('WITHDRAWAL_DAILY_LIMIT_VERIFIED_KOBO'),
        this.get('WITHDRAWAL_DAILY_LIMIT_VERIFIED_CENTS'),
        '30000000',
      ),
      singleMaxKobo: kobo(
        this.get('WITHDRAWAL_SINGLE_MAX_KOBO'),
        this.get('WITHDRAWAL_SINGLE_MAX_CENTS'),
        '50000000',
      ),
      extraVerificationThresholdKobo: kobo(
        this.get('WITHDRAWAL_EXTRA_VERIFICATION_THRESHOLD_KOBO'),
        this.get('WITHDRAWAL_EXTRA_VERIFICATION_THRESHOLD_CENTS'),
        '25000000',
      ),
    };
  }

  get oauth() {
    return {
      twitch: {
        clientId: this.get('TWITCH_CLIENT_ID'),
        clientSecret: this.get('TWITCH_CLIENT_SECRET'),
        redirectUri: this.get('TWITCH_REDIRECT_URI') as string,
      },
      google: {
        clientId: this.get('GOOGLE_CLIENT_ID'),
        clientSecret: this.get('GOOGLE_CLIENT_SECRET'),
        redirectUri: this.get('GOOGLE_REDIRECT_URI') as string,
      },
      discord: {
        clientId: this.get('DISCORD_CLIENT_ID'),
        clientSecret: this.get('DISCORD_CLIENT_SECRET'),
        redirectUri: this.get('DISCORD_REDIRECT_URI') as string,
      },
      ea: {
        clientId: this.get('EA_CLIENT_ID'),
        clientSecret: this.get('EA_CLIENT_SECRET'),
        redirectUri: this.get('EA_REDIRECT_URI') as string,
      },
      psn: {
        clientId: this.get('PSN_CLIENT_ID'),
        clientSecret: this.get('PSN_CLIENT_SECRET'),
        redirectUri: this.get('PSN_REDIRECT_URI') as string,
      },
      steam: {
        apiKey: this.get('STEAM_API_KEY'),
        redirectUri: this.get('STEAM_REDIRECT_URI') as string,
      },
      redirectBaseUrl: `${this.app.frontendUrl}/auth`,
    };
  }

  get analytics() {
    const host =
      (this.get('POSTHOG_HOST') as string | undefined)?.trim() ||
      'https://us.i.posthog.com';
    return {
      posthogApiKey: this.get('POSTHOG_API_KEY') as string | undefined,
      posthogHost: host,
      sentryDsn: this.get('SENTRY_DSN') as string | undefined,
    };
  }
}

