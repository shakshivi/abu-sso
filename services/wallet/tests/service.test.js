'use strict';
const { createWalletService } = require('../src/service');
const { makePool, newUser, newKey, outboxFor, txnCount, PRINTING, CAFETERIA } = require('./helpers');

let pool, svc;
beforeAll(() => {
  pool = makePool();
  svc = createWalletService({ pool });
});
afterAll(() => pool.end());

describe('wallet creation', () => {
  test('a new user gets an active wallet with a zero balance', async () => {
    const w = await svc.getWallet(newUser());
    expect(w.balance).toBe('0.00');
    expect(w.status).toBe('active');
  });

  test('asking twice returns the same wallet (no duplicates)', async () => {
    const u = newUser();
    const a = await svc.getWallet(u);
    const b = await svc.getWallet(u);
    expect(b.wallet_id).toBe(a.wallet_id);
  });
});

describe('top-up (FR-07)', () => {
  test('increases the balance, records the transaction and queues an audit event', async () => {
    const u = newUser();
    const r = await svc.topUp({ userId: u, amount: '1500.50', key: newKey() });
    expect(r.replayed).toBe(false);
    expect(r.balance).toBe('1500.50');
    expect(r.transaction).toMatchObject({ type: 'topup', amount: '1500.50', status: 'completed' });
    const events = await outboxFor(pool, u);
    expect(events.map((e) => e.event_type)).toEqual(['TopUpCompleted']);
  });

  test('the same idempotency key credits only once and returns the original transaction', async () => {
    const u = newUser();
    const key = newKey();
    const first = await svc.topUp({ userId: u, amount: '100', key });
    const second = await svc.topUp({ userId: u, amount: '100', key });
    expect(second.replayed).toBe(true);
    expect(second.transaction.txn_id).toBe(first.transaction.txn_id);
    expect((await svc.getWallet(u)).balance).toBe('100.00');
    expect(await txnCount(pool, u)).toBe(1);
  });

  test('reusing a key with a different amount is rejected (409)', async () => {
    const u = newUser();
    const key = newKey();
    await svc.topUp({ userId: u, amount: '100', key });
    await expect(svc.topUp({ userId: u, amount: '200', key })).rejects.toMatchObject({ status: 409, code: 'idempotency_key_reuse' });
    expect((await svc.getWallet(u)).balance).toBe('100.00');
  });

  test('idempotency keys are scoped to the user', async () => {
    const key = newKey();
    const a = newUser(), b = newUser();
    await svc.topUp({ userId: a, amount: '50', key });
    const r = await svc.topUp({ userId: b, amount: '70', key });
    expect(r.replayed).toBe(false);
    expect(r.balance).toBe('70.00');
  });

  test('a suspended wallet cannot be topped up (403)', async () => {
    const u = newUser();
    await svc.getWallet(u);
    await pool.query("UPDATE wallet.wallets SET status = 'suspended' WHERE user_id = $1", [u]);
    await expect(svc.topUp({ userId: u, amount: '10', key: newKey() })).rejects.toMatchObject({ status: 403, code: 'wallet_suspended' });
  });
});

