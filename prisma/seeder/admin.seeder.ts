import { PrismaClient, UserRole } from '@prisma/client';
import * as bcrypt from 'bcrypt';

export async function seedAdmin(prisma: PrismaClient) {
  console.log('🌱 Starting admin account seeder...');

  // Get admin credentials from environment variables or use defaults
  const adminEmail = process.env.ADMIN_EMAIL || 'admin@onevonestudios.com';
  const adminPassword = process.env.ADMIN_PASSWORD || 'Admin123!@#';
  const adminFirstName = process.env.ADMIN_FIRST_NAME || 'Admin';
  const adminLastName = process.env.ADMIN_LAST_NAME || 'User';
  const adminDisplayName = process.env.ADMIN_DISPLAY_NAME || 'Administrator';

  // Check if admin already exists
  const existingAdmin = await prisma.user.findUnique({
    where: { email: adminEmail },
  });

  if (existingAdmin) {
    console.log(`⚠️  Admin account with email ${adminEmail} already exists. Skipping...`);
    
    // Update role if it's not SUPER_ADMIN
    if (existingAdmin.role !== UserRole.SUPER_ADMIN) {
      await prisma.user.update({
        where: { id: existingAdmin.id },
        data: { role: UserRole.SUPER_ADMIN },
      });
      console.log(`✅ Updated existing user to SUPER_ADMIN role.`);
    }
    
    return;
  }

  // Hash password
  const passwordHash = await bcrypt.hash(adminPassword, 12);

  // Create admin user with profile
  const admin = await prisma.user.create({
    data: {
      email: adminEmail,
      password: passwordHash,
      firstName: adminFirstName,
      lastName: adminLastName,
      role: UserRole.SUPER_ADMIN,
      emailVerified: true, // Admin accounts are pre-verified
      profile: {
        create: {
          displayName: adminDisplayName,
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
  console.log('⚠️  Please change the default password after first login!');
}

