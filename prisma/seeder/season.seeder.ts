import {
  PrismaClient,
  LeagueStatus,
  SeasonPeriodStatus,
  SeasonStatus,
  SkillTier,
} from '@prisma/client';
import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';

const SKILL_TIERS: SkillTier[] = ['ELITE', 'ADVANCED', 'INTERMEDIATE', 'BEGINNER'];

interface TierEntryFee {
  entryFeeCoins: number;
  currency: string;
}

interface SeasonData {
  name: string;
  year: number;
  quarter: number;
  startDate: string;
  endDate: string;
  tierEntryFees?: Record<string, TierEntryFee>;
}

interface SeasonsYaml {
  seasons: SeasonData[];
}

export async function seedSeasons(prisma: PrismaClient) {
  console.log('🌱 Starting seasons seeder...');

  const dataPath = path.join(__dirname, 'seasons.yaml');
  if (!fs.existsSync(dataPath)) {
    console.log('⚠️  seasons.yaml not found. Skipping season seed.');
    return;
  }

  const fileContent = fs.readFileSync(dataPath, 'utf8');
  const data = yaml.load(fileContent) as SeasonsYaml;
  if (!data?.seasons || !Array.isArray(data.seasons)) {
    console.log('⚠️  Invalid seasons.yaml structure. Skipping.');
    return;
  }

  const divisions = await prisma.division.findMany({ orderBy: { order: 'asc' } });
  const activeGameVersions = await prisma.gameVersion
    .findMany({
      where: { isActive: true },
      orderBy: [{ order: 'asc' }, { code: 'asc' }],
      select: { code: true },
    })
    .then((rows) => rows.map((r) => r.code));
  if (divisions.length === 0) {
    console.log('⚠️  No divisions found. Run division seeder first. Skipping seasons.');
    return;
  }
  if (activeGameVersions.length === 0) {
    console.log('⚠️  No active game versions found. Run migration first. Skipping seasons.');
    return;
  }

  let created = 0;
  for (const dto of data.seasons) {
    const existing = await prisma.season.findUnique({
      where: { year_quarter: { year: dto.year, quarter: dto.quarter } },
    });
    if (existing) {
      console.log(`  ℹ️  Season ${dto.name} already exists. Skipping.`);
      continue;
    }

    const startDate = new Date(dto.startDate);
    const endDate = new Date(dto.endDate);
    const defaultFee = { entryFeeCoins: 0, currency: 'USD' };
    const tierFees = dto.tierEntryFees ?? {};

    const season = await prisma.season.create({
      data: {
        name: dto.name,
        year: dto.year,
        quarter: dto.quarter,
        startDate,
        endDate,
        status: SeasonPeriodStatus.DRAFT,
        tiers: {
          create: SKILL_TIERS.map((tier) => {
            const fee = tierFees[tier] ?? defaultFee;
            return {
              tier,
              entryFeeCoins: fee.entryFeeCoins,
              currency: fee.currency,
            };
          }),
        },
      },
      include: { tiers: true },
    });

    for (const seasonTier of season.tiers) {
      for (const division of divisions) {
        for (const gameVersion of activeGameVersions) {
          const name = `${season.name} - ${division.name} (${gameVersion})`;
          await prisma.league.create({
            data: {
              name,
              divisionId: division.id,
              seasonTierId: seasonTier.id,
              seasonId: season.id,
              tiers: [seasonTier.tier],
              gameVersion,
              seasonStartDate: startDate,
              seasonEndDate: endDate,
              status: LeagueStatus.DRAFT,
              maxPlayers: 20,
              leagueSeasons: {
                create: {
                  name: season.name,
                  startDate,
                  endDate,
                  status: SeasonStatus.UPCOMING,
                },
              },
            } as any,
          });
        }
      }
    }
    created++;
    console.log(`  ✅ Created season: ${dto.name} with tiers and division leagues (DRAFT).`);
  }

  console.log(`✅ Seasons seeder complete. Created ${created} season(s).`);
}
