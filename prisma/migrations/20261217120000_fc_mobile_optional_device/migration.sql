-- Keep the platform-link key non-null without assuming a device OS.
ALTER TYPE "Platform" ADD VALUE IF NOT EXISTS 'MOBILE';
