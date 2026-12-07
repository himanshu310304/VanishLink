// server/tests/zero_trust.test.js
const request = require('supertest');
const mongoose = require('mongoose');

const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/vanishlink_test';

let app;
let User;
let Link;
let Invitation;
let SecurityEvent;
let signToken;
let hashOtp;

let owner;
let ownerToken;
let otherToken;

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
  Invitation = require('../models/Invitation');
  SecurityEvent = require('../models/SecurityEvent');
  ({ signToken } = require('../routes/authRoutes'));
  ({ hashOtp } = require('../utils/otpHelper'));

  owner = await User.create({
    name: 'ZT Owner',
    email: `zt-owner-${Date.now()}@test.com`,
    password: 'Password123',
    role: 'user',
  });
  const other = await User.create({
    name: 'ZT Other',
    email: `zt-other-${Date.now()}@test.com`,
    password: 'Password123',
    role: 'user',
  });

  ownerToken = signToken(owner);
  otherToken = signToken(other);
});

afterAll(async () => {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.connection.close();
  }
});

describe('F-02, F-03, F-05, F-06, F-14 Zero-Trust & Invitation Hardening', () => {
  let ztLink;
  let invToken;

  beforeAll(async () => {
    ztLink = await Link.create({
      title: 'Classified Brief',
      slug: `zt-brief-${Date.now()}`,
      targetUrl: 'https://example.com/classified-vault',
      ownerEmail: owner.email,
      createdBy: owner._id,
      isRecipientBound: true,
      allowedVerificationMethods: ['email_otp', 'password'],
      password: 'LinkVaultPassword',
      leakAction: 'freeze',
      isOneTime: true,
      maxClicks: 1,
      status: 'active',
    });
  });

  test('Legacy /api/invitations router is removed (returns 404)', async () => {
    const res = await request(app).get('/api/invitations/some-token');
    expect(res.status).toBe(404);

    const verifyBypass = await request(app)
      .post('/api/invitations/verify')
      .send({ token: 'any', code: '123456' });
    expect(verifyBypass.status).toBe(404);
  });

  test('Creator invitation routes reject unauthenticated & non-owner users (401 / 403)', async () => {
    expect((await request(app).get(`/api/links/${ztLink._id}/invitations`)).status).toBe(401);
    expect((await request(app).post(`/api/links/${ztLink._id}/invitations`).send({ recipients: [{ email: 'a@b.com' }] })).status).toBe(401);

    expect(
      (
        await request(app)
          .get(`/api/links/${ztLink._id}/invitations`)
          .set('Authorization', `Bearer ${otherToken}`)
      ).status
    ).toBe(403);

    expect(
      (
        await request(app)
          .get(`/api/links/${ztLink._id}/invitations/security-events`)
          .set('Authorization', `Bearer ${otherToken}`)
      ).status
    ).toBe(403);
  });

  test('Owner can create invitations, duplicate returns 409, and public metadata omits secrets', async () => {
    const createRes = await request(app)
      .post(`/api/links/${ztLink._id}/invitations`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        recipients: [{ email: 'alice@example.com', name: 'Alice' }],
      });

    expect(createRes.status).toBe(201);
    expect(createRes.body.invitations).toHaveLength(1);
    invToken = createRes.body.invitations[0].token;
    expect(invToken).toBeDefined();

    // Duplicate email rejected cleanly with 409
    const dupRes = await request(app)
      .post(`/api/links/${ztLink._id}/invitations`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        recipients: [{ email: 'ALICE@example.com', name: 'Alice Duplicate' }],
      });
    expect(dupRes.status).toBe(409);

    // Public safe metadata endpoint omits targetUrl, password, currentOtp
    const metaRes = await request(app).get(`/api/zero-trust/invitation/${invToken}`);
    expect(metaRes.status).toBe(200);
    expect(metaRes.body.email).toBe('alice@example.com');
    expect(metaRes.body.link.title).toBe('Classified Brief');
    expect(metaRes.body.link.targetUrl).toBeUndefined();
    expect(metaRes.body.link.password).toBeUndefined();
    expect(metaRes.body.currentOtp).toBeUndefined();
  });

  test('Full recipient flow: hashed OTP + bcrypt password + HttpOnly device cookie + single-use /secure-view ticket without premature quota burn', async () => {
    const rawOtp = '654321';
    await request(app)
      .post('/api/zero-trust/request-otp')
      .send({ token: invToken });

    // Confirm OTP was stored HMAC-hashed, not plaintext
    const invDoc = await Invitation.findOne({ token: invToken });
    expect(invDoc.currentOtp).toHaveLength(64);

    // Wrong password or wrong OTP does NOT verify and does NOT consume quota
    await Invitation.updateOne(
      { _id: invDoc._id },
      { $set: { currentOtp: hashOtp('alice@example.com', 'zero_trust', rawOtp), otpAttempts: 0 } }
    );

    const badPassRes = await request(app)
      .post('/api/zero-trust/verify')
      .send({ token: invToken, otp: rawOtp, password: 'WrongPassword' });
    expect(badPassRes.status).toBe(401);
    expect((await Link.findById(ztLink._id)).clicks).toBe(0);

    // Use a supertest agent to maintain the HttpOnly signed vl_device cookie
    const recipientAgent = request.agent(app);
    const verifyRes = await recipientAgent
      .post('/api/zero-trust/verify')
      .send({ token: invToken, otp: rawOtp, password: 'LinkVaultPassword' });
    expect(verifyRes.status).toBe(200);

    const regRes = await recipientAgent
      .post('/api/zero-trust/register-device')
      .set('User-Agent', 'TrustedBrowser/1.0')
      .set('x-device-fingerprint', 'fp-trusted-123')
      .send({ token: invToken });
    expect(regRes.status).toBe(200);
    expect(regRes.headers['set-cookie']?.join(';')).toMatch(/vl_device=/);

    // Legitimate bound device accesses once -> consumes quota -> gets /secure-view/:token?ticket=...
    const accessRes = await recipientAgent
      .get(`/api/zero-trust/access/${invToken}`)
      .set('User-Agent', 'TrustedBrowser/1.0')
      .set('x-device-fingerprint', 'fp-trusted-123');
    expect(accessRes.status).toBe(200);
    expect(accessRes.body.targetUrl).toContain(`/secure-view/${invToken}?ticket=`);

    const linkAfterAccess = await Link.findById(ztLink._id);
    expect(linkAfterAccess.clicks).toBe(1);
    expect(linkAfterAccess.status).toBe('expired');

    // Navigate to /secure-view/:token?ticket=... once (simulates <a href={targetUrl}> click with cookie)
    const viewPath = accessRes.body.securePath;
    const viewRes1 = await recipientAgent
      .get(viewPath)
      .set('User-Agent', 'TrustedBrowser/1.0');
    expect(viewRes1.status).toBe(200);
    expect(viewRes1.text).toContain('https://example.com/classified-vault');

    // Replaying the same /secure-view ticket fails
    const viewRes2 = await recipientAgent
      .get(viewPath)
      .set('User-Agent', 'TrustedBrowser/1.0');
    expect(viewRes2.status).toBe(403);

    // Second access attempt fails because one-time link is already consumed (even if verified)
    const secondAccess = await recipientAgent
      .get(`/api/zero-trust/access/${invToken}`)
      .set('User-Agent', 'TrustedBrowser/1.0')
      .set('x-device-fingerprint', 'fp-trusted-123');
    expect(secondAccess.status).toBe(410);
  });

  test('First same-IP device spoof without vl_device cookie triggers freeze/destroy leak actions without burning quota', async () => {
    const freezeLink = await Link.create({
      title: 'Freeze Brief',
      slug: `zt-freeze-${Date.now()}`,
      targetUrl: 'https://example.com/freeze-vault',
      ownerEmail: owner.email,
      createdBy: owner._id,
      isRecipientBound: true,
      allowedVerificationMethods: ['password'],
      password: 'FreezePassword1',
      leakAction: 'freeze',
      maxClicks: 2,
      status: 'active',
    });
    const freezeInv = await Invitation.create({
      linkId: freezeLink._id,
      recipientEmail: 'freeze@example.com',
      token: `inv-freeze-${Date.now()}`,
    });

    const legAgent = request.agent(app);
    expect(
      (
        await legAgent
          .post('/api/zero-trust/verify')
          .send({ token: freezeInv.token, password: 'FreezePassword1' })
      ).status
    ).toBe(200);
    expect(
      (
        await legAgent
          .post('/api/zero-trust/register-device')
          .set('User-Agent', 'TrustedBrowser/1.0')
          .set('x-device-fingerprint', 'fp-freeze-1')
          .send({ token: freezeInv.token })
      ).status
    ).toBe(200);

    // 1st spoof attempt from same IP without vl_device cookie -> confidence drops to 50 (<= 50) -> frozen
    const attackerAccess = await request(app)
      .get(`/api/zero-trust/access/${freezeInv.token}`)
      .set('User-Agent', 'TrustedBrowser/1.0')
      .set('x-device-fingerprint', 'fp-freeze-1');
    expect(attackerAccess.status).toBe(403);
    expect((await Link.findById(freezeLink._id)).clicks).toBe(0);
    expect(await SecurityEvent.countDocuments({ invitationId: freezeInv._id })).toBeGreaterThanOrEqual(1);

    const updatedFreezeInv = await Invitation.findById(freezeInv._id);
    expect(updatedFreezeInv.status).toBe('frozen');
    expect(updatedFreezeInv.confidenceScore).toBe(50);

    // Even the bound agent is blocked while invitation is frozen
    const postFreezeAccess = await legAgent
      .get(`/api/zero-trust/access/${freezeInv.token}`)
      .set('User-Agent', 'TrustedBrowser/1.0')
      .set('x-device-fingerprint', 'fp-freeze-1');
    expect(postFreezeAccess.status).toBe(403);
    expect(postFreezeAccess.body.message).toMatch(/frozen/i);

    // Also confirm leakAction='destroy' on registerDevice spoofing destroys link & revokes invitation
    const destroyLink = await Link.create({
      title: 'Destroy Brief',
      slug: `zt-destroy-${Date.now()}`,
      targetUrl: 'https://example.com/destroy-vault',
      ownerEmail: owner.email,
      createdBy: owner._id,
      isRecipientBound: true,
      allowedVerificationMethods: ['password'],
      password: 'DestroyPassword1',
      leakAction: 'destroy',
      maxClicks: 2,
      status: 'active',
    });
    const destroyInv = await Invitation.create({
      linkId: destroyLink._id,
      recipientEmail: 'destroy@example.com',
      token: `inv-destroy-${Date.now()}`,
      status: 'verified',
      trustedDevice: {
        fingerprint: 'prebound-hash',
        ip: '127.0.0.1',
        userAgent: 'OtherAgent',
        registeredAt: new Date(),
      },
    });
    const spoofReg = await request(app)
      .post('/api/zero-trust/register-device')
      .set('User-Agent', 'RogueAgent/2.0')
      .set('x-device-fingerprint', 'rogue-fp')
      .send({ token: destroyInv.token });
    expect(spoofReg.status).toBe(403);
    expect((await Link.findById(destroyLink._id)).status).toBe('expired');
    expect((await Invitation.findById(destroyInv._id)).status).toBe('revoked');
  });

  test('Cross-link IDOR on PATCH /:linkId/invitations/:id/status is rejected with 404, and revoking blocks access', async () => {
    const linkA = await Link.create({
      title: 'Link A',
      slug: `zt-a-${Date.now()}`,
      targetUrl: 'https://example.com/a',
      ownerEmail: owner.email,
      createdBy: owner._id,
      isRecipientBound: true,
      allowedVerificationMethods: ['password'],
      password: 'PassA',
      status: 'active',
    });
    const linkB = await Link.create({
      title: 'Link B',
      slug: `zt-b-${Date.now()}`,
      targetUrl: 'https://example.com/b',
      ownerEmail: owner.email,
      createdBy: owner._id,
      isRecipientBound: true,
      allowedVerificationMethods: ['password'],
      password: 'PassB',
      status: 'active',
    });

    const invB = await Invitation.create({
      linkId: linkB._id,
      recipientEmail: 'bob@example.com',
      token: `inv-b-${Date.now()}`,
    });

    // Attempting to mutate invB under linkA's URL must fail 404
    const idorPatch = await request(app)
      .patch(`/api/links/${linkA._id}/invitations/${invB._id}/status`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ status: 'revoked' });
    expect(idorPatch.status).toBe(404);

    // Owner revoking invB under linkB succeeds
    const validRevoke = await request(app)
      .patch(`/api/links/${linkB._id}/invitations/${invB._id}/status`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ status: 'revoked' });
    expect(validRevoke.status).toBe(200);
    expect(validRevoke.body.invitation.status).toBe('revoked');

    const revMeta = await request(app).get(`/api/zero-trust/invitation/${invB.token}`);
    expect(revMeta.status).toBe(403);
  });
});
