'use strict';
const amqp = require('amqplib');

// Events travel from each service's outbox table to the audit service through RabbitMQ (TRD section 5):
//   service writes event + data change in one DB transaction -> relay publishes it -> audit service stores it.
// Delivery is at-least-once, so the consumer must be idempotent (the audit service keys records by event id).

const ALLOWED_TABLES = new Set(['wallet.outbox', 'access.outbox']);
const EXCHANGE = 'abu.events';

function createRelay({ pool, table, source, publisher, batchSize = 50, log = console }) {
  if (!ALLOWED_TABLES.has(table)) throw new Error(`relay: table not allowed: ${table}`);

  /** Publishes one batch of pending events. Progress is kept even if the broker fails part-way. */
  async function relayOnce() {
    const client = await pool.connect();
    let failure = null;
    let published = 0;
    try {
      await client.query('BEGIN');
      // SKIP LOCKED lets several relays work side by side without publishing the same event twice.
      const { rows } = await client.query(
        `SELECT event_id, event_type, user_id, payload, created_at FROM ${table}
          WHERE published_at IS NULL ORDER BY created_at, event_id LIMIT $1 FOR UPDATE SKIP LOCKED`,
        [batchSize]
      );
      const done = [];
      for (const row of rows) {
        try {
          await publisher.publish({
            eventId: row.event_id,
            type: row.event_type,
            userId: row.user_id,
            payload: row.payload,
            source,
            occurredAt: row.created_at.toISOString(),
          });
          done.push(row.event_id);
        } catch (err) {
          failure = err; // stop here: later events must not overtake this one
          break;
        }
      }
      if (done.length) await client.query(`UPDATE ${table} SET published_at = now() WHERE event_id = ANY($1::uuid[])`, [done]);
      await client.query('COMMIT');
      published = done.length;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    if (failure) throw failure;
    return published;
  }

  /** Runs relayOnce repeatedly. A broker outage is logged and retried; the service itself keeps working. */
  function start(intervalMs = 2000) {
    let stopped = false;
    let timer = null;
    const tick = async () => {
      try {
        await relayOnce();
      } catch (err) {
        log.error(`event relay (${table}): ${err.message}`);
      }
      if (!stopped) timer = setTimeout(tick, intervalMs);
    };
    tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }

  return { relayOnce, start };
}

/** Publishes events to a durable topic exchange with publisher confirms, so a "published" event is really on the broker. */
function createRabbitPublisher({ url, source, exchange = EXCHANGE }) {
  let connection = null;
  let channel = null;

  async function getChannel() {
    if (channel) return channel;
    const conn = await amqp.connect(url);
    const reset = () => {
      connection = null;
      channel = null;
    };
    conn.on('error', reset);
    conn.on('close', reset);
    const ch = await conn.createConfirmChannel();
    await ch.assertExchange(exchange, 'topic', { durable: true });
    connection = conn;
    channel = ch;
    return ch;
  }

  async function publish(envelope) {
    const ch = await getChannel();
    await new Promise((resolve, reject) => {
      ch.publish(
        exchange,
        `${source}.${envelope.type}`,
        Buffer.from(JSON.stringify(envelope)),
        { persistent: true, contentType: 'application/json', messageId: envelope.eventId },
        (err) => (err ? reject(err) : resolve())
      );
    });
  }

  async function close() {
    const conn = connection;
    channel = null;
    connection = null;
    if (conn) await conn.close().catch(() => {});
  }

  return { publish, close };
}

/**
 * Consumes every event from the exchange into a durable queue. A message is acknowledged only after the handler
 * succeeds. A failing message is retried once, then dropped (logged) so one bad message cannot block the queue.
 */
async function startRabbitConsumer({ url, handler, queue = 'audit.events', exchange = EXCHANGE, log = console }) {
  const conn = await amqp.connect(url);
  const ch = await conn.createChannel();
  await ch.assertExchange(exchange, 'topic', { durable: true });
  await ch.assertQueue(queue, { durable: true });
  await ch.bindQueue(queue, exchange, '#');
  await ch.prefetch(10);

  await ch.consume(queue, async (msg) => {
    if (!msg) return;
    let envelope;
    try {
      envelope = JSON.parse(msg.content.toString('utf8'));
    } catch {
      log.error('event consumer: dropping an unreadable message');
      ch.ack(msg);
      return;
    }
    try {
      await handler(envelope);
      ch.ack(msg);
    } catch (err) {
      if (err && err.code === 'INVALID_EVENT') {
        log.error(`event consumer: dropping an invalid event (${err.message})`);
        ch.ack(msg);
        return;
      }
      log.error(`event consumer: handler failed (${err.message})`);
      ch.nack(msg, false, !msg.fields.redelivered); // one retry, then drop
    }
  });

  return {
    onClose: (fn) => conn.on('close', fn),
    close: async (deleteQueue = false) => {
      if (deleteQueue) await ch.deleteQueue(queue).catch(() => {});
      await conn.close().catch(() => {});
    },
  };
}

module.exports = { createRelay, createRabbitPublisher, startRabbitConsumer, ALLOWED_TABLES, EXCHANGE };
