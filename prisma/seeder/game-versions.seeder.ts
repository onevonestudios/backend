import { PrismaClient } from '@prisma/client';

/** Canonical FC titles referenced by leagues, platform links, and Champions League. */
export const GAME_VERSIONS = [
  { code: 'FC25', name: 'FC 25', order: 0 },
  { code: 'FC26', name: 'FC 26', order: 1 },
] as const;

export async function seedGameVersions(prisma: PrismaClient): Promise<void> {
  console.log('🌱 Seeding game versions...');
  for (const gv of GAME_VERSIONS) {
    await prisma.gameVersion.upsert({
      where: { code: gv.code },
      update: { name: gv.name, order: gv.order, isActive: true },
      create: { code: gv.code, name: gv.name, order: gv.order, isActive: true },
    });
  }
  console.log('✅ Game versions: FC25, FC26');
}
