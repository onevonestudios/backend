import { PrismaClient, UserRole } from '@prisma/client';
import * as bcrypt from 'bcrypt';

type AdminSeedDef = {
  email: string;
  firstName: string;
  lastName: string;
  displayName: string;
};

export async function seedAdmin(prisma: PrismaClient) {
  console.log('🌱 Starting admin account seeder...');

  // Get admin credentials from environment variables or use defaults
  const adminPassword = process.env.ADMIN_PASSWORD || 'Admin123!@#';
  const adminsToSeed: AdminSeedDef[] = [
    {
      email: process.env.ADMIN_EMAIL || 'admin@onevonestudios.com',
      firstName: process.env.ADMIN_FIRST_NAME || 'Admin',
      lastName: process.env.ADMIN_LAST_NAME || 'User',
      displayName: process.env.ADMIN_DISPLAY_NAME || 'Administrator',
    },
    {
      email: 'chris-admin@onevonestudios.com',
      firstName: process.env.CHRIS_ADMIN_FIRST_NAME || 'Chris',
      lastName: process.env.CHRIS_ADMIN_LAST_NAME || 'Admin',
      displayName: process.env.CHRIS_ADMIN_DISPLAY_NAME || 'Chris (Admin)',
    },
  ];

  const passwordHash = await bcrypt.hash(adminPassword, 12);

  for (const def of adminsToSeed) {
    const existingAdmin = await prisma.user.findUnique({
      where: { email: def.email },
    });

    if (existingAdmin) {
      console.log(
        `⚠️  Admin account with email ${def.email} already exists. Skipping...`,
      );

      if (existingAdmin.role !== UserRole.SUPER_ADMIN) {
        await prisma.user.update({
          where: { id: existingAdmin.id },
          data: { role: UserRole.SUPER_ADMIN },
        });
        console.log(`✅ Updated existing user to SUPER_ADMIN role.`);
      }

      continue;
    }

    const admin = await prisma.user.create({
      data: {
        email: def.email,
        password: passwordHash,
        firstName: def.firstName,
        lastName: def.lastName,
        role: UserRole.SUPER_ADMIN,
        emailVerified: true,
        profile: {
          create: {
            displayName: def.displayName,
          },
        },
      },
      include: {
        profile: true,
      },
    });

    console.log('✅ Admin account created successfully!');
    console.log(`   Email: ${admin.email}`);
    console.log(`   Role: ${admin.role}`);
    console.log(`   Display Name: ${admin.profile?.displayName}`);
    console.log(`   ID: ${admin.id}`);
    console.log('');
  }

  console.log('⚠️  Please change the default password after first login!');
}
