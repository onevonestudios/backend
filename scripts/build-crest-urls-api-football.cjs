#!/usr/bin/env node
/**
 * Builds assets/club-badge-library/crest-urls.json from API-Football (api-sports.io)
 * team logos, matched to clubs.json rows by slugify(display name).
 *
 * Env (backend/.env via dotenv, or export in shell):
 *   API_FOOTBALL_KEY          — required (dashboard key or RapidAPI key)
 *   API_FOOTBALL_LEAGUE_IDS   — optional, comma-separated league ids (see defaults in script)
 *   API_FOOTBALL_SEASON       — optional, season start year (e.g. 2025 for 2025/26)
 *   API_FOOTBALL_BASE_URL     — optional, default https://v3.football.api-sports.io
 *   API_FOOTBALL_AUTH                    — optional, "dashboard" | "rapidapi" (default dashboard)
 *   API_FOOTBALL_MAX_REQUESTS_PER_MINUTE — optional, default 10 (enforced min spacing between calls)
 *   API_FOOTBALL_DELAY_MS                — optional, extra ms after each enforced wait
 *   API_FOOTBALL_ALL_LEAGUES             — optional, "1"/"true": discover all league ids via GET /leagues?season=
 *                                          (union with API_FOOTBALL_LEAGUE_IDS if set). Many leagues ⇒ long run + quota.
 *
 * Usage (from backend/):
 *   yarn build-crest-urls-api-football
 *   yarn build-crest-urls-api-football -- --all-leagues
 *   yarn build-crest-urls-api-football -- --dry-run
 *   yarn build-crest-urls-api-football -- --merge
 *
 * Compliance: follow https://www.api-football.com/terms and your plan limits.
 */
const fs = require('fs');
const path = require('path');

require('dotenv').config({ path: path.join(__dirname, '../.env') });

const libDir = path.join(__dirname, '../assets/club-badge-library');
const clubsPath = path.join(libDir, 'clubs.json');
const outPath = path.join(libDir, 'crest-urls.json');

/** Top-tier defaults; override with API_FOOTBALL_LEAGUE_IDS. IDs from API-Football docs / dashboard. */
const DEFAULT_LEAGUE_IDS = [
  '39', // England Premier League
  '140', // Spain La Liga
  '78', // Germany Bundesliga
  '61', // France Ligue 1
  '135', // Italy Serie A
  '88', // Netherlands Eredivisie
  '94', // Portugal Primeira Liga
  '203', // Turkey Süper Lig
  '71', // Brazil Serie A
  '128', // Argentina Liga Profesional
  '253', // USA MLS
  '2', // UEFA Champions League
  '40', // England Championship
  '179', // Scotland Premiership
  '144', // Belgium Pro League
];

function slugify(s) {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ß/g, 'ss')
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
}

function defaultSeasonYear() {
  const y = new Date().getFullYear();
  const m = new Date().getMonth();
  return m >= 6 ? y : y - 1;
}

