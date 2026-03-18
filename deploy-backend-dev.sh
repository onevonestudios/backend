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

cd "$SCRIPT_DIR"
echo ">>> Running e2e tests..."
bun run db:test:setup
bun run test:e2e:ci
bun run db:test:reset
cd "$PROJECT_ROOT"

echo ">>> Deploying backend-dev..."
# docker compose build --no-cache backend-dev
docker compose build backend-dev
docker compose up -d backend-dev

echo ""
echo ">>> Backend-dev deploy complete."
docker compose ps backend-dev
