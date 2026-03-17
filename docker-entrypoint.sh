#!/bin/sh
set -e

echo "Running database migrations..."
bunx prisma migrate deploy

echo "Running database seed..."
bunx prisma db seed

echo "Starting application..."
exec "$@"
