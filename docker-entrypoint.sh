#!/bin/sh
set -e

echo "Running database migrations..."
npx prisma migrate reset

echo "Running database seed..."
npx prisma db seed

echo "Starting application..."
exec "$@"
