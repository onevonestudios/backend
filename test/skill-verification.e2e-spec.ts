import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase, seedCoreForLeaguesAndSeasons } from './test-helpers/db.helper';
import { createAdminUserAndLogin, createVerifiedUserAndLogin } from './test-helpers/auth.helper';

describe('Skill Verification (e2e)', () => {
  let appInstance: any;

  beforeAll(async () => {
    appInstance = await createTestApp();
  });

  beforeEach(async () => {
    await cleanDatabase(appInstance.prisma);
    await seedCoreForLeaguesAndSeasons(appInstance.prisma);
  });

  afterAll(async () => {
    await appInstance?.app?.close();
  });

  it('allows only one lifetime user-submitted verification request', async () => {
    const user = await createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email: `e2e+verify-user-${Date.now()}@example.com`,
      password: 'Password!123',
      displayName: 'Verify Once User',
    });

    const screenshotBuffer = Buffer.from('fake-verification-image');

    await request(appInstance.app.getHttpServer())
      .post('/api/v1/skill-verification/submit')
      .set({ Authorization: `Bearer ${user.accessToken}` })
      .field('gameVersion', 'FC25')
      .attach('screenshot', screenshotBuffer, { filename: 'verify.png', contentType: 'image/png' })
      .expect(201);

    const secondAttempt = await request(appInstance.app.getHttpServer())
      .post('/api/v1/skill-verification/submit')
      .set({ Authorization: `Bearer ${user.accessToken}` })
      .field('gameVersion', 'FC26')
      .attach('screenshot', screenshotBuffer, { filename: 'verify-2.png', contentType: 'image/png' })
      .expect(400);

    expect(secondAttempt.body.message).toContain('only submit a skill verification request once');
  });

  it('lets admins approve a one-time request with explicit rank points', async () => {
    const admin = await createAdminUserAndLogin(appInstance.app, appInstance.prisma, {
      email: `e2e+verify-admin-${Date.now()}@example.com`,
      password: 'Password!123',
      displayName: 'Verification Admin',
    });
    const user = await createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email: `e2e+verify-approved-${Date.now()}@example.com`,
      password: 'Password!123',
      displayName: 'Verification Player',
    });

    const submitRes = await request(appInstance.app.getHttpServer())
      .post('/api/v1/skill-verification/submit')
      .set({ Authorization: `Bearer ${user.accessToken}` })
      .field('gameVersion', 'FC25')
      .attach('screenshot', Buffer.from('rank-seed-image'), { filename: 'seed.png', contentType: 'image/png' })
      .expect(201);

    await request(appInstance.app.getHttpServer())
      .put(`/api/v1/skill-verification/${submitRes.body.data.id}/review`)
      .set({ Authorization: `Bearer ${admin.accessToken}` })
      .send({
        status: 'APPROVED',
        skillTier: 'ADVANCED',
        rankPoints: 700,
      })
      .expect(200);

    const updatedUser = await appInstance.prisma.user.findUnique({
      where: { id: user.user.id },
      select: { skillTier: true, rankPointsTotal: true, rankPointsAdjustment: true },
    });

    expect(updatedUser?.skillTier).toBe('ADVANCED');
    expect(updatedUser?.rankPointsTotal).toBe(700);
    expect(updatedUser?.rankPointsAdjustment).toBe(700);
  });
});
