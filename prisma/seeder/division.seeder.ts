import { PrismaClient } from '@prisma/client';
import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';

interface YamlData {
  leagues?: unknown[];
}

/**
 * Seeds divisions from YAML files under prisma/seeder/leagues/.
 * League rows inside YAML are ignored — leagues and league seasons are created via the season/admin flows, not seed.
 */
export async function seedDivisions(prisma: PrismaClient) {
  console.log(
    '🌱 Starting division seeder (divisions only; no leagues / LeagueSeason)...',
  );

  const leaguesDir = path.join(__dirname, 'leagues');

  if (!fs.existsSync(leaguesDir)) {
    console.log(
      `⚠️  Leagues directory not found at ${leaguesDir}. Skipping...`,
    );
    return;
  }

  const yamlFiles = fs
    .readdirSync(leaguesDir)
    .filter((file) => file.endsWith('.yaml') || file.endsWith('.yml'))
    .sort();

  if (yamlFiles.length === 0) {
    console.log('⚠️  No YAML files found in leagues directory. Skipping...');
    return;
  }

  let divisionsCreated = 0;

  for (const file of yamlFiles) {
    const filePath = path.join(leaguesDir, file);

    try {
      const divisionName = file
        .replace(/^\d+-/, '')
        .replace(/\.(yaml|yml)$/, '')
        .split('-')
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(' ');

      console.log(`\n📁 Processing ${file} -> Division: ${divisionName}`);

      const fileContent = fs.readFileSync(filePath, 'utf8');
      const data = yaml.load(fileContent) as YamlData | null;

      if (
        data?.leagues &&
        Array.isArray(data.leagues) &&
        data.leagues.length > 0
      ) {
        console.log(
          `  ℹ️  YAML contains ${data.leagues.length} league entr(y/ies); ignored (create leagues through seasons/admin).`,
        );
      }

      let division = await prisma.division.findUnique({
        where: { name: divisionName },
      });

      if (!division) {
        const orderMatch = file.match(/^(\d+)-/);
        const order = orderMatch ? parseInt(orderMatch[1], 10) : 999;

        division = await prisma.division.create({
          data: {
            name: divisionName,
            description: `Competitive leagues for ${divisionName.toLowerCase()} tier players`,
            order,
          },
        });
        divisionsCreated++;
        console.log(`✅ Created division: ${divisionName}`);
      } else {
        console.log(`ℹ️  Division already exists: ${divisionName}`);
      }
    } catch (error) {
      console.error(`❌ Error processing ${file}:`, error);
      continue;
    }
  }

  console.log(`\n✅ Division seeding complete!`);
  console.log(`   Divisions created: ${divisionsCreated}`);
}
