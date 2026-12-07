// server/tests/privacy_settings.test.js
const request = require('supertest');
const mongoose = require('mongoose');
const { io: ClientIO } = require('socket.io-client');

const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/vanishlink_test';

let app;
let server;
let baseUrl;
let User;
let Link;
let AnalyticsEvent;
let AuditLog;
let FlagReport;
let OTP;
let SystemSettings;
let signToken;
let hashOtp;
let clearAllIPBlocksForTest;

let ownerUser;
let ownerToken;
let otherUser;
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
  server = serverModule.server;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  User = require('../models/User');
  Link = require('../models/Link');
  AnalyticsEvent = require('../models/AnalyticsEvent');
  AuditLog = require('../models/AuditLog');
  FlagReport = require('../models/FlagReport');
  OTP = require('../models/OTP');
  SystemSettings = require('../models/SystemSettings');
  ({ signToken } = require('../routes/authRoutes'));
  ({ hashOtp } = require('../utils/otpHelper'));
  ({ clearAllIPBlocksForTest } = require('../middleware/ipBlocker'));

  ownerUser = await User.create({
    name: 'Privacy Owner',
    email: `priv-owner-${Date.now()}@test.com`,
    password: 'Password123',
    role: 'user',
  });
  otherUser = await User.create({
    name: 'Other User',
    email: `priv-other-${Date.now()}@test.com`,
    password: 'Password123',
    role: 'user',
  });
  adminUser = await User.create({
    name: 'Priv Admin',
    email: `priv-admin-${Date.now()}@test.com`,
    password: 'Password123',
    role: 'admin',
  });

  ownerToken = signToken(ownerUser);
  adminToken = signToken(adminUser);
});

afterEach(async () => {
  clearAllIPBlocksForTest();
  await SystemSettings.updateSettings(
    {
      enableAnalytics: true,
      allowAnonymousLinks: false,
      autoModeration: false,
      enableQRCodes: true,
    },
    adminUser._id
  );
  if (global.reloadSettings) await global.reloadSettings();
  if (Array.isArray(global.reloadSettingsFunctions)) {
    for (const fn of global.reloadSettingsFunctions) {
      await fn();
    }
  }
});

afterAll(async () => {
  if (server && server.listening) {
    await new Promise((resolve) => server.close(resolve));
  }
  if (mongoose.connection.readyState !== 0) {
    await mongoose.connection.close();
  }
});

