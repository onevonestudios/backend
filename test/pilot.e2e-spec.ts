import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase } from './test-helpers/db.helper';
import { createAdminUserAndLogin, createVerifiedUserAndLogin } from './test-helpers/auth.helper';

describe('Pilot Applications (e2e)', () => {
  let appInstance: any;

  beforeAll(async () => {
    appInstance = await createTestApp();
  });

  beforeEach(async () => {
    await cleanDatabase(appInstance.prisma);
  });

  afterAll(async () => {
    await appInstance?.app?.close();
  });

  function uniqueEmail(label: string) {
    return `e2e+pilot-${label}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  }

  function validApplication(overrides: Partial<Record<string, unknown>> = {}) {
    return {
      fullName: 'Pilot Tester',
      email: uniqueEmail('app'),
      platform: 'pc',
      preferredVersion: 'fc26',
      skillLevel: 'intermediate',
      gamertag: 'PilotTag',
      country: 'United States',
      excitementNote: 'Excited to participate.',
      agreedToTerms: true,
      ...overrides,
    };
  }

  // ---------------------------------------------------------------------------
  // GET /pilot-applications/meta  (public)
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/pilot-applications/meta', () => {
    it('Tier A: returns countries, platforms and skill levels (no auth required)', async () => {
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/pilot-applications/meta')
        .expect(200);

      expect(res.body.status).toBe(true);
      expect(Array.isArray(res.body.data.countries)).toBe(true);
      expect(res.body.data.countries.length).toBeGreaterThan(0);
      expect(res.body.data.platforms).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ value: 'ps5' }),
          expect.objectContaining({ value: 'xbox' }),
          expect.objectContaining({ value: 'pc' }),
        ]),
      );
      expect(res.body.data.skillLevels).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ value: 'beginner' }),
          expect.objectContaining({ value: 'elite' }),
        ]),
      );
    });
  });

  // ---------------------------------------------------------------------------
  // POST /pilot-applications  (public, throttled)
  // ---------------------------------------------------------------------------

  describe('POST /api/v1/pilot-applications', () => {
    it('Tier A: accepts a valid application and returns the new id (no auth required)', async () => {
      const res = await request(appInstance.app.getHttpServer())
        .post('/api/v1/pilot-applications')
        .send(validApplication())
        .expect(201);
      expect(res.body.status).toBe(true);
      expect(typeof res.body.data.id).toBe('string');
    });

    it('Tier C: returns 400 when the email is invalid (class-validator)', async () => {
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/pilot-applications')
        .send(validApplication({ email: 'not-an-email' }))
        .expect(400);
    });

    it('Tier C: returns 400 when agreedToTerms is false (service guard)', async () => {
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/pilot-applications')
        .send(validApplication({ agreedToTerms: false }))
        .expect(400);
    });

    it('Tier C: returns 409 on duplicate email (unique violation surfaces as Conflict)', async () => {
      const email = uniqueEmail('dup');
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/pilot-applications')
        .send(validApplication({ email }))
        .expect(201);
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/pilot-applications')
        .send(validApplication({ email }))
        .expect(409);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /pilot-applications/admin
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/pilot-applications/admin', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/pilot-applications/admin')
        .expect(401);
    });

    it('Tier B: returns 403 for a normal USER (lacks VIEW_PILOT_APPLICATIONS)', async () => {
      const user = await createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
        email: uniqueEmail('admin-403'),
        password: 'Password!123',
        displayName: 'PilotUsr',
      });
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/pilot-applications/admin')
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .expect(403);
    });

    it('Tier A: ADMIN gets the paginated applications list, including the one we just created', async () => {
      // create a public application first
      const appEmail = uniqueEmail('admin-list');
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/pilot-applications')
        .send(validApplication({ email: appEmail, fullName: 'Listed Pilot' }))
        .expect(201);

      const admin = await createAdminUserAndLogin(appInstance.app, appInstance.prisma, {
        email: uniqueEmail('admin-list-admin'),
        password: 'Password!123',
        displayName: 'PilotAdm',
        role: 'ADMIN',
      });
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/pilot-applications/admin')
        .query({ page: '1', limit: '25' })
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .expect(200);

      expect(res.body.status).toBe(true);
      expect(res.body.data.total).toBeGreaterThanOrEqual(1);
      expect(res.body.data.items.find((i: { email: string }) => i.email === appEmail.toLowerCase())).toBeDefined();
    });
  });
});
