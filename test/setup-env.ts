import * as path from 'path';
import * as fs from 'fs';
import * as dotenv from 'dotenv';
import { webcrypto } from 'node:crypto';

// Polyfill for environments (e.g. older Node / prod) where globalThis.crypto is missing
if (typeof globalThis.crypto === 'undefined') {
  (globalThis as any).crypto = webcrypto;
}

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
process.env.TEST_WORKER_COUNT = process.env.TEST_WORKER_COUNT ?? '4';

// If a dedicated test DB URL is provided, prefer it.
if (process.env.DATABASE_URL_TEST) {
  process.env.DATABASE_URL = process.env.DATABASE_URL_TEST;
}

/**
 * Per-worker database isolation.
 *
 * `test/global-setup.ts` provisions one Postgres database per Jest worker
 * (`<template>_w1`, `<template>_w2`, …). Jest assigns each worker a stable
 * 1-based `JEST_WORKER_ID` at runtime — including in `--runInBand` (always
 * worker 1). Rewriting `DATABASE_URL` here, before any `PrismaClient` is
 * instantiated by the test factory, ensures every spec inside the worker hits
 * its own database and `cleanDatabase()` truncates cannot collide across
 * workers.
 */
function rewriteDatabaseUrlForWorker() {
  const baseUrl = process.env.DATABASE_URL;
  if (!baseUrl) return;
  const workerId = process.env.JEST_WORKER_ID;
  if (!workerId) return; // outside Jest (e.g. ad-hoc script). Leave untouched.
  const workerDb = `${parseDbName(baseUrl)}_w${workerId}`;
  process.env.DATABASE_URL = baseUrl.replace(
    /\/[^/?]+(\?.*)?$/,
    `/${workerDb}$1`,
  );
}

function parseDbName(url: string): string {
  const m = url.match(/\/\/([^/]+@)?[^/]+\/([^?]+)/);
  return m ? m[2] : 'onevone_test';
}

rewriteDatabaseUrlForWorker();

