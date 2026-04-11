import { z } from 'zod';

export const configSchema = z.object({

  // Database
  DATABASE_URL: z.string().min(1),
  POSTGRES_USER: z.string().optional(),
  POSTGRES_PASSWORD: z.string().optional(),
  POSTGRES_DB: z.string().optional(),
  POSTGRES_PORT: z.string().optional(),

  // Application
  NODE_ENV: z.enum(['development', 'production', 'staging', 'localhost', 'test']).default('development'),
  PORT: z.string().default('3000'),
  FRONTEND_URL: z.string().url().default('http://localhost:3001'),

  // JWT Authentication
  JWT_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
  JWT_EXPIRATION: z.string().default('1h'),
  JWT_REFRESH_EXPIRATION: z.string().default('7d'),

  // Email Configuration (Resend is default/prioritized)
  EMAIL_PROVIDER: z.enum(['smtp', 'aws-ses', 'resend']).default('resend'),
  EMAIL_FROM: z.string().email().optional(),
  EMAIL_FROM_NAME: z.string().optional(),

  // SMTP Configuration (for EMAIL_PROVIDER=smtp)
  EMAIL_HOST: z.string().optional(),
  EMAIL_PORT: z.string().optional(),
  EMAIL_USER: z.string().optional(),
  EMAIL_PASSWORD: z.string().optional(),

  // AWS SES Configuration (for EMAIL_PROVIDER=aws-ses)
  AWS_SES_REGION: z.string().optional(),
  AWS_SES_ACCESS_KEY_ID: z.string().optional(),
  AWS_SES_SECRET_ACCESS_KEY: z.string().optional(),

  // Resend Configuration (for EMAIL_PROVIDER=resend, default)
  RESEND_API_KEY: z.string().optional(),

  // AWS S3 Configuration (file uploads: bucket onevonestudios, paths dev/ or prod/)
  AWS_ACCESS_KEY_ID: z.string().optional(),
  AWS_SECRET_ACCESS_KEY: z.string().optional(),
  AWS_REGION: z.string().optional(),
  AWS_S3_BUCKET: z.string().optional(),
  /** Public base URL for S3 objects (e.g. CloudFront or bucket URL). If set, returned URLs use this. */
  AWS_S3_PUBLIC_BASE_URL: z.string().url().optional(),
  /** Override S3 path prefix: "dev" or "prod". Defaults to prod when NODE_ENV=production, else dev. */
  AWS_S3_UPLOAD_PREFIX: z.string().optional(),

  // Cloudflare R2 Configuration (S3-compatible API)
  CLOUDFLARE_R2_ACCOUNT_ID: z.string().optional(),
  CLOUDFLARE_R2_ACCESS_KEY_ID: z.string().optional(),
  CLOUDFLARE_R2_SECRET_ACCESS_KEY: z.string().optional(),
  CLOUDFLARE_R2_BUCKET: z.string().optional(),
  /** Public base URL for R2 objects (e.g. R2 dev subdomain or custom domain). If set, returned URLs use this. */
  CLOUDFLARE_R2_PUBLIC_BASE_URL: z.string().url().optional(),

  // File Upload
  MAX_FILE_SIZE: z.string().default('5242880'), // 5MB
  UPLOAD_DEST: z.string().default('./uploads'),

  // Rate Limiting
  THROTTLE_TTL: z.string().default('60'),
  THROTTLE_LIMIT: z.string().default('120'),

  // Swagger
  SWAGGER_ENABLED: z.string().default('true'),

  // OAuth Providers
  TWITCH_CLIENT_ID: z.string().optional(),
  TWITCH_CLIENT_SECRET: z.string().optional(),
  TWITCH_REDIRECT_URI: z.string().url().optional(),
  TWITCH_ACCESS_TOKEN: z.string().optional(),
  /** Google OAuth (YouTube channel linking). */
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GOOGLE_REDIRECT_URI: z.string().url().optional(),
  /** YouTube Data API v3 key. Required when YOUTUBE_STREAM_SOURCE is data_api or for the API leg of both. */
  YOUTUBE_API_KEY: z.string().optional(),
  /**
   * How StreamValidationService resolves YouTube live state + video metadata:
   * keyless = public Atom feed + watch HTML (no quota); data_api = YouTube Data API only; both = API first, then keyless if not live or API fails.
   */
  YOUTUBE_STREAM_SOURCE: z.enum(['keyless', 'data_api', 'both']).optional(),

  /** When true, live stream title must contain roomCode or verificationCode before kickoff. */
  STREAM_GATE_REQUIRE_TITLE_TOKEN: z
    .string()
    .default('false')
    .transform((v) => v === 'true' || v === '1'),
  /** When true, submitted MatchStream URL channel must match the player’s activated stream subject. */
  STREAM_MATCH_ROOM_SUBJECT: z
    .string()
    .default('false')
    .transform((v) => v === 'true' || v === '1'),
  /**
   * ffmpeg binary for VOD frame extraction (timeline, verification frames, score agent).
   * Use an absolute path (e.g. /opt/homebrew/bin/ffmpeg) if the app is started without a shell PATH.
   */
  FFMPEG_PATH: z.string().default('ffmpeg'),

  /** Per-frame ffmpeg timeout (ms) for VOD PNG extraction (HLS seeks can be slow). */
  VOD_FFMPEG_FRAME_TIMEOUT_MS: z
    .string()
    .default('45000')
    .transform((v) => {
      const n = parseInt(v, 10);
      return Number.isFinite(n) && n >= 8000 && n <= 180_000 ? n : 45_000;
    }),
  /** Parallel ffmpeg extracts per stream (timeline batches); higher = faster, more CPU/network load. */
  VOD_FFMPEG_EXTRACT_CONCURRENCY: z
    .string()
    .default('4')
    .transform((v) => {
      const n = parseInt(v, 10);
      return Number.isFinite(n) && n >= 1 && n <= 16 ? n : 4;
    }),
  /** Max distinct timeline sample offsets per stream (after grid + last-5m merge). */
  VOD_TIMELINE_MAX_SAMPLES: z
    .string()
    .default('32')
    .transform((v) => {
      const n = parseInt(v, 10);
      return Number.isFinite(n) && n >= 12 && n <= 80 ? n : 32;
    }),

  /** Enable VOD content analysis jobs (verification OCR, score timeline). */
  VOD_ANALYSIS_ENABLED: z
    .string()
    .default('false')
    .transform((v) => v === 'true' || v === '1'),
  /**
   * When true, periodically re-enqueue VOD analysis if a completed job left VALID
   * Twitch/YouTube streams in PENDING or FAILED (e.g. VOD URL not ready yet).
   */
  VOD_STALE_STREAM_REANALYSIS: z
    .string()
    .default('true')
    .transform((v) => v === 'true' || v === '1'),
  /** Minimum minutes after last job completion before a stale-stream re-enqueue. */
  VOD_STALE_REANALYSIS_COOLDOWN_MINUTES: z
    .string()
    .default('10')
    .transform((v) => {
      const n = parseInt(v, 10);
      return Number.isFinite(n) && n >= 1 ? n : 10;
    }),
  /** Stop auto re-enqueue after this many completed VOD job runs for the room (guards infinite retries). */
  VOD_STALE_REANALYSIS_MAX_JOB_RUNS: z
    .string()
    .default('24')
    .transform((v) => {
      const n = parseInt(v, 10);
      return Number.isFinite(n) && n >= 1 ? n : 24;
    }),
  /**
   * Minutes after match end: stop deferring auto-approve / “processing” UI for stuck VOD/stream
   * analysis (players fall back to manual submit / confirm paths).
   */
  VOD_PIPELINE_FALLBACK_AFTER_MINUTES: z
    .string()
    .default('20')
    .transform((v) => {
      const n = parseInt(v, 10);
      return Number.isFinite(n) && n >= 5 ? n : 20;
    }),
  /**
   * After this many completed (or failed) VOD job runs, if VALID streams are still unsettled,
   * stop deferring finalization (same fallback as time cap).
   */
  VOD_PIPELINE_FALLBACK_MAX_COMPLETED_JOB_RUNS: z
    .string()
    .default('5')
    .transform((v) => {
      const n = parseInt(v, 10);
      return Number.isFinite(n) && n >= 1 ? n : 5;
    }),
  /** Enable the VOD score agent (dense end-of-match frame sampling for final score extraction). */
  VOD_SCORE_AGENT_ENABLED: z
    .string()
    .default('true')
    .transform((v) => v === 'true' || v === '1'),
  /** Minimum agent confidence (0-1) to use agent-derived scores for auto-confirm. */
  VOD_SCORE_AGENT_MIN_CONFIDENCE: z
    .string()
    .default('0.6')
    .transform((v) => {
      const n = parseFloat(v);
      return Number.isFinite(n) && n >= 0 && n <= 1 ? n : 0.6;
    }),
  /** Optional directory of club badge images (filename stem = club slug) for crest hash matching. */
  CLUB_BADGE_LIBRARY_PATH: z.string().optional(),
  DISCORD_CLIENT_ID: z.string().optional(),
  DISCORD_CLIENT_SECRET: z.string().optional(),
  DISCORD_REDIRECT_URI: z.string().url().optional(),
  EA_CLIENT_ID: z.string().optional(),
  EA_CLIENT_SECRET: z.string().optional(),
  EA_REDIRECT_URI: z.string().url().optional(),
  PSN_CLIENT_ID: z.string().optional(),
  PSN_CLIENT_SECRET: z.string().optional(),
  PSN_REDIRECT_URI: z.string().url().optional(),
  STEAM_API_KEY: z.string().optional(),
  STEAM_REDIRECT_URI: z.string().url().optional(),

  // Stripe
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  STRIPE_PUBLISHABLE_KEY: z.string().optional(),

  // Withdrawal limits (cents) - per wallet_best_practices_ai_prompt.md
  WITHDRAWAL_DAILY_LIMIT_UNVERIFIED_CENTS: z.string().optional(),
  WITHDRAWAL_DAILY_LIMIT_VERIFIED_CENTS: z.string().optional(),
  WITHDRAWAL_SINGLE_MAX_CENTS: z.string().optional(),
  WITHDRAWAL_EXTRA_VERIFICATION_THRESHOLD_CENTS: z.string().optional(),
});

export type ConfigSchema = z.infer<typeof configSchema>;

