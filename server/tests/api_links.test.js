// server/tests/api_links.test.js
const request = require('supertest');
const mongoose = require('mongoose');

const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/vanishlink_test';

let app;
let Link;
let User;
let signToken;
let user;
let userToken;
let otherUserToken;
const userEmail = `linktester-${Date.now()}@example.com`;
const otherUserEmail = `otherperson-${Date.now()}@example.com`;

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  process.env.MONGO_URI = MONGO_URI;

  if (mongoose.connection.readyState === 0) {
    await mongoose.connect(MONGO_URI);
  }

  const serverModule = require('../index');
  app = serverModule.app;
  Link = require('../models/Link');
  User = require('../models/User');
  ({ signToken } = require('../routes/authRoutes'));

  user = await User.create({
    name: 'Link Tester',
    email: userEmail,
    password: 'Password123',
    role: 'user',
  });
  const otherUser = await User.create({
    name: 'Other Tester',
    email: otherUserEmail,
    password: 'Password123',
    role: 'user',
  });

  userToken = signToken(user);
  otherUserToken = signToken(otherUser);
});

afterAll(async () => {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.connection.close();
  }
});

describe('Phase 3 - Link Management & Security API Tests', () => {
  test('Valid link creation (POST /api/links) derives owner from JWT and returns 201', async () => {
    const res = await request(app)
      .post('/api/links')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        targetUrl: 'https://github.com/torvalds/linux',
        title: 'Linux Kernel Repo',
        visibility: 'public',
        ownerEmail: 'spoofed-someone-else@evil.com',
      });

    expect(res.status).toBe(201);
    expect(res.body).toHaveProperty('slug');
    expect(res.body.targetUrl).toBe('https://github.com/torvalds/linux');
    expect(res.body.ownerEmail).toBe(userEmail);
    expect(res.body.clicks).toBe(0);
    expect(res.body.status).toBe('active');
  });

  test('Invalid link creation without targetUrl returns 400', async () => {
    const res = await request(app)
      .post('/api/links')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ title: 'No URL Provided' });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/destination url is required/i);
  });

  test('Custom slug collision returns 409 conflict and reserved slugs return 400', async () => {
    const reserved = await request(app)
      .post('/api/links')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ targetUrl: 'https://example.com', slug: 'admin' });
    expect(reserved.status).toBe(400);

    const customSlug = `custom-slug-${Date.now()}`;
    const first = await request(app)
      .post('/api/links')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ targetUrl: 'https://example.com/one', slug: customSlug });
    expect(first.status).toBe(201);

    const duplicate = await request(app)
      .post('/api/links')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ targetUrl: 'https://example.com/two', slug: customSlug });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.message).toMatch(/slug already taken/i);
  });

  test('One-time link creation, prefetch protection, and single-consumption enforcement', async () => {
    const slug = `api-onetime-${Date.now()}`;
    const targetUrl = 'https://example.com/secret-document';

    const createRes = await request(app)
      .post('/api/links')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ slug, targetUrl, isOneTime: true, maxClicks: 1 });
    expect(createRes.status).toBe(201);
    expect(createRes.body.isOneTime).toBe(true);

    // Prefetch request must NOT consume quota
    const prefetchRes = await request(app)
      .get(`/r/${slug}`)
      .set('Purpose', 'prefetch');
    expect(prefetchRes.status).toBe(204);

    // 1st real access succeeds
    const access1 = await request(app).get(`/r/${slug}`);
    expect(access1.status).toBe(200);
    expect(access1.text).toContain(targetUrl);

    // 2nd access rejected with 410
    const access2 = await request(app).get(`/r/${slug}`);
    expect(access2.status).toBe(410);
    expect(access2.text).toContain('Click limit reached');
  });

  test('Click-limited link (maxClicks=2) enforcement via redirect', async () => {
    const slug = `api-limit2-${Date.now()}`;
    const targetUrl = 'https://example.com/click-limit-target';

    await request(app)
      .post('/api/links')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ slug, targetUrl, isOneTime: false, maxClicks: 2 });

    expect((await request(app).get(`/r/${slug}`)).status).toBe(200);
    expect((await request(app).get(`/r/${slug}`)).status).toBe(200);

    const res3 = await request(app).get(`/r/${slug}`);
    expect(res3.status).toBe(410);
    expect(res3.text).toContain('Click limit reached');
  });

  test('Scheduled activation (scheduleStart in future) returns 403 on redirect', async () => {
    const slug = `api-sched-${Date.now()}`;
    const futureDate = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

    await request(app)
      .post('/api/links')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        slug,
        targetUrl: 'https://example.com/future-target',
        scheduleStart: futureDate,
      });

    const res = await request(app).get(`/r/${slug}`);
    expect(res.status).toBe(403);
    expect(res.text).toContain('Not active yet');
  });

  test('Expired link (expiresAt in past) returns 410 on redirect', async () => {
    const slug = `api-exp-${Date.now()}`;
    const pastDate = new Date(Date.now() - 1000 * 60).toISOString();

    await request(app)
      .post('/api/links')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        slug,
        targetUrl: 'https://example.com/past-target',
        expiresAt: pastDate,
      });

    const res = await request(app).get(`/r/${slug}`);
    expect(res.status).toBe(410);
    expect(res.text).toContain('Expired');
  });

  test('Password-protected link hashes password, hides destination pre-unlock, and enforces unlock token', async () => {
    const slug = `api-pw-${Date.now()}`;
    const targetUrl = 'https://example.com/pw-protected-secret';
    const password = 'SuperSecretPassword123';

    const createRes = await request(app)
      .post('/api/links')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ slug, targetUrl, password });

    expect(createRes.status).toBe(201);
    expect(createRes.body.password).toBeUndefined();
    expect(createRes.body.hasPassword).toBe(true);

    const storedDoc = await Link.findOne({ slug });
    expect(storedDoc.password).not.toBe(password);
    expect(storedDoc.password.startsWith('$2')).toBe(true);

    // Public metadata does NOT leak password or targetUrl before unlock
    const metaRes = await request(app).get(`/api/links/${slug}`);
    expect(metaRes.status).toBe(200);
    expect(metaRes.body.link.hasPassword).toBe(true);
    expect(metaRes.body.link.password).toBeUndefined();
    expect(metaRes.body.link.targetUrl).toBeUndefined();

    // Direct /r/:slug bypass without unlock is blocked with 401
    const bypassRes = await request(app).get(`/r/${slug}`);
    expect(bypassRes.status).toBe(401);

    // Wrong password rejected
    const badUnlock = await request(app)
      .post(`/api/links/${slug}/unlock`)
      .send({ password: 'WrongPassword' });
    expect(badUnlock.status).toBe(401);

    // Valid password unlocks and yields scoped token + HttpOnly cookie
    const unlockRes = await request(app)
      .post(`/api/links/${slug}/unlock`)
      .send({ password });
    expect(unlockRes.status).toBe(200);
    expect(unlockRes.body.unlocked).toBe(true);
    expect(unlockRes.body.link.targetUrl).toBe(targetUrl);
    expect(unlockRes.body.unlockToken).toBeDefined();

    // Valid token grants redirect access
    const allowedRes = await request(app)
      .get(`/r/${slug}`)
      .set('x-link-unlock-token', unlockRes.body.unlockToken);
    expect(allowedRes.status).toBe(200);
    expect(allowedRes.text).toContain(targetUrl);

    // Changing password invalidates previously issued unlock token via passwordVersion
    await request(app)
      .put(`/api/links/${storedDoc._id}`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({ password: 'RotatedPassword999' });

    const staleTokenRes = await request(app)
      .get(`/r/${slug}`)
      .set('x-link-unlock-token', unlockRes.body.unlockToken);
    expect(staleTokenRes.status).toBe(401);
  });

  test('Preview mode does NOT consume one-time quota until ?confirm=1', async () => {
    const slug = `api-preview-${Date.now()}`;
    const targetUrl = 'https://example.com/preview-target';

    await request(app)
      .post('/api/links')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ slug, targetUrl, showPreview: true, isOneTime: true, maxClicks: 1 });

    // Request without confirm=1 shows Security Preview without burning link
    const res = await request(app).get(`/r/${slug}`);
    expect(res.status).toBe(200);
    expect(res.text).toContain('Security Preview');
    expect(res.text).toContain('Continue to Destination');

    const stillActive = await Link.findOne({ slug });
    expect(stillActive.clicks).toBe(0);
    expect(stillActive.status).toBe('active');

    // Request with confirm=1 consumes the one-time link
    const confirmedRes = await request(app).get(`/r/${slug}?confirm=1`);
    expect(confirmedRes.status).toBe(200);
    expect(confirmedRes.text).toContain(targetUrl);

    // Subsequent confirm=1 is rejected
    const secondConfirm = await request(app).get(`/r/${slug}?confirm=1`);
    expect(secondConfirm.status).toBe(410);
  });

  test('Blocked links are rejected consistently across /api/links/:slug, /r/:slug, /unlock, and /public', async () => {
    const slug = `api-blocked-${Date.now()}`;
    const created = await Link.create({
      title: 'Blocked Malware Link',
      slug,
      targetUrl: 'https://example.com/bad',
      ownerEmail: userEmail,
      createdBy: user._id,
      status: 'blocked',
      moderationStatus: 'removed',
    });

    expect((await request(app).get(`/api/links/${slug}`)).status).toBe(403);
    expect((await request(app).get(`/r/${slug}`)).status).toBe(403);
    expect((await request(app).post(`/api/links/${slug}/unlock`).send({ password: 'x' })).status).toBe(403);

    const pubRes = await request(app)
      .get('/api/links/public')
      .set('Authorization', `Bearer ${otherUserToken}`);
    expect(pubRes.status).toBe(200);
    expect(pubRes.body.find((l) => l._id === created._id.toString())).toBeUndefined();
  });

  test('Nonexistent link slug on redirect returns 404', async () => {
    const res = await request(app).get('/r/completely-nonexistent-slug-xyz-999');
    expect(res.status).toBe(404);
    expect(res.text).toContain('Not found');
  });

  test('Updating a link validates URL and succeeds for owner', async () => {
    const link = await Link.create({
      title: 'Original Title',
      slug: `update-test-${Date.now()}`,
      targetUrl: 'https://example.com/original',
      ownerEmail: userEmail,
      createdBy: user._id,
      clicks: 0,
    });

    const badRes = await request(app)
      .put(`/api/links/${link._id}`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({ targetUrl: 'javascript:alert(1)' });
    expect(badRes.status).toBe(400);

    const res = await request(app)
      .put(`/api/links/${link._id}`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        title: 'Updated Title',
        targetUrl: 'https://example.com/updated',
      });

    expect(res.status).toBe(200);
    expect(res.body.title).toBe('Updated Title');
    expect(res.body.targetUrl).toBe('https://example.com/updated');
  });

  test('Deleting a link succeeds for owner and cascades dependent docs', async () => {
    const AnalyticsEvent = require('../models/AnalyticsEvent');
    const link = await Link.create({
      title: 'To Be Deleted',
      slug: `delete-test-${Date.now()}`,
      targetUrl: 'https://example.com/delete-me',
      ownerEmail: userEmail,
      createdBy: user._id,
      clicks: 0,
    });

    await AnalyticsEvent.create({
      link: link._id,
      slug: link.slug,
      deviceType: 'desktop',
    });

    const res = await request(app)
      .delete(`/api/links/${link._id}`)
      .set('Authorization', `Bearer ${userToken}`);

    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/deleted successfully/i);
    expect(await Link.findById(link._id)).toBeNull();
    expect(await AnalyticsEvent.countDocuments({ link: link._id })).toBe(0);
  });

  test('Invalid / nonexistent link ID returns 400 or 404', async () => {
    const badIdRes = await request(app)
      .put('/api/links/not-an-objectid')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ title: 'New Title' });
    expect(badIdRes.status).toBe(400);

    const fakeId = new mongoose.Types.ObjectId();
    const res = await request(app)
      .put(`/api/links/${fakeId}`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({ title: 'New Title' });
    expect(res.status).toBe(404);
  });
});
