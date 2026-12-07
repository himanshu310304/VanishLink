// server/scripts/runMigrations.js
const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
const mongoose = require('mongoose');
const {
  getMigrationStatus,
  runMigrations,
  rollbackMigration,
} = require('../migrations/migrator');

function loadEnvironment() {
  if (process.env.SKIP_DOTENV === 'true') return;
  const candidates = [
    path.resolve(__dirname, '../.env'),
    path.resolve(__dirname, '../../.env'),
  ];
  for (const envPath of candidates) {
    if (fs.existsSync(envPath)) {
      dotenv.config({ path: envPath, override: false, quiet: true });
    }
  }
}

function redactMongoUri(uri = '') {
  return String(uri).replace(/(mongodb(?:\+srv)?:\/\/)([^/@\s]+@)/gi, '$1***@');
}

function parseArgs(argv) {
  const args = {
    dryRun: argv.includes('--dry-run'),
    status: argv.includes('--status'),
    allowRemote: argv.includes('--allow-remote'),
    targetVersion: null,
    rollbackVersion: null,
  };

  const targetIdx = argv.indexOf('--target');
  if (targetIdx !== -1 && argv[targetIdx + 1]) {
    args.targetVersion = argv[targetIdx + 1];
  }

  const rollbackIdx = argv.indexOf('--rollback');
  if (rollbackIdx !== -1 && argv[rollbackIdx + 1]) {
    args.rollbackVersion = argv[rollbackIdx + 1];
  }

  return args;
}

async function main() {
  loadEnvironment();
  const opts = parseArgs(process.argv.slice(2));
  const mongoUri = process.env.MONGO_URI && String(process.env.MONGO_URI).trim();

  if (!mongoUri) {
    throw new Error(
      'MONGO_URI is required. Set MONGO_URI explicitly or define it in server/.env (see server/.env.example).'
    );
  }

  await mongoose.connect(mongoUri);
  try {
    if (opts.status) {
      const report = await getMigrationStatus({ connection: mongoose.connection });
      console.log(JSON.stringify(report, null, 2));
      return;
    }

    if (opts.rollbackVersion) {
      const res = await rollbackMigration({
        connection: mongoose.connection,
        version: opts.rollbackVersion,
        mongoUri,
        allowRemote: opts.allowRemote,
      });
      console.log(JSON.stringify(res, null, 2));
      return;
    }

    const res = await runMigrations({
      connection: mongoose.connection,
      dryRun: opts.dryRun,
      targetVersion: opts.targetVersion,
      mongoUri,
      allowRemote: opts.allowRemote,
    });
    console.log(JSON.stringify(res, null, 2));
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  const safeMsg = redactMongoUri(err?.message || 'Migration failed');
  console.error('Migration runner error:', safeMsg);
  process.exit(1);
});
