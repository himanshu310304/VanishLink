// server/tests/migration_and_contracts.test.js
const bcrypt = require('bcryptjs');
const request = require('supertest');
const mongoose = require('mongoose');

const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/vanishlink_test';
const deriveTestDbUri = (dbName) => {
  const parsed = new URL(MONGO_URI);
  parsed.pathname = `/${dbName}`;
  return parsed.toString();
};
const MIG_FIXTURE_URI = deriveTestDbUri(`vanishlink_mig_fixture_${Date.now()}`);

const {
  isRemoteMongoUri,
  getMigrationStatus,
  runMigrations,
  rollbackMigration,
} = require('../migrations/migrator');

let app;
let User;
let Link;
let signToken;
let migConn;
let contractUser;
let contractToken;
let contractAdmin;
let contractAdminToken;

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  process.env.MONGO_URI = MONGO_URI;

  if (mongoose.connection.readyState === 0) {
    await mongoose.connect(MONGO_URI);
  }

  migConn = await mongoose.createConnection(MIG_FIXTURE_URI).asPromise();

  ({ app } = require('../index'));
  User = require('../models/User');
  Link = require('../models/Link');
  ({ signToken } = require('../routes/authRoutes'));

  contractUser = await User.create({
    name: 'Contract User',
    email: `contract-u-${Date.now()}@test.com`,
    password: 'Password123',
    role: 'user',
  });
  contractAdmin = await User.create({
    name: 'Contract Admin',
    email: `contract-a-${Date.now()}@test.com`,
    password: 'Password123',
    role: 'admin',
  });
  contractToken = signToken(contractUser);
  contractAdminToken = signToken(contractAdmin);
});

afterAll(async () => {
  if (migConn && migConn.readyState !== 0) {
    await migConn.db.dropDatabase();
    await migConn.close();
  }
  if (mongoose.connection.readyState !== 0) {
    await mongoose.connection.close();
  }
});

