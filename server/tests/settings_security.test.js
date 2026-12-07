// server/tests/settings_security.test.js
const request = require('supertest');
const mongoose = require('mongoose');

const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/vanishlink_test';

let app;
let User;
let Link;
let AnalyticsEvent;
let FlagReport;
let Invitation;
let signToken;

let victim;
let victimToken;
let attacker;
let attackerToken;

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
  AnalyticsEvent = require('../models/AnalyticsEvent');
  FlagReport = require('../models/FlagReport');
  Invitation = require('../models/Invitation');
  ({ signToken } = require('../routes/authRoutes'));

  victim = await User.create({
    name: 'Victim Settings',
    email: `victim-settings-${Date.now()}@test.com`,
    password: 'Password123',
    role: 'user',
  });
  attacker = await User.create({
    name: 'Attacker Settings',
    email: `attacker-settings-${Date.now()}@test.com`,
    password: 'Password123',
    role: 'user',
  });

  victimToken = signToken(victim);
  attackerToken = signToken(attacker);
});

afterAll(async () => {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.connection.close();
  }
});

describe('F-01 Settings Authentication, Cross-User Ownership & Cascade Cleanup', () => {
  test('Unauthenticated requests to all /api/settings endpoints return 401', async () => {
    expect((await request(app).get(`/api/settings?email=${victim.email}`)).status).toBe(401);
    expect((await request(app).put('/api/settings/notifications').send({ notifications: { emailOnDestruction: false } })).status).toBe(401);
    expect((await request(app).put('/api/settings/preferences').send({ timezone: 'UTC' })).status).toBe(401);
    expect((await request(app).put('/api/settings/security-advanced').send({ twoFactorEnabled: true })).status).toBe(401);
    expect((await request(app).get('/api/settings/export')).status).toBe(401);
    expect((await request(app).post('/api/settings/reset-data')).status).toBe(401);
    expect((await request(app).delete('/api/settings/delete-account')).status).toBe(401);
  });

  test('Authenticated user supplying another user email in query or body receives 403 Forbidden', async () => {
    const getOther = await request(app)
      .get(`/api/settings?email=${victim.email}`)
      .set('Authorization', `Bearer ${attackerToken}`);
    expect(getOther.status).toBe(403);

    const putOther = await request(app)
      .put('/api/settings/preferences')
      .set('Authorization', `Bearer ${attackerToken}`)
      .send({ email: victim.email, timezone: 'America/New_York' });
    expect(putOther.status).toBe(403);

    const exportOther = await request(app)
      .get(`/api/settings/export?email=${victim.email}`)
      .set('Authorization', `Bearer ${attackerToken}`);
    expect(exportOther.status).toBe(403);

    const resetOther = await request(app)
      .post('/api/settings/reset-data')
      .set('Authorization', `Bearer ${attackerToken}`)
      .send({ email: victim.email });
    expect(resetOther.status).toBe(403);

    const delOther = await request(app)
      .delete('/api/settings/delete-account')
      .set('Authorization', `Bearer ${attackerToken}`)
      .send({ email: victim.email });
    expect(delOther.status).toBe(403);

    const victimStillExists = await User.findById(victim._id);
    expect(victimStillExists).not.toBeNull();
    expect(victimStillExists.timezone).toBe('UTC');
  });

  test('Authenticated user can read/update own settings & notifications and export redacted JSON', async () => {
    const getOwn = await request(app)
      .get('/api/settings')
      .set('Authorization', `Bearer ${victimToken}`);
    expect(getOwn.status).toBe(200);
    expect(getOwn.body.email).toBe(victim.email);

    const notifRes = await request(app)
      .put('/api/settings/notifications')
      .set('Authorization', `Bearer ${victimToken}`)
      .send({ notifications: { emailOnDestruction: false, suspiciousActivity: true } });
    expect(notifRes.status).toBe(200);
    expect(notifRes.body.notifications.emailOnDestruction).toBe(false);

    const prefRes = await request(app)
      .put('/api/settings/preferences')
      .set('Authorization', `Bearer ${victimToken}`)
      .send({
        avatarColor: '#6366F1',
        timezone: 'Asia/Kolkata',
        defaultSettings: { collection: 'Intel', maxClicks: 5, showPreview: false, isOneTime: false },
      });
    expect(prefRes.status).toBe(200);
    expect(prefRes.body.settings.timezone).toBe('Asia/Kolkata');

    // Create a link with password + webhook secret owned by victim
    const secretLink = await Link.create({
      title: 'Secret Export Test',
      slug: `export-${Date.now()}`,
      targetUrl: 'https://example.com/export',
      ownerEmail: victim.email,
      createdBy: victim._id,
      password: 'LinkPassword123',
      webhookConfig: {
        enabled: true,
        url: 'https://example.com/hook',
        secret: 'WebhookSigningSecret999',
        triggers: { onFirstClick: true },
      },
    });

    const expRes = await request(app)
      .get('/api/settings/export')
      .set('Authorization', `Bearer ${victimToken}`);
    expect(expRes.status).toBe(200);
    expect(expRes.body.user.password).toBeUndefined();
    expect(expRes.body.user.tokenVersion).toBeUndefined();

    const exportedLink = expRes.body.links.find((l) => l._id === secretLink._id.toString());
    expect(exportedLink).toBeDefined();
    expect(exportedLink.password).toBeUndefined();
    expect(exportedLink.hasPassword).toBe(true);
    expect(exportedLink.webhookConfig.secret).toBeUndefined();
    expect(exportedLink.webhookConfig.hasSecret).toBe(true);
  });

  test('Reset data and Delete account cascade-remove dependent documents cleanly', async () => {
    const tempUser = await User.create({
      name: 'Temp Cascade User',
      email: `cascade-${Date.now()}@test.com`,
      password: 'Password123',
      role: 'user',
    });
    const tempToken = signToken(tempUser);

    const link = await Link.create({
      title: 'Cascade Link',
      slug: `cascade-${Date.now()}`,
      targetUrl: 'https://example.com/cascade',
      ownerEmail: tempUser.email,
      createdBy: tempUser._id,
      isRecipientBound: true,
    });

    await AnalyticsEvent.create({ link: link._id, slug: link.slug, deviceType: 'desktop' });
    await FlagReport.create({
      linkId: link._id,
      reportedBy: victim._id,
      reason: 'SPAM',
      description: 'Test cascade report',
    });
    await Invitation.create({
      linkId: link._id,
      recipientEmail: 'invitee@example.com',
      token: `inv-cascade-${Date.now()}`,
    });

    // 1. Reset data removes links + child analytics/invitations/reports but keeps user
    const resetRes = await request(app)
      .post('/api/settings/reset-data')
      .set('Authorization', `Bearer ${tempToken}`);
    expect(resetRes.status).toBe(200);
    expect(resetRes.body.deletedLinks).toBe(1);
    expect(await Link.countDocuments({ createdBy: tempUser._id })).toBe(0);
    expect(await AnalyticsEvent.countDocuments({ link: link._id })).toBe(0);
    expect(await FlagReport.countDocuments({ linkId: link._id })).toBe(0);
    expect(await Invitation.countDocuments({ linkId: link._id })).toBe(0);
    expect(await User.findById(tempUser._id)).not.toBeNull();

    // 2. Delete account removes user permanently
    const delRes = await request(app)
      .delete('/api/settings/delete-account')
      .set('Authorization', `Bearer ${tempToken}`);
    expect(delRes.status).toBe(200);
    expect(await User.findById(tempUser._id)).toBeNull();
  });
});
