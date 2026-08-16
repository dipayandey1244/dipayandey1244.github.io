const crypto = require('crypto');
const { runQuery, getQuery, allQuery } = require('../db/system_a');
const { HMAC_SECRET } = require('./system_b_service');
const { sendInterSystemWebhook } = require('./network_simulator');

let sseBroadcastCallback = null;

function setSseBroadcastCallback(cb) {
  sseBroadcastCallback = cb;
}

function notifyRealtimeUpdate(type, data) {
  if (sseBroadcastCallback) {
    sseBroadcastCallback(type, data);
  }
}

/**
 * Transactional Order Creation in System A (`system_a.db`)
 */
async function createOrderInSystemA(customerName, itemId, itemName, quantity, amount) {
  const orderId = `ORD-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 1000)}`;
  const eventId = `EVT-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 1000)}`;

  const payload = {
    order_id: orderId,
    customer_name: customerName || 'Valued Customer',
    item_id: itemId || 'ITEM-PRO-LAPTOP',
    item_name: itemName || 'MacBook Pro M4',
    quantity: parseInt(quantity, 10) || 1,
    amount: parseFloat(amount) || 1999.99,
    timestamp: new Date().toISOString()
  };

  // Begin Local SQLite ACID Transaction in system_a.db
  await runQuery('BEGIN TRANSACTION');
  try {
    await runQuery(
      `INSERT INTO orders (order_id, customer_name, item_name, quantity, amount, status)
       VALUES (?, ?, ?, ?, ?, 'CREATED')`,
      [orderId, payload.customer_name, payload.item_name, payload.quantity, payload.amount]
    );

    await runQuery(
      `INSERT INTO outbox_events (event_id, aggregate_type, aggregate_id, event_type, payload, status, retry_count, max_retries)
       VALUES (?, 'ORDER', ?, 'ORDER_CREATED', ?, 'PENDING', 0, 5)`,
      [eventId, orderId, JSON.stringify(payload)]
    );

    await runQuery('COMMIT');

    notifyRealtimeUpdate('ORDER_CREATED', { orderId, eventId });

    // Trigger immediate outbox dispatch attempt
    setTimeout(() => dispatchOutboxEvents(), 20);

    return { orderId, eventId, payload };
  } catch (err) {
    await runQuery('ROLLBACK');
    throw err;
  }
}

/**
 * Outbox Dispatcher Worker Loop
 * Reads outbox records from system_a.db and pushes webhooks to System B (Port 4002).
 */
let isDispatching = false;

async function dispatchOutboxEvents() {
  if (isDispatching) return;
  isDispatching = true;

  try {
    const now = Date.now();
    const pendingEvents = await allQuery(
      `SELECT * FROM outbox_events 
       WHERE (status = 'PENDING' OR status = 'RETRY') 
         AND next_retry_at <= ? 
         AND retry_count < max_retries 
       ORDER BY id ASC LIMIT 10`,
      [now]
    );

    for (const event of pendingEvents) {
      await processSingleOutboxEvent(event);
    }
  } catch (err) {
    console.error('Outbox dispatch loop error:', err);
  } finally {
    isDispatching = false;
  }
}

