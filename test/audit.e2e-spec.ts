import request from 'supertest';
import { AuditAction } from '@prisma/client';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase } from './test-helpers/db.helper';
import { createAdminUserAndLogin, createVerifiedUserAndLogin } from './test-helpers/auth.helper';

describe('Audit (e2e)', () => {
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
    return `e2e+audit-${label}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  }

  async function asSuperAdmin(label: string) {
    return createAdminUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniqueEmail(label),
      password: 'Password!123',
      displayName: `AuditSudo_${label}`,
      role: 'SUPER_ADMIN',
    });
  }

  async function asAdmin(label: string) {
    // ADMIN does not have VIEW_AUDIT_LOG; use it for the 403 path.
    return createAdminUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniqueEmail(label),
      password: 'Password!123',
      displayName: `AuditAdm_${label}`,
      role: 'ADMIN',
    });
  }

  async function asUser(label: string) {
    return createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniqueEmail(label),
      password: 'Password!123',
      displayName: `AuditUsr_${label}`,
    });
  }

  async function seedAuditLog(actorId: string, action: AuditAction = AuditAction.USER_DISABLED) {
    return appInstance.prisma.auditLog.create({
      data: { actorId, action, entityType: 'TEST', entityId: 'noop' },
    });
  }

  // ---------------------------------------------------------------------------
  // GET /audit
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/audit', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer()).get('/api/v1/audit').expect(401);
    });

    it('Tier B: returns 403 for a normal USER', async () => {
      const user = await asUser('list-user-403');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/audit')
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .expect(403);
    });

    it('Tier B: returns 403 for ADMIN (lacks VIEW_AUDIT_LOG)', async () => {
      const admin = await asAdmin('list-admin-403');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/audit')
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .expect(403);
    });

    it('Tier A: SUPER_ADMIN gets paginated list with total + filters', async () => {
      const sudo = await asSuperAdmin('list-ok');
      await seedAuditLog(sudo.user.id);
      await seedAuditLog(sudo.user.id, AuditAction.LEAGUE_STATUS_CHANGED);

      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/audit')
        .query({ limit: '10', offset: '0' })
        .set({ Authorization: `Bearer ${sudo.accessToken}` })
        .expect(200);

      expect(res.body.status).toBe(true);
      expect(typeof res.body.data.total).toBe('number');
      expect(res.body.data.total).toBeGreaterThanOrEqual(2);
      expect(Array.isArray(res.body.data.data)).toBe(true);
      expect(res.body.data.data.length).toBeGreaterThanOrEqual(2);
      // actorDisplayName is hydrated by the service.
      for (const row of res.body.data.data) {
        expect(row.actorDisplayName).toBeTruthy();
      }

      // Filter by action narrows the result.
      const filtered = await request(appInstance.app.getHttpServer())
        .get('/api/v1/audit')
        .query({ action: AuditAction.LEAGUE_STATUS_CHANGED })
        .set({ Authorization: `Bearer ${sudo.accessToken}` })
        .expect(200);
      expect(filtered.body.data.data.every((r: any) => r.action === AuditAction.LEAGUE_STATUS_CHANGED)).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /audit/:id
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/audit/:id', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/audit/some-id')
        .expect(401);
    });

    it('Tier B: returns 403 for a normal USER', async () => {
      const user = await asUser('byid-user-403');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/audit/some-id')
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .expect(403);
    });

    it('Tier A: SUPER_ADMIN gets a single audit log by id', async () => {
      const sudo = await asSuperAdmin('byid-ok');
      const row = await seedAuditLog(sudo.user.id);

      const res = await request(appInstance.app.getHttpServer())
        .get(`/api/v1/audit/${row.id}`)
        .set({ Authorization: `Bearer ${sudo.accessToken}` })
        .expect(200);

      expect(res.body.status).toBe(true);
      expect(res.body.data.id).toBe(row.id);
      expect(res.body.data.actorId).toBe(sudo.user.id);
      expect(res.body.data.actorDisplayName).toBeTruthy();
    });

    it('Tier C: SUPER_ADMIN gets 404 for an unknown audit log id', async () => {
      const sudo = await asSuperAdmin('byid-404');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/audit/00000000-0000-0000-0000-000000000000')
        .set({ Authorization: `Bearer ${sudo.accessToken}` })
        .expect(404);
    });
  });
});
