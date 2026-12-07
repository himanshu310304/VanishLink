// server/tests/security.test.js
const request = require('supertest');
const mongoose = require('mongoose');

const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/vanishlink_test';

let app;
let Link;
let OTP;
let User;
let AuditLog;
let signToken;
let hashOtp;
let userToken;
let adminToken;

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  process.env.MONGO_URI = MONGO_URI;

  if (mongoose.connection.readyState === 0) {
    await mongoose.connect(MONGO_URI);
  }

  const serverModule = require('../index');
  app = serverModule.app;
  Link = require('../models/Link');
  OTP = require('../models/OTP');
  User = require('../models/User');
  AuditLog = require('../models/AuditLog');
  ({ signToken } = require('../routes/authRoutes'));
  ({ hashOtp } = require('../utils/otpHelper'));

  const secUser = await User.create({
    name: 'Security Tester',
    email: `secuser-${Date.now()}@test.com`,
    password: 'Password123',
    role: 'user',
  });
  const secAdmin = await User.create({
    name: 'Security Admin',
    email: `secadmin-${Date.now()}@test.com`,
    password: 'Password123',
    role: 'admin',
  });
  userToken = signToken(secUser);
  adminToken = signToken(secAdmin);
});

afterAll(async () => {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.connection.close();
  }
});

describe('Phase 6 - Security Validation, XSS, Sanitization & Brute-Force Hardening Tests', () => {
  test('GET /api/links/public omits password, omits private links, and omits password-protected links', async () => {
    const publicOpenSlug = `sec-open-${Date.now()}`;
    await Link.create({
      title: 'Public Open Doc',
      slug: publicOpenSlug,
      targetUrl: 'https://example.com/pub-open',
      visibility: 'public',
      status: 'active',
      clicks: 0,
    });

    const publicLockedSlug = `sec-pub-${Date.now()}`;
    await Link.create({
      title: 'Public Protected Doc',
      slug: publicLockedSlug,
      targetUrl: 'https://example.com/pub-doc',
      password: 'SuperSecretPlainTextPassword999',
      visibility: 'public',
      status: 'active',
      clicks: 0,
    });

    const privSlug = `sec-priv-${Date.now()}`;
    await Link.create({
      title: 'Top Secret Private Doc',
      slug: privSlug,
      targetUrl: 'https://example.com/priv-doc',
      visibility: 'private',
      status: 'active',
      clicks: 0,
    });

    const res = await request(app)
      .get('/api/links/public')
      .set('Authorization', `Bearer ${userToken}`);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);

    const openItem = res.body.find((l) => l.slug === publicOpenSlug);
    expect(openItem).toBeDefined();
    expect(openItem.password).toBeUndefined();

    expect(res.body.find((l) => l.slug === publicLockedSlug)).toBeUndefined();
    expect(res.body.find((l) => l.slug === privSlug)).toBeUndefined();
  });

  test('Input Validation: javascript: protocol is strictly rejected with 400', async () => {
    const res = await request(app)
      .post('/api/links')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        targetUrl: 'javascript:alert(document.cookie)',
        title: 'XSS Attack Link',
      });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Invalid URL protocol/i);
  });

  test('Input Validation: data: protocol is strictly rejected with 400', async () => {
    const res = await request(app)
      .post('/api/links')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        targetUrl: 'data:text/html,<script>alert(1)</script>',
        title: 'Data URI Exploit',
      });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Invalid URL protocol/i);
  });

  test('HTML Escaping & CSP Header in preview and redirect pages prevent XSS injection', async () => {
    const slug = `xss-escape-${Date.now()}`;
    const maliciousUrl = 'https://example.com/search?q="><script>alert(1)</script>';
    const maliciousTitle = '<script>alert(2)</script>';

    await Link.create({
      title: maliciousTitle,
      slug,
      targetUrl: maliciousUrl,
      showPreview: true,
      status: 'active',
      clicks: 0,
    });

    const previewRes = await request(app).get(`/r/${slug}`);
    expect(previewRes.status).toBe(200);
    expect(previewRes.headers['content-security-policy']).toMatch(/script-src 'none'/);
    expect(previewRes.text).not.toContain('<script>alert(1)</script>');
    expect(previewRes.text).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');

    const redirectRes = await request(app).get(`/r/${slug}?confirm=1`);
    expect(redirectRes.status).toBe(200);
    expect(redirectRes.text).not.toContain('<title><script>');
    expect(redirectRes.text).toContain('<title>&lt;script&gt;alert(2)&lt;/script&gt;</title>');
  });

  test('NoSQL selector sanitization strips $ operators from auth login body', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: { $ne: '' }, password: { $ne: '' } });

    expect(res.status).toBe(400);
  });

  test('Express 5 query sanitization blocks $ operators, bracket operators, and prototype pollution across routes (kills M6)', async () => {
    await AuditLog.create([
      {
        action: 'LOGIN_ADMIN',
        adminEmail: 'sec-audit@test.com',
        adminName: 'Sec Audit',
        target: 'Admin sign in',
        ip: '127.0.0.1',
      },
      {
        action: 'CREATE_USER',
        adminEmail: 'sec-audit@test.com',
        adminName: 'Sec Audit',
        target: 'Created user',
        ip: '127.0.0.1',
      },
    ]);

    const q1 = await request(app)
      .get('/api/admin/audit-logs?action[$ne]=LOGIN_ADMIN')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(q1.status).toBe(400);
    expect(q1.body.logs).toBeUndefined();

    const q2 = await request(app)
      .get('/api/analytics?$where=1')
      .set('Authorization', `Bearer ${userToken}`);
    expect(q2.status).toBe(400);

    const q3 = await request(app)
      .get('/api/settings/public?__proto__[polluted]=yes');
    expect(q3.status).toBe(400);
    expect(({}).polluted).toBeUndefined();

    const qValid = await request(app)
      .get('/api/admin/audit-logs?action=LOGIN_ADMIN')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(qValid.status).toBe(200);
    expect(qValid.body.logs.length).toBeGreaterThanOrEqual(1);
    expect(qValid.body.logs.every((l) => l.action === 'LOGIN_ADMIN')).toBe(true);
  });

  test('OTP Brute-Force Protection: 5 failed verification attempts invalidate the code and return 429', async () => {
    const email = `brute-${Date.now()}@example.com`;
    const realCode = '123456';

    await OTP.create({
      email,
      code: hashOtp(email, 'register', realCode),
      purpose: 'register',
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      attempts: 0,
      meta: { name: 'Brute Test', passwordHash: 'dummy' },
    });

    for (let i = 1; i <= 4; i++) {
      const res = await request(app)
        .post('/api/auth/register/verify')
        .send({ email, code: `99990${i}` });
      expect(res.status).toBe(401);
    }

    const res5 = await request(app)
      .post('/api/auth/register/verify')
      .send({ email, code: '999905' });
    expect(res5.status).toBe(429);
    expect(res5.body.message).toMatch(/Too many failed verification attempts/i);

    const checkDb = await OTP.findOne({ email, purpose: 'register' });
    expect(checkDb).toBeNull();
  });
});
