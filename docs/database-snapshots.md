# Database snapshots (PostgreSQL)

Scripts in the backend capture and restore PostgreSQL data using `pg_dump` / `psql` / `pg_restore`. All commands below assume the **`backend`** working directory and a configured `DATABASE_URL` in `backend/.env`.

## Prerequisites

Install PostgreSQL client tools so `pg_dump`, `psql`, and `pg_restore` are on your `PATH` (for example on macOS: `brew install libpq` and follow Homebrew’s notes for linking).

## Creating a snapshot

```bash
npm run db:snapshot
```

Output directory: `backend/db/snapshots/`. Snapshot files are gitignored (except `.gitkeep`).

### Default: data only

By default, snapshots contain **data only** (no `CREATE TABLE`, enums, or indexes). That lets you:

1. Apply the current schema with Prisma migrations.
2. Load an older snapshot; rows still fit as long as new columns are nullable or have defaults.

If you add a **NOT NULL** column **without** a default, restoring an older snapshot into that schema can fail until you backfill or adjust the migration. For example, `match_rooms.verificationCode` has a PostgreSQL `DEFAULT` so older data-only dumps that omit that column still load after `prisma migrate deploy`.

### Snapshot options

Pass flags after `--` so npm forwards them to the script:

| Flag | Description |
|------|-------------|
| *(none)* | Data-only plain SQL → `db-data-snapshot-<timestamp>.sql` |
| `--schema` | Full dump (schema + data) → `db-snapshot-<timestamp>.sql` |
| `--custom` | Custom format (`.dump`) for `pg_restore` instead of plain SQL |
| `--clean` | With `--schema` and plain SQL: emit `DROP` before creates |
| `--column-inserts` | Plain SQL with `INSERT` and explicit column lists (larger/slower; extra portability). Not valid with `--custom`. |

Examples:

```bash
npm run db:snapshot
npm run db:snapshot -- --column-inserts
npm run db:snapshot -- --schema --clean
npm run db:snapshot -- --custom
```

## Restoring a snapshot

```bash
npm run db:restore -- db/snapshots/<file.sql-or.dump>
```

- **`.sql`**: restored with `psql`.
- **`.dump`**: restored with `pg_restore`.

Optional: wrap a plain SQL restore in a single transaction (all-or-nothing):

```bash
npm run db:restore -- db/snapshots/your-file.sql --single-transaction
```

### Typical workflow for a data-only snapshot

1. Ensure the database schema matches your branch (`npm run prisma:migrate:deploy` or `prisma migrate dev` as appropriate).
2. If you need a clean dataset, reset or truncate tables so you do not hit duplicate primary keys when reloading.
3. Run `db:restore` with the snapshot path.

### Full (`--schema`) snapshots

Full dumps pin the schema at dump time. After you change columns or tables, replaying an old full dump often conflicts with migrations. Prefer **data-only** snapshots for long-lived fixtures unless you intentionally want a frozen schema.

### Schema drift (COPY column lists)

`pg_dump` data-only plain SQL uses `COPY … (column1, column2, …)`. If the dump was taken from a database whose columns **do not match** your current migrations (for example experimental columns that were never merged, or a branch that added then removed fields), `psql` will error with **column "…" of relation "…" does not exist**. Fix by editing the snapshot’s `COPY` line to list only columns that exist after `prisma migrate deploy`, or take a new snapshot from a DB that matches this branch.

## Implementation reference

| Script | Path |
|--------|------|
| Snapshot | `backend/scripts/db-snapshot.ts` |
| Restore | `backend/scripts/db-restore.ts` |
| npm scripts | `backend/package.json` → `db:snapshot`, `db:restore` |
