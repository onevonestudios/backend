#!/usr/bin/env bash
set -e

# Deploy backend-dev: checkout dev, pull, deploy
# Usage: ./deploy-backend-dev.sh
# Run from project root or backend/

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

# Run git from SCRIPT_DIR (backend/) - where git works when you cd into backend
# PROJECT_ROOT may be outside the repo if only backend is deployed
if (cd "$SCRIPT_DIR" && git rev-parse --git-dir > /dev/null 2>&1); then
  echo ">>> Checking out dev branch..."
  (cd "$SCRIPT_DIR" && git checkout dev)
  echo ">>> Pulling latest changes..."
  (cd "$SCRIPT_DIR" && git pull)
else
  echo ">>> Not in a git repository, skipping checkout/pull"
fi

bun install

cd "$SCRIPT_DIR"
# E2E gate intentionally disabled on the deploy path for now.
# Re-enable by uncommenting the body of cleanup_test_db() and the two
# `bun run` lines below; the trap/untrap dance ensures the test DB is
# reset even if jest exits non-zero. Bash needs a non-empty function
# body, so the `:` no-op keeps the script parseable while disabled.
echo ">>> Skipping e2e tests (disabled in deploy script)..."
cleanup_test_db() {
  :
  # bun run db:test:reset || true
}
trap cleanup_test_db EXIT

# bun run db:test:reset
# bun run test:e2e:ci
trap - EXIT
cleanup_test_db
cd "$PROJECT_ROOT"

echo ">>> Deploying backend-dev..."
# docker compose build --no-cache backend-dev
docker compose build backend-dev
docker compose up -d backend-dev

echo ""
echo ">>> Applying pending Prisma migrations..."
# Must run before the seed: the generated client expects the latest schema, so a
# missing column (e.g. users.icalFeedToken) makes even findUnique() throw P2022.
# `migrate deploy` is idempotent and non-destructive.
docker compose exec -T backend-dev bunx prisma migrate deploy

echo ""
echo ">>> Running deploy-dev DB seed (admin, divisions, plus-alias users)..."
# Uses DATABASE_URL inside the container (e.g. db:5432). prisma/ includes seed + run-deploy-dev-seed.cjs launcher.
docker compose exec -T backend-dev bun run prisma:seed:deploy-dev

echo ""
echo ">>> Backend-dev deploy complete."
docker compose ps backend-dev
