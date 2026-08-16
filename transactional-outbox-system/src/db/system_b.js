const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const fs = require('fs');

const DB_PATH = path.join(__dirname, '../../data/system_b.db');

const dataDir = path.dirname(DB_PATH);
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const dbB = new sqlite3.Database(DB_PATH);

function runQueryB(sql, params = []) {
  return new Promise((resolve, reject) => {
    dbB.run(sql, params, function (err) {
      if (err) return reject(err);
      resolve(this);
    });
  });
}

function getQueryB(sql, params = []) {
  return new Promise((resolve, reject) => {
    dbB.get(sql, params, (err, row) => {
      if (err) return reject(err);
      resolve(row);
    });
  });
}

function allQueryB(sql, params = []) {
  return new Promise((resolve, reject) => {
    dbB.all(sql, params, (err, rows) => {
      if (err) return reject(err);
      resolve(rows);
    });
  });
}

async function initSystemBDB() {
  await runQueryB(`
    CREATE TABLE IF NOT EXISTS inventory (
      item_id TEXT PRIMARY KEY,
      item_name TEXT NOT NULL,
      quantity_reserved INTEGER NOT NULL DEFAULT 0,
      quantity_available INTEGER NOT NULL DEFAULT 1000,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);

  await runQueryB(`
    CREATE TABLE IF NOT EXISTS processed_events (
      event_id TEXT PRIMARY KEY,
      event_type TEXT NOT NULL,
      processed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      status TEXT NOT NULL DEFAULT 'SUCCESS',
      result_summary TEXT
    );
  `);

  // Seed default inventory items if empty
  const count = await getQueryB(`SELECT COUNT(*) as count FROM inventory;`);
  if (count && count.count === 0) {
    await runQueryB(`
      INSERT INTO inventory (item_id, item_name, quantity_reserved, quantity_available)
      VALUES 
        ('ITEM-PRO-LAPTOP', 'MacBook Pro M4', 0, 500),
        ('ITEM-SMART-PHONE', 'Pixel 9 Pro', 0, 1000),
        ('ITEM-HEADPHONES', 'Wireless Noise Canceling Headphones', 0, 750);
    `);
  }
}

module.exports = {
  dbB,
  runQueryB,
  getQueryB,
  allQueryB,
  initSystemBDB
};