describe('payment (FR-08)', () => {
  async function funded(amount = '1000') {
    const u = newUser();
    await svc.topUp({ userId: u, amount, key: newKey() });
    return u;
  }

  test('debits the wallet, records the payment against the provider and queues an event', async () => {
    const u = await funded('1000');
    const r = await svc.pay({ userId: u, providerId: PRINTING, amount: '250.25', key: newKey() });
    expect(r.balance).toBe('749.75');
    expect(r.transaction).toMatchObject({ type: 'payment', amount: '250.25', provider_id: PRINTING, status: 'completed' });
    const types = (await outboxFor(pool, u)).map((e) => e.event_type);
    expect(types).toEqual(['TopUpCompleted', 'PaymentCompleted']);
  });

  test('insufficient funds: 402, balance unchanged, no payment recorded, rejection audited', async () => {
    const u = await funded('100');
    await expect(svc.pay({ userId: u, providerId: PRINTING, amount: '100.01', key: newKey() })).rejects.toMatchObject({
      status: 402,
      code: 'insufficient_funds',
    });
    expect((await svc.getWallet(u)).balance).toBe('100.00');
    expect(await txnCount(pool, u)).toBe(1); // only the top-up
    const types = (await outboxFor(pool, u)).map((e) => e.event_type);
    expect(types).toContain('PaymentRejected');
  });

  test('paying the exact balance leaves zero', async () => {
    const u = await funded('80');
    const r = await svc.pay({ userId: u, providerId: CAFETERIA, amount: '80', key: newKey() });
    expect(r.balance).toBe('0.00');
  });

  test('the same idempotency key charges only once', async () => {
    const u = await funded('500');
    const key = newKey();
    const first = await svc.pay({ userId: u, providerId: PRINTING, amount: '100', key });
    const second = await svc.pay({ userId: u, providerId: PRINTING, amount: '100', key });
    expect(second.replayed).toBe(true);
    expect(second.transaction.txn_id).toBe(first.transaction.txn_id);
    expect((await svc.getWallet(u)).balance).toBe('400.00');
  });

  test('reusing a key for a different provider is rejected (409)', async () => {
    const u = await funded('500');
    const key = newKey();
    await svc.pay({ userId: u, providerId: PRINTING, amount: '100', key });
    await expect(svc.pay({ userId: u, providerId: CAFETERIA, amount: '100', key })).rejects.toMatchObject({ status: 409 });
  });

  test('unknown provider: 404 and nothing is charged', async () => {
    const u = await funded('500');
    await expect(
      svc.pay({ userId: u, providerId: '99999999-9999-4999-8999-999999999999', amount: '10', key: newKey() })
    ).rejects.toMatchObject({ status: 404, code: 'unknown_provider' });
    expect((await svc.getWallet(u)).balance).toBe('500.00');
  });

  test('a malformed provider id is a 400', async () => {
    const u = await funded('500');
    await expect(svc.pay({ userId: u, providerId: 'not-a-uuid', amount: '10', key: newKey() })).rejects.toMatchObject({ status: 400 });
  });

  test('a suspended wallet cannot pay (403)', async () => {
    const u = await funded('500');
    await pool.query("UPDATE wallet.wallets SET status = 'suspended' WHERE user_id = $1", [u]);
    await expect(svc.pay({ userId: u, providerId: PRINTING, amount: '10', key: newKey() })).rejects.toMatchObject({ status: 403 });
  });

  test('concurrent payments never overspend: 10 x 30 from a balance of 100 succeeds exactly 3 times', async () => {
    const u = await funded('100');
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => svc.pay({ userId: u, providerId: PRINTING, amount: '30', key: newKey() }))
    );
    const ok = results.filter((r) => r.status === 'fulfilled').length;
    const insufficient = results.filter((r) => r.status === 'rejected' && r.reason.code === 'insufficient_funds').length;
    expect(ok).toBe(3);
    expect(insufficient).toBe(7);
    expect((await svc.getWallet(u)).balance).toBe('10.00');
  });

  test('concurrent retries with the same key charge only once', async () => {
    const u = await funded('500');
    const key = newKey();
    const results = await Promise.all(Array.from({ length: 6 }, () => svc.pay({ userId: u, providerId: PRINTING, amount: '100', key })));
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect((await svc.getWallet(u)).balance).toBe('400.00');
  });

  test('if anything fails midway the whole payment is rolled back (atomicity)', async () => {
    const u = await funded('500');
    const failingPool = {
      query: pool.query.bind(pool),
      connect: async () => {
        const c = await pool.connect();
        const q = c.query.bind(c);
        const release = c.release.bind(c);
        c.query = (text, ...args) =>
          typeof text === 'string' && text.includes('INSERT INTO wallet.outbox') ? Promise.reject(new Error('simulated failure')) : q(text, ...args);
        // Put the connection back exactly as it was, so other tests sharing the pool are not affected.
        c.release = (...a) => {
          c.query = q;
          return release(...a);
        };
        return c;
      },
    };
    const broken = createWalletService({ pool: failingPool });
    await expect(broken.pay({ userId: u, providerId: PRINTING, amount: '100', key: newKey() })).rejects.toThrow();
    expect((await svc.getWallet(u)).balance).toBe('500.00');
    expect(await txnCount(pool, u)).toBe(1);
  });
});

describe('history (FR-06)', () => {
  test('lists the newest transactions first with provider names', async () => {
    const u = newUser();
    await svc.topUp({ userId: u, amount: '300', key: newKey() });
    await svc.pay({ userId: u, providerId: PRINTING, amount: '50', key: newKey() });
    const h = await svc.history({ userId: u });
    expect(h.map((t) => t.type)).toEqual(['payment', 'topup']);
    expect(h[0].provider_name).toBe('Printing Centre');
  });

  test('only returns the caller\'s own transactions', async () => {
    const a = newUser(), b = newUser();
    await svc.topUp({ userId: a, amount: '300', key: newKey() });
    expect(await svc.history({ userId: b })).toEqual([]);
  });

  test('limit and offset are clamped and applied', async () => {
    const u = newUser();
    for (let i = 0; i < 4; i++) await svc.topUp({ userId: u, amount: '10', key: newKey() });
    expect(await svc.history({ userId: u, limit: 2 })).toHaveLength(2);
    expect(await svc.history({ userId: u, limit: 2, offset: 3 })).toHaveLength(1);
    expect(await svc.history({ userId: u, limit: 100000 })).toHaveLength(4);
    expect((await svc.history({ userId: u, limit: -5 })).length).toBeGreaterThan(0);
  });
});

describe('providers', () => {
  test('lists the seeded campus service providers', async () => {
    const names = (await svc.listProviders()).map((p) => p.name);
    expect(names).toEqual(expect.arrayContaining(['Printing Centre', 'Cafeteria']));
  });
});
