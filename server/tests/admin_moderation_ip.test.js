// server/tests/admin_moderation_ip.test.js
const request = require('supertest');
const mongoose = require('mongoose');

const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/vanishlink_test';

let app;
let User;
let Link;
let AuditLog;
let FlagReport;
let signToken;
let clearAllIPBlocksForTest;

let regularUser;
let regularToken;
let adminUser;
let adminToken;

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  process.env.MONGO_URI = MONGO_URI;

  if (mongoose.connection.readyState === 0) {
    await mongoose.connect(MONGO_URI);
  }

  const serverModule = require('../index');
  app = serverModule.app;
  User = require('../models/User');
  Link = require('../models/Link');
  AuditLog = require('../models/AuditLog');
  FlagReport = require('../models/FlagReport');
  ({ signToken } = require('../routes/authRoutes'));
  ({ clearAllIPBlocksForTest } = require('../middleware/ipBlocker'));

  regularUser = await User.create({
    name: 'Mod Regular User',
    email: `mod-reg-${Date.now()}@test.com`,
    password: 'Password123',
    role: 'user',
  });
  adminUser = await User.create({
    name: 'Mod Admin User',
    email: `mod-admin-${Date.now()}@test.com`,
    password: 'Password123',
    role: 'admin',
  });

  regularToken = signToken(regularUser);
  adminToken = signToken(adminUser);
});

afterEach(() => {
  clearAllIPBlocksForTest();
});

afterAll(async () => {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.connection.close();
  }
});

