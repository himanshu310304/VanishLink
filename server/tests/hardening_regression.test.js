// server/tests/hardening_regression.test.js
const { execFile } = require('child_process');
const path = require('path');
const request = require('supertest');
const mongoose = require('mongoose');

const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/vanishlink_test';

let app;
let User;
let Link;
let Invitation;
let AuditLog;
let SystemSettings;
let signToken;
let countCurrentlyActiveLinks;
let setEmailTransportForTest;

let regularUser;
let userToken;
let adminUser;
let adminToken;

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  process.env.MONGO_URI = MONGO_URI;

  if (mongoose.connection.readyState === 0) {
    await mongoose.connect(MONGO_URI);
  }

  ({ app } = require('../index'));
  User = require('../models/User');
  Link = require('../models/Link');
  Invitation = require('../models/Invitation');
  AuditLog = require('../models/AuditLog');
  SystemSettings = require('../models/SystemSettings');
  ({ signToken } = require('../routes/authRoutes'));
  ({ countCurrentlyActiveLinks } = require('../services/linkConsumptionService'));
  ({ setEmailTransportForTest } = require('../utils/emailService'));

  regularUser = await User.create({
    name: 'Hardening Tester',
    email: `harden-u-${Date.now()}@test.com`,
    password: 'Password123',
    role: 'user',
    notificationSettings: { emailOnDestruction: true, suspiciousActivity: true },
    securitySettings: { notifyNewDevice: false, notifyFailedAttempt: true },
  });
  adminUser = await User.create({
    name: 'Hardening Admin',
    email: `harden-a-${Date.now()}@test.com`,
    password: 'Password123',
    role: 'admin',
  });

  userToken = signToken(regularUser);
  adminToken = signToken(adminUser);
});

afterEach(() => {
  setEmailTransportForTest(null);
});

afterAll(async () => {
  setEmailTransportForTest(null);
  if (mongoose.connection.readyState !== 0) {
    await mongoose.connection.close();
  }
});

describe('N-13 Malformed URL Encoding & Error Handler Hygiene', () => {
  test('Malformed percent-encoded route parameters return 400 JSON without stack traces', async () => {
    const malformedRoutes = [
      '/r/%E0%A4%A',
      '/api/links/%E0%A4%A',
      '/api/zero-trust/invitation/%E0%A4%A',
      '/r/%2',
      '/api/links/%zz',
    ];

    for (const routePath of malformedRoutes) {
      const res = await request(app).get(routePath);
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/Malformed URL encoding/i);
      expect(JSON.stringify(res.body)).not.toMatch(/URIError|node_modules|at /i);
    }
  });

  test('Valid percent-encoded slugs decode normally without regression', async () => {
    const slug = `encoded-ok-${Date.now()}`;
    await Link.create({
      title: 'Valid Slug',
      slug,
      targetUrl: 'https://example.com/encoded-valid',
      status: 'active',
      createdBy: regularUser._id,
      ownerEmail: regularUser.email,
    });

    const pctEncoded = slug.replace(/-/g, '%2D');
    const metaRes = await request(app).get(`/api/links/${pctEncoded}`);
    expect(metaRes.status).toBe(200);
    expect(metaRes.body.link.slug).toBe(slug);

    const redirRes = await request(app).get(`/r/${pctEncoded}`);
    expect(redirRes.status).toBe(200);
  });

  test('Moderated link (moderationStatus: removed even when status is active) is blocked with 403 across /api/links/:slug and /r/:slug (kills M5)', async () => {
    const slug = `mod-removed-only-${Date.now()}`;
    await Link.create({
      title: 'Removed Only',
      slug,
      targetUrl: 'https://example.com/removed-only',
      status: 'active',
      moderationStatus: 'removed',
      createdBy: regularUser._id,
      ownerEmail: regularUser.email,
    });

    const meta = await request(app).get(`/api/links/${slug}`);
    expect(meta.status).toBe(403);
    const redir = await request(app).get(`/r/${slug}`);
    expect(redir.status).toBe(403);
  });

  test('Genuine unhandled server exceptions return 500 without leaking internal stack or error details', async () => {
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const spy = jest.spyOn(Link, 'findOne').mockReturnValueOnce({
      select: () => ({
        lean: () => Promise.reject(new Error('Sensitive internal DB failure detail')),
      }),
    });
    try {
      const res = await request(app).get(`/api/links/some-slug-${Date.now()}`);
      expect(res.status).toBe(500);
      expect(res.body.message).toBe('Internal server error');
      expect(JSON.stringify(res.body)).not.toMatch(/Sensitive internal|stack/i);
    } finally {
      spy.mockRestore();
      errSpy.mockRestore();
    }
  });
});

