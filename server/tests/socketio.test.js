// server/tests/socketio.test.js
const ioClient = require('socket.io-client');
const mongoose = require('mongoose');
const request = require('supertest');

const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/vanishlink_test';

let app;
let server;
let Link;
let User;
let signToken;
let socketServerUrl;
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
  server = serverModule.server;
  Link = require('../models/Link');
  User = require('../models/User');
  ({ signToken } = require('../routes/authRoutes'));

  regularUser = await User.create({
    name: 'Socket Regular',
    email: `sock-user-${Date.now()}@test.com`,
    password: 'Password123',
    role: 'user',
  });
  adminUser = await User.create({
    name: 'Socket Admin',
    email: `sock-admin-${Date.now()}@test.com`,
    password: 'Password123',
    role: 'admin',
  });

  regularToken = signToken(regularUser);
  adminToken = signToken(adminUser);

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  socketServerUrl = `http://localhost:${port}`;
});

afterAll(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  if (mongoose.connection.readyState !== 0) {
    await mongoose.connection.close();
  }
});

describe('Phase 3 - Authenticated Real-Time Socket.IO Tests', () => {
  test('Unauthenticated Socket.IO connection is rejected during handshake', (done) => {
    const client = ioClient(socketServerUrl, {
      transports: ['websocket'],
      forceNew: true,
    });

    client.on('connect_error', (err) => {
      expect(err.message).toMatch(/authentication required|invalid token/i);
      client.close();
      done();
    });

    client.on('connect', () => {
      client.close();
      done(new Error('Unauthenticated client should not connect'));
    });
  });

  test('Authenticated admin receives admin_new_click event while non-admin does NOT', async () => {
    const adminClient = ioClient(socketServerUrl, {
      auth: { token: adminToken },
      transports: ['websocket'],
      forceNew: true,
    });
    const nonAdminClient = ioClient(socketServerUrl, {
      auth: { token: regularToken },
      transports: ['websocket'],
      forceNew: true,
    });

    await Promise.all([
      new Promise((resolve) => adminClient.on('connect', resolve)),
      new Promise((resolve) => nonAdminClient.on('connect', resolve)),
    ]);

    let nonAdminReceived = false;
    nonAdminClient.on('admin_new_click', () => {
      nonAdminReceived = true;
    });

    const slug = `socket-admin-${Date.now()}`;
    await Link.create({
      title: 'Socket Admin Test',
      slug,
      targetUrl: 'https://example.com/socket-admin',
      clicks: 0,
      status: 'active',
      showPreview: false,
    });

    const adminEventPromise = new Promise((resolve) => {
      adminClient.once('admin_new_click', resolve);
    });

    await request(app).get(`/r/${slug}`);
    const data = await adminEventPromise;
    await new Promise((r) => setTimeout(r, 100));

    expect(data.slug).toBe(slug);
    expect(data.clicks).toBe(1);
    expect(nonAdminReceived).toBe(false);

    adminClient.disconnect();
    nonAdminClient.disconnect();
  });

  test('user_new_click event is delivered to link owner room', async () => {
    const client = ioClient(socketServerUrl, {
      auth: { token: regularToken },
      transports: ['websocket'],
      forceNew: true,
    });

    await new Promise((resolve) => client.on('connect', resolve));

    const slug = `socket-user-${Date.now()}`;
    await Link.create({
      title: 'Socket User Room Test',
      slug,
      targetUrl: 'https://example.com/socket-user',
      clicks: 0,
      createdBy: regularUser._id,
      status: 'active',
      showPreview: false,
    });

    const userEventPromise = new Promise((resolve) => {
      client.once('user_new_click', resolve);
    });

    await request(app).get(`/r/${slug}`);
    const data = await userEventPromise;

    expect(data.slug).toBe(slug);
    expect(data.clicks).toBe(1);

    client.disconnect();
  });

  test('Authenticated user attempting to join another user room receives auth_error', (done) => {
    const client = ioClient(socketServerUrl, {
      auth: { token: regularToken },
      transports: ['websocket'],
      forceNew: true,
    });

    client.on('connect', () => {
      client.emit('join-user-room', { userId: adminUser._id.toString() });
    });

    client.on('auth_error', (data) => {
      expect(data.message).toMatch(/forbidden|authentication/i);
      client.disconnect();
      done();
    });
  });
});
