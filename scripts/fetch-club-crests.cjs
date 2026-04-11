#!/usr/bin/env node
/**
 * Downloads crest images from a user-supplied URL map into the badge library folder.
 *
 * You must supply URLs you are allowed to fetch and store (API ToS / license).
 *
 * Usage (from backend/):
 *   yarn fetch-club-crests
 *   yarn fetch-club-crests -- --force
 *   yarn fetch-club-crests -- --limit 20
 *
 * Create assets/club-badge-library/crest-urls.json:
 *   { "real_madrid": "https://example.com/real.png", "fc_barcelona": "https://..." }
 *
 * See assets/club-badge-library/README.md → "Obtaining crest images".
 */
const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');

const libDir = path.join(__dirname, '../assets/club-badge-library');
const urlsPath = path.join(libDir, 'crest-urls.json');

const force = process.argv.includes('--force');
const limitArg = process.argv.findIndex((a) => a === '--limit');
const limit =
  limitArg >= 0 && process.argv[limitArg + 1]
    ? parseInt(process.argv[limitArg + 1], 10)
    : Infinity;

function safeSlug(s) {
  return typeof s === 'string' && /^[a-z0-9_]+$/.test(s);
}

function extFromContentType(ct) {
  if (!ct) return '.png';
  const m = String(ct).split(';')[0].trim().toLowerCase();
  if (m === 'image/png') return '.png';
  if (m === 'image/webp') return '.webp';
  if (m === 'image/jpeg' || m === 'image/jpg') return '.jpg';
  return '.png';
}

function fetchBuffer(url) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(
      url,
      {
        method: 'GET',
        headers: { 'User-Agent': 'onevone-crest-fetch/1' },
        timeout: 30_000,
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          fetchBuffer(new URL(res.headers.location, url).href).then(resolve).catch(reject);
          res.resume();
          return;
        }
        if (res.statusCode !== 200) {
          reject(new Error(`HTTP ${res.statusCode}`));
          return;
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () =>
          resolve({
            buffer: Buffer.concat(chunks),
            contentType: res.headers['content-type'],
          }),
        );
      },
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('timeout'));
    });
    req.end();
  });
}

async function main() {
  if (!fs.existsSync(urlsPath)) {
    console.error(
      `Missing ${urlsPath}\n` +
        'Add a JSON object: { "club_slug": "https://..." }\n' +
        'Slugs must match clubs.json (e.g. real_madrid).',
    );
    process.exit(1);
  }

  const raw = JSON.parse(fs.readFileSync(urlsPath, 'utf8'));
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    console.error('crest-urls.json must be a JSON object slug → url string');
    process.exit(1);
  }

  const entries = Object.entries(raw).filter(
    ([k, v]) => safeSlug(k) && typeof v === 'string' && v.startsWith('http'),
  );

  if (entries.length === 0) {
    console.error('No valid slug → http(s) url entries in crest-urls.json');
    process.exit(1);
  }

  const slice = entries.slice(0, Number.isFinite(limit) ? limit : entries.length);
  let ok = 0;
  let skip = 0;
  let fail = 0;

  for (const [slug, url] of slice) {
    const extGuess = extFromContentType(null);
    const candidates = ['.png', '.webp', '.jpg', '.jpeg'].map(
      (e) => path.join(libDir, `${slug}${e}`),
    );
    const existing = candidates.find((p) => fs.existsSync(p));
    if (existing && !force) {
      skip += 1;
      continue;
    }

    try {
      const { buffer, contentType } = await fetchBuffer(url);
      if (buffer.length < 64) {
        throw new Error('response too small');
      }
      const ext = extFromContentType(contentType);
      const outPath = path.join(libDir, `${slug}${ext}`);
      if (existing && existing !== outPath) {
        fs.unlinkSync(existing);
      }
      fs.writeFileSync(outPath, buffer);
      ok += 1;
      console.error('saved', slug, '→', path.basename(outPath), buffer.length, 'bytes');
    } catch (e) {
      fail += 1;
      console.error('FAIL', slug, e instanceof Error ? e.message : String(e));
    }
  }

  console.error(
    `Done. downloaded=${ok} skipped_existing=${skip} failed=${fail} (force=${force})`,
  );
  if (fail > 0) process.exitCode = 1;
}

main();
