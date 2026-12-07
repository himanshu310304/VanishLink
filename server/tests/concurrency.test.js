// server/tests/concurrency.test.js
const request = require('supertest');
const mongoose = require('mongoose');

const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/vanishlink_test';

let app;
let Link;

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  process.env.MONGO_URI = MONGO_URI;

  if (mongoose.connection.readyState === 0) {
    await mongoose.connect(MONGO_URI);
  }

  const serverModule = require('../index');
  app = serverModule.app;
  Link = require('../models/Link');
});

afterAll(async () => {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.connection.close();
  }
});

describe('Concurrency & Race Condition Regression Suite', () => {
  test.each([2, 10, 25, 50, 100])(
    'Strict one-time link under concurrency C=%i yields strictly 1 success (200), C-1 rejections (410), 0 errors (500)',
    async (concurrency) => {
      const slug = `jest-onetime-c${concurrency}-${Date.now()}`;
      const targetUrl = `https://example.com/target-${slug}`;

      await Link.create({
        title: `Jest One Time C=${concurrency}`,
        slug,
        targetUrl,
        clicks: 0,
        isOneTime: true,
        maxClicks: 1,
        status: 'active',
        showPreview: false,
      });

      const responses = await Promise.all(
        Array.from({ length: concurrency }, () => request(app).get(`/r/${slug}`))
      );

      const successes = responses.filter((r) => r.status === 200);
      const rejections = responses.filter((r) => r.status === 410);
      const serverErrors = responses.filter((r) => r.status === 500);

      expect(successes.length).toBe(1);
      expect(rejections.length).toBe(concurrency - 1);
      expect(serverErrors.length).toBe(0);

      const updated = await Link.findOne({ slug });
      expect(updated.clicks).toBe(1);
      expect(updated.status).toBe('expired');
    },
    30000
  );

  test('Multi-click link (maxClicks=5) under C=25 yields exactly 5 successes (200), 20 rejections (410), 0 errors (500)', async () => {
    const slug = `jest-multiclick-${Date.now()}`;
    const targetUrl = `https://example.com/target-${slug}`;

    await Link.create({
      title: 'Jest Multi Click Test',
      slug,
      targetUrl,
      clicks: 0,
      isOneTime: false,
      maxClicks: 5,
      status: 'active',
      showPreview: false,
    });

    const responses = await Promise.all(
      Array.from({ length: 25 }, () => request(app).get(`/r/${slug}`))
    );

    const successes = responses.filter((r) => r.status === 200);
    const rejections = responses.filter((r) => r.status === 410);
    const serverErrors = responses.filter((r) => r.status === 500);

    expect(successes.length).toBe(5);
    expect(rejections.length).toBe(20);
    expect(serverErrors.length).toBe(0);

    const updated = await Link.findOne({ slug });
    expect(updated.clicks).toBe(5);
    expect(updated.status).toBe('expired');
  });

  test('Scheduled link: Concurrent requests prior to scheduleStart must all be rejected (403)', async () => {
    const slug = `jest-scheduled-${Date.now()}`;
    const targetUrl = `https://example.com/target-${slug}`;
    const futureDate = new Date(Date.now() + 60 * 60 * 1000);

    await Link.create({
      title: 'Jest Scheduled Test',
      slug,
      targetUrl,
      clicks: 0,
      scheduleStart: futureDate,
      status: 'active',
      showPreview: false,
    });

    const responses = await Promise.all(
      Array.from({ length: 5 }, () => request(app).get(`/r/${slug}`))
    );

    responses.forEach((r) => {
      expect(r.status).toBe(403);
      expect(r.text).toContain('Not active yet');
    });

    const updated = await Link.findOne({ slug });
    expect(updated.clicks).toBe(0);
  });

  test('Expired link: Concurrent requests after expiresAt must all be rejected (410)', async () => {
    const slug = `jest-expired-${Date.now()}`;
    const targetUrl = `https://example.com/target-${slug}`;
    const pastDate = new Date(Date.now() - 60 * 60 * 1000);

    await Link.create({
      title: 'Jest Expired Test',
      slug,
      targetUrl,
      clicks: 0,
      expiresAt: pastDate,
      status: 'active',
      showPreview: false,
    });

    const responses = await Promise.all(
      Array.from({ length: 5 }, () => request(app).get(`/r/${slug}`))
    );

    responses.forEach((r) => {
      expect(r.status).toBe(410);
      expect(r.text).toContain('Expired');
    });

    const updated = await Link.findOne({ slug });
    expect(updated.status).toBe('expired');
    expect(updated.clicks).toBe(0);
  });
});
