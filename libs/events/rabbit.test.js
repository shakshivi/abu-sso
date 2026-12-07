'use strict';
// Integration tests against a real RabbitMQ. They run automatically when a broker is reachable and are skipped otherwise.
const crypto = require('crypto');
const { createRabbitPublisher, startRabbitConsumer } = require('./index');

const url = process.env.RABBITMQ_URL;
const maybe = url ? describe : describe.skip;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const envelope = (over = {}) => ({ eventId: crypto.randomUUID(), type: 'TopUpCompleted', userId: crypto.randomUUID(), payload: { amount: '1.00' }, source: 'wallet', occurredAt: new Date().toISOString(), ...over });
async function until(fn, ms = 4000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await wait(50); }
  return fn();
}

maybe('RabbitMQ publisher and consumer', () => {
  const exchange = `test.events.${crypto.randomUUID().slice(0, 8)}`;
  const queue = `test.audit.${crypto.randomUUID().slice(0, 8)}`;
  const silent = { error() {}, warn() {}, log() {} };
  let publisher, consumer;
  const received = [];
  let failOnce = null;

  beforeAll(async () => {
    consumer = await startRabbitConsumer({
      url, exchange, queue, log: silent,
      handler: async (e) => {
        if (failOnce && e.eventId === failOnce) { failOnce = null; throw new Error('temporary failure'); }
        received.push(e);
      },
    });
    publisher = createRabbitPublisher({ url, source: 'wallet', exchange });
  });
  afterAll(async () => {
    await publisher.close();
    await consumer.close(true);
  });

  test('delivers a published event to the consumer with its content intact', async () => {
    const e = envelope();
    await publisher.publish(e);
    expect(await until(() => received.some((r) => r.eventId === e.eventId))).toBe(true);
    expect(received.find((r) => r.eventId === e.eventId)).toMatchObject({ type: 'TopUpCompleted', userId: e.userId, payload: { amount: '1.00' } });
  });

  test('a failed handler gets one redelivery and then succeeds', async () => {
    const e = envelope();
    failOnce = e.eventId;
    await publisher.publish(e);
    expect(await until(() => received.some((r) => r.eventId === e.eventId))).toBe(true);
  });

  test('unreadable messages are dropped without blocking the queue', async () => {
    const amqp = require('amqplib');
    const conn = await amqp.connect(url);
    const ch = await conn.createChannel();
    ch.publish(exchange, 'wallet.Garbage', Buffer.from('not json'));
    await ch.close();
    await conn.close();
    const e = envelope();
    await publisher.publish(e);
    expect(await until(() => received.some((r) => r.eventId === e.eventId))).toBe(true);
  });
});
