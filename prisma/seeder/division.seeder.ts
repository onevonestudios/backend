import { PrismaClient, SkillTier, GameVersion, Platform, LeagueStatus, SeasonStatus, TierType } from '@prisma/client';
import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';

interface LeagueData {
  name: string;
  tiers: SkillTier[]; // Must be an array (max 2 tiers)
  gameVersion: GameVersion;
  platform?: Platform; // Optional - if not provided, league is available to all platforms
  seasonStartDate: string;
  seasonEndDate: string;
  registrationStartDate?: string; // Optional - before this, registration is not open
  registrationEndDate?: string; // Optional - after this, registration is closed
  status: LeagueStatus;
  maxPlayers: number;
  description?: string;
}

interface YamlData {
  leagues: LeagueData[];
}

/**
 * Get season name based on date (format: Q1 - 2026)
 */
function getSeasonName(date: Date): string {
  const month = date.getMonth() + 1; // getMonth() returns 0-11
  const year = date.getFullYear();
  
  // Determine quarter based on month
  let quarter: number;
  if (month >= 1 && month <= 3) {
    quarter = 1;
  } else if (month >= 4 && month <= 6) {
    quarter = 2;
  } else if (month >= 7 && month <= 9) {
    quarter = 3;
  } else {
    quarter = 4;
  }
  
  return `Q${quarter} - ${year}`;
}

const DIVISION_NAME_TO_TIER_TYPE: Record<string, TierType> = {
  Premier: 'PREMIER',
  Conference: 'CONFERENCE',
  Regional: 'REGIONAL',
  Academy: 'ACADEMY',
};

export async function seedDivisions(prisma: PrismaClient) {
  console.log('🌱 Starting division and league seeder...');

  const leaguesDir = path.join(__dirname, 'leagues');
  
  // Check if leagues directory exists
  if (!fs.existsSync(leaguesDir)) {
    console.log(`⚠️  Leagues directory not found at ${leaguesDir}. Skipping...`);
    return;
  }

  // Get all YAML files sorted by filename
  const yamlFiles = fs.readdirSync(leaguesDir)
    .filter(file => file.endsWith('.yaml') || file.endsWith('.yml'))
    .sort();

  if (yamlFiles.length === 0) {
    console.log('⚠️  No YAML files found in leagues directory. Skipping...');
    return;
  }

  let divisionsCreated = 0;
  let leaguesCreated = 0;

  for (const file of yamlFiles) {
    const filePath = path.join(leaguesDir, file);
    
    try {
      // Extract division name from filename (e.g., "01-premier.yaml" -> "Premier")
      const divisionName = file
        .replace(/^\d+-/, '') // Remove leading numbers and dash
        .replace(/\.(yaml|yml)$/, '') // Remove extension
        .split('-')
        .map(word => word.charAt(0).toUpperCase() + word.slice(1))
        .join(' ');

      console.log(`\n📁 Processing ${file} -> Division: ${divisionName}`);

      // Read and parse YAML file
      const fileContent = fs.readFileSync(filePath, 'utf8');
      const data = yaml.load(fileContent) as YamlData;

      if (!data || !data.leagues || !Array.isArray(data.leagues)) {
        console.log(`⚠️  Invalid YAML structure in ${file}. Skipping...`);
        continue;
      }

      // Find or create division
      let division = await prisma.division.findUnique({
        where: { name: divisionName },
      });

      if (!division) {
        // Determine order based on filename prefix (01, 02, etc.)
        const orderMatch = file.match(/^(\d+)-/);
        const order = orderMatch ? parseInt(orderMatch[1], 10) : 999;

        division = await prisma.division.create({
          data: {
            name: divisionName,
            description: `${divisionName} Division - Competitive leagues for ${divisionName.toLowerCase()} tier players`,
            order,
          },
        });
        divisionsCreated++;
        console.log(`✅ Created division: ${divisionName}`);
      } else {
        console.log(`ℹ️  Division already exists: ${divisionName}`);
      }

      // Create leagues for this division (only 5 leagues, no platform restrictions)
      for (const leagueData of data.leagues) {
        // Check if league already exists (by name, gameVersion, and division)
        const existingLeague = await prisma.league.findFirst({
          where: {
            name: leagueData.name,
            divisionId: division.id,
            gameVersion: leagueData.gameVersion,
          },
        });

        if (existingLeague) {
          console.log(`  ⚠️  League "${leagueData.name}" (${leagueData.gameVersion}) already exists. Skipping...`);
          continue;
        }

        // Validate and limit tiers array (max 2)
        if (!Array.isArray(leagueData.tiers) || leagueData.tiers.length === 0) {
          console.log(`  ⚠️  League "${leagueData.name}" must have at least one tier. Skipping...`);
          continue;
        }

        const tiersArray = leagueData.tiers.slice(0, 2); // Ensure max 2 tiers

        // Create league with season (no platform restriction - platform field omitted for all-platform leagues)
        const tierType = DIVISION_NAME_TO_TIER_TYPE[divisionName];
        const leagueDataToCreate: any = {
          name: leagueData.name,
          divisionId: division.id,
          ...(tierType != null && { tierType }),
          tiers: tiersArray,
          gameVersion: leagueData.gameVersion,
          seasonStartDate: new Date(leagueData.seasonStartDate),
          seasonEndDate: new Date(leagueData.seasonEndDate),
          registrationStartDate: leagueData.registrationStartDate ? new Date(leagueData.registrationStartDate) : undefined,
          registrationEndDate: leagueData.registrationEndDate ? new Date(leagueData.registrationEndDate) : undefined,
          status: leagueData.status,
          maxPlayers: leagueData.maxPlayers,
          description: leagueData.description,
          leagueSeasons: {
            create: {
              name: getSeasonName(new Date(leagueData.seasonStartDate)),
              startDate: new Date(leagueData.seasonStartDate),
              endDate: new Date(leagueData.seasonEndDate),
              status: SeasonStatus.UPCOMING,
            },
          },
        };

        // Only include platform if specified (otherwise null = all platforms)
        if (leagueData.platform) {
          leagueDataToCreate.platform = leagueData.platform;
        }

        const league = await prisma.league.create({
          data: leagueDataToCreate,
        });

        leaguesCreated++;
        console.log(`  ✅ Created league: ${leagueData.name} (All Platforms, ${leagueData.gameVersion})`);
      }
    } catch (error) {
      console.error(`❌ Error processing ${file}:`, error);
      continue;
    }
  }

  console.log(`\n✅ Seeding complete!`);
  console.log(`   Divisions created: ${divisionsCreated}`);
  console.log(`   Leagues created: ${leaguesCreated}`);
}

