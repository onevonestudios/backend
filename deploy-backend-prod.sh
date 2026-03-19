#!/usr/bin/env bash
set -e

# Deploy backend-prod: checkout prod, pull, deploy
# Usage: ./deploy-backend-prod.sh
# Run from project root or backend/

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

# Run git from SCRIPT_DIR (backend/) - where git works when you cd into backend
# PROJECT_ROOT may be outside the repo if only backend is deployed
if (cd "$SCRIPT_DIR" && git rev-parse --git-dir > /dev/null 2>&1); then
  echo ">>> Checking out prod branch..."
  (cd "$SCRIPT_DIR" && git checkout main)
  echo ">>> Pulling latest changes..."
  (cd "$SCRIPT_DIR" && git pull)
else
  echo ">>> Not in a git repository, skipping checkout/pull"
fi

cd "$SCRIPT_DIR"
echo ">>> Running e2e tests..."
cleanup_test_db() {
  bun run db:test:reset || true
}
trap cleanup_test_db EXIT

echo ">>> Generating Prisma client..."
bun run prisma:generate

bun run db:test:reset
bun run test:e2e:ci
trap - EXIT
cleanup_test_db
cd "$PROJECT_ROOT"

echo ">>> Deploying backend-prod..."
# docker compose build --no-cache backend-prod
docker compose build backend-prod
docker compose up -d backend-prod

echo ""
echo ">>> Backend-prod deploy complete."
docker compose ps backend-prod
