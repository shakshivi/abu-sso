'use strict';
const request = require('supertest');
const { makeTestAuth } = require('../../../libs/auth/testing');
const { createApp } = require('../src/app');
const { createWalletService } = require('../src/service');
const { makePool, newUser, newKey, PRINTING } = require('./helpers');

let pool, app, signToken;
beforeAll(async () => {
  pool = makePool();
  const t = await makeTestAuth();
  signToken = t.signToken;
  app = createApp({ auth: t.auth, walletService: createWalletService({ pool }) });
});
afterAll(() => pool.end());

const as = async (sub, roles = ['student']) => ({ Authorization: `Bearer ${await signToken({ sub, roles })}` });

describe('access control', () => {
  test('GET /health is public', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
  });

  test('wallet routes need a token (401)', async () => {
    for (const path of ['/wallet/balance', '/wallet/transactions', '/wallet/providers']) {
      expect((await request(app).get(path)).status).toBe(401);
    }
    expect((await request(app).post('/wallet/topups').send({ amount: '10' })).status).toBe(401);
  });

  test('GET /wallet/me returns the signed-in user', async () => {
    const u = newUser();
    const res = await request(app).get('/wallet/me').set(await as(u));
    expect(res.status).toBe(200);
    expect(res.body.user.roles).toEqual(['student']);
  });

  test('an administrator has no wallet access (403, least privilege)', async () => {
    const res = await request(app).get('/wallet/balance').set(await as(newUser(), ['admin']));
    expect(res.status).toBe(403);
  });

  test('staff may use a wallet', async () => {
    const res = await request(app).get('/wallet/balance').set(await as(newUser(), ['staff']));
    expect(res.status).toBe(200);
  });
});

describe('balance and top-up', () => {
  test('a new student sees a zero balance', async () => {
    const res = await request(app).get('/wallet/balance').set(await as(newUser()));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ balance: '0.00', status: 'active' });
  });

  test('top-up requires an Idempotency-Key header (400)', async () => {
    const res = await request(app).post('/wallet/topups').set(await as(newUser())).send({ amount: '100' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_idempotency_key');
  });

  test('top-up rejects invalid amounts (400)', async () => {
    const h = await as(newUser());
    for (const amount of ['abc', '-5', '0', '1.234', undefined]) {
      const res = await request(app).post('/wallet/topups').set(h).set('Idempotency-Key', newKey()).send({ amount });
      expect(res.status).toBe(400);
    }
  });

  test('top-up returns 201, and a retry with the same key returns 200 with the same transaction', async () => {
    const h = await as(newUser());
    const key = newKey();
    const first = await request(app).post('/wallet/topups').set(h).set('Idempotency-Key', key).send({ amount: '250' });
    expect(first.status).toBe(201);
    expect(first.body.balance).toBe('250.00');
    const retry = await request(app).post('/wallet/topups').set(h).set('Idempotency-Key', key).send({ amount: '250' });
    expect(retry.status).toBe(200);
    expect(retry.body.transaction.txn_id).toBe(first.body.transaction.txn_id);
    expect(retry.body.balance).toBe('250.00');
  });

  test('malformed JSON is a 400, not a server error', async () => {
    const res = await request(app)
      .post('/wallet/topups')
      .set(await as(newUser()))
      .set('Idempotency-Key', newKey())
      .set('Content-Type', 'application/json')
      .send('{"amount": ');
    expect(res.status).toBe(400);
  });
});

describe('payment', () => {
  test('pays a provider, updates the balance and shows in the history', async () => {
    const h = await as(newUser());
    await request(app).post('/wallet/topups').set(h).set('Idempotency-Key', newKey()).send({ amount: '500' });
    const pay = await request(app).post('/wallet/payments').set(h).set('Idempotency-Key', newKey()).send({ providerId: PRINTING, amount: '120.50' });
    expect(pay.status).toBe(201);
    expect(pay.body.balance).toBe('379.50');
    const hist = await request(app).get('/wallet/transactions').set(h);
    expect(hist.status).toBe(200);
    expect(hist.body.transactions.map((t) => t.type)).toEqual(['payment', 'topup']);
  });

  test('insufficient funds returns 402 and leaves the balance alone', async () => {
    const h = await as(newUser());
    await request(app).post('/wallet/topups').set(h).set('Idempotency-Key', newKey()).send({ amount: '10' });
    const pay = await request(app).post('/wallet/payments').set(h).set('Idempotency-Key', newKey()).send({ providerId: PRINTING, amount: '10.01' });
    expect(pay.status).toBe(402);
    expect(pay.body.error).toBe('insufficient_funds');
    expect((await request(app).get('/wallet/balance').set(h)).body.balance).toBe('10.00');
  });

  test('unknown provider returns 404', async () => {
    const h = await as(newUser());
    await request(app).post('/wallet/topups').set(h).set('Idempotency-Key', newKey()).send({ amount: '100' });
    const pay = await request(app)
      .post('/wallet/payments').set(h).set('Idempotency-Key', newKey())
      .send({ providerId: '99999999-9999-4999-8999-999999999999', amount: '5' });
    expect(pay.status).toBe(404);
  });

  test('users cannot see each other\'s money or history', async () => {
    const a = await as(newUser()), b = await as(newUser());
    await request(app).post('/wallet/topups').set(a).set('Idempotency-Key', newKey()).send({ amount: '900' });
    expect((await request(app).get('/wallet/balance').set(b)).body.balance).toBe('0.00');
    expect((await request(app).get('/wallet/transactions').set(b)).body.transactions).toEqual([]);
  });

  test('lists providers', async () => {
    const res = await request(app).get('/wallet/providers').set(await as(newUser()));
    expect(res.status).toBe(200);
    expect(res.body.providers.map((p) => p.name)).toContain('Printing Centre');
  });

  test('internal errors do not leak details', async () => {
    const t = await makeTestAuth();
    const broken = createApp({ auth: t.auth, walletService: { getWallet: async () => { throw new Error('secret db password in message'); } } });
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const res = await request(broken).get('/wallet/balance').set({ Authorization: `Bearer ${await t.signToken({ roles: ['student'], sub: newUser() })}` });
    expect(res.status).toBe(500);
    expect(res.text).not.toContain('secret');
  });
});
