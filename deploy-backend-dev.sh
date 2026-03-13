#!/usr/bin/env bash
set -e

# Deploy backend-dev: checkout dev, pull, deploy
# Usage: ./deploy-backend-dev.sh
# Run from project root or backend/

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$PROJECT_ROOT"

if git rev-parse --git-dir > /dev/null 2>&1; then
  echo ">>> Checking out dev branch..."
  git checkout dev
  echo ">>> Pulling latest changes..."
  git pull
else
  echo ">>> Not in a git repository, skipping checkout/pull"
fi

echo ">>> Deploying backend-dev..."
docker compose build --no-cache backend-dev
docker compose up -d backend-dev

echo ""
echo ">>> Backend-dev deploy complete."
docker compose ps backend-dev