async function processSingleOutboxEvent(event) {
  const payloadString = event.payload;
  const parsedPayload = JSON.parse(payloadString);

  // Generate HMAC-SHA256 Signature using shared secret
  const signature = crypto
    .createHmac('sha256', HMAC_SECRET)
    .update(payloadString)
    .digest('hex');

  const headers = {
    'content-type': 'application/json',
    'x-event-id': event.event_id,
    'x-signature': signature
  };

  const systemBUrl = process.env.SYSTEM_B_URL || 'http://localhost:4002/api/webhook/order-events';

  try {
    // Deliver over simulated inter-system wire to System B on port 4002
    const response = await sendInterSystemWebhook(systemBUrl, headers, parsedPayload);

    // On Success: Update Outbox Event to DISPATCHED in system_a.db
    await runQuery(
      `UPDATE outbox_events 
       SET status = 'DISPATCHED', 
           dispatched_at = CURRENT_TIMESTAMP, 
           last_error = NULL 
       WHERE id = ?`,
      [event.id]
    );

    await runQuery(
      `UPDATE orders SET status = 'CONFIRMED' WHERE order_id = ?`,
      [event.aggregate_id]
    );

    notifyRealtimeUpdate('EVENT_DISPATCHED', { eventId: event.event_id, response });
  } catch (err) {
    const newRetryCount = event.retry_count + 1;
    const maxRetries = event.max_retries || 5;

    if (newRetryCount >= maxRetries) {
      // Move to Dead Letter Queue
      await runQuery(
        `UPDATE outbox_events 
         SET status = 'DLQ', 
             retry_count = ?, 
             last_error = ? 
         WHERE id = ?`,
        [newRetryCount, err.message, event.id]
      );

      await runQuery(
        `UPDATE orders SET status = 'FAILED_DELIVERY' WHERE order_id = ?`,
        [event.aggregate_id]
      );

      notifyRealtimeUpdate('EVENT_DLQ', { eventId: event.event_id, error: err.message });
    } else {
      // Exponential Backoff with Jitter
      const backoffDelay = Math.pow(2, newRetryCount) * 1000 + Math.floor(Math.random() * 500);
      const nextRetryTimestamp = Date.now() + backoffDelay;

      await runQuery(
        `UPDATE outbox_events 
         SET status = 'RETRY', 
             retry_count = ?, 
             next_retry_at = ?, 
             last_error = ? 
         WHERE id = ?`,
        [newRetryCount, nextRetryTimestamp, err.message, event.id]
      );

      notifyRealtimeUpdate('EVENT_RETRY_SCHEDULED', {
        eventId: event.event_id,
        retryCount: newRetryCount,
        backoffDelayMs: backoffDelay,
        error: err.message
      });
    }
  }
}

async function replayDlqEvent(eventId) {
  const event = await getQuery(`SELECT * FROM outbox_events WHERE event_id = ?`, [eventId]);
  if (!event) throw new Error(`Outbox event ${eventId} not found`);

  await runQuery(
    `UPDATE outbox_events 
     SET status = 'PENDING', retry_count = 0, next_retry_at = 0, last_error = 'Manual Replay Initiated' 
     WHERE id = ?`,
    [event.id]
  );

  notifyRealtimeUpdate('EVENT_REPLAYED', { eventId });
  setTimeout(() => dispatchOutboxEvents(), 10);
  return { success: true, eventId };
}

async function simulateDuplicateDelivery(eventId) {
  const event = await getQuery(`SELECT * FROM outbox_events WHERE event_id = ?`, [eventId]);
  if (!event) throw new Error(`Outbox event ${eventId} not found`);

  const payload = JSON.parse(event.payload);
  const signature = crypto
    .createHmac('sha256', HMAC_SECRET)
    .update(event.payload)
    .digest('hex');

  const headers = {
    'content-type': 'application/json',
    'x-event-id': event.event_id,
    'x-signature': signature
  };

  const systemBUrl = process.env.SYSTEM_B_URL || 'http://localhost:4002/api/webhook/order-events';
  const response = await sendInterSystemWebhook(systemBUrl, headers, payload);
  notifyRealtimeUpdate('DUPLICATE_DELIVERED', { eventId, response });
  return response;
}

let outboxIntervalTimer = null;
function startOutboxWorker(intervalMs = 2000) {
  if (outboxIntervalTimer) clearInterval(outboxIntervalTimer);
  outboxIntervalTimer = setInterval(() => {
    dispatchOutboxEvents();
  }, intervalMs);
}

module.exports = {
  createOrderInSystemA,
  dispatchOutboxEvents,
  replayDlqEvent,
  simulateDuplicateDelivery,
  startOutboxWorker,
  setSseBroadcastCallback
};
