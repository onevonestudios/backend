"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const client_1 = require("@prisma/client");
const prisma = new client_1.PrismaClient();
async function main() {
    const activeGameVersion = await prisma.gameVersion.findFirst({
        where: { isActive: true },
        orderBy: { order: 'asc' },
    });
    const gameVersion = activeGameVersion?.code ?? 'FC25';
    const verifiedUsers = await prisma.user.findMany({
        where: {
            emailVerified: true,
            disabledAt: null,
        },
        select: {
            id: true,
            email: true,
            skillVerifications: {
                where: { status: 'APPROVED', skillTier: { not: null } },
                take: 1,
                select: { id: true },
            },
        },
    });
    const unranked = verifiedUsers.filter((u) => u.skillVerifications.length === 0);
    if (unranked.length === 0) {
        console.log('No unranked verified users found. Nothing to do.');
        return;
    }
    console.log(`Found ${unranked.length} verified user(s) with no skill tier. Assigning BEGINNER (${gameVersion})...`);
    let created = 0;
    for (const user of unranked) {
        await prisma.skillVerification.create({
            data: {
                userId: user.id,
                gameVersion,
                screenshotUrl: 'default-beginner',
                status: 'APPROVED',
                skillTier: 'BEGINNER',
                adminNotes: 'Default tier for verified users (script).',
                reviewedAt: new Date(),
            },
        });
        created++;
        console.log(`  ${user.email ?? user.id} -> BEGINNER`);
    }
    console.log(`\nDone. Created ${created} BEGINNER skill verification(s).`);
}
main()
    .catch((e) => {
    console.error(e);
    process.exit(1);
})
    .finally(() => prisma.$disconnect());
//# sourceMappingURL=set-unranked-verified-users-beginner.js.map