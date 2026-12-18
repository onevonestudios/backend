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
  /** When not "true", EmailService skips all sends (logs only). */
  EMAIL_ENABLED: z.string().default('false'),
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

  /** Inbox for public website contact form (no DB persistence). Override via env in deployment. */
  CONTACT_FORM_TO_EMAIL: z.string().email().default('referee@onevonestudios.com'),
  CONTACT_FORM_CC_EMAIL: z.string().email().default('chidi.c.nkwocha@gmail.com'),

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
  /** Anthropic API key for vision-backed VOD score extraction. */
  ANTHROPIC_API_KEY: z.string().optional(),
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
    .default('6')
    .transform((v) => {
      const n = parseInt(v, 10);
      return Number.isFinite(n) && n >= 1 && n <= 16 ? n : 6;
    }),
  /** Max distinct timeline sample offsets per stream (after grid + last-5m merge). */
  VOD_TIMELINE_MAX_SAMPLES: z
    .string()
    .default('24')
    .transform((v) => {
      const n = parseInt(v, 10);
      return Number.isFinite(n) && n >= 10 && n <= 80 ? n : 24;
    }),
  /** Seconds between timeline OCR samples along the match (larger = fewer frames, faster VOD). */
  VOD_TIMELINE_BASE_INTERVAL_SEC: z
    .string()
    .default('45')
    .transform((v) => {
      const n = parseInt(v, 10);
      return Number.isFinite(n) && n >= 20 && n <= 90 ? n : 45;
    }),

  /** When true, scan VOD frames for verification/room code to estimate kickoff offset (optional vs API timestamps). */
  VOD_KICKOFF_CODE_SCAN_ENABLED: z
    .string()
    .default('true')
    .transform((v) => v === 'true' || v === '1'),
  /** Max VOD seconds to search from t=0 for an on-screen room/verification token. */
  VOD_KICKOFF_CODE_SCAN_MAX_SEC: z
    .string()
    .default('14400')
    .transform((v) => {
      const n = parseInt(v, 10);
      return Number.isFinite(n) && n >= 600 && n <= 86_400 ? n : 14_400;
    }),
  /** Stride between coarse OCR probes while searching for kickoff anchor. */
  VOD_KICKOFF_CODE_SCAN_STRIDE_SEC: z
    .string()
    .default('120')
    .transform((v) => {
      const n = parseInt(v, 10);
      return Number.isFinite(n) && n >= 30 && n <= 600 ? n : 120;
    }),
  /** Hard cap on ffmpeg OCR probes per stream for kickoff scan (coarse + refine). */
  VOD_KICKOFF_CODE_SCAN_MAX_PROBES: z
    .string()
    .default('56')
    .transform((v) => {
      const n = parseInt(v, 10);
      return Number.isFinite(n) && n >= 8 && n <= 120 ? n : 56;
    }),
  /** After a coarse hit, step this many seconds backward to refine first appearance. */
  VOD_KICKOFF_CODE_SCAN_REFINE_STEP_SEC: z
    .string()
    .default('20')
    .transform((v) => {
      const n = parseInt(v, 10);
      return Number.isFinite(n) && n >= 5 && n <= 60 ? n : 20;
    }),
  /** Second probe must also hit this many seconds after the candidate (reduces false positives). */
  VOD_KICKOFF_CODE_SCAN_CONFIRM_GAP_SEC: z
    .string()
    .default('12')
    .transform((v) => {
      const n = parseInt(v, 10);
      return Number.isFinite(n) && n >= 5 && n <= 45 ? n : 12;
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
  /** Which score-agent provider to use: OCR only, Anthropic vision only, Ollama (local) vision only, or auto-fallback. */
  VOD_SCORE_AGENT_PROVIDER: z
    .enum(['ocr', 'anthropic', 'ollama', 'auto'])
    .default('auto'),
  /** Anthropic vision model used when provider resolves to Anthropic. */
  VOD_SCORE_AGENT_ANTHROPIC_MODEL: z
    .string()
    .default('claude-sonnet-4-20250514'),
  /** Base URL of the local Ollama server (used when provider is 'ollama' or 'auto'). */
  VOD_SCORE_OLLAMA_BASE_URL: z
    .string()
    .url()
    .default('http://localhost:11434'),
  /** Ollama vision model to use for score extraction. */
  VOD_SCORE_OLLAMA_MODEL: z.string().default('qwen2.5vl:7b'),
  /** Maximum simultaneous Anthropic frame reads. */
  VOD_SCORE_AGENT_MAX_IN_FLIGHT: z
    .string()
    .default('5')
    .transform((v) => {
      const n = parseInt(v, 10);
      return Number.isFinite(n) && n >= 1 && n <= 8 ? n : 5;
    }),
  /** Retries for transient Anthropic failures or rate limits. */
  VOD_SCORE_AGENT_RETRY_COUNT: z
    .string()
    .default('3')
    .transform((v) => {
      const n = parseInt(v, 10);
      return Number.isFinite(n) && n >= 0 && n <= 6 ? n : 3;
    }),
  /** Persist successfully read score-agent frames to ./debug_frames/vod-score-agent for inspection. */
  VOD_SCORE_AGENT_DEBUG_SAVE_FRAMES: z
    .string()
    .default('false')
    .transform((v) => v === 'true' || v === '1'),
  /** Minimum agent confidence (0-1) to use agent-derived scores for auto-confirm. */
  VOD_SCORE_AGENT_MIN_CONFIDENCE: z
    .string()
    .default('0.6')
    .transform((v) => {
      const n = parseFloat(v);
      return Number.isFinite(n) && n >= 0 && n <= 1 ? n : 0.6;
    }),
  /** Match-relative seconds before full-time to sample for score agent (smaller = faster, less end coverage). */
  VOD_SCORE_AGENT_END_WINDOW_SEC: z
    .string()
    .default('60')
    .transform((v) => {
      const n = parseInt(v, 10);
      return Number.isFinite(n) && n >= 45 && n <= 120 ? n : 60;
    }),
  /** Seconds between score-agent samples inside the end window (larger = fewer frames). */
  VOD_SCORE_AGENT_END_INTERVAL_SEC: z
    .string()
    .default('5')
    .transform((v) => {
      const n = parseInt(v, 10);
      return Number.isFinite(n) && n >= 3 && n <= 12 ? n : 5;
    }),
  /**
   * Seconds of in-game stoppage time to sample beyond the nominal match duration.
   * EA FC matches can run 5–15+ minutes past the 90-minute mark; this window
   * ensures frames during that period are included. Set to 0 to disable.
   */
  VOD_SCORE_AGENT_STOPPAGE_TIME_BUFFER_SEC: z
    .string()
    .default('600')
    .transform((v) => {
      const n = parseInt(v, 10);
      return Number.isFinite(n) && n >= 0 && n <= 900 ? n : 600;
    }),
  /** Seconds between score-agent samples inside the stoppage-time window. */
  VOD_SCORE_AGENT_STOPPAGE_TIME_INTERVAL_SEC: z
    .string()
    .default('30')
    .transform((v) => {
      const n = parseInt(v, 10);
      return Number.isFinite(n) && n >= 5 && n <= 60 ? n : 30;
    }),
  /** Seconds after match end to keep sampling score agent (post-match screens). */
  VOD_SCORE_AGENT_POST_MATCH_WINDOW_SEC: z
    .string()
    .default('30')
    .transform((v) => {
      const n = parseInt(v, 10);
      return Number.isFinite(n) && n >= 15 && n <= 90 ? n : 30;
    }),
  /** Seconds between post-match score-agent samples. */
  VOD_SCORE_AGENT_POST_MATCH_INTERVAL_SEC: z
    .string()
    .default('8')
    .transform((v) => {
      const n = parseInt(v, 10);
      return Number.isFinite(n) && n >= 4 && n <= 20 ? n : 8;
    }),
  /**
   * When VOD timeline and agent disagree on final HUD, prefer the agent if its
   * confidence is at least this value (0–1).
   */
  VOD_FINAL_HUD_AGENT_CONFIDENCE_OVERRIDE: z
    .string()
    .default('0.78')
    .transform((v) => {
      const n = parseFloat(v);
      return Number.isFinite(n) && n >= 0 && n <= 1 ? n : 0.78;
    }),
  /**
   * When timeline and agent disagree, prefer the agent if the timeline has fewer
   * than this many successful samples (and agent HUD is available).
   */
  VOD_FINAL_HUD_TIMELINE_LOW_SAMPLE_THRESHOLD: z
    .string()
    .default('4')
    .transform((v) => {
      const n = parseInt(v, 10);
      return Number.isFinite(n) && n >= 1 && n <= 32 ? n : 4;
    }),
  /** Sample HUD kit-colour regions vs room kit hex; writes inference to stream summary only. */
  TEAM_COLOR_AGENT_ENABLED: z
    .string()
    .default('true')
    .transform((v) => v === 'true' || v === '1'),
  /** Minimum confidence (0–1) for kit-colour side inference to affect risk scoring. */
  TEAM_COLOR_AGENT_MIN_CONFIDENCE: z
    .string()
    .default('0.55')
    .transform((v) => {
      const n = parseFloat(v);
      return Number.isFinite(n) && n >= 0 && n <= 1 ? n : 0.55;
    }),
  /** Minimum mean RGB delta between home and away HUD swatches (noise guard). */
  TEAM_COLOR_AGENT_MIN_CHANNEL_SEPARATION: z
    .string()
    .default('18')
    .transform((v) => {
      const n = parseInt(v, 10);
      return Number.isFinite(n) && n >= 0 && n <= 120 ? n : 18;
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

  /** PostHog server-side project API key (analytics). Optional — analytics disabled if unset. */
  POSTHOG_API_KEY: z.string().optional(),
  /** PostHog ingestion host, e.g. https://us.i.posthog.com */
  POSTHOG_HOST: z.string().optional(),
  /** Sentry DSN for backend error reporting (optional). */
  SENTRY_DSN: z.string().optional(),

  // Withdrawal limits (kobo, ₦1 = 100 kobo) — 1 coin = ₦1
  WITHDRAWAL_DAILY_LIMIT_UNVERIFIED_KOBO: z.string().optional(),
  WITHDRAWAL_DAILY_LIMIT_VERIFIED_KOBO: z.string().optional(),
  WITHDRAWAL_SINGLE_MAX_KOBO: z.string().optional(),
  WITHDRAWAL_EXTRA_VERIFICATION_THRESHOLD_KOBO: z.string().optional(),
  /** @deprecated USD-cent names; still accepted as kobo. */
  WITHDRAWAL_DAILY_LIMIT_UNVERIFIED_CENTS: z.string().optional(),
  WITHDRAWAL_DAILY_LIMIT_VERIFIED_CENTS: z.string().optional(),
  WITHDRAWAL_SINGLE_MAX_CENTS: z.string().optional(),
  WITHDRAWAL_EXTRA_VERIFICATION_THRESHOLD_CENTS: z.string().optional(),

  /** Kobo per coin. Default 100 (1 coin = ₦1). */
  COIN_PEG_KOBO: z.string().optional(),
  /** Conversion fee in basis points. Default 100 (1%). */
  COIN_CONVERSION_FEE_BPS: z.string().optional(),
  /** Shared secret for VAS aggregator charge confirmations. */
  VAS_AGGREGATOR_SECRET: z.string().optional(),

  /** OpenRouter key for the daily trivia question generator. Job no-ops when unset. */
  OPENROUTER_API_KEY: z.string().optional(),
  /** OpenRouter model id. Default openai/gpt-4o-mini. */
  OPENROUTER_MODEL: z.string().optional(),
  /** How many questions to ask for, per pack, each WAT day. Default 10. */
  TRIVIA_DAILY_GENERATE_COUNT: z.string().optional(),

  /** When true, match participants may submit optional post-proof feedback; room payload includes `matchRoomFeedback`. */
  MATCH_ROOM_FEEDBACK_ENABLED: z
    .string()
    .default('false')
    .transform((v) => v === 'true' || v === '1'),
});

export type ConfigSchema = z.infer<typeof configSchema>;

