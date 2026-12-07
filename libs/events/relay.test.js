'use strict';
const crypto = require('crypto');
const { Pool } = require('pg');
const { createRelay } = require('./index');

let pool;
beforeAll(() => {
  pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 10 });
});
afterAll(() => pool.end());

const newUser = () => crypto.randomUUID();
async function addEvent(userId, type = 'TopUpCompleted', payload = { amount: '10.00' }) {
  const id = crypto.randomUUID();
  await pool.query('INSERT INTO wallet.outbox (event_id, event_type, user_id, payload) VALUES ($1, $2, $3, $4)', [id, type, userId, JSON.stringify(payload)]);
  return id;
}
const publishedAt = async (id) => (await pool.query('SELECT published_at FROM wallet.outbox WHERE event_id = $1', [id])).rows[0].published_at;
const recorder = (failFor = () => false) => {
  const sent = [];
  return { sent, publish: async (e) => { if (failFor(e)) throw new Error('broker down'); sent.push(e); } };
};
const mine = (sent, userId) => sent.filter((e) => e.userId === userId);

describe('relay', () => {
  test('publishes pending events with a full envelope and marks them as published', async () => {
    const u = newUser();
    const id = await addEvent(u, 'PaymentCompleted', { amount: '5.00' });
    const pub = recorder();
    await createRelay({ pool, table: 'wallet.outbox', source: 'wallet', publisher: pub, batchSize: 1000 }).relayOnce();
    const sent = mine(pub.sent, u);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ eventId: id, type: 'PaymentCompleted', userId: u, payload: { amount: '5.00' }, source: 'wallet' });
    expect(new Date(sent[0].occurredAt).toString()).not.toBe('Invalid Date');
    expect(await publishedAt(id)).not.toBeNull();
  });

  test('never publishes the same event twice', async () => {
    const u = newUser();
    await addEvent(u);
    const pub = recorder();
    const relay = createRelay({ pool, table: 'wallet.outbox', source: 'wallet', publisher: pub, batchSize: 1000 });
    await relay.relayOnce();
    await relay.relayOnce();
    expect(mine(pub.sent, u)).toHaveLength(1);
  });

  test('keeps the order in which events were recorded', async () => {
    const u = newUser();
    const a = await addEvent(u, 'A');
    const b = await addEvent(u, 'B');
    const c = await addEvent(u, 'C');
    const pub = recorder();
    await createRelay({ pool, table: 'wallet.outbox', source: 'wallet', publisher: pub, batchSize: 1000 }).relayOnce();
    expect(mine(pub.sent, u).map((e) => e.eventId)).toEqual([a, b, c]);
  });

  test('if the broker fails, nothing is lost: progress is kept and the rest is retried later', async () => {
    const u = newUser();
    const a = await addEvent(u, 'A');
    const b = await addEvent(u, 'B');
    const c = await addEvent(u, 'C');
    const failing = recorder((e) => e.eventId === b);
    const relay = createRelay({ pool, table: 'wallet.outbox', source: 'wallet', publisher: failing, batchSize: 1000 });
    await expect(relay.relayOnce()).rejects.toThrow('broker down');
    expect(await publishedAt(a)).not.toBeNull();
    expect(await publishedAt(b)).toBeNull();
    expect(await publishedAt(c)).toBeNull();

    const healthy = recorder();
    await createRelay({ pool, table: 'wallet.outbox', source: 'wallet', publisher: healthy, batchSize: 1000 }).relayOnce();
    expect(mine(healthy.sent, u).map((e) => e.eventId)).toEqual([b, c]);
  });

  test('respects the batch size', async () => {
    const u = newUser();
    for (let i = 0; i < 3; i++) await addEvent(u);
    const pub = recorder();
    const n = await createRelay({ pool, table: 'wallet.outbox', source: 'wallet', publisher: pub, batchSize: 2 }).relayOnce();
    expect(n).toBeLessThanOrEqual(2);
  });

  test('two relays running together publish each event exactly once', async () => {
    const u = newUser();
    const ids = [];
    for (let i = 0; i < 12; i++) ids.push(await addEvent(u));
    const pub = recorder();
    const make = () => createRelay({ pool, table: 'wallet.outbox', source: 'wallet', publisher: pub, batchSize: 1000 });
    await Promise.all([make().relayOnce(), make().relayOnce(), make().relayOnce()]);
    const counts = mine(pub.sent, u).reduce((m, e) => m.set(e.eventId, (m.get(e.eventId) || 0) + 1), new Map());
    expect([...counts.keys()].sort()).toEqual([...ids].sort());
    expect([...counts.values()].every((n) => n === 1)).toBe(true);
  });

  test('only the known outbox tables are allowed (no injection through the table name)', () => {
    expect(() => createRelay({ pool, table: 'wallet.outbox; DROP TABLE x', source: 'wallet', publisher: recorder() })).toThrow();
    expect(() => createRelay({ pool, table: 'core.users', source: 'wallet', publisher: recorder() })).toThrow();
  });

  test('the background loop publishes new events and stops when asked', async () => {
    const u = newUser();
    const pub = recorder();
    const stop = createRelay({ pool, table: 'wallet.outbox', source: 'wallet', publisher: pub, batchSize: 1000, log: { error() {} } }).start(40);
    await addEvent(u);
    await new Promise((r) => setTimeout(r, 400));
    stop();
    expect(mine(pub.sent, u)).toHaveLength(1);
    const after = pub.sent.length;
    await addEvent(u);
    await new Promise((r) => setTimeout(r, 200));
    expect(pub.sent.length).toBe(after);
  });

  test('the loop survives a broker outage and keeps going', async () => {
    const u = newUser();
    await addEvent(u);
    let down = true;
    const sent = [];
    const publisher = { publish: async (e) => { if (down) throw new Error('down'); sent.push(e); } };
    const errors = [];
    const stop = createRelay({ pool, table: 'wallet.outbox', source: 'wallet', publisher, batchSize: 1000, log: { error: (m) => errors.push(m) } }).start(30);
    await new Promise((r) => setTimeout(r, 150));
    down = false;
    await new Promise((r) => setTimeout(r, 300));
    stop();
    expect(errors.length).toBeGreaterThan(0);
    expect(mine(sent, u)).toHaveLength(1);
  });
});
