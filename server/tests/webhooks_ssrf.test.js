// server/tests/webhooks_ssrf.test.js
const http = require('http');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const request = require('supertest');
const mongoose = require('mongoose');

const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/vanishlink_test';

let app;
let User;
let signToken;
let userToken;
let validateWebhookUrl;
let isBlockedIpAddress;
let dispatchWebhook;

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  process.env.MONGO_URI = MONGO_URI;

  if (mongoose.connection.readyState === 0) {
    await mongoose.connect(MONGO_URI);
  }

  const serverModule = require('../index');
  app = serverModule.app;
  User = require('../models/User');
  ({ signToken } = require('../routes/authRoutes'));
  ({ validateWebhookUrl, isBlockedIpAddress } = require('../utils/urlValidator'));
  ({ dispatchWebhook } = require('../services/webhookService'));

  const u = await User.create({
    name: 'Webhook Tester',
    email: `webhook-${Date.now()}@test.com`,
    password: 'Password123',
    role: 'user',
  });
  userToken = signToken(u);
});

afterEach(() => {
  jest.restoreAllMocks();
});

afterAll(async () => {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.connection.close();
  }
});

describe('F-07 Webhook SSRF Prevention, HMAC Signing & Delivery Hardening', () => {
  test('isBlockedIpAddress catches IPv4, IPv6, CGNAT, metadata, and hex-mapped IPv4 loopback', () => {
    expect(isBlockedIpAddress('127.0.0.1')).toBe(true);
    expect(isBlockedIpAddress('10.0.0.5')).toBe(true);
    expect(isBlockedIpAddress('172.16.0.1')).toBe(true);
    expect(isBlockedIpAddress('192.168.1.1')).toBe(true);
    expect(isBlockedIpAddress('169.254.169.254')).toBe(true);
    expect(isBlockedIpAddress('100.64.0.1')).toBe(true);
    expect(isBlockedIpAddress('::1')).toBe(true);
    expect(isBlockedIpAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isBlockedIpAddress('::ffff:7f00:1')).toBe(true);
    expect(isBlockedIpAddress('fc00::1')).toBe(true);
    expect(isBlockedIpAddress('fe80::1')).toBe(true);
    expect(isBlockedIpAddress('93.184.216.34')).toBe(false);
  });

  test('validateWebhookUrl rejects loopback, metadata, non-HTTP schemes, embedded creds, and private DNS resolution', async () => {
    const blockedUrls = [
      'http://127.0.0.1:8080/hook',
      'http://localhost:5050/api/health',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.1.2.3/internal',
      'http://[::1]:8080/hook',
      'file:///etc/passwd',
      'ftp://example.com/hook',
      'https://user:pass@example.com/hook',
      'http://metadata.google.internal/computeMetadata/v1/',
    ];

    for (const url of blockedUrls) {
      const res = await validateWebhookUrl(url);
      expect(res.valid).toBe(false);
    }

    // Simulate DNS rebinding where hostname resolves to private IP
    const rebindRes = await validateWebhookUrl('https://rebind.attacker.example/hook', {
      lookupFn: async () => [{ address: '127.0.0.1', family: 4 }],
    });
    expect(rebindRes.valid).toBe(false);
    expect(rebindRes.message).toMatch(/prohibited/i);

    const publicRes = await validateWebhookUrl('https://hooks.example.com/webhook', {
      lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
    });
    expect(publicRes.valid).toBe(true);
  });

  test('POST /api/links rejects internal/private webhook URLs with 400', async () => {
    const res = await request(app)
      .post('/api/links')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        targetUrl: 'https://example.com/dest',
        webhookConfig: {
          enabled: true,
          url: 'http://169.254.169.254/latest/meta-data/',
          triggers: { onFirstClick: true },
        },
      });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/loopback|private|link-local/i);
  });

  test('dispatchWebhook honors triggers, sends HMAC X-VanishLink-Signature (no plaintext secret), and blocks 3xx redirects', async () => {
    let capturedHeaders = null;
    let capturedBody = null;

    const fakeReq = new EventEmitter();
    fakeReq.setTimeout = jest.fn();
    fakeReq.write = jest.fn((chunk) => {
      capturedBody = String(chunk);
    });
    fakeReq.end = jest.fn();
    fakeReq.destroy = jest.fn();

    jest.spyOn(http, 'request').mockImplementation((opts, cb) => {
      capturedHeaders = opts.headers;
      const fakeRes = new EventEmitter();
      fakeRes.statusCode = 200;
      fakeRes.resume = jest.fn();
      process.nextTick(() => {
        cb(fakeRes);
        fakeRes.emit('end');
      });
      return fakeReq;
    });

    const linkDoc = {
      slug: 'hook-slug',
      clicks: 1,
      webhookConfig: {
        enabled: true,
        url: 'http://hooks.example.com/receiver',
        secret: 'top-secret-hmac-key',
        triggers: { onFirstClick: true, onExpiry: false, onOneTimeComplete: false },
      },
    };

    // Trigger disabled event is skipped without outbound call
    const skipped = await dispatchWebhook(linkDoc, 'expired', {}, {
      lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
    });
    expect(skipped.sent).toBe(false);
    expect(skipped.reason).toBe('trigger_disabled');

    // Trigger enabled event dispatches signed payload
    const result = await dispatchWebhook(linkDoc, 'first_click', {}, {
      lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
    });
    expect(result.sent).toBe(true);
    expect(capturedHeaders['X-VanishLink-Secret']).toBeUndefined();
    expect(capturedHeaders['X-VanishLink-Event']).toBe('first_click');

    const expectedSig =
      'sha256=' +
      crypto
        .createHmac('sha256', 'top-secret-hmac-key')
        .update(capturedBody)
        .digest('hex');
    expect(capturedHeaders['X-VanishLink-Signature']).toBe(expectedSig);

    // Verify 3xx redirect is blocked cleanly
    jest.spyOn(http, 'request').mockImplementation((_opts, cb) => {
      const fakeRes = new EventEmitter();
      fakeRes.statusCode = 302;
      fakeRes.resume = jest.fn();
      process.nextTick(() => {
        cb(fakeRes);
        fakeRes.emit('end');
      });
      return fakeReq;
    });

    const redirResult = await dispatchWebhook(linkDoc, 'first_click', {}, {
      lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
    });
    expect(redirResult.sent).toBe(false);
    expect(redirResult.reason).toBe('redirect_blocked');
  });

  test('dispatchWebhook handles network errors and bounded retries cleanly without throwing', async () => {
    let calls = 0;
    jest.spyOn(http, 'request').mockImplementation((_opts, _cb) => {
      calls += 1;
      const req = new EventEmitter();
      req.setTimeout = jest.fn();
      req.write = jest.fn();
      req.destroy = jest.fn();
      req.end = jest.fn(() => {
        process.nextTick(() => req.emit('error', new Error('ECONNREFUSED')));
      });
      return req;
    });

    const res = await dispatchWebhook(
      {
        slug: 'err-hook',
        clicks: 1,
        webhookConfig: {
          enabled: true,
          url: 'http://hooks.example.com/fail',
          triggers: { onFirstClick: true },
        },
      },
      'first_click',
      {},
      {
        lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
        maxRetries: 2,
        retryDelayMs: 5,
      }
    );

    expect(res.sent).toBe(false);
    expect(res.reason).toBe('delivery_failed');
    expect(calls).toBe(3); // initial attempt + 2 bounded retries
  });
});
