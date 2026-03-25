import { INestApplication } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../../src/database/prisma.service';
import { SkillTier, UserRole } from '@prisma/client';
import request from 'supertest';

const TIER_FLOORS: Record<SkillTier, number> = {
  BEGINNER: 0,
  INTERMEDIATE: 201,
  ADVANCED: 501,
  ELITE: 1501,
  CHAMPIONS: 1501,
};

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
      skillTier,
      rankPointsTotal: TIER_FLOORS[skillTier],
      rankPointsAdjustment: TIER_FLOORS[skillTier],
      profile: { create: { displayName } },
    },
    include: { profile: true },
  });

  return user;
}

