# League registration period – rollback and reapply

## Rollback (remove registration period columns)

From the **backend** directory:

```bash
pnpm run rollback:league-registration
```

Or with Prisma directly (from backend):

```bash
pnpm prisma db execute --schema prisma/schema.prisma --file prisma/scripts/rollback_league_registration_period.sql
```

This drops `registrationStartDate` and `registrationEndDate` from the `leagues` table.

## Reapply (add columns again)

After rollback, to add the columns back:

```bash
pnpm run reapply:league-registration
```

Or:

```bash
pnpm prisma db execute --schema prisma/schema.prisma --file prisma/scripts/reapply_league_registration_period.sql
```

Then regenerate the Prisma client and optionally re-seed:

```bash
pnpm prisma generate
pnpm prisma db seed
```

**Note:** The division seeder creates leagues by `name` + `divisionId` + `gameVersion`. If those leagues already exist, it skips them. To apply updated YAML (e.g. new registration dates), either seed on a fresh DB or delete existing leagues before running the seed.
