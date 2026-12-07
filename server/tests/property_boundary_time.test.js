// server/tests/property_boundary_time.test.js
const fc = require('fast-check');
const request = require('supertest');
const mongoose = require('mongoose');

const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/vanishlink_test';
const PROPERTY_SEED = 20261207;

let app;
let Link;
let User;
let signToken;
let checkLinkPolicy;
let consumeLinkQuota;
let chooseConditionalTarget;
let adminUser;
let adminToken;
let regularUser;
let regularToken;

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  process.env.MONGO_URI = MONGO_URI;

  if (mongoose.connection.readyState === 0) {
    await mongoose.connect(MONGO_URI);
  }

  ({ app } = require('../index'));
  Link = require('../models/Link');
  User = require('../models/User');
  ({ signToken } = require('../routes/authRoutes'));
  ({
    checkLinkPolicy,
    consumeLinkQuota,
    chooseConditionalTarget,
  } = require('../services/linkConsumptionService'));

  regularUser = await User.create({
    name: 'Property Tester',
    email: `prop-reg-${Date.now()}@test.com`,
    password: 'Password123',
    role: 'user',
  });
  adminUser = await User.create({
    name: 'Property Admin',
    email: `prop-admin-${Date.now()}@test.com`,
    password: 'Password123',
    role: 'admin',
  });

  regularToken = signToken(regularUser);
  adminToken = signToken(adminUser);
});

afterAll(async () => {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.connection.close();
  }
});