describe('M6 Query Sanitization, Allowlists & Audit Log Filtering', () => {
  test('Rejects MongoDB operators, bracket operators, JSON selectors, unknown keys, and non-scalar filters across routes', async () => {
    const maliciousPaths = [
      '/api/admin/audit-logs?action[$ne]=LOGIN_ADMIN',
      '/api/admin/audit-logs?page[$gt]=0',
      '/api/admin/audit-logs?search[$regex]=.*',
      '/api/admin/audit-logs?$where=1',
      '/api/admin/audit-logs?action={"$ne":"LOGIN_ADMIN"}',
      '/api/admin/audit-logs?action=LOGIN_ADMIN&action=CREATE_USER',
      '/api/admin/audit-logs?unexpectedKey=foo',
      '/api/admin/users?status[$ne]=banned',
      '/api/admin/links?status[$gt]=a',
      '/api/moderation/reports?priority[$ne]=LOW',
      '/api/links/similar?url=https://example.com&extra[$ne]=1',
      '/api/admin/audit-logs?constructor[prototype][polluted]=1',
    ];

    for (const p of maliciousPaths) {
      const res = await request(app)
        .get(p)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(res.status).toBe(400);
      expect(res.body.logs).toBeUndefined();
      expect(res.body.users).toBeUndefined();
      expect(res.body.reports).toBeUndefined();
    }
  });

  test('Supports CREATE_USER, LOGIN_FAILED, BULK_* filters, availableActions metadata, and unknown historical actions cleanly', async () => {
    const col = AuditLog.collection;
    await AuditLog.create([
      {
        action: 'CREATE_USER',
        adminId: adminUser._id,
        adminEmail: adminUser.email,
        adminName: adminUser.name,
        target: 'Created premium user',
        ip: '127.0.0.1',
      },
      {
        action: 'LOGIN_FAILED',
        adminId: null,
        adminEmail: regularUser.email,
        adminName: regularUser.name,
        target: 'Wrong password',
        ip: '127.0.0.1',
      },
      {
        action: 'BULK_FLAG_LINKS',
        adminId: adminUser._id,
        adminEmail: adminUser.email,
        adminName: adminUser.name,
        target: 'ids: 1,2',
        ip: '127.0.0.1',
      },
    ]);
    await col.insertOne({
      action: 'LEGACY_IMPORT',
      adminEmail: 'legacy@test.com',
      adminName: 'Legacy Admin',
      target: 'Historical entry',
      ip: '127.0.0.1',
      timestamp: new Date(),
    });

    const createRes = await request(app)
      .get('/api/admin/audit-logs?action=CREATE_USER')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(createRes.status).toBe(200);
    expect(createRes.body.logs.some((l) => l.action === 'CREATE_USER')).toBe(true);
    expect(createRes.body.availableActions).toEqual(
      expect.arrayContaining([
        'CREATE_USER',
        'LOGIN_FAILED',
        'BULK_DELETE',
        'BULK_BLOCK',
        'BULK_FLAG_LINKS',
        'BULK_REMOVE_LINKS',
        'LEGACY_IMPORT',
      ])
    );

    const legacyRes = await request(app)
      .get('/api/admin/audit-logs?action=LEGACY_IMPORT')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(legacyRes.status).toBe(200);
    expect(legacyRes.body.logs[0].action).toBe('LEGACY_IMPORT');

    const unauthAudit = await request(app).get('/api/admin/audit-logs');
    expect(unauthAudit.status).toBe(401);
    const nonAdminAudit = await request(app)
      .get('/api/admin/audit-logs')
      .set('Authorization', `Bearer ${userToken}`);
    expect(nonAdminAudit.status).toBe(403);
  });
});

