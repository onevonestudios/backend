import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase } from './test-helpers/db.helper';
import { createVerifiedUserAndLogin } from './test-helpers/auth.helper';

describe('Wallet/Payments (e2e)', () => {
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

  it('GET /wallet returns balance', async () => {
    const email = `e2e+wallet-${Date.now()}@example.com`;
    const password = 'Password!123';

    const login = await createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email,
      password,
      displayName: 'Wallet User',
    });

    const res = await request(appInstance.app.getHttpServer())
      .get('/api/v1/wallet')
      .set({ Authorization: `Bearer ${login.accessToken}` })
      .expect(200);

    expect(res.body.status).toBe(true);
    expect(res.body.data.balanceCoins).toBeDefined();
    expect(typeof res.body.data.balanceCoins).toBe('number');
  });

  it('GET /wallet/transactions returns list', async () => {
    const email = `e2e+wallet-tx-${Date.now()}@example.com`;
    const password = 'Password!123';

    const login = await createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email,
      password,
      displayName: 'Wallet TX User',
    });

    const res = await request(appInstance.app.getHttpServer())
      .get('/api/v1/wallet/transactions')
      .set({ Authorization: `Bearer ${login.accessToken}` })
      .expect(200);

    expect(res.body.status).toBe(true);
    expect(res.body.data).toBeDefined();
    expect(Array.isArray(res.body.data.items)).toBe(true);
  });
});

