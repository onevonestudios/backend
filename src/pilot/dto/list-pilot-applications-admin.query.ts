import { Platform, SkillTier } from '@prisma/client';

function first(v: string | string[] | undefined): string | undefined {
  if (Array.isArray(v)) return v[0];
  return v;
}

export type PilotApplicationsAdminListParams = {
  page: number;
  limit: number;
  search?: string;
  country?: string;
  platform?: Platform;
  skillLevel?: SkillTier;
};

export function parsePilotApplicationsAdminQuery(
  query: Record<string, string | string[] | undefined>,
): PilotApplicationsAdminListParams {
  const raw = {
    page: first(query.page) ?? '1',
    limit: first(query.limit) ?? '25',
    search: first(query.search),
    country: first(query.country),
    platform: first(query.platform),
    skillLevel: first(query.skillLevel),
  };

  const page = Math.max(1, parseInt(raw.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(raw.limit, 10) || 25));

  let platform: Platform | undefined;
  if (raw.platform && raw.platform !== 'all') {
    const m: Record<string, Platform> = {
      ps5: Platform.PS5,
      xbox: Platform.XBOX,
      pc: Platform.PC,
    };
    platform = m[raw.platform];
  }

  let skillLevel: SkillTier | undefined;
  if (raw.skillLevel && raw.skillLevel !== 'all') {
    const m: Record<string, SkillTier> = {
      beginner: SkillTier.BEGINNER,
      intermediate: SkillTier.INTERMEDIATE,
      advanced: SkillTier.ADVANCED,
      elite: SkillTier.ELITE,
    };
    skillLevel = m[raw.skillLevel];
  }

  return {
    page,
    limit,
    search: raw.search?.trim() || undefined,
    country: raw.country && raw.country !== 'all' ? raw.country : undefined,
    platform,
    skillLevel,
  };
}
