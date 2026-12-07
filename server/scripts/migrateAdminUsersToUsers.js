// server/scripts/migrateAdminUsersToUsers.js
// Idempotent versioned migration wrapper (001_unify_adminusers_into_users).
// Usage: node server/scripts/migrateAdminUsersToUsers.js [--dry-run] [--allow-remote]
require('dotenv').config();
const mongoose = require('mongoose');
const { runMigrations } = require('../migrations/migrator');

const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/vanishlink';

async function migrate() {
  const dryRun = process.argv.includes('--dry-run');
  const allowRemote = process.argv.includes('--allow-remote');

  await mongoose.connect(MONGO_URI);
  try {
    const summary = await runMigrations({
      connection: mongoose.connection,
      targetVersion: '001',
      dryRun,
      mongoUri: MONGO_URI,
      allowRemote,
    });
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await mongoose.disconnect();
  }
}

migrate().catch((err) => {
  console.error('Migration failed:', err.message);
  process.exit(1);
});
