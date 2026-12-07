'use strict';
// End to end: wallet top-up and payment -> outbox -> relay -> RabbitMQ -> audit consumer -> audit log.
// Runs automatically when RabbitMQ is reachable; skipped otherwise.
const crypto = require('crypto');
const { createWalletService } = require('../../wallet/src/service');
const { createRelay, createRabbitPublisher, startRabbitConsumer } = require('../../../libs/events');
const { createAuditService } = require('../src/service');
const { makePool } = require('./helpers');

const url = process.env.RABBITMQ_URL;
const maybe = url ? describe : describe.skip;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

maybe('audit pipeline', () => {
  let pool, wallet, audit, publisher, consumer, stopRelay;
  const exchange = `test.pipeline.${crypto.randomUUID().slice(0, 8)}`;
  const queue = `test.pipeline.q.${crypto.randomUUID().slice(0, 8)}`;
  const silent = { error() {}, warn() {}, log() {} };

  beforeAll(async () => {
    pool = makePool();
    wallet = createWalletService({ pool });
    audit = createAuditService({ pool });
    consumer = await startRabbitConsumer({ url, exchange, queue, log: silent, handler: (e) => audit.record(e) });
    publisher = createRabbitPublisher({ url, source: 'wallet', exchange });
    stopRelay = createRelay({ pool, table: 'wallet.outbox', source: 'wallet', publisher, batchSize: 500, log: silent }).start(100);
  });
  afterAll(async () => {
    stopRelay();
    await publisher.close();
    await consumer.close(true);
    await pool.end();
  });

  async function until(fn, ms = 6000) {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await fn()) return true; await wait(100); }
    return fn();
  }

  test('wallet events reach the audit log, once each, with the original details', async () => {
    const userId = crypto.randomUUID();
    await wallet.topUp({ userId, amount: '500', key: crypto.randomBytes(12).toString('hex') });
    await wallet.pay({ userId, providerId: '11111111-1111-4111-8111-111111111111', amount: '120.50', key: crypto.randomBytes(12).toString('hex') });
    await expect(wallet.pay({ userId, providerId: '11111111-1111-4111-8111-111111111111', amount: '99999', key: crypto.randomBytes(12).toString('hex') })).rejects.toMatchObject({ code: 'insufficient_funds' });

    const types = async () => (await audit.list({ userId })).map((r) => r.event_type).sort();
    expect(await until(async () => (await types()).length === 3)).toBe(true);
    expect(await types()).toEqual(['PaymentCompleted', 'PaymentRejected', 'TopUpCompleted']);

    const rows = await audit.list({ userId, eventType: 'PaymentCompleted' });
    expect(rows[0]).toMatchObject({ source_service: 'wallet', details: { amount: '120.50' } });
  });

  test('every outbox event is marked as published after delivery', async () => {
    const userId = crypto.randomUUID();
    await wallet.topUp({ userId, amount: '10', key: crypto.randomBytes(12).toString('hex') });
    const pending = async () => (await pool.query('SELECT count(*)::int AS n FROM wallet.outbox WHERE user_id = $1 AND published_at IS NULL', [userId])).rows[0].n;
    expect(await until(async () => (await pending()) === 0)).toBe(true);
  });
});