describe('Privacy Controls, Live Settings Enforcement & Session Hardening', () => {
  test('GET /api/links/similar requires auth, ignores ?ownerEmail=, and excludes future-scheduled / exhausted links', async () => {
    const unauth = await request(app).get('/api/links/similar?url=https://example.com/research');
    expect(unauth.status).toBe(401);

    const activePublic = await Link.create({
      title: 'Research Reference Active',
      slug: `sim-act-${Date.now()}`,
      targetUrl: 'https://example.com/research-topic-alpha',
      ownerEmail: otherUser.email,
      createdBy: otherUser._id,
      visibility: 'public',
      status: 'active',
    });
    const futurePublic = await Link.create({
      title: 'Research Reference Future',
      slug: `sim-fut-${Date.now()}`,
      targetUrl: 'https://example.com/research-topic-future',
      ownerEmail: otherUser.email,
      createdBy: otherUser._id,
      visibility: 'public',
      status: 'active',
      scheduleStart: new Date(Date.now() + 3600 * 1000),
    });
    const exhaustedPublic = await Link.create({
      title: 'Research Reference Exhausted',
      slug: `sim-exh-${Date.now()}`,
      targetUrl: 'https://example.com/research-topic-exhausted',
      ownerEmail: otherUser.email,
      createdBy: otherUser._id,
      visibility: 'public',
      status: 'active',
      maxClicks: 1,
      clicks: 1,
    });
    const ownPublic = await Link.create({
      title: 'Research Reference Own',
      slug: `sim-own-${Date.now()}`,
      targetUrl: 'https://example.com/research-topic-own',
      ownerEmail: ownerUser.email,
      createdBy: ownerUser._id,
      visibility: 'public',
      status: 'active',
    });

    // Supplying otherUser's email via ?ownerEmail= is ignored; JWT excludes ownerUser's own link
    const simRes = await request(app)
      .get(`/api/links/similar?url=https://example.com/research-topic&ownerEmail=${encodeURIComponent(otherUser.email)}`)
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(simRes.status).toBe(200);
    const slugs = simRes.body.map((l) => l.slug);
    expect(slugs).toContain(activePublic.slug);
    expect(slugs).not.toContain(futurePublic.slug);
    expect(slugs).not.toContain(exhaustedPublic.slug);
    expect(slugs).not.toContain(ownPublic.slug);

    await Link.deleteMany({
      _id: { $in: [activePublic._id, futurePublic._id, exhaustedPublic._id, ownPublic._id] },
    });
  });

  test('SystemSettings enableAnalytics=false disables AnalyticsEvent storage and returns 403 on /api/analytics without blocking redirects', async () => {
    const link = await Link.create({
      title: 'Analytics Toggle Link',
      slug: `an-toggle-${Date.now()}`,
      targetUrl: 'https://example.com/analytics-toggle',
      ownerEmail: ownerUser.email,
      createdBy: ownerUser._id,
      status: 'active',
    });

    await request(app)
      .patch('/api/admin/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ enableAnalytics: false });

    const redirRes = await request(app).get(`/r/${link.slug}`);
    expect(redirRes.status).toBe(200);
    expect(await AnalyticsEvent.countDocuments({ link: link._id })).toBe(0);

    const analyticsApi = await request(app)
      .get('/api/analytics')
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(analyticsApi.status).toBe(403);

    await Link.deleteOne({ _id: link._id });
  });

  test('SystemSettings allowAnonymousLinks allows guest creation only when enabled', async () => {
    const denied = await request(app)
      .post('/api/links')
      .send({ targetUrl: 'https://example.com/anon-denied' });
    expect(denied.status).toBe(401);

    await request(app)
      .patch('/api/admin/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ allowAnonymousLinks: true });

    const allowed = await request(app)
      .post('/api/links')
      .send({ targetUrl: 'https://example.com/anon-allowed' });
    expect(allowed.status).toBe(201);
    expect(allowed.body.ownerEmail).toBeNull();

    await Link.deleteOne({ _id: allowed.body._id });
  });

  test('Owner privacy.showCreatorName=false, enableReferrerTracking=false & autoDestructRules work live', async () => {
    await User.updateOne(
      { _id: ownerUser._id },
      {
        $set: {
          'privacy.showCreatorName': false,
          'privacy.enableReferrerTracking': false,
          'autoDestructRules.expireAfterDays': 2,
          'autoDestructRules.destroyOnFirstClick': true,
        },
      }
    );

    const createRes = await request(app)
      .post('/api/links')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ targetUrl: 'https://example.com/privacy-check', creatorName: 'Real Identity' });

    expect(createRes.status).toBe(201);
    expect(createRes.body.creatorName).toBe('Anonymous');
    expect(createRes.body.isOneTime).toBe(true);
    expect(createRes.body.maxClicks).toBe(1);
    expect(createRes.body.expiresAt).toBeTruthy();

    const metaRes = await request(app).get(`/api/links/${createRes.body.slug}`);
    expect(metaRes.status).toBe(200);
    expect(metaRes.body.link.creatorName).toBe('Anonymous');

    const redirRes = await request(app)
      .get(`/r/${createRes.body.slug}`)
      .set('User-Agent', 'Mozilla/5.0 SecretBrowser')
      .set('cf-ipcountry', 'DE');
    expect(redirRes.status).toBe(200);

    const ev = await AnalyticsEvent.findOne({ link: createRes.body._id }).lean();
    expect(ev.ip).toBe('redacted');
    expect(ev.userAgent).toBe('redacted');
    expect(ev.country).toBe('Private');

    await AnalyticsEvent.deleteMany({ link: createRes.body._id });
    await Link.deleteOne({ _id: createRes.body._id });
    await User.updateOne(
      { _id: ownerUser._id },
      {
        $set: {
          'privacy.showCreatorName': true,
          'privacy.enableReferrerTracking': true,
          'autoDestructRules.expireAfterDays': null,
          'autoDestructRules.destroyOnFirstClick': false,
        },
      }
    );
  });

  test('User twoFactorEnabled requires /login/verify-2fa OTP verification before JWT issuance', async () => {
    const twoFaEmail = `tfa-${Date.now()}@test.com`;
    const tfaUser = await User.create({
      name: '2FA User',
      email: twoFaEmail,
      password: 'Password123',
      role: 'user',
      twoFactorEnabled: true,
    });

    const step1 = await request(app)
      .post('/api/auth/login')
      .send({ email: twoFaEmail, password: 'Password123' });
    expect(step1.status).toBe(200);
    expect(step1.body.requiresTwoFactor).toBe(true);
    expect(step1.body.token).toBeUndefined();

    await OTP.updateOne(
      { email: twoFaEmail, purpose: 'login_2fa' },
      { $set: { code: hashOtp(twoFaEmail, 'login_2fa', '246810'), attempts: 0 } }
    );

    const badOtp = await request(app)
      .post('/api/auth/login/verify-2fa')
      .send({ email: twoFaEmail, code: '000000' });
    expect(badOtp.status).toBe(401);

    const step2 = await request(app)
      .post('/api/auth/login/verify-2fa')
      .send({ email: twoFaEmail, code: '246810' });
    expect(step2.status).toBe(200);
    expect(step2.body.token).toBeTruthy();

    await User.deleteOne({ _id: tfaUser._id });
  });

  test('Security hygiene: banned reset-password 403, SVG avatar blocked, admin link/user controls, moderation sort & CREATE_USER audit', async () => {
    const secEmail = `hygiene-${Date.now()}@test.com`;
    const createdViaAdmin = await request(app)
      .post('/api/admin/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Created By Admin', email: secEmail, password: 'Password123', role: 'user' });
    expect(createdViaAdmin.status).toBe(201);

    const targetId = createdViaAdmin.body._id || createdViaAdmin.body.id;
    const createAudit = await AuditLog.findOne({ action: 'CREATE_USER', targetId: String(targetId) });
    expect(createAudit).toBeTruthy();
    expect(createAudit.target).toContain(secEmail);

    const secToken = signToken({ _id: targetId, email: secEmail, role: 'user', tokenVersion: 0 });

    // Avatar rejects SVG XSS data URL, accepts PNG data URL
    const svgRes = await request(app)
      .patch('/api/auth/update-avatar')
      .set('Authorization', `Bearer ${secToken}`)
      .send({ avatar: 'data:image/svg+xml;base64,PHN2Zy8+' });
    expect(svgRes.status).toBe(400);

    const pngRes = await request(app)
      .patch('/api/auth/update-avatar')
      .set('Authorization', `Bearer ${secToken}`)
      .send({ avatar: 'data:image/png;base64,iVBORw0KGgo=' });
    expect(pngRes.status).toBe(200);

    // Connect Socket.IO, then ban user -> socket disconnects actively & reset-password returns 403
    const clientSock = ClientIO(baseUrl, { auth: { token: secToken }, forceNew: true });
    await new Promise((resolve) => clientSock.on('connect', resolve));
    const disconnectOutcomePromise = Promise.race([
      new Promise((resolve) => {
        clientSock.once('disconnect', () => resolve('disconnected'));
      }),
      new Promise((resolve) => {
        const t = setTimeout(() => resolve('disconnect_timeout'), 1500);
        if (t.unref) t.unref();
      }),
    ]);

    const banRes = await request(app)
      .patch(`/api/admin/users/${targetId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'banned' });
    expect(banRes.status).toBe(200);
    const disconnectOutcome = await disconnectOutcomePromise;
    if (disconnectOutcome !== 'disconnected' && clientSock.connected) {
      clientSock.disconnect();
    }
    expect(disconnectOutcome).toBe('disconnected');
    expect(clientSock.connected).toBe(false);

    await OTP.findOneAndUpdate(
      { email: secEmail, purpose: 'reset' },
      { $set: { code: hashOtp(secEmail, 'reset', '778899'), expiresAt: new Date(Date.now() + 60000), attempts: 0 } },
      { upsert: true }
    );
    const resetBanned = await request(app)
      .post('/api/auth/reset-password')
      .send({ email: secEmail, code: '778899', newPassword: 'NewPassword123' });
    expect(resetBanned.status).toBe(403);

    // Moderation CRITICAL > HIGH > MEDIUM priority ordering + Admin unblock clears moderationStatus + /block-ip duration
    const modLink = await Link.create({
      title: 'Mod Sort Check',
      slug: `mod-sort-${Date.now()}`,
      targetUrl: 'https://example.com/mod-sort',
      ownerEmail: ownerUser.email,
      createdBy: ownerUser._id,
      status: 'active',
    });

    await FlagReport.create([
      { linkId: modLink._id, reason: 'SPAM', description: 'Low', priority: 'LOW', status: 'PENDING' },
      { linkId: modLink._id, reason: 'MALWARE', description: 'Crit', priority: 'CRITICAL', status: 'PENDING' },
      { linkId: modLink._id, reason: 'PHISHING', description: 'High', priority: 'HIGH', status: 'PENDING' },
    ]);

    const sortedQueue = await request(app)
      .get('/api/moderation/reports?status=PENDING&limit=10')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(sortedQueue.status).toBe(200);
    const orderedPriorities = sortedQueue.body.reports
      .filter((r) => String(r.linkId?._id) === String(modLink._id))
      .map((r) => r.priority);
    expect(orderedPriorities).toEqual(['CRITICAL', 'HIGH', 'LOW']);

    // Blocking then unblocking via AdminLink resets moderationStatus: 'clean' and isFlagged: false
    await request(app)
      .patch(`/api/admin/links/${modLink._id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'blocked' });
    const unblockRes = await request(app)
      .patch(`/api/admin/links/${modLink._id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'active' });
    expect(unblockRes.status).toBe(200);
    expect(unblockRes.body.moderationStatus).toBe('clean');
    expect(unblockRes.body.isFlagged).toBe(false);

    // /rescan-safety preserves non-scanner manual flags
    await Link.updateOne({ _id: modLink._id }, { $set: { isFlagged: true, flagReason: 'Manual admin hold' } });
    const rescanRes = await request(app)
      .post('/api/admin/links/rescan-safety')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ onlyMissing: false });
    expect(rescanRes.status).toBe(200);
    const refreshedModLink = await Link.findById(modLink._id).lean();
    expect(refreshedModLink.isFlagged).toBe(true);
    expect(refreshedModLink.flagReason).toBe('Manual admin hold');

    // Audit invalid adminId & invalid block-ip durationMinutes
    const badAudit = await request(app)
      .get('/api/admin/audit-logs?adminId=invalid-id')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(badAudit.status).toBe(400);

    const badBlockDuration = await request(app)
      .post('/api/admin/security/block-ip')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ip: '198.51.100.88', durationMinutes: -5 });
    expect(badBlockDuration.status).toBe(400);

    const goodBlockDuration = await request(app)
      .post('/api/admin/security/block-ip')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ip: '198.51.100.88', durationMinutes: '15' });
    expect(goodBlockDuration.status).toBe(200);

    await FlagReport.deleteMany({ linkId: modLink._id });
    await Link.deleteOne({ _id: modLink._id });
    await User.deleteOne({ _id: targetId });
  });
});