function parseLeagueIdsFromEnvOnly() {
  const raw = process.env.API_FOOTBALL_LEAGUE_IDS;
  if (!raw || !String(raw).trim()) return [];
  return String(raw)
    .split(/[,;\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

/** Explicit env list, else built-in major-league defaults. */
function parseLeagueIds() {
  const fromEnv = parseLeagueIdsFromEnvOnly();
  if (fromEnv.length > 0) return fromEnv;
  return DEFAULT_LEAGUE_IDS;
}

function envTruthy(v) {
  if (v == null) return false;
  const s = String(v).trim().toLowerCase();
  return s === '1' || s === 'true' || s === 'yes' || s === 'on';
}

/**
 * Collect league ids from one /leagues response body.
 * @param {unknown} body
 * @param {Set<string>} into
 */
function collectLeagueIdsFromResponse(body, into) {
  const chunk = Array.isArray(body?.response) ? body.response : [];
  for (const row of chunk) {
    const id = row?.league?.id;
    if (id != null && id !== '') into.add(String(id));
  }
}

/**
 * All competitions that exist for this season (plus optional paging).
 * @param {(q: string) => Promise<unknown>} boundGet
 * @param {number} season
 */
async function discoverLeagueIdsForSeason(boundGet, season) {
  const ids = new Set();
  const q0 = `/leagues?season=${season}`;
  const first = await boundGet(q0);
  collectLeagueIdsFromResponse(first, ids);
  const totalPages = first?.paging?.total ?? 1;
  const parsedTotal = Number(totalPages);
  if (Number.isFinite(parsedTotal) && parsedTotal > 1) {
    for (let p = 2; p <= parsedTotal; p++) {
      try {
        const body = await boundGet(`/leagues?season=${season}&page=${p}`);
        collectLeagueIdsFromResponse(body, ids);
      } catch (e) {
        console.error(
          `leagues list page ${p} skipped (${e instanceof Error ? e.message : e}); using ${ids.size} ids so far`,
        );
        break;
      }
    }
  }
  return [...ids].sort((a, b) => Number(a) - Number(b));
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** Min ms between the start of consecutive API calls (10/min ⇒ 6000). */
function minIntervalMsForRpm(rpm) {
  const n = Math.max(1, Math.floor(rpm));
  return Math.ceil(60_000 / n);
}

/**
 * @param {string} baseUrl
 * @param {string} key
 * @param {'dashboard' | 'rapidapi'} auth
 * @param {string} pathWithQuery
 */
async function apiGet(baseUrl, key, auth, pathWithQuery) {
  const url = `${baseUrl.replace(/\/$/, '')}${pathWithQuery.startsWith('/') ? '' : '/'}${pathWithQuery}`;
  /** @type {Record<string, string>} */
  const headers = { 'User-Agent': 'onevone-build-crest-urls/1' };
  if (auth === 'rapidapi') {
    headers['x-rapidapi-key'] = key;
    headers['x-rapidapi-host'] = 'v3.football.api-sports.io';
  } else {
    headers['x-apisports-key'] = key;
  }
  const res = await fetch(url, { headers });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`Non-JSON response HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${JSON.stringify(body.errors || body)}`);
  }
  if (body.errors && Object.keys(body.errors).length > 0) {
    throw new Error(`API errors: ${JSON.stringify(body.errors)}`);
  }
  return body;
}

/**
 * @param {number} minIntervalMs
 * @param {number} extraDelayMs
 */
function createRateLimitedGet(minIntervalMs, extraDelayMs) {
  let lastRequestStart = 0;
  return async function rateLimitedGet(
    /** @type {string} */ baseUrl,
    /** @type {string} */ key,
    /** @type {'dashboard' | 'rapidapi'} */ auth,
    /** @type {string} */ pathWithQuery,
  ) {
    const now = Date.now();
    if (lastRequestStart > 0) {
      const gap = now - lastRequestStart;
      const need = minIntervalMs - gap;
      if (need > 0) await sleep(need);
    }
    if (extraDelayMs > 0) await sleep(extraDelayMs);
    lastRequestStart = Date.now();
    return apiGet(baseUrl, key, auth, pathWithQuery);
  };
}

/**
 * @param {ReturnType<typeof createRateLimitedGet>} rateLimitedGet
 * @param {string} leagueId
 * @param {number} season
 */
async function fetchAllTeamsForLeague(rateLimitedGet, leagueId, season) {
  /** @type {{ name: string, logo: string }[]} */
  const teams = [];
  // API-Football v3: league+season returns all teams in one response. Do not send `page`
  // (the API returns: "The Page field do not exist.").
  const q = `/teams?league=${encodeURIComponent(leagueId)}&season=${season}`;
  const body = await rateLimitedGet(q);
  const chunk = Array.isArray(body.response) ? body.response : [];
  for (const row of chunk) {
    const t = row?.team;
    if (t?.name && t?.logo && String(t.logo).startsWith('http')) {
      teams.push({ name: String(t.name), logo: String(t.logo) });
    }
  }
  return teams;
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const merge = process.argv.includes('--merge');
  const allLeagues =
    process.argv.includes('--all-leagues') || envTruthy(process.env.API_FOOTBALL_ALL_LEAGUES);

  const key = process.env.API_FOOTBALL_KEY?.trim();
  if (!key) {
    console.error(
      'Set API_FOOTBALL_KEY in backend/.env (or export it). Get a key from https://www.api-football.com/',
    );
    process.exit(1);
  }

  const baseUrl =
    process.env.API_FOOTBALL_BASE_URL?.trim() || 'https://v3.football.api-sports.io';
  const authRaw = (process.env.API_FOOTBALL_AUTH || 'dashboard').toLowerCase();
  const auth = authRaw === 'rapidapi' ? 'rapidapi' : 'dashboard';
  const season = parseInt(
    process.env.API_FOOTBALL_SEASON || String(defaultSeasonYear()),
    10,
  );
  if (!Number.isFinite(season)) {
    console.error('Invalid API_FOOTBALL_SEASON');
    process.exit(1);
  }
  const maxRpm = parseInt(process.env.API_FOOTBALL_MAX_REQUESTS_PER_MINUTE || '10', 10);
  const minIntervalMs = minIntervalMsForRpm(Number.isFinite(maxRpm) && maxRpm > 0 ? maxRpm : 10);
  const extraDelayMs = Math.max(0, parseInt(process.env.API_FOOTBALL_DELAY_MS || '0', 10) || 0);
  const rateLimitedGet = createRateLimitedGet(minIntervalMs, extraDelayMs);
  const boundGet = (pathWithQuery) => rateLimitedGet(baseUrl, key, auth, pathWithQuery);

  /** @type {string[]} */
  let leagueIds;
  if (allLeagues) {
    console.error(`Discovering all league ids for season ${season} (GET /leagues)…`);
    const discovered = await discoverLeagueIdsForSeason(boundGet, season);
    const fromEnv = parseLeagueIdsFromEnvOnly();
    leagueIds = [...new Set([...discovered, ...fromEnv])].sort(
      (a, b) => Number(a) - Number(b),
    );
    console.error(
      `All-leagues mode: ${discovered.length} from API${fromEnv.length ? ` + ${fromEnv.length} from API_FOOTBALL_LEAGUE_IDS` : ''} → ${leagueIds.length} unique ids (each id costs one /teams call)`,
    );
    if (leagueIds.length === 0) {
      console.error(
        'WARN: /leagues returned no ids for this season; falling back to API_FOOTBALL_LEAGUE_IDS or built-in defaults.',
      );
      leagueIds = parseLeagueIds();
    }
  } else {
    leagueIds = parseLeagueIds();
  }

  console.error(
    `Rate limit: max ~${Math.floor(60_000 / minIntervalMs)} req/min (min ${minIntervalMs}ms between request starts${extraDelayMs ? ` + ${extraDelayMs}ms extra` : ''})`,
  );

  const clubsDoc = JSON.parse(fs.readFileSync(clubsPath, 'utf8'));
  const clubs = Array.isArray(clubsDoc.clubs) ? clubsDoc.clubs : [];
  if (clubs.length === 0) {
    console.error('clubs.json has no clubs array');
    process.exit(1);
  }

  /** @type {Map<string, { logo: string, apiName: string }>} */
  const byNameSlug = new Map();
  let leaguesOk = 0;
  let leaguesFail = 0;

  for (const lid of leagueIds) {
    try {
      const teams = await fetchAllTeamsForLeague(boundGet, lid, season);
      for (const { name, logo } of teams) {
        const k = slugify(name);
        if (!k) continue;
        if (!byNameSlug.has(k)) {
          byNameSlug.set(k, { logo, apiName: name });
        }
      }
      leaguesOk += 1;
      console.error(`league ${lid}: +${teams.length} team rows (unique name-keys total ${byNameSlug.size})`);
    } catch (e) {
      leaguesFail += 1;
      console.error(`league ${lid} FAILED:`, e instanceof Error ? e.message : e);
    }
  }

  /** @type {Record<string, string>} */
  const next = {};
  let matched = 0;
  let unmatched = 0;
  const unmatchedSamples = [];

  for (const c of clubs) {
    if (!c?.slug || !c?.name) continue;
    const k = slugify(c.name);
    const hit = k ? byNameSlug.get(k) : undefined;
    if (hit) {
      next[c.slug] = hit.logo;
      matched += 1;
    } else {
      unmatched += 1;
      if (unmatchedSamples.length < 25) {
        unmatchedSamples.push(`${c.slug} (${c.name})`);
      }
    }
  }

  let out = next;
  if (merge && fs.existsSync(outPath)) {
    const prev = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    if (prev && typeof prev === 'object' && !Array.isArray(prev)) {
      out = { ...prev, ...next };
    }
  }

  console.error(
    `Summary: leagues_ok=${leaguesOk} leagues_fail=${leaguesFail} season=${season} matched_clubs=${matched} unmatched_clubs=${unmatched} output_keys=${Object.keys(out).length}`,
  );
  if (unmatchedSamples.length > 0) {
    console.error('Sample unmatched (slugify(club.name) not in API name set):');
    for (const s of unmatchedSamples) console.error(' ', s);
  }

  if (dryRun) {
    console.error('Dry run: not writing crest-urls.json');
    return;
  }

  fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
  console.error('Wrote', outPath);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