describe('Admin Governance, Moderation, Audit Redaction, IP Blocker & Ban Enforcement', () => {
  test('Moderation report submission, listing, blocking, and deletion cascade work properly', async () => {
    const badLink = await Link.create({
      title: 'Abuse Target',
      slug: `abuse-${Date.now()}`,
      targetUrl: 'https://example.com/phishing-target',
      ownerEmail: adminUser.email,
      createdBy: adminUser._id,
      status: 'active',
    });

    // Owner cannot self-report their own link (400)
    const selfReportRes = await request(app)
      .post('/api/moderation/report')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        linkId: badLink._id,
        reason: 'PHISHING',
        description: 'Self-report attempt',
      });
    expect(selfReportRes.status).toBe(400);

    const reportRes = await request(app)
      .post('/api/moderation/report')
      .set('Authorization', `Bearer ${regularToken}`)
      .send({
        linkId: badLink._id,
        reason: 'PHISHING',
        description: 'Suspicious phishing page',
      });
    expect(reportRes.status).toBe(201);
    const reportId = reportRes.body.reportId;

    // Duplicate open report from the same user returns 409 Conflict
    const dupReportRes = await request(app)
      .post('/api/moderation/report')
      .set('Authorization', `Bearer ${regularToken}`)
      .send({
        linkId: badLink._id,
        reason: 'PHISHING',
        description: 'Duplicate submission',
      });
    expect(dupReportRes.status).toBe(409);

    // My reports includes populated linkDetails
    const myReportsRes = await request(app)
      .get('/api/moderation/my-reports')
      .set('Authorization', `Bearer ${regularToken}`);
    expect(myReportsRes.status).toBe(200);
    const mine = myReportsRes.body.find((r) => r._id === reportId);
    expect(mine.linkDetails.targetUrl).toBe('https://example.com/phishing-target');

    // Admin list populates linkId.targetUrl cleanly
    const listRes = await request(app)
      .get('/api/moderation/reports?status=PENDING')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(listRes.status).toBe(200);
    const listed = listRes.body.reports.find((r) => r._id === reportId);
    expect(listed.linkId.targetUrl).toBe('https://example.com/phishing-target');

    // Admin reviews & blocks the link -> status: blocked AND moderationStatus: removed
    const reviewRes = await request(app)
      .patch(`/api/moderation/reports/${reportId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'APPROVED', actionTaken: 'BLOCKED', reviewNotes: 'Confirmed phishing' });
    expect(reviewRes.status).toBe(200);

    const updatedLink = await Link.findById(badLink._id);
    expect(updatedLink.status).toBe('blocked');
    expect(updatedLink.moderationStatus).toBe('removed');

    // Blocked link is immediately rejected on /r/:slug
    const redirAfterBlock = await request(app).get(`/r/${badLink.slug}`);
    expect(redirAfterBlock.status).toBe(403);

    await FlagReport.deleteOne({ _id: reportId });
    await Link.deleteOne({ _id: badLink._id });
  });

  test('Admin IP blocking validates IP format, returns metadata objects, blocks requests, and unblocks', async () => {
    const invalidRes = await request(app)
      .post('/api/admin/security/block-ip')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ip: '999.999.999.999' });
    expect(invalidRes.status).toBe(400);

    const blockRes = await request(app)
      .post('/api/admin/security/block-ip')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ip: '203.0.113.55', reason: 'Unit test block check' });
    expect(blockRes.status).toBe(200);

    const listRes = await request(app)
      .get('/api/admin/security/blocked-ips')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(listRes.status).toBe(200);
    const entry = listRes.body.blockedIPs.find((item) => item.ip === '203.0.113.55');
    expect(entry).toBeDefined();
    expect(entry.reason).toBe('Unit test block check');
    expect(entry.blockedAt).toBeDefined();

    const unblockRes = await request(app)
      .post('/api/admin/security/unblock-ip')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ip: '203.0.113.55' });
    expect(unblockRes.status).toBe(200);

    // Block loopback IP itself -> subsequent requests from 127.0.0.1 receive 403 without localhost bypass
    await request(app)
      .post('/api/admin/security/block-ip')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ip: '127.0.0.1', reason: 'Loopback block check' });

    const blockedReq = await request(app).get('/api/health');
    expect(blockedReq.status).toBe(403);
    expect(blockedReq.body.blocked).toBe(true);

    // Clear manually -> requests recover cleanly
    clearAllIPBlocksForTest();
    const okAfterClear = await request(app).get('/api/health');
    expect(okAfterClear.status).toBe(200);
  });

  test('Admin user ban invalidates existing JWT immediately and prevents self-ban', async () => {
    const selfBan = await request(app)
      .patch(`/api/admin/users/${adminUser._id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'banned' });
    expect(selfBan.status).toBe(400);

    const temp = await User.create({
      name: 'Temp Ban Target',
      email: `temp-ban-${Date.now()}@test.com`,
      password: 'Password123',
      role: 'user',
    });
    const tempToken = signToken(temp);

    const banRes = await request(app)
      .patch(`/api/admin/users/${temp._id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'banned' });
    expect(banRes.status).toBe(200);
    expect(banRes.body.status).toBe('banned');

    const deniedMe = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${tempToken}`);
    expect(deniedMe.status).toBe(403);

    await User.deleteOne({ _id: temp._id });
  });

  test('Audit log endpoint escapes regex search, clamps limits, and redacts sensitive fields', async () => {
    const regexAttackRes = await request(app)
      .get('/api/admin/audit-logs?search=[[[[(&limit=9999')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(regexAttackRes.status).toBe(200);
    expect(regexAttackRes.body.limit).toBe(100);

    const { createAuditLog } = require('../middleware/auditLogger');
    await createAuditLog('SYSTEM_EVENT', adminUser, 'redaction-test', {
      password: 'should-not-appear',
      webhookSecret: 'should-not-appear-2',
      safeField: 'visible',
    });

    const latest = await AuditLog.findOne({ target: 'redaction-test' }).sort({ timestamp: -1 });
    expect(latest.details.password).toBe('[REDACTED]');
    expect(latest.details.webhookSecret).toBe('[REDACTED]');
    expect(latest.details.safeField).toBe('visible');
  });
});
