-- Legacy pg_dump COPY lists omit "verificationCode" and newer nullable stream-gate columns.
-- Omitted NOT NULL columns must have a DEFAULT or COPY/restore fails.
ALTER TABLE "match_rooms"
ALTER COLUMN "verificationCode" SET DEFAULT (
  upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10))
);
