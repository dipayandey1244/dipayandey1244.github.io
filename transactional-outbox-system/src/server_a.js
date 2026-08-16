const express = require('express');
const path = require('path');
const cors = require('cors');

const { initSystemADB, allQuery } = require('./db/system_a');
const { createOrderInSystemA, replayDlqEvent, simulateDuplicateDelivery, startOutboxWorker, setSseBroadcastCallback, dispatchOutboxEvents } = require('./services/system_a_service');
const { getNetworkConfig, updateNetworkConfig, getNetworkLogs } = require('./services/network_simulator');

const app = express();
const PORT = process.env.PORT_A || 4001;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, '../public/shopsphere')));

const sseClientsA = new Set();

function sendSseEventA(eventType, data) {
  const payload = `event: ${eventType}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of sseClientsA) {
    client.write(payload);
  }
}

setSseBroadcastCallback((eventType, data) => {
  sendSseEventA(eventType, data);
});

app.get('/api/events/stream_a', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  sseClientsA.add(res);
  res.write(`event: connected\ndata: ${JSON.stringify({ message: 'ShopSphere SSE connected' })}\n\n`);

  req.on('close', () => {
    sseClientsA.delete(res);
  });
});

// Create Customer Order in ShopSphere Storefront
app.post('/api/orders', async (req, res) => {
  try {
    const { customerName, itemId, itemName, quantity, amount } = req.body;
    const result = await createOrderInSystemA(
      customerName || 'Sophia Chen',
      itemId || 'ITEM-PRO-LAPTOP',
      itemName || 'MacBook Pro 16" M4 Max',
      quantity || 1,
      amount || 3499.00
    );
    res.status(201).json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/orders', async (req, res) => {
  try {
    const orders = await allQuery('SELECT * FROM orders ORDER BY id DESC LIMIT 50');
    res.json({ success: true, orders });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/outbox', async (req, res) => {
  try {
    const outbox = await allQuery('SELECT * FROM outbox_events ORDER BY id DESC LIMIT 50');
    res.json({ success: true, outbox });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/network/config', (req, res) => {
  res.json({ success: true, config: getNetworkConfig() });
});

app.post('/api/network/config', (req, res) => {
  const updated = updateNetworkConfig(req.body);
  sendSseEventA('NETWORK_CONFIG_UPDATED', updated);
  res.json({ success: true, config: updated });
});

app.get('/api/network/logs', (req, res) => {
  res.json({ success: true, logs: getNetworkLogs() });
});

app.post('/api/outbox/dispatch', async (req, res) => {
  try {
    await dispatchOutboxEvents();
    res.json({ success: true });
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

async function startServerA() {
  await initSystemADB();
  startOutboxWorker(2000);

  app.listen(PORT, () => {
    console.log(`=======================================================`);
    console.log(`🛒 WEBSITE 1: ShopSphere E-Commerce Storefront Running on http://localhost:${PORT}`);
    console.log(`   Database: data/system_a.db`);
    console.log(`=======================================================`);
  });
}

startServerA();

module.exports = app;