describe('Safe Versioned Migrations & Synthetic Fixture Validation', () => {
  test('Dry-run, apply, idempotency, checksum verification, remote guard & rollback rules work safely', async () => {
    const db = migConn.db;

    // Seed synthetic legacy fixtures: adminusers + users + links
    const existingUserId = new mongoose.Types.ObjectId();
    const backfilledOwnerId = new mongoose.Types.ObjectId();
    const existingBcryptHash = await bcrypt.hash('AlreadyHashedPass', 10);

    await db.collection('users').insertMany([
      {
        _id: existingUserId,
        name: 'Legacy Overlap User',
        email: 'overlap@legacy.test',
        role: 'user',
        status: 'active',
        tokenVersion: 1,
      },
      {
        _id: backfilledOwnerId,
        name: 'Case Owner',
        email: 'caseowner@legacy.test',
        role: 'user',
        status: 'active',
        tokenVersion: 0,
      },
    ]);

    await db.collection('adminusers').insertMany([
      {
        name: 'Legacy Overlap User',
        email: '  OVERLAP@legacy.test ',
        role: 'regular',
        status: 'banned',
        twoFactorEnabled: true,
        timezone: 'America/New_York',
      },
      {
        name: 'Legacy Imported Admin',
        email: 'imported-admin@legacy.test',
        role: 'admin',
        status: 'active',
      },
      {
        name: 'Invalid Row',
        email: 'not-an-email',
      },
    ]);

    await db.collection('links').insertMany([
      {
        title: 'Legacy Plaintext Protected Private',
        slug: 'legacy-priv-pw',
        targetUrl: 'https://example.com/private-vault',
        password: 'PlaintextLegacyPassword',
        visibility: 'private',
        ownerEmail: '  CASEOWNER@Legacy.Test ',
        isOneTime: true,
      },
      {
        title: 'Legacy Already Hashed Public',
        slug: 'legacy-pub-hash',
        targetUrl: 'https://example.com/public-hashed',
        password: existingBcryptHash,
        passwordVersion: 2,
        visibility: 'public',
      },
      {
        title: 'Legacy Public Link',
        slug: 'legacy-public-plain',
        targetUrl: 'https://example.com/public-open',
        password: null,
        isRecipientBound: false,
      },
      {
        title: 'Legacy Recipient Bound No Visibility',
        slug: 'legacy-zt-default',
        targetUrl: 'https://example.com/zt-only',
        isRecipientBound: true,
      },
    ]);

    // 1. Remote URI write guard
    expect(isRemoteMongoUri('mongodb+srv://cluster0.mongodb.net/prod')).toBe(true);
    expect(isRemoteMongoUri('mongodb://127.0.0.1:27017/vanishlink')).toBe(false);
    await expect(
      runMigrations({
        connection: migConn,
        mongoUri: 'mongodb+srv://cluster0.mongodb.net/prod',
        dryRun: false,
      })
    ).rejects.toThrow(/remote MongoDB URI/i);

    // 2. Dry-run mutates zero records and records nothing in schema_migrations
    const drySummary = await runMigrations({ connection: migConn, dryRun: true });
    expect(drySummary.dryRun).toBe(true);
    expect(drySummary.results).toHaveLength(3);
    expect(drySummary.results.map((r) => r.status)).toEqual(['dry_run', 'dry_run', 'dry_run']);

    const prePrivLink = await db.collection('links').findOne({ slug: 'legacy-priv-pw' });
    expect(prePrivLink.password).toBe('PlaintextLegacyPassword');
    expect(await db.collection('schema_migrations').countDocuments()).toBe(0);

    // 3. Apply migrations
    const applySummary = await runMigrations({ connection: migConn, dryRun: false });
    expect(applySummary.results.map((r) => r.status)).toEqual(['applied', 'applied', 'applied']);

    // Verify 001 results
    const migratedOverlap = await db.collection('users').findOne({ email: 'overlap@legacy.test' });
    expect(migratedOverlap.status).toBe('banned');
    expect(migratedOverlap.tokenVersion).toBe(2);
    expect(migratedOverlap.timezone).toBe('America/New_York');
    expect(migratedOverlap.twoFactorEnabled).toBe(true);
    const importedAdmin = await db.collection('users').findOne({ email: 'imported-admin@legacy.test' });
    expect(importedAdmin.role).toBe('admin');

    // Verify 002 & 003 preserve privacy/protected state & public links
    const postPrivLink = await db.collection('links').findOne({ slug: 'legacy-priv-pw' });
    expect(postPrivLink.password).toMatch(/^\$2[aby]\$/);
    expect(await bcrypt.compare('PlaintextLegacyPassword', postPrivLink.password)).toBe(true);
    expect(postPrivLink.visibility).toBe('private'); // Protected link stayed private!
    expect(postPrivLink.ownerEmail).toBe('caseowner@legacy.test');
    expect(String(postPrivLink.createdBy)).toBe(String(backfilledOwnerId));
    expect(postPrivLink.maxClicks).toBe(1);

    const postAlreadyHashed = await db.collection('links').findOne({ slug: 'legacy-pub-hash' });
    expect(postAlreadyHashed.password).toBe(existingBcryptHash);
    expect(postAlreadyHashed.passwordVersion).toBe(2); // Untouched

    const postPublic = await db.collection('links').findOne({ slug: 'legacy-public-plain' });
    expect(postPublic.visibility).toBe('public');
    expect(postPublic.status).toBe('active');

    const postZt = await db.collection('links').findOne({ slug: 'legacy-zt-default' });
    expect(postZt.visibility).toBe('private'); // Recipient-bound never defaults public

    // 4. Repeat execution skips cleanly (idempotent)
    const rerun = await runMigrations({ connection: migConn });
    expect(rerun.results.every((r) => r.status === 'skipped' && r.reason === 'already_applied')).toBe(true);

    // 5. Non-reversible 001 & 002 refuse rollback; reversible 003 rolls back cleanly
    await expect(rollbackMigration({ connection: migConn, version: '001' })).rejects.toThrow(
      /cannot be rolled back automatically/i
    );
    await expect(rollbackMigration({ connection: migConn, version: '002' })).rejects.toThrow(
      /cannot be rolled back automatically/i
    );

    const rb003 = await rollbackMigration({ connection: migConn, version: '003' });
    expect(rb003.status).toBe('rolled_back');
    const revertedPriv = await db.collection('links').findOne({ slug: 'legacy-priv-pw' });
    expect(revertedPriv.createdBy).toBeUndefined();
    expect(revertedPriv.ownerEmail).toBe('  CASEOWNER@Legacy.Test ');

    // Re-apply 003, then verify tamper checksum detection
    await runMigrations({ connection: migConn, targetVersion: '003' });
    await db
      .collection('schema_migrations')
      .updateOne({ version: '003' }, { $set: { checksum: 'tampered-checksum' } });

    const statusWithDrift = await getMigrationStatus({ connection: migConn });
    expect(statusWithDrift.integrityIssues).toHaveLength(1);
    await expect(runMigrations({ connection: migConn })).rejects.toThrow(/checksum mismatch/i);
  });
});