describe('Active-Link Lifecycle Analytics Accuracy (Deterministic Clock)', () => {
  test('Matches consume/redirect policy exactly across boundaries, quotas, schedules, blocks, and frozen invitations', async () => {
    const fixedNow = new Date(Date.now() + 3600 * 1000);
    const lifecycleUser = await User.create({
      name: 'Lifecycle Tester',
      email: `lifecycle-${Date.now()}@test.com`,
      password: 'Password123',
      role: 'user',
    });
    const lcToken = signToken(lifecycleUser);

    // Empty dataset baseline
    const emptyAnalytics = await request(app)
      .get('/api/analytics')
      .set('Authorization', `Bearer ${lcToken}`);
    expect(emptyAnalytics.status).toBe(200);
    expect(emptyAnalytics.body.activeLinks).toBe(0);

    const suffix = Date.now();
    const base = {
      targetUrl: 'https://example.com/lc',
      ownerEmail: lifecycleUser.email,
      createdBy: lifecycleUser._id,
    };

    const [
      beforeExp,
      atExp,
      afterExp,
      atSchedule,
      futureSchedule,
      oneTimeFresh,
      exhaustedQuota,
      unlimited,
      blocked,
      frozenZt,
      activeZt,
    ] = await Link.create([
      { ...base, title: '1ms Before Exp', slug: `lc-bexp-${suffix}`, expiresAt: new Date(fixedNow.getTime() + 1) },
      { ...base, title: 'At Exp Exact', slug: `lc-eqexp-${suffix}`, expiresAt: new Date(fixedNow.getTime()) },
      { ...base, title: 'After Exp', slug: `lc-aexp-${suffix}`, expiresAt: new Date(fixedNow.getTime() - 1) },
      { ...base, title: 'At Schedule Exact', slug: `lc-atsch-${suffix}`, scheduleStart: new Date(fixedNow.getTime()) },
      { ...base, title: 'Future Schedule', slug: `lc-futsch-${suffix}`, scheduleStart: new Date(fixedNow.getTime() + 60000) },
      { ...base, title: 'OneTime Fresh', slug: `lc-1t-${suffix}`, isOneTime: true, maxClicks: 1, clicks: 0 },
      { ...base, title: 'Exhausted Quota', slug: `lc-exh-${suffix}`, maxClicks: 2, clicks: 2 },
      { ...base, title: 'Unlimited Active', slug: `lc-unl-${suffix}`, maxClicks: 0, clicks: 50 },
      { ...base, title: 'Blocked', slug: `lc-blk-${suffix}`, status: 'blocked', moderationStatus: 'removed' },
      { ...base, title: 'Frozen ZT', slug: `lc-fzt-${suffix}`, isRecipientBound: true },
      { ...base, title: 'Active ZT', slug: `lc-azt-${suffix}`, isRecipientBound: true },
    ]);

    await Invitation.create([
      { linkId: frozenZt._id, recipientEmail: 'f@test.com', token: `inv-f-${suffix}`, status: 'frozen' },
      { linkId: activeZt._id, recipientEmail: 'a@test.com', token: `inv-a-${suffix}`, status: 'verified' },
    ]);

    const expectedActiveIds = [beforeExp._id, atSchedule._id, oneTimeFresh._id, unlimited._id, activeZt._id];
    const unitLinks = await Link.find({ createdBy: lifecycleUser._id }).lean();
    const counted = await countCurrentlyActiveLinks(unitLinks, fixedNow);
    expect(counted).toBe(expectedActiveIds.length); // exact 5 active

    // Verify API endpoint under fake Date clock set cleanly to fixedNow without stalling MongoDB driver timers
    jest.useFakeTimers({
      now: fixedNow,
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
      ],
    });
    try {
      const fixedNowToken = signToken(lifecycleUser);
      const apiAnalytics = await request(app)
        .get('/api/analytics')
        .set('Authorization', `Bearer ${fixedNowToken}`);
      expect(apiAnalytics.status).toBe(200);
      expect(apiAnalytics.body.activeLinks).toBe(expectedActiveIds.length);

      const adminFixedToken = signToken(adminUser);
      const adminOverview = await request(app)
        .get('/api/admin/overview')
        .set('Authorization', `Bearer ${adminFixedToken}`);
      expect(adminOverview.status).toBe(200);
      expect(adminOverview.body.activeLinks).toBeGreaterThanOrEqual(expectedActiveIds.length);
    } finally {
      jest.useRealTimers();
    }

    await Invitation.deleteMany({ linkId: { $in: [frozenZt._id, activeZt._id] } });
    await Link.deleteMany({ createdBy: lifecycleUser._id });
    expect(afterExp._id && futureSchedule._id && exhaustedQuota._id && blocked._id && atExp._id).toBeTruthy();
  });
});