describe('Property-Based, Boundary & Deterministic Time Verification', () => {
  test(`Property (seed=${PROPERTY_SEED}): checkLinkPolicy enforces precedence across randomized states & boundaries`, () => {
    const baseMs = Date.UTC(2026, 6, 15, 12, 0, 0);

    fc.assert(
      fc.property(
        fc.record({
          status: fc.constantFrom('active', 'expired', 'blocked'),
          moderationStatus: fc.constantFrom('clean', 'flagged', 'removed'),
          isOneTime: fc.boolean(),
          maxClicks: fc.integer({ min: 0, max: 12 }),
          clicks: fc.integer({ min: 0, max: 15 }),
          expiresOffsetMs: fc.option(fc.integer({ min: -5000, max: 5000 }), { nil: null }),
          scheduleOffsetMs: fc.option(fc.integer({ min: -5000, max: 5000 }), { nil: null }),
        }),
        (cfg) => {
          const now = new Date(baseMs);
          const doc = {
            status: cfg.status,
            moderationStatus: cfg.moderationStatus,
            isOneTime: cfg.isOneTime,
            maxClicks: cfg.maxClicks,
            clicks: cfg.clicks,
            expiresAt: cfg.expiresOffsetMs === null ? null : new Date(baseMs + cfg.expiresOffsetMs),
            scheduleStart: cfg.scheduleOffsetMs === null ? null : new Date(baseMs + cfg.scheduleOffsetMs),
          };

          const result = checkLinkPolicy(doc, now);

          if (cfg.status === 'blocked' || cfg.moderationStatus === 'removed') {
            expect(result.allowed).toBe(false);
            expect(result.httpStatus).toBe(403);
            return;
          }

          if (cfg.expiresOffsetMs !== null && cfg.expiresOffsetMs <= 0) {
            expect(result.allowed).toBe(false);
            expect(result.httpStatus).toBe(410);
            return;
          }

          if (cfg.scheduleOffsetMs !== null && cfg.scheduleOffsetMs > 0) {
            expect(result.allowed).toBe(false);
            expect(result.httpStatus).toBe(403);
            return;
          }

          const limit = cfg.isOneTime ? 1 : cfg.maxClicks;
          if (cfg.status === 'expired' || (limit > 0 && cfg.clicks >= limit)) {
            expect(result.allowed).toBe(false);
            expect(result.httpStatus).toBe(410);
            return;
          }

          expect(result.allowed).toBe(true);
          expect(result.limit).toBe(limit);
        }
      ),
      { seed: PROPERTY_SEED, numRuns: 50 }
    );
  });

  test(`Property (seed=${PROPERTY_SEED}): concurrent consumeLinkQuota never overshoots limit across varied quotas & burst sizes`, async () => {
    const cases = [];
    fc.assert(
      fc.property(
        fc.record({
          limit: fc.integer({ min: 1, max: 5 }),
          concurrency: fc.integer({ min: 1, max: 12 }),
        }),
        (c) => {
          cases.push(c);
        }
      ),
      { seed: PROPERTY_SEED, numRuns: 10 }
    );

    const createdIds = [];
    for (let i = 0; i < cases.length; i++) {
      const { limit, concurrency } = cases[i];
      const link = await Link.create({
        title: `PropQuota-${i}`,
        slug: `prop-quota-${Date.now()}-${i}`,
        targetUrl: 'https://example.com/quota-check',
        ownerEmail: regularUser.email,
        createdBy: regularUser._id,
        maxClicks: limit,
        isOneTime: limit === 1,
        status: 'active',
      });
      createdIds.push(link._id);

      const now = new Date();
      const outcomes = await Promise.all(
        Array.from({ length: concurrency }, () => consumeLinkQuota(link._id, now))
      );
      const grantedCount = outcomes.filter((o) => o.granted).length;
      const expectedGranted = Math.min(limit, concurrency);
      expect(grantedCount).toBe(expectedGranted);

      const stored = await Link.findById(link._id).lean();
      expect(stored.clicks).toBe(expectedGranted);
      expect(stored.clicks).toBeLessThanOrEqual(limit);
    }

    await Link.deleteMany({ _id: { $in: createdIds } });
  });

  test(`Property (seed=${PROPERTY_SEED}): malformed Unicode, extreme length, boundary integers, objects & arrays never yield HTTP 500`, async () => {
    const adversarialInputs = [];
    fc.assert(
      fc.property(
        fc.oneof(
          fc.constant(null),
          fc.constant(''),
          fc.constant('🔥/🧪/مرحبا/\u202Ertl'),
          fc.constant('A'.repeat(4096)),
          fc.constant(-1),
          fc.constant(0),
          fc.constant(Number.MAX_SAFE_INTEGER),
          fc.constant({ $ne: null, nested: ['x'] }),
          fc.constant(['unexpected', 'array', 123]),
          fc.string({ minLength: 0, maxLength: 64 })
        ),
        (payload) => {
          adversarialInputs.push(payload);
        }
      ),
      { seed: PROPERTY_SEED, numRuns: 20 }
    );

    for (const weirdVal of adversarialInputs) {
      const linkRes = await request(app)
        .post('/api/links')
        .set('Authorization', `Bearer ${regularToken}`)
        .send({
          targetUrl: weirdVal,
          maxClicks: weirdVal,
          slug: weirdVal,
          title: weirdVal,
        });
      expect(linkRes.status).toBeLessThan(500);

      const loginRes = await request(app)
        .post('/api/auth/login')
        .send({ email: weirdVal, password: weirdVal });
      expect(loginRes.status).toBeLessThan(500);

      const modRes = await request(app)
        .post('/api/moderation/report')
        .set('Authorization', `Bearer ${regularToken}`)
        .send({ linkId: weirdVal, reason: weirdVal, description: weirdVal });
      expect(modRes.status).toBeLessThan(500);

      const ipRes = await request(app)
        .post('/api/admin/security/block-ip')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ ip: weirdVal, durationMinutes: weirdVal });
      expect(ipRes.status).toBeLessThan(500);
    }
  });

  test('Deterministic Time Boundaries: inclusive scheduleStart, exclusive expiresAt, midnight wrap, DST, past/future', () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
      const scheduleStart = new Date('2026-03-08T07:00:00.000Z'); // US DST transition window
      const expiresAt = new Date('2026-11-01T06:00:00.000Z');
      const link = {
        status: 'active',
        moderationStatus: 'clean',
        isOneTime: false,
        maxClicks: 0,
        clicks: 0,
        scheduleStart,
        expiresAt,
        targetUrl: 'https://example.com/default',
        conditionalRedirect: {
          enabled: true,
          timeOfDayRules: [
            {
              startHour: 22,
              endHour: 4,
              url: 'https://example.com/night-shift',
            },
          ],
        },
      };

      // 1ms before scheduleStart -> 403 dormant
      jest.setSystemTime(new Date(scheduleStart.getTime() - 1));
      const beforeSchedule = checkLinkPolicy(link, new Date());
      expect(beforeSchedule.allowed).toBe(false);
      expect(beforeSchedule.httpStatus).toBe(403);

      // Exact scheduleStart millisecond -> active (inclusive start)
      jest.setSystemTime(scheduleStart);
      expect(checkLinkPolicy(link, new Date()).allowed).toBe(true);

      // 1ms before expiresAt -> active
      jest.setSystemTime(new Date(expiresAt.getTime() - 1));
      expect(checkLinkPolicy(link, new Date()).allowed).toBe(true);

      // Exact expiresAt millisecond -> 410 expired (exclusive end)
      jest.setSystemTime(expiresAt);
      const exactExpire = checkLinkPolicy(link, new Date());
      expect(exactExpire.allowed).toBe(false);
      expect(exactExpire.httpStatus).toBe(410);

      // Midnight-crossing timeOfDayRule (22 -> 04 local hour check)
      const h21 = new Date(2026, 5, 1, 21, 59, 0);
      const h22 = new Date(2026, 5, 1, 22, 0, 0);
      const h02 = new Date(2026, 5, 2, 2, 30, 0);
      const h04 = new Date(2026, 5, 2, 4, 0, 0);
      expect(chooseConditionalTarget(link, 'desktop', h21, 1)).toBeNull();
      expect(chooseConditionalTarget(link, 'desktop', h22, 1)).toBe('https://example.com/night-shift');
      expect(chooseConditionalTarget(link, 'desktop', h02, 1)).toBe('https://example.com/night-shift');
      expect(chooseConditionalTarget(link, 'desktop', h04, 1)).toBeNull();

      // Distant past vs distant future timestamps
      const epochPast = { status: 'active', moderationStatus: 'clean', expiresAt: new Date('1970-01-01T00:00:00.000Z') };
      const farFuture = { status: 'active', moderationStatus: 'clean', expiresAt: new Date('2100-01-01T00:00:00.000Z') };
      expect(checkLinkPolicy(epochPast, new Date('2026-06-01T00:00:00.000Z')).httpStatus).toBe(410);
      expect(checkLinkPolicy(farFuture, new Date('2026-06-01T00:00:00.000Z')).allowed).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });
});
