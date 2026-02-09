const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

async function createSkillVerification() {
    try {
        // Find the test user
        const user = await prisma.user.findUnique({
            where: { email: 'testuser123@example.com' },
        });

        if (!user) {
            console.error('User not found');
            process.exit(1);
        }

        console.log('Found user:', user.id);

        // Check if verifications already exist
        const existing = await prisma.skillVerification.findMany({
            where: { userId: user.id },
        });

        if (existing.length > 0) {
            console.log('Skill verifications already exist for this user:');
            existing.forEach(v => {
                console.log(`  - ${v.gameVersion}: ${v.skillTier} (${v.status})`);
            });
            console.log('\nDeleting existing verifications...');
            await prisma.skillVerification.deleteMany({
                where: { userId: user.id },
            });
        }

        // Create a BEGINNER skill verification (approved) for FC25
        const beginnerVerification = await prisma.skillVerification.create({
            data: {
                userId: user.id,
                gameVersion: 'FC25',
                screenshotUrl: 'https://placeholder.com/beginner-verification.png',
                status: 'APPROVED',
                skillTier: 'BEGINNER',
                adminNotes: 'Auto-approved for testing',
                reviewedAt: new Date(),
            },
        });

        console.log('\n✅ Created BEGINNER verification for FC25:', beginnerVerification.id);

        // Create an INTERMEDIATE skill verification (approved) for FC26
        const intermediateVerification = await prisma.skillVerification.create({
            data: {
                userId: user.id,
                gameVersion: 'FC26',
                screenshotUrl: 'https://placeholder.com/intermediate-verification.png',
                status: 'APPROVED',
                skillTier: 'INTERMEDIATE',
                adminNotes: 'Auto-approved for testing',
                reviewedAt: new Date(),
            },
        });

        console.log('✅ Created INTERMEDIATE verification for FC26:', intermediateVerification.id);

        console.log('\n🎉 Successfully created skill verifications for test user!');
        console.log('User can now join:');
        console.log('  - BEGINNER leagues (FC25)');
        console.log('  - INTERMEDIATE leagues (FC26)');
    } catch (error) {
        console.error('❌ Error:', error.message);
        process.exit(1);
    } finally {
        await prisma.$disconnect();
    }
}

createSkillVerification();
