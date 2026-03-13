#!/usr/bin/env bash
set -e

# Deploy backend-prod: checkout prod, pull, deploy
# Usage: ./deploy-backend-prod.sh
# Run from project root or backend/

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$PROJECT_ROOT"

echo ">>> Checking out prod branch..."
git checkout prod

echo ">>> Pulling latest changes..."
git pull

echo ">>> Deploying backend-prod..."
docker compose build --no-cache backend-prod
docker compose up -d backend-prod

echo ""
echo ">>> Backend-prod deploy complete."
docker compose ps backend-prod
