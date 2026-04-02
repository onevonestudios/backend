"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.GAME_VERSIONS = void 0;
exports.seedGameVersions = seedGameVersions;
exports.GAME_VERSIONS = [
    { code: 'FC25', name: 'FC 25', order: 0 },
    { code: 'FC26', name: 'FC 26', order: 1 },
];
async function seedGameVersions(prisma) {
    console.log('🌱 Seeding game versions...');
    for (const gv of exports.GAME_VERSIONS) {
        await prisma.gameVersion.upsert({
            where: { code: gv.code },
            update: { name: gv.name, order: gv.order, isActive: true },
            create: { code: gv.code, name: gv.name, order: gv.order, isActive: true },
        });
    }
    console.log('✅ Game versions: FC25, FC26');
}
//# sourceMappingURL=game-versions.seeder.js.map