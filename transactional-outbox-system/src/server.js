const express = require('express');
const path = require('path');
const cors = require('cors');

const { initSystemADB, allQuery, getQuery } = require('./db/system_a');
const { initSystemBDB, allQueryB, getQueryB } = require('./db/system_b');
const { createOrderInSystemA, replayDlqEvent, simulateDuplicateDelivery, startOutboxWorker, setSseBroadcastCallback, dispatchOutboxEvents } = require('./services/system_a_service');
const { processWebhookEvent } = require('./services/system_b_service');
const { getNetworkConfig, updateNetworkConfig, getNetworkLogs } = require('./services/network_simulator');

const app = express();
const PORT = process.env.PORT || 4000;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, '../public')));

// Server-Sent Events (SSE) Clients
const sseClients = new Set();

function sendSseEvent(eventType, data) {
  const payload = `event: ${eventType}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of sseClients) {
    client.write(payload);
  }
}

setSseBroadcastCallback((eventType, data) => {
  sendSseEvent(eventType, data);
});

// SSE Stream Endpoint
app.get('/api/events/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  sseClients.add(res);
  res.write(`event: connected\ndata: ${JSON.stringify({ message: 'Realtime SSE connected' })}\n\n`);

  req.on('close', () => {
    sseClients.delete(res);
  });
});

// --- System A Endpoints ---

app.post('/api/orders', async (req, res) => {
  try {
    const { customerName, itemId, itemName, quantity, amount } = req.body;
    const result = await createOrderInSystemA(
      customerName || 'Alice Vance',
      itemId || 'ITEM-PRO-LAPTOP',
      itemName || 'MacBook Pro M4',
      quantity || 1,
      amount || 1999.99
    );
    res.status(201).json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/system-a/orders', async (req, res) => {
  try {
    const orders = await allQuery('SELECT * FROM orders ORDER BY id DESC LIMIT 50');
    res.json({ success: true, orders });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/system-a/outbox', async (req, res) => {
  try {
    const outbox = await allQuery('SELECT * FROM outbox_events ORDER BY id DESC LIMIT 50');
    res.json({ success: true, outbox });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --- System B Webhook & State Endpoints ---

app.post('/api/webhook/order-events', async (req, res) => {
  const signature = req.headers['x-signature'];
  const eventId = req.headers['x-event-id'];
  const payload = req.body;

  try {
    const result = await processWebhookEvent(eventId, payload.event_type || 'ORDER_CREATED', payload, signature);
    res.status(200).json({ success: true, ...result });
  } catch (err) {
    const statusCode = err.statusCode || 500;
    res.status(statusCode).json({
      success: false,
      error: err.message,
      details: err.details
    });
  }
});

app.get('/api/system-b/inventory', async (req, res) => {
  try {
    const inventory = await allQueryB('SELECT * FROM inventory ORDER BY item_id ASC');
    res.json({ success: true, inventory });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/system-b/processed-events', async (req, res) => {
  try {
    const events = await allQueryB('SELECT * FROM processed_events ORDER BY processed_at DESC LIMIT 50');
    res.json({ success: true, events });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --- Network & Fault Injection Endpoints ---

app.get('/api/network/config', (req, res) => {
  res.json({ success: true, config: getNetworkConfig() });
});

app.post('/api/network/config', (req, res) => {
  const updated = updateNetworkConfig(req.body);
  sendSseEvent('NETWORK_CONFIG_UPDATED', updated);
  res.json({ success: true, config: updated });
});

app.get('/api/network/logs', (req, res) => {
  res.json({ success: true, logs: getNetworkLogs() });
});

// --- Outbox Control & DLQ Endpoints ---

app.post('/api/outbox/dispatch', async (req, res) => {
  try {
    await dispatchOutboxEvents();
    res.json({ success: true, message: 'Outbox dispatch triggered manually' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/outbox/replay/:eventId', async (req, res) => {
  try {
    const result = await replayDlqEvent(req.params.eventId);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/outbox/duplicate/:eventId', async (req, res) => {
  try {
    const result = await simulateDuplicateDelivery(req.params.eventId);
    res.json({ success: true, result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --- Consensus & Synchronization Audit Endpoint ---

app.get('/api/consensus', async (req, res) => {
  try {
    // Total quantity ordered in System A for confirmed orders
    const systemAOrderSum = await getQuery(
      `SELECT SUM(quantity) as total_ordered, COUNT(*) as total_orders FROM orders WHERE status = 'CONFIRMED'`
    );

    // Total quantity reserved in System B
    const systemBInventorySum = await getQueryB(
      `SELECT SUM(quantity_reserved) as total_reserved FROM inventory`
    );

    const totalOrdered = systemAOrderSum?.total_ordered || 0;
    const totalOrders = systemAOrderSum?.total_orders || 0;
    const totalReserved = systemBInventorySum?.total_reserved || 0;
    const inConsensus = (totalOrdered === totalReserved);

    res.json({
      success: true,
      inConsensus,
      metrics: {
        systemA: { confirmedOrdersCount: totalOrders, totalItemsOrdered: totalOrdered },
        systemB: { totalItemsReserved: totalReserved },
        difference: totalOrdered - totalReserved
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Initialize Databases and Start Server
async function startServer() {
  await initSystemADB();
  await initSystemBDB();

  startOutboxWorker(2000); // Poll outbox every 2 seconds

  app.listen(PORT, () => {
    console.log(`=======================================================`);
    console.log(`🚀 Transactional Outbox System Backend Running on http://localhost:${PORT}`);
    console.log(`   System A DB: data/system_a.db`);
    console.log(`   System B DB: data/system_b.db`);
    console.log(`=======================================================`);
  });
}

startServer();

module.exports = app;