describe('SystemSettings Validation & Notification Preferences Enforcement', () => {
  test('Rejects unknown keys or non-boolean values in PATCH /api/admin/settings cleanly', async () => {
    const badKey = await request(app)
      .patch('/api/admin/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ invalidSettingFlag: true });
    expect(badKey.status).toBe(400);

    const badType = await request(app)
      .patch('/api/admin/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ enableQRCodes: 'yes' });
    expect(badType.status).toBe(400);

    const nonAdminSave = await request(app)
      .patch('/api/admin/settings')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ enableQRCodes: false });
    expect(nonAdminSave.status).toBe(403);

    const validToggle = await request(app)
      .patch('/api/admin/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ autoModeration: true, enableQRCodes: true });
    expect(validToggle.status).toBe(200);
    expect(validToggle.body.autoModeration).toBe(true);

    // Restore default
    await SystemSettings.updateSettings({ autoModeration: false }, adminUser._id);
  });

  test('Enforces emailOnDestruction, suspiciousActivity, notifyFailedAttempt preferences and isolates SMTP transport failures', async () => {
    const sendMailMock = jest.fn().mockResolvedValue({ messageId: 'msg-1' });
    setEmailTransportForTest({ sendMail: sendMailMock });

    const notifiedUser = await User.create({
      name: 'Alert Enabled',
      email: `alert-on-${Date.now()}@test.com`,
      password: 'Password123',
      notificationSettings: { emailOnDestruction: true, suspiciousActivity: true },
      securitySettings: { notifyNewDevice: false, notifyFailedAttempt: true },
    });

    // 1. Failed login triggers notifyFailedAttempt
    const badLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: notifiedUser.email, password: 'WrongPassword!' });
    expect(badLogin.status).toBe(401);
    await new Promise((r) => setTimeout(r, 30));
    expect(sendMailMock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: notifiedUser.email,
        subject: expect.stringMatching(/Failed login attempt/i),
      })
    );

    // 2. Link destruction on one-time consume triggers emailOnDestruction
    const burnLink = await Link.create({
      title: 'Alert Burn',
      slug: `alert-burn-${Date.now()}`,
      targetUrl: 'https://example.com/alert-burn',
      isOneTime: true,
      maxClicks: 1,
      ownerEmail: notifiedUser.email,
      createdBy: notifiedUser._id,
    });
    const hitRes = await request(app).get(`/r/${burnLink.slug}`);
    expect(hitRes.status).toBe(200);
    await new Promise((r) => setTimeout(r, 40));
    expect(sendMailMock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: notifiedUser.email,
        subject: expect.stringMatching(/destroyed/i),
      })
    );

    // 3. Direct access on recipient-bound link triggers suspiciousActivity
    const ztLink = await Link.create({
      title: 'Alert ZT',
      slug: `alert-zt-${Date.now()}`,
      targetUrl: 'https://example.com/alert-zt',
      isRecipientBound: true,
      ownerEmail: notifiedUser.email,
      createdBy: notifiedUser._id,
    });
    const blockedRes = await request(app).get(`/r/${ztLink.slug}`);
    expect(blockedRes.status).toBe(403);
    await new Promise((r) => setTimeout(r, 40));
    expect(sendMailMock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: notifiedUser.email,
        subject: expect.stringMatching(/security alert/i),
      })
    );

    // 4. Opted-out user suppresses optional emails, while transport error never breaks requests
    sendMailMock.mockClear();
    await User.updateOne(
      { _id: notifiedUser._id },
      {
        $set: {
          notificationSettings: { emailOnDestruction: false, suspiciousActivity: false },
          securitySettings: { notifyNewDevice: false, notifyFailedAttempt: false },
        },
      }
    );
    await request(app).post('/api/auth/login').send({ email: notifiedUser.email, password: 'WrongPassword!' });
    await request(app).get(`/r/${ztLink.slug}`);
    await new Promise((r) => setTimeout(r, 30));
    expect(sendMailMock).not.toHaveBeenCalled();

    // 5. Failing SMTP transport never returns 500 or disrupts flow
    await User.updateOne(
      { _id: notifiedUser._id },
      { $set: { 'securitySettings.notifyFailedAttempt': true } }
    );
    const emailErrSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      setEmailTransportForTest({
        sendMail: jest.fn().mockRejectedValue(new Error('Simulated SMTP outage')),
      });
      const resilientLogin = await request(app)
        .post('/api/auth/login')
        .send({ email: notifiedUser.email, password: 'WrongPassword!' });
      expect(resilientLogin.status).toBe(401);
    } finally {
      emailErrSpy.mockRestore();
    }
  });
});

