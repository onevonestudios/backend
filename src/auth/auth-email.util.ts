/**
 * Normalizes email for auth lookups and storage (trim + lowercase).
 * Aligns with how most providers (e.g. Gmail) treat addresses.
 */
export function normalizeAuthEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Case-insensitive match for PostgreSQL (Prisma `mode: 'insensitive'`). */
export function emailWhereInsensitive(email: string) {
  return { equals: normalizeAuthEmail(email), mode: 'insensitive' as const };
}
