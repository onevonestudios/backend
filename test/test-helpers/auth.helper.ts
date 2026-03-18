import { INestApplication } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../../src/database/prisma.service';
import { SkillTier, UserRole } from '@prisma/client';
import request from 'supertest';

export async function createVerifiedUserAndLogin(
  app: INestApplication,
  prisma: PrismaService,
  params: { email: string; password: string; displayName: string; role?: UserRole },
) {
  const { email, password, displayName, role } = params;

  const passwordHash = await bcrypt.hash(password, 12);

  const user = await prisma.user.create({
    data: {
      email,
      password: passwordHash,
      emailVerified: true,
      role: role ?? 'USER',
      profile: { create: { displayName } },
    },
    include: { profile: true },
  });

  const res = await request(app.getHttpServer())
    .post('/api/v1/auth/login')
    .send({ email, password });

  expect(res.status).toBe(200);

  const { accessToken, refreshToken, user: loggedInUser } = res.body.data;

  return { user, accessToken, refreshToken, loggedInUser };
}

export async function createAdminUserAndLogin(
  app: INestApplication,
  prisma: PrismaService,
  params: { email: string; password: string; displayName: string; role?: UserRole } ,
) {
  return createVerifiedUserAndLogin(app, prisma, { ...params, role: params.role ?? 'SUPER_ADMIN' });
}

export async function createUserWithSkillTier(
  prisma: PrismaService,
  params: { email: string; password: string; displayName: string; skillTier: SkillTier; gameVersion?: string },
) {
  const { email, password, displayName, skillTier, gameVersion } = params;

  const passwordHash = await bcrypt.hash(password, 12);
  const user = await prisma.user.create({
    data: {
      email,
      password: passwordHash,
      emailVerified: true,
      role: 'USER',
      profile: { create: { displayName } },
    },
    include: { profile: true },
  });

  await prisma.skillVerification.create({
    data: {
      userId: user.id,
      gameVersion: gameVersion ?? 'FC25',
      screenshotUrl: 'default-skill',
      status: 'APPROVED',
      skillTier,
      adminNotes: 'E2E test approved',
      reviewedAt: new Date(),
    },
  });

  return user;
}