describe('Migration CLI CWD Independence & Safe Failure', () => {
  test('runMigrations.js --dry-run runs cleanly from both repository root and server directory and redacts errors cleanly', async () => {
    const repoRoot = path.resolve(__dirname, '../..');
    const serverDir = path.resolve(__dirname, '..');
    const cliRelFromRoot = 'server/scripts/runMigrations.js';
    const cliRelFromServer = 'scripts/runMigrations.js';
    const parsedUri = new URL(MONGO_URI);
    parsedUri.pathname = `/vanishlink_cli_cwd_${Date.now()}`;
    const cliTestUri = parsedUri.toString();

    const runCli = (cwd, scriptArg, extraEnv = {}) =>
      new Promise((resolve) => {
        execFile(
          process.execPath,
          [scriptArg, '--dry-run'],
          {
            cwd,
            env: {
              ...process.env,
              SKIP_DOTENV: 'true',
              MONGO_URI: cliTestUri,
              ...extraEnv,
            },
          },
          (error, stdout, stderr) => {
            resolve({ code: error ? error.code : 0, stdout, stderr });
          }
        );
      });

    const [fromRoot, fromServer, missingEnv] = await Promise.all([
      runCli(repoRoot, cliRelFromRoot),
      runCli(serverDir, cliRelFromServer),
      runCli(repoRoot, cliRelFromRoot, { MONGO_URI: '' }),
    ]);

    expect(fromRoot.code).toBe(0);
    expect(JSON.parse(fromRoot.stdout).dryRun).toBe(true);
    expect(fromServer.code).toBe(0);
    expect(JSON.parse(fromServer.stdout).dryRun).toBe(true);
    expect(missingEnv.code).toBe(1);
    expect(missingEnv.stderr).toMatch(/MONGO_URI is required/i);
  });
});
