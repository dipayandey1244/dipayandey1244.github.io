const crypto = require('crypto');
const { runQueryB, getQueryB, allQueryB } = require('../db/system_b');
const { logNetworkEvent } = require('./network_simulator');

const HMAC_SECRET = 'secret-hmac-key-system-a-b-sync-2026';

/**
 * Verify HMAC-SHA256 Signature
 */
function verifyHmacSignature(payloadString, receivedSignature) {
  if (!receivedSignature) return { valid: false, expectedSignature: '' };
  
  const expectedSignature = crypto
    .createHmac('sha256', HMAC_SECRET)
    .update(payloadString)
    .digest('hex');

  const valid = crypto.timingSafeEqual(
    Buffer.from(expectedSignature, 'utf-8'),
    Buffer.from(receivedSignature, 'utf-8')
  );

  return { valid, expectedSignature };
}

/**
 * System B Idempotent Webhook Handler
 * Uses ACID transaction logic on system_b.db
 */
async function processWebhookEvent(eventId, eventType, payload, receivedSignature) {
  const rawPayloadString = JSON.stringify(payload);
  
  // 1. HMAC Cryptographic Security Check
  const { valid, expectedSignature } = verifyHmacSignature(rawPayloadString, receivedSignature);

  if (!valid) {
    logNetworkEvent({
      url: '/api/webhook/order-events',
      status: 'REJECTED_SECURITY',
      statusCode: 401,
      statusText: 'UNAUTHORIZED_SIGNATURE_MISMATCH',
      receivedSignature,
      expectedSignature,
      payload,
      error: 'HMAC signature verification failed! Possible tamper attempt or unauthorized request.'
    });

    const err = new Error('401 Unauthorized: HMAC signature verification failed.');
    err.statusCode = 401;
    err.details = { receivedSignature, expectedSignature };
    throw err;
  }

  // 2. Idempotency Check in system_b.db
  const existingEvent = await getQueryB(
    `SELECT * FROM processed_events WHERE event_id = ?`,
    [eventId]
  );

  if (existingEvent) {
    logNetworkEvent({
      url: '/api/webhook/order-events',
      status: 'IDEMPOTENT_DUPLICATE',
      statusCode: 200,
      statusText: 'OK_DUPLICATE_IGNORED',
      receivedSignature,
      expectedSignature,
      payload,
      info: `Event ${eventId} was already processed at ${existingEvent.processed_at}. No duplicate side-effects executed.`
    });

    return {
      success: true,
      duplicate: true,
      eventId,
      message: `Event [${eventId}] was already processed at ${existingEvent.processed_at}. Idempotency guarantee enforced.`
    };
  }

  // 3. Process Event & Update Inventory in System B DB atomically
  await runQueryB('BEGIN TRANSACTION');
  try {
    const { item_id, quantity, item_name } = payload;

    // Check if item exists in inventory
    let item = await getQueryB(`SELECT * FROM inventory WHERE item_id = ?`, [item_id]);
    
    if (!item) {
      // If item doesn't exist, create it dynamically
      await runQueryB(
        `INSERT INTO inventory (item_id, item_name, quantity_reserved, quantity_available) VALUES (?, ?, 0, 1000)`,
        [item_id, item_name || 'Generic Product']
      );
    }

    // Reserve inventory
    await runQueryB(
      `UPDATE inventory 
       SET quantity_reserved = quantity_reserved + ?, 
           quantity_available = quantity_available - ?,
           updated_at = CURRENT_TIMESTAMP
       WHERE item_id = ?`,
      [quantity, quantity, item_id]
    );

    // Record event as processed in idempotency table
    await runQueryB(
      `INSERT INTO processed_events (event_id, event_type, status, result_summary)
       VALUES (?, ?, 'SUCCESS', ?)`,
      [eventId, eventType, `Reserved ${quantity} units of ${item_id}`]
    );

    await runQueryB('COMMIT');

    logNetworkEvent({
      url: '/api/webhook/order-events',
      status: 'SUCCESS',
      statusCode: 200,
      statusText: 'OK_PROCESSED',
      receivedSignature,
      expectedSignature,
      payload,
      info: `Successfully processed event ${eventId}. Inventory updated in system_b.db.`
    });

    return {
      success: true,
      duplicate: false,
      eventId,
      message: `Event [${eventId}] processed successfully. Reserved ${quantity} units of ${item_id}.`
    };
  } catch (err) {
    await runQueryB('ROLLBACK');
    throw err;
  }
}

module.exports = {
  HMAC_SECRET,
  verifyHmacSignature,
  processWebhookEvent
};
