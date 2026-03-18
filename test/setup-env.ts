import * as path from 'path';
import * as fs from 'fs';
import * as dotenv from 'dotenv';

function loadDotEnv() {
  // Prefer a dedicated test env, but fall back to the default backend .env.
  const envTestPath = path.resolve(__dirname, '../.env.test');
  const envDefaultPath = path.resolve(__dirname, '../.env');

  const envPath = fs.existsSync(envTestPath) ? envTestPath : envDefaultPath;
  dotenv.config({ path: envPath, override: true });
}

loadDotEnv();

// Ensure stable defaults for integration/e2e tests.
process.env.NODE_ENV = 'test';
process.env.THROTTLE_TTL = process.env.THROTTLE_TTL ?? '60';
process.env.THROTTLE_LIMIT = process.env.THROTTLE_LIMIT ?? '9999';

// If a dedicated test DB URL is provided, prefer it.
if (process.env.DATABASE_URL_TEST) {
  process.env.DATABASE_URL = process.env.DATABASE_URL_TEST;
}

