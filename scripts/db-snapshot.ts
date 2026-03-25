/**
 * Dumps the database using pg_dump.
 *
 * Run from backend: npm run db:snapshot
 *
 * Default is **data only** (no CREATE TABLE, etc.). Restore against a DB that
 * already matches your current Prisma migrations; new columns should be
 * nullable or have defaults, or restore will fail for those tables.
 *
 * **pg_dump warning: circular FK on `champions_league_matches`**
 * Bracket rows reference each other via `nextMatchId` (self-FK). PostgreSQL
 * warns that a plain data-only restore order might violate FK checks. The dump
 * file is still fine. To restore data-only SQL safely:
 *
 *   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -c "SET session_replication_role = replica;" -f snapshot.sql -c "SET session_replication_role = DEFAULT;"
 *
 * (`session_replication_role = replica` disables triggers and FK checks for the session.)
 *
 * Options:
 *   --schema          Include schema + data (full dump; breaks across additive migrations)
 *   --custom          Custom format (.dump) for pg_restore instead of plain .sql
 *   --clean           With --schema + plain SQL: DROP before CREATE
 *   --column-inserts  Plain SQL only: INSERTs with column lists (larger/slower; max portability)
 */
import { spawn } from 'child_process';
import { config } from 'dotenv';
import { existsSync, mkdirSync } from 'fs';
import { join } from 'path';

const backendRoot = join(__dirname, '..');
const envPath = join(backendRoot, '.env');
if (existsSync(envPath)) config({ path: envPath });

/** Known benign noise when `champions_league_matches.nextMatchId` self-FKs exist (see file header). */
function filterBenignPgDumpStderr(raw: string): string {
  const lines = raw.split(/\r?\n/);
  const drop = new Set([
    'pg_dump: warning: there are circular foreign-key constraints on this table:',
    'pg_dump: detail: champions_league_matches',
    'pg_dump: hint: You might not be able to restore the dump without using --disable-triggers or temporarily dropping the constraints.',
    'pg_dump: hint: Consider using a full dump instead of a --data-only dump to avoid this problem.',
  ]);
  const kept = lines.filter((line) => line.length > 0 && !drop.has(line.trimEnd()));
  return kept.join('\n').trimEnd();
}

function runPgDump(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const stderrChunks: Buffer[] = [];
    const child = spawn('pg_dump', args, {
      stdio: ['ignore', 'inherit', 'pipe'],
      env: process.env,
    });
    child.stderr?.on('data', (chunk: Buffer) => stderrChunks.push(chunk));
    child.on('error', (err) => {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        reject(
          new Error(
            'pg_dump not found. Install PostgreSQL client tools (e.g. brew install libpq && brew link --force libpq).',
          ),
        );
      } else {
        reject(err);
      }
    });
    child.on('close', (code) => {
      const stderr = Buffer.concat(stderrChunks).toString('utf8');
      const filtered = filterBenignPgDumpStderr(stderr);
      if (code === 0) {
        if (filtered.length > 0) {
          console.error(filtered);
        }
        resolve();
      } else {
        reject(new Error(`pg_dump exited with code ${code}${stderr ? `\n${stderr}` : ''}`));
      }
    });
  });
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error(
      'DATABASE_URL is not set. Configure backend/.env or export DATABASE_URL.',
    );
    process.exit(1);
  }

  const includeSchema = process.argv.includes('--schema');
  const useCustom = process.argv.includes('--custom');
  const useClean =
    includeSchema &&
    process.argv.includes('--clean') &&
    !useCustom;
  const columnInserts =
    process.argv.includes('--column-inserts') && !useCustom;

  if (process.argv.includes('--column-inserts') && useCustom) {
    console.error('--column-inserts is only valid for plain SQL (omit --custom).');
    process.exit(1);
  }

  const outDir = join(backendRoot, 'db', 'snapshots');
  mkdirSync(outDir, { recursive: true });

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const ext = useCustom ? 'dump' : 'sql';
  const prefix = includeSchema ? 'db-snapshot' : 'db-data-snapshot';
  const outfile = join(outDir, `${prefix}-${stamp}.${ext}`);

  const args = [
    `--dbname=${databaseUrl}`,
    '--no-owner',
    '--no-acl',
    '--file',
    outfile,
  ];

  if (!includeSchema) {
    args.push('--data-only');
  }
  if (useCustom) {
    args.unshift('--format=custom');
  } else if (useClean) {
    args.push('--clean', '--if-exists');
  }
  if (columnInserts) {
    args.push('--column-inserts');
  }

  await runPgDump(args);
  console.log(`Snapshot written: ${outfile}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
