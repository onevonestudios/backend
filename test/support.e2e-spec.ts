import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase } from './test-helpers/db.helper';
import { createAdminUserAndLogin, createVerifiedUserAndLogin } from './test-helpers/auth.helper';

describe('Support (e2e)', () => {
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
    return `e2e+sup-${label}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  }

  async function asUser(label: string) {
    return createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniqueEmail(label),
      password: 'Password!123',
      displayName: `SupUsr_${label}`,
    });
  }

  async function asAdmin(label: string) {
    return createAdminUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniqueEmail(label),
      password: 'Password!123',
      displayName: `SupAdm_${label}`,
      role: 'ADMIN',
    });
  }

  // ---------------------------------------------------------------------------
  // GET /support/conversation
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/support/conversation', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/support/conversation')
        .expect(401);
    });

    it('Tier A: returns null for a user with no conversation yet', async () => {
      const me = await asUser('conv-null');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/support/conversation')
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(200);
      expect(res.body.status).toBe(true);
      expect(res.body.data).toBeNull();
    });
  });

  // ---------------------------------------------------------------------------
  // POST /support/conversation/messages
  // ---------------------------------------------------------------------------

  describe('POST /api/v1/support/conversation/messages', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/support/conversation/messages')
        .send({ body: 'hi' })
        .expect(401);
    });

    it('Tier A: creates a conversation on first message and returns it with the message attached', async () => {
      const me = await asUser('msg-happy');
      const auth = { Authorization: `Bearer ${me.accessToken}` };

      const res = await request(appInstance.app.getHttpServer())
        .post('/api/v1/support/conversation/messages')
        .set(auth)
        .send({ body: 'I need help with verification.' })
        .expect(201);

      expect(res.body.status).toBe(true);
      expect(res.body.data.userId).toBe(me.user.id);
      expect(res.body.data.status).toBe('OPEN');
      expect(res.body.data.messages).toHaveLength(1);
      expect(res.body.data.messages[0].body).toBe('I need help with verification.');
      expect(res.body.data.messages[0].isFromStaff).toBe(false);

      // GET /conversation now returns the same conversation.
      const get = await request(appInstance.app.getHttpServer())
        .get('/api/v1/support/conversation')
        .set(auth)
        .expect(200);
      expect(get.body.data?.id).toBe(res.body.data.id);
    });

    it('Tier C: returns 400 with a structured error when body is empty (ZodError mapped by global filter)', async () => {
      const me = await asUser('msg-empty');
      const res = await request(appInstance.app.getHttpServer())
        .post('/api/v1/support/conversation/messages')
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .send({ body: '' })
        .expect(400);
      expect(Array.isArray(res.body.errors)).toBe(true);
      expect(res.body.errors.some((e: { path: string }) => e.path === 'body')).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /support/conversations  (admin)
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/support/conversations', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/support/conversations')
        .expect(401);
    });

    it('Tier B: returns 403 for a normal USER', async () => {
      const user = await asUser('list-403');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/support/conversations')
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .expect(403);
    });

    it('Tier A: ADMIN gets paginated conversations (sees the user one created above)', async () => {
      const me = await asUser('list-author');
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/support/conversation/messages')
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .send({ body: 'Hi support' })
        .expect(201);

      const admin = await asAdmin('list-ok');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/support/conversations')
        .query({ page: '1', limit: '20' })
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .expect(200);

      expect(res.body.status).toBe(true);
      expect(res.body.data.total).toBeGreaterThanOrEqual(1);
      expect(res.body.data.items.length).toBeGreaterThanOrEqual(1);
      expect(res.body.data.items[0].lastMessagePreview).toMatch(/Hi support/);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /support/conversations/:id  (admin)
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/support/conversations/:id', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/support/conversations/some-id')
        .expect(401);
    });

    it('Tier B: returns 403 for a normal USER', async () => {
      const user = await asUser('byid-403');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/support/conversations/some-id')
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .expect(403);
    });

    it('Tier C: ADMIN gets 404 for an unknown conversation id', async () => {
      const admin = await asAdmin('byid-404');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/support/conversations/00000000-0000-0000-0000-000000000000')
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .expect(404);
    });
  });

  // ---------------------------------------------------------------------------
  // POST /support/conversations/:id/messages  (admin reply)
  // ---------------------------------------------------------------------------

  describe('POST /api/v1/support/conversations/:id/messages', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/support/conversations/some-id/messages')
        .send({ body: 'reply' })
        .expect(401);
    });

    it('Tier B: returns 403 for a normal USER', async () => {
      const user = await asUser('reply-403');
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/support/conversations/some-id/messages')
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .send({ body: 'reply' })
        .expect(403);
    });

    it('Tier A: ADMIN replies and the response includes the new isFromStaff message', async () => {
      const me = await asUser('reply-author');
      const create = await request(appInstance.app.getHttpServer())
        .post('/api/v1/support/conversation/messages')
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .send({ body: 'Question?' })
        .expect(201);
      const conversationId = create.body.data.id;

      const admin = await asAdmin('reply-admin');
      const res = await request(appInstance.app.getHttpServer())
        .post(`/api/v1/support/conversations/${conversationId}/messages`)
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .send({ body: 'Here is the answer.' })
        .expect(201);

      expect(res.body.status).toBe(true);
      expect(res.body.data.id).toBe(conversationId);
      const lastMessage = res.body.data.messages[res.body.data.messages.length - 1];
      expect(lastMessage.body).toBe('Here is the answer.');
      expect(lastMessage.isFromStaff).toBe(true);
    });

    it('Tier C: ADMIN reply to unknown conversation returns 404', async () => {
      const admin = await asAdmin('reply-404');
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/support/conversations/00000000-0000-0000-0000-000000000000/messages')
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .send({ body: 'reply' })
        .expect(404);
    });
  });
});
