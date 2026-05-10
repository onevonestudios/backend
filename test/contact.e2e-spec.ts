import request from 'supertest';
import { createTestApp, EmailMockState } from './test-helpers/app.factory';

describe('Contact (e2e)', () => {
  let appInstance: any;
  let emailState: EmailMockState;

  beforeAll(async () => {
    emailState = { verificationOtps: [], sent: [] };
    appInstance = await createTestApp({ emailState });
  });

  afterAll(async () => {
    await appInstance?.app?.close();
  });

  // The controller is throttled to 5/min and is @Public, so we keep the spec
  // intentionally small and avoid spamming requests.

  describe('POST /api/v1/contact', () => {
    it('Tier A: relays a valid contact submission via EmailService', async () => {
      const res = await request(appInstance.app.getHttpServer())
        .post('/api/v1/contact')
        .send({
          name: 'Jane Tester',
          email: 'jane@example.com',
          subject: 'Hello',
          message: 'I love the product.',
        })
        .expect(201);

      expect(res.body.status).toBe(true);
      expect(res.body.data).toEqual({ ok: true });

      const lastSent = emailState.sent[emailState.sent.length - 1];
      expect(lastSent).toBeDefined();
      expect(lastSent.subject).toMatch(/^\[Contact] Hello$/);
    });

    it('Tier C: rejects malformed body with 400 (invalid email + missing message)', async () => {
      const res = await request(appInstance.app.getHttpServer())
        .post('/api/v1/contact')
        .send({
          name: 'Bad',
          email: 'not-an-email',
        })
        .expect(400);

      expect(res.body.message ?? res.body.error).toMatch(/email|message/i);
    });

    it('Tier C: rejects oversized message (>10000 chars) with 400', async () => {
      const huge = 'a'.repeat(10_001);
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/contact')
        .send({
          name: 'Big',
          email: 'big@example.com',
          message: huge,
        })
        .expect(400);
    });
  });
});
