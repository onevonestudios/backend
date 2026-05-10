import request from 'supertest';
import { NotificationType } from '@prisma/client';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase } from './test-helpers/db.helper';
import { createVerifiedUserAndLogin } from './test-helpers/auth.helper';

describe('Notifications (e2e)', () => {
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
    return `e2e+notif-${label}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  }

  async function createUserAndLogin(label: string) {
    return createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniqueEmail(label),
      password: 'Password!123',
      displayName: `Notif_${label}`,
    });
  }

  async function seedNotifications(userId: string, n: number, type: NotificationType = NotificationType.ANNOUNCEMENT) {
    const rows: { id: string }[] = [];
    for (let i = 0; i < n; i += 1) {
      const row = await appInstance.prisma.notification.create({
        data: {
          userId,
          type,
          title: `Notif ${i}`,
          body: `Body ${i}`,
        },
      });
      rows.push({ id: row.id });
    }
    return rows;
  }

  // ---------------------------------------------------------------------------
  // GET /notifications
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/notifications', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer()).get('/api/v1/notifications').expect(401);
    });

    it('Tier A: returns empty list for a fresh user', async () => {
      const me = await createUserAndLogin('list-empty');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/notifications')
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(200);

      expect(res.body.status).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data).toHaveLength(0);
    });

    it('Tier A: returns notifications scoped to the current user (no leakage)', async () => {
      const me = await createUserAndLogin('list-mine');
      const other = await createUserAndLogin('list-other');
      await seedNotifications(me.user.id, 3);
      await seedNotifications(other.user.id, 2);

      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/notifications')
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(200);

      expect(res.body.data).toHaveLength(3);
      for (const n of res.body.data) {
        expect(n.userId).toBe(me.user.id);
      }
    });

    it('Tier A/C: ?unreadOnly=true filters out read notifications and ?limit caps the result', async () => {
      const me = await createUserAndLogin('list-filter');
      const rows = await seedNotifications(me.user.id, 4);

      // Mark the first one read directly.
      await appInstance.prisma.notification.update({
        where: { id: rows[0].id },
        data: { readAt: new Date() },
      });

      const unread = await request(appInstance.app.getHttpServer())
        .get('/api/v1/notifications')
        .query({ unreadOnly: 'true' })
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(200);
      expect(unread.body.data).toHaveLength(3);

      const limited = await request(appInstance.app.getHttpServer())
        .get('/api/v1/notifications')
        .query({ limit: '2' })
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(200);
      expect(limited.body.data).toHaveLength(2);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /notifications/unread-count
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/notifications/unread-count', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/notifications/unread-count')
        .expect(401);
    });

    it('Tier A: returns 0 for a fresh user', async () => {
      const me = await createUserAndLogin('count-zero');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/notifications/unread-count')
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(200);
      expect(res.body.data).toBe(0);
    });

    it('Tier A: counts only unread notifications for the current user', async () => {
      const me = await createUserAndLogin('count-some');
      const other = await createUserAndLogin('count-other');
      const mineRows = await seedNotifications(me.user.id, 3);
      await seedNotifications(other.user.id, 5); // must not leak in

      // Mark one of mine as read.
      await appInstance.prisma.notification.update({
        where: { id: mineRows[0].id },
        data: { readAt: new Date() },
      });

      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/notifications/unread-count')
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(200);
      expect(res.body.data).toBe(2);
    });
  });

  // ---------------------------------------------------------------------------
  // PATCH /notifications/:id/read
  // ---------------------------------------------------------------------------

  describe('PATCH /api/v1/notifications/:id/read', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .patch('/api/v1/notifications/some-id/read')
        .expect(401);
    });

    it('Tier A: marks a notification as read (sets readAt)', async () => {
      const me = await createUserAndLogin('mark-happy');
      const [row] = await seedNotifications(me.user.id, 1);

      await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/notifications/${row.id}/read`)
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(200);

      const after = await appInstance.prisma.notification.findUnique({ where: { id: row.id } });
      expect(after?.readAt).not.toBeNull();
    });

    it('Tier C: silently no-ops when the notification belongs to another user (scoped updateMany)', async () => {
      const me = await createUserAndLogin('mark-foreign-me');
      const other = await createUserAndLogin('mark-foreign-other');
      const [foreign] = await seedNotifications(other.user.id, 1);

      await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/notifications/${foreign.id}/read`)
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(200);

      const after = await appInstance.prisma.notification.findUnique({ where: { id: foreign.id } });
      expect(after?.readAt).toBeNull();
    });

    it('Tier C: returns 200 for an unknown id (idempotent updateMany)', async () => {
      const me = await createUserAndLogin('mark-404');
      await request(appInstance.app.getHttpServer())
        .patch('/api/v1/notifications/00000000-0000-0000-0000-000000000000/read')
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(200);
    });
  });

  // ---------------------------------------------------------------------------
  // PATCH /notifications/read-all
  // ---------------------------------------------------------------------------

  describe('PATCH /api/v1/notifications/read-all', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .patch('/api/v1/notifications/read-all')
        .expect(401);
    });

    it('Tier A: marks all unread notifications for current user as read', async () => {
      const me = await createUserAndLogin('all-me');
      const other = await createUserAndLogin('all-other');
      await seedNotifications(me.user.id, 3);
      const [otherRow] = await seedNotifications(other.user.id, 1);

      await request(appInstance.app.getHttpServer())
        .patch('/api/v1/notifications/read-all')
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(200);

      const myUnread = await appInstance.prisma.notification.count({
        where: { userId: me.user.id, readAt: null },
      });
      expect(myUnread).toBe(0);

      const otherStill = await appInstance.prisma.notification.findUnique({ where: { id: otherRow.id } });
      expect(otherStill?.readAt).toBeNull();
    });
  });
});
