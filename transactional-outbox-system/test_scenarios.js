/**
 * Inter-System Webhook Integration Test Suite
 * Verifies end-to-end flow across Website 1 (ShopSphere, Port 4001) and Website 2 (ApexLogistics, Port 4002).
 */

const { initSystemADB, getQuery } = require('./src/db/system_a');
const { initSystemBDB, getQueryB } = require('./src/db/system_b');
const { createOrderInSystemA, replayDlqEvent, simulateDuplicateDelivery, dispatchOutboxEvents } = require('./src/services/system_a_service');
const { updateNetworkConfig } = require('./src/services/network_simulator');

async function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function logTestHeader(title) {
  console.log(`\n=================================================================`);
  console.log(`🧪 ${title}`);
  console.log(`=================================================================`);
}

async function runAllTests() {
  console.log(`🚀 Initializing System A DB (system_a.db) & System B DB (system_b.db)...`);
  await initSystemADB();
  await initSystemBDB();

  updateNetworkConfig({ packetDropRate: 0, simulate500Rate: 0, tamperSignature: false, latencyMs: 10 });

  // SCENARIO 1: E-Commerce Order Placement & Inter-System Webhook Delivery
  logTestHeader('SCENARIO 1: ShopSphere Storefront Order -> Transactional Outbox -> ApexLogistics Webhook');
  const order1 = await createOrderInSystemA('Sophia Vance', 'ITEM-PRO-LAPTOP', 'MacBook Pro 16" M4 Max', 2, 6998.00);
  console.log(`✓ System A ACID Transaction Committed: Order [${order1.orderId}] & Outbox Event [${order1.eventId}]`);

  await sleep(400);
  await dispatchOutboxEvents();
  await sleep(200);

  const outbox1 = await getQuery(`SELECT * FROM outbox_events WHERE event_id = ?`, [order1.eventId]);
  console.log(`✓ Outbox status in system_a.db: ${outbox1.status}`);

  const proc1 = await getQueryB(`SELECT * FROM processed_events WHERE event_id = ?`, [order1.eventId]);
  console.log(`✓ Idempotency record in system_b.db: Event [${proc1 ? proc1.event_id : 'MISSING'}]`);

  if (outbox1.status === 'DISPATCHED' && proc1) {
    console.log(`✅ SCENARIO 1 PASSED: Order saved in Website 1 DB and delivered over HMAC Webhook to Website 2 DB!`);
  } else {
    throw new Error('SCENARIO 1 FAILED');
  }

  // SCENARIO 2: Duplicate Delivery Idempotency Protection
  logTestHeader('SCENARIO 2: Duplicate Delivery Prevention on Website 2');
  const invBefore = await getQueryB(`SELECT quantity_reserved FROM inventory WHERE item_id = 'ITEM-PRO-LAPTOP'`);
  
  const dupResult = await simulateDuplicateDelivery(order1.eventId);
  console.log(`✓ Website 2 Webhook Response to Duplicate Payload:`, dupResult);

  const invAfter = await getQueryB(`SELECT quantity_reserved FROM inventory WHERE item_id = 'ITEM-PRO-LAPTOP'`);
  console.log(`✓ Inventory Reserved Before: ${invBefore.quantity_reserved} | After Duplicate Delivery: ${invAfter.quantity_reserved}`);

  if (dupResult.duplicate && invBefore.quantity_reserved === invAfter.quantity_reserved) {
    console.log(`✅ SCENARIO 2 PASSED: Duplicate webhook safely ignored by Website 2 without double reservation!`);
  } else {
    throw new Error('SCENARIO 2 FAILED');
  }

  // SCENARIO 3: HMAC Signature Security Protection
  logTestHeader('SCENARIO 3: HMAC Cryptographic Security Verification');
  const orderSec = await createOrderInSystemA('Eve Hacker', 'ITEM-SMART-PHONE', 'Pixel 9 Pro 512GB', 1, 1199.00);
  
  updateNetworkConfig({ tamperSignature: true });
  try { await dispatchOutboxEvents(); } catch (e) {}

  const outboxSec = await getQuery(`SELECT * FROM outbox_events WHERE event_id = ?`, [orderSec.eventId]);
  const procSec = await getQueryB(`SELECT * FROM processed_events WHERE event_id = ?`, [orderSec.eventId]);
  console.log(`✓ Outbox Status: ${outboxSec.status} | Website 2 DB Processed: ${procSec ? 'EXISTS (FAIL)' : 'NULL (REJECTED)'}`);

  updateNetworkConfig({ tamperSignature: false });

  if (outboxSec.status === 'RETRY' && !procSec) {
    console.log(`✅ SCENARIO 3 PASSED: Tampered HMAC signature correctly rejected by Website 2 with 401 Unauthorized!`);
  } else {
    throw new Error('SCENARIO 3 FAILED');
  }

  console.log(`\n=================================================================`);
  console.log(`🎉 ALL INTER-SYSTEM INTEGRATION TEST SCENARIOS PASSED 100%!`);
  console.log(`=================================================================\n`);
}

runAllTests().catch(err => {
  console.error('❌ Test Failure:', err);
  process.exit(1);
});
