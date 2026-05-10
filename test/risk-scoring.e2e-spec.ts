import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase } from './test-helpers/db.helper';
import { createAdminUserAndLogin, createVerifiedUserAndLogin } from './test-helpers/auth.helper';

const VALID_FACTOR_WEIGHTS: Record<string, number> = {
  DURATION_TOO_SHORT: 30,
  DURATION_TOO_LONG: 15,
  PROOF_QUALITY_INSUFFICIENT: 25,
  STREAM_INVALID: 40,
  OPPONENT_PATTERN: 20,
  SUBMISSION_DELAY: 15,
  HISTORICAL_FLAGS: 25,
  NEW_ACCOUNT: 10,
  DUPLICATE_MEDIA: 50,
  METADATA_MISMATCH: 35,
  STREAM_TITLE_MISMATCH: 40,
  SCORE_MONOTONICITY_VIOLATED: 80,
  STREAM_CONTENT_MISMATCH: 35,
  DUAL_STREAM_DIVERGENT: 75,
  OVERHEAD_ID_MISMATCH: 100,
  STREAM_VERIFICATION_MISSING: 30,
  SIDE_UNSET: 12,
  KIT_COLOR_CONFLICTS_DECLARED_SIDES: 18,
};

const VALID_THRESHOLD_DTO = {
  autoApproveMax: 30,
  softFlagMax: 50,
  hardFlagMax: 70,
  autoConfirmDelayMs: 86_400_000,
  factorWeights: VALID_FACTOR_WEIGHTS,
};

describe('RiskScoring (Anti-Cheat metrics) (e2e)', () => {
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
    return `e2e+rs-${label}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  }

  async function asAdmin(label: string) {
    return createAdminUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniqueEmail(label),
      password: 'Password!123',
      displayName: `RSAdm_${label}`,
      role: 'ADMIN',
    });
  }

  async function asUser(label: string) {
    return createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniqueEmail(label),
      password: 'Password!123',
      displayName: `RSUsr_${label}`,
    });
  }

  // ---------------------------------------------------------------------------
  // GET /admin/anti-cheat/metrics
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/admin/anti-cheat/metrics', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/anti-cheat/metrics')
        .expect(401);
    });

    it('Tier B: returns 403 for a normal USER', async () => {
      const user = await asUser('metrics-403');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/anti-cheat/metrics')
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .expect(403);
    });

    it('Tier A: ADMIN gets metrics object', async () => {
      const admin = await asAdmin('metrics-ok');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/anti-cheat/metrics')
        .query({ days: '7' })
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .expect(200);
      expect(res.body.status).toBe(true);
      expect(res.body.data).toBeDefined();
    });
  });

  // ---------------------------------------------------------------------------
  // GET /admin/anti-cheat/threshold/active
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/admin/anti-cheat/threshold/active', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/anti-cheat/threshold/active')
        .expect(401);
    });

    it('Tier B: returns 403 for a normal USER', async () => {
      const user = await asUser('thresh-active-403');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/anti-cheat/threshold/active')
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .expect(403);
    });

    it('Tier A: ADMIN gets the default threshold when no DB row exists yet', async () => {
      const admin = await asAdmin('thresh-active-ok');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/anti-cheat/threshold/active')
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .expect(200);
      expect(res.body.status).toBe(true);
      expect(res.body.data.id).toBeNull();
      expect(res.body.data.version).toBe(0);
      expect(res.body.data.isActive).toBe(false);
      expect(typeof res.body.data.factorWeights).toBe('object');
    });
  });

  // ---------------------------------------------------------------------------
  // PUT /admin/anti-cheat/threshold
  // ---------------------------------------------------------------------------

  describe('PUT /api/v1/admin/anti-cheat/threshold', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .put('/api/v1/admin/anti-cheat/threshold')
        .send(VALID_THRESHOLD_DTO)
        .expect(401);
    });

    it('Tier B: returns 403 for a normal USER', async () => {
      const user = await asUser('thresh-put-403');
      await request(appInstance.app.getHttpServer())
        .put('/api/v1/admin/anti-cheat/threshold')
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .send(VALID_THRESHOLD_DTO)
        .expect(403);
    });

    it('Tier A: ADMIN replaces the active config (creates v1, returns active config)', async () => {
      const admin = await asAdmin('thresh-put-ok');
      const res = await request(appInstance.app.getHttpServer())
        .put('/api/v1/admin/anti-cheat/threshold')
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .send(VALID_THRESHOLD_DTO)
        .expect(200);
      expect(res.body.status).toBe(true);
      expect(res.body.data.version).toBe(1);
      expect(res.body.data.isActive).toBe(true);
      expect(res.body.data.autoApproveMax).toBe(30);
    });

    it('Tier C: ADMIN gets 400 when factorWeights is missing required keys', async () => {
      const admin = await asAdmin('thresh-put-bad');
      await request(appInstance.app.getHttpServer())
        .put('/api/v1/admin/anti-cheat/threshold')
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .send({
          ...VALID_THRESHOLD_DTO,
          factorWeights: { DURATION_TOO_SHORT: 1 },
        })
        .expect(400);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /admin/anti-cheat/thresholds
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/admin/anti-cheat/thresholds', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/anti-cheat/thresholds')
        .expect(401);
    });

    it('Tier B: returns 403 for a normal USER', async () => {
      const user = await asUser('thresh-list-403');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/anti-cheat/thresholds')
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .expect(403);
    });

    it('Tier A: ADMIN gets the configs history (empty initially)', async () => {
      const admin = await asAdmin('thresh-list-ok');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/anti-cheat/thresholds')
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .expect(200);
      expect(res.body.status).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /admin/anti-cheat/thresholds/:version/stats  (note: controller reads ?version query)
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/admin/anti-cheat/thresholds/:version/stats', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/anti-cheat/thresholds/1/stats')
        .expect(401);
    });

    it('Tier B: returns 403 for a normal USER', async () => {
      const user = await asUser('stats-403');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/anti-cheat/thresholds/1/stats')
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .expect(403);
    });

    it('Tier A: ADMIN gets null payload when the requested version does not exist', async () => {
      const admin = await asAdmin('stats-ok');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/anti-cheat/thresholds/999/stats')
        .query({ version: '999' })
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .expect(200);
      expect(res.body.status).toBe(true);
      expect(res.body.data).toBeNull();
    });
  });

  // ---------------------------------------------------------------------------
  // GET /admin/anti-cheat/fraud-patterns
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/admin/anti-cheat/fraud-patterns', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/anti-cheat/fraud-patterns')
        .expect(401);
    });

    it('Tier B: returns 403 for a normal USER', async () => {
      const user = await asUser('fraud-403');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/anti-cheat/fraud-patterns')
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .expect(403);
    });

    it('Tier A: ADMIN gets the fraud-pattern envelope (collusion + winTrading arrays)', async () => {
      const admin = await asAdmin('fraud-ok');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/anti-cheat/fraud-patterns')
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .expect(200);
      expect(res.body.status).toBe(true);
      expect(res.body.data).toHaveProperty('collusion');
      expect(res.body.data).toHaveProperty('winTrading');
    });
  });
});
