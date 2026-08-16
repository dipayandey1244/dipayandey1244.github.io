const express = require('express');
const path = require('path');
const cors = require('cors');

const { initSystemBDB, allQueryB, getQueryB } = require('./db/system_b');
const { processWebhookEvent } = require('./services/system_b_service');
const { getQuery, allQuery } = require('./db/system_a');

const app = express();
const PORT = process.env.PORT_B || 4002;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, '../public/apexlogistics')));

const sseClientsB = new Set();

function sendSseEventB(eventType, data) {
  const payload = `event: ${eventType}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of sseClientsB) {
    client.write(payload);
  }
}

app.get('/api/events/stream_b', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  sseClientsB.add(res);
  res.write(`event: connected\ndata: ${JSON.stringify({ message: 'ApexLogistics SSE connected' })}\n\n`);

  req.on('close', () => {
    sseClientsB.delete(res);
  });
});

// System B Webhook Receiver Endpoint
app.post('/api/webhook/order-events', async (req, res) => {
  const signature = req.headers['x-signature'];
  const eventId = req.headers['x-event-id'];
  const payload = req.body;

  try {
    const result = await processWebhookEvent(eventId, payload.event_type || 'ORDER_CREATED', payload, signature);
    sendSseEventB('WEBHOOK_RECEIVED', { eventId, result, payload });
    res.status(200).json({ success: true, ...result });
  } catch (err) {
    const statusCode = err.statusCode || 500;
    sendSseEventB('WEBHOOK_FAILED', { eventId, error: err.message, statusCode });
    res.status(statusCode).json({
      success: false,
      error: err.message,
      details: err.details
    });
  }
});

app.get('/api/inventory', async (req, res) => {
  try {
    const inventory = await allQueryB('SELECT * FROM inventory ORDER BY item_id ASC');
    res.json({ success: true, inventory });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/processed-events', async (req, res) => {
  try {
    const events = await allQueryB('SELECT * FROM processed_events ORDER BY processed_at DESC LIMIT 50');
    res.json({ success: true, events });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/consensus', async (req, res) => {
  try {
    const systemAOrderSum = await getQuery(
      `SELECT SUM(quantity) as total_ordered, COUNT(*) as total_orders FROM orders WHERE status = 'CONFIRMED'`
    );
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

async function startServerB() {
  await initSystemBDB();

  app.listen(PORT, () => {
    console.log(`=======================================================`);
    console.log(`📦 WEBSITE 2: ApexLogistics Warehouse Portal Running on http://localhost:${PORT}`);
    console.log(`   Database: data/system_b.db`);
    console.log(`=======================================================`);
  });
}

startServerB();

module.exports = app;
