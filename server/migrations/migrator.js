// server/migrations/migrator.js
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const SchemaMigrationModel = require('../models/SchemaMigration');

const MIGRATIONS = [
  {
    file: path.join(__dirname, '001_unify_adminusers_into_users.js'),
    module: require('./001_unify_adminusers_into_users'),
  },
  {
    file: path.join(__dirname, '002_hash_plaintext_link_passwords.js'),
    module: require('./002_hash_plaintext_link_passwords'),
  },
  {
    file: path.join(__dirname, '003_backfill_link_defaults.js'),
    module: require('./003_backfill_link_defaults'),
  },
];

function computeChecksum(filePath) {
  const bytes = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function getRegisteredMigrations() {
  return MIGRATIONS.map((entry) => ({
    ...entry.module,
    checksum: computeChecksum(entry.file),
  }));
}

function isRemoteMongoUri(uri) {
  if (!uri || typeof uri !== 'string') return false;
  const trimmed = uri.trim().toLowerCase();
  if (trimmed.startsWith('mongodb+srv://')) return true;
  const hostPart = trimmed.replace(/^mongodb:\/\//, '').split('/')[0];
  const hosts = hostPart.split('@').pop().split(',');
  return hosts.some((host) => {
    const hostname = host.split(':')[0].trim();
    return hostname && hostname !== '127.0.0.1' && hostname !== 'localhost' && hostname !== '::1';
  });
}

function assertWriteAllowed({ mongoUri, allowRemote = false, dryRun = false }) {
  if (dryRun) return;
  if (isRemoteMongoUri(mongoUri)) {
    const authorized = allowRemote && process.env.VANISHLINK_ALLOW_REMOTE_MIGRATION === 'YES';
    if (!authorized) {
      throw new Error(
        'Refusing to execute mutating database migrations against a remote MongoDB URI without explicit --allow-remote AND VANISHLINK_ALLOW_REMOTE_MIGRATION=YES.'
      );
    }
  }
}

function getLedgerModel(connection) {
  return (
    connection.models.SchemaMigration ||
    connection.model('SchemaMigration', SchemaMigrationModel.schema)
  );
}

async function getMigrationStatus({ connection = mongoose.connection }) {
  const Ledger = getLedgerModel(connection);
  await Ledger.createIndexes().catch(() => {});
  const registered = getRegisteredMigrations();
  const appliedDocs = await Ledger.find({}).sort({ version: 1 }).lean();
  const appliedByVersion = new Map(appliedDocs.map((doc) => [doc.version, doc]));

  const applied = [];
  const pending = [];
  const integrityIssues = [];

  for (const mig of registered) {
    const record = appliedByVersion.get(mig.version);
    if (!record) {
      pending.push({
        version: mig.version,
        name: mig.name,
        reversible: mig.reversible,
        checksum: mig.checksum,
      });
      continue;
    }

    const checksumMatches = record.checksum === mig.checksum;
    if (!checksumMatches) {
      integrityIssues.push({
        version: mig.version,
        name: mig.name,
        recordedChecksum: record.checksum,
        currentChecksum: mig.checksum,
      });
    }

    applied.push({
      version: record.version,
      name: record.name,
      reversible: record.reversible,
      appliedAt: record.appliedAt,
      checksumMatches,
      stats: record.stats || {},
    });
  }

  return { applied, pending, integrityIssues };
}

async function runMigrations({
  connection = mongoose.connection,
  dryRun = false,
  targetVersion = null,
  mongoUri = process.env.MONGO_URI || '',
  allowRemote = false,
} = {}) {
  assertWriteAllowed({ mongoUri, allowRemote, dryRun });
  const Ledger = getLedgerModel(connection);
  await Ledger.createIndexes().catch(() => {});

  const registered = getRegisteredMigrations();
  const appliedDocs = await Ledger.find({}).lean();
  const appliedByVersion = new Map(appliedDocs.map((doc) => [doc.version, doc]));

  const results = [];

  for (const mig of registered) {
    if (targetVersion && mig.version !== targetVersion) continue;

    const existing = appliedByVersion.get(mig.version);
    if (existing) {
      if (existing.checksum !== mig.checksum) {
        throw new Error(
          `Migration checksum mismatch for ${mig.version} (${mig.name}): recorded=${existing.checksum}, current=${mig.checksum}`
        );
      }
      results.push({
        version: mig.version,
        name: mig.name,
        status: 'skipped',
        reason: 'already_applied',
        appliedAt: existing.appliedAt,
      });
      continue;
    }

    const stats = await mig.up({ connection, dryRun });

    if (dryRun) {
      results.push({
        version: mig.version,
        name: mig.name,
        status: 'dry_run',
        stats,
      });
      continue;
    }

    try {
      await Ledger.create({
        version: mig.version,
        name: mig.name,
        checksum: mig.checksum,
        reversible: Boolean(mig.reversible),
        appliedAt: new Date(),
        stats,
      });
    } catch (err) {
      if (err && err.code === 11000) {
        throw new Error(
          `Duplicate concurrent migration execution detected for version ${mig.version} (${mig.name}).`
        );
      }
      throw err;
    }

    results.push({
      version: mig.version,
      name: mig.name,
      status: 'applied',
      stats,
    });
  }

  return { dryRun: Boolean(dryRun), results };
}

async function rollbackMigration({
  connection = mongoose.connection,
  version,
  mongoUri = process.env.MONGO_URI || '',
  allowRemote = false,
} = {}) {
  if (!version) {
    throw new Error('Rollback version is required (e.g. --rollback 003).');
  }

  assertWriteAllowed({ mongoUri, allowRemote, dryRun: false });
  const registered = getRegisteredMigrations();
  const mig = registered.find((entry) => entry.version === version);
  if (!mig) {
    throw new Error(`Unknown migration version: ${version}`);
  }

  const Ledger = getLedgerModel(connection);
  const record = await Ledger.findOne({ version }).lean();
  if (!record) {
    throw new Error(`Migration ${version} (${mig.name}) is not currently applied.`);
  }

  if (!mig.reversible) {
    throw new Error(
      `Migration ${version} (${mig.name}) cannot be rolled back automatically: ${mig.rollbackLimitation}`
    );
  }

  const rollbackStats = await mig.down({ connection, ledgerRecord: record });
  await Ledger.deleteOne({ version });

  return {
    version,
    name: mig.name,
    status: 'rolled_back',
    rollbackStats,
  };
}

module.exports = {
  getRegisteredMigrations,
  isRemoteMongoUri,
  getMigrationStatus,
  runMigrations,
  rollbackMigration,
};
