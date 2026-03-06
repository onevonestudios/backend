#!/bin/sh
set -e

echo "Running database migrations..."
bunx prisma migrate dev

echo "Running database seed..."
bunx prisma db seed

echo "Starting application..."
exec "$@"
