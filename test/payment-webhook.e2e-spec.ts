import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase } from './test-helpers/db.helper';

describe('PaymentWebhook (e2e)', () => {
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

  // The route is @Public(): no JWT involved. Validation is signature-based via
  // `STRIPE_WEBHOOK_SECRET`. The test env has no webhook secret configured, so
  // the controller short-circuits with 400 ("secret not configured" or
  // "Raw body required") before any Stripe verification runs.

  describe('POST /api/v1/payment/webhook', () => {
    it('Tier C: missing webhook config / raw body surfaces a 400', async () => {
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/payment/webhook')
        .set('Content-Type', 'application/json')
        .send({ test: 'event' })
        .expect(400);
    });

    it('Tier C: a fake stripe-signature header with no raw body still 400s (early guard, no Stripe call)', async () => {
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/payment/webhook')
        .set('Content-Type', 'application/json')
        .set('stripe-signature', 't=1,v1=fake')
        .send({ id: 'evt_test', type: 'payment_intent.succeeded' })
        .expect(400);
    });
  });
});