describe('API Schema Contract Consistency Verification', () => {
  test('Public, Link, Settings Export, Health & Readiness endpoints strictly conform to documented schemas', async () => {
    const healthRes = await request(app).get('/api/health');
    expect(healthRes.status).toBe(200);
    expect(healthRes.body).toEqual(
      expect.objectContaining({
        status: 'ok',
        db: 'connected',
        uptime: expect.any(Number),
      })
    );

    const readyRes = await request(app).get('/api/ready');
    expect(readyRes.status).toBe(200);
    expect(readyRes.body).toEqual({ status: 'ready', db: 'connected' });

    const pubFlags = await request(app).get('/api/settings/public');
    expect(pubFlags.status).toBe(200);
    expect(pubFlags.body).toEqual(
      expect.objectContaining({
        enableAnalytics: expect.any(Boolean),
        enableQRCodes: expect.any(Boolean),
        allowAnonymousLinks: expect.any(Boolean),
        maxLinkTTL: expect.any(Number),
      })
    );

    const createRes = await request(app)
      .post('/api/links')
      .set('Authorization', `Bearer ${contractToken}`)
      .send({
        targetUrl: 'https://example.com/contract-target',
        password: 'ContractSecretPassword',
        webhookConfig: {
          enabled: true,
          url: 'https://93.184.216.34/webhook-hook',
          secret: 'SuperSecretWebhookKey',
          triggers: { onFirstClick: true },
        },
      });
    expect(createRes.status).toBe(201);
    expect(createRes.body.password).toBeUndefined();
    expect(createRes.body.hasPassword).toBe(true);
    expect(createRes.body.webhookConfig.secret).toBeUndefined();
    expect(createRes.body.webhookConfig.hasSecret).toBe(true);

    // Pre-unlock metadata redacts targetUrl & webhookConfig
    const metaLocked = await request(app).get(`/api/links/${createRes.body.slug}`);
    expect(metaLocked.status).toBe(200);
    expect(metaLocked.body.status).toBe('active');
    expect(metaLocked.body.link.targetUrl).toBeUndefined();
    expect(metaLocked.body.link.ownerEmail).toBeUndefined();
    expect(metaLocked.body.link.webhookConfig).toBeUndefined();

    // Settings GDPR export strips passwords & webhook secrets
    const exportRes = await request(app)
      .get('/api/settings/export')
      .set('Authorization', `Bearer ${contractToken}`);
    expect(exportRes.status).toBe(200);
    expect(exportRes.body.user.password).toBeUndefined();
    const exportedLink = exportRes.body.links.find((l) => l.slug === createRes.body.slug);
    expect(exportedLink.password).toBeUndefined();
    expect(exportedLink.webhookConfig.secret).toBeUndefined();
    expect(exportedLink.hasPassword).toBe(true);

    // Admin overview shape check
    const overviewRes = await request(app)
      .get('/api/admin/overview')
      .set('Authorization', `Bearer ${contractAdminToken}`);
    expect(overviewRes.status).toBe(200);
    expect(overviewRes.body).toEqual(
      expect.objectContaining({
        totalLinks: expect.any(Number),
        totalClicks: expect.any(Number),
        activeLinks: expect.any(Number),
        uniqueVisitors: expect.any(Number),
        mobilePercent: expect.any(Number),
        timeline: expect.any(Array),
        recentEvents: expect.any(Array),
      })
    );

    await Link.deleteOne({ _id: createRes.body._id });
  });
});
