import { createRequire } from 'module';
import { test, expect } from '@playwright/test';

const E2E_MONGO_URI =
  process.env.E2E_MONGO_URI || 'mongodb://127.0.0.1:27017/vanishlink_e2e';
const E2E_JWT_SECRET =
  process.env.E2E_JWT_SECRET || 'vanishlink-e2e-test-jwt-secret-key-min-32-chars';

process.env.NODE_ENV = 'test';
process.env.SKIP_DOTENV = 'true';
process.env.MONGO_URI = E2E_MONGO_URI;
process.env.JWT_SECRET = E2E_JWT_SECRET;

const require = createRequire(import.meta.url);
const mongoose = require('../../server/node_modules/mongoose');
const User = require('../../server/models/User');
const Link = require('../../server/models/Link');
const Invitation = require('../../server/models/Invitation');
const { hashOtp } = require('../../server/utils/otpHelper');

const USER_EMAIL = 'e2e-user@vanishlink.test';
const USER_PASSWORD = 'UserE2EPass123';
const ADMIN_EMAIL = 'e2e-admin@vanishlink.test';
const ADMIN_PASSWORD = 'AdminE2EPass123';

test.describe.serial('VanishLink Real-Browser E2E Flows', () => {
  let regularUser;

  test.beforeAll(async () => {
    await mongoose.connect(E2E_MONGO_URI);
    await mongoose.connection.db.dropDatabase();

    regularUser = await User.create({
      name: 'E2E Tester',
      email: USER_EMAIL,
      password: USER_PASSWORD,
      role: 'user',
      status: 'active',
    });

    await User.create({
      name: 'E2E Admin',
      email: ADMIN_EMAIL,
      password: ADMIN_PASSWORD,
      role: 'admin',
      status: 'active',
    });
  });

  test.afterAll(async () => {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.close();
    }
  });

  test('1. Unauthenticated /dashboard redirects to /login and Landing page loads', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText('VANISHLINK').first()).toBeVisible();

    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/login$/);
  });

  test('2. User login, link creation, editing, and cascade deletion', async ({ page }) => {
    const slug = `e2e-crud-${Date.now()}`;

    await page.goto('/login');
    await page.getByPlaceholder('you@example.com').fill(USER_EMAIL);
    await page.getByPlaceholder('••••••••').fill(USER_PASSWORD);
    await page.locator('button[type="submit"]').click();

    await expect(page).toHaveURL(/\/dashboard$/);

    // Create link via CreateLinkForm on Dashboard Home
    await page.getByPlaceholder('https://topsecret.com/payload').fill('https://example.com/e2e-crud');
    await page.getByPlaceholder('Operation Blackbriar').fill('E2E CRUD Link');
    await page.getByPlaceholder('my-custom-link').fill(slug);
    await page.getByRole('button', { name: /generate vanishlink/i }).click();

    await expect(page.getByText('Link created successfully')).toBeVisible();

    // Navigate to My Links and verify persistence
    await page.goto('/dashboard/links');
    await expect(page.getByText(`/${slug}`)).toBeVisible();

    // Edit title
    const row = page.locator('tr', { hasText: `/${slug}` });
    await row.locator('button[title="Edit link"]').click();
    const editModal = page.getByRole('dialog');
    await editModal.getByPlaceholder('Operation Blackbriar').fill('E2E Updated Title');
    await editModal.getByRole('button', { name: /update link/i }).click();

    await expect(page.getByText('E2E Updated Title')).toBeVisible();
    await page.reload();
    await expect(page.getByText('E2E Updated Title')).toBeVisible();

    // Delete link
    const updatedRow = page.locator('tr', { hasText: `/${slug}` });
    await updatedRow.locator('button[title="Delete link"]').click();
    const delModal = page.getByRole('dialog');
    await delModal.getByRole('button', { name: 'Delete Link' }).click();
    await expect(page.getByText(`/${slug}`)).not.toBeVisible();
  });

  test('3. Password-protected one-time link unlock + preview + burn-on-confirm in browser', async ({ page }) => {
    await page.route('https://example.com/**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<html><body><h1>Unlocked Target Reached</h1></body></html>',
      })
    );

    const slug = `e2e-pw-${Date.now()}`;
    await Link.create({
      title: 'PW Protected One-Time',
      slug,
      targetUrl: 'https://example.com/pw-vault',
      password: 'VaultSecretPassword',
      showPreview: true,
      isOneTime: true,
      maxClicks: 1,
      ownerEmail: USER_EMAIL,
      createdBy: regularUser._id,
      status: 'active',
    });

    await page.goto(`/${slug}`);
    await expect(page.getByText('Encrypted Payload')).toBeVisible();
    await expect(page.locator('body')).not.toContainText('https://example.com/pw-vault');

    // Wrong password shows backend error
    await page.getByPlaceholder('Enter Password...').fill('wrong-pw');
    await page.getByRole('button', { name: /^unlock$/i }).click();
    await expect(page.getByRole('alert')).toContainText('Incorrect password');

    // Correct password reveals Safety Preview (without consuming click yet)
    await page.getByPlaceholder('Enter Password...').fill('VaultSecretPassword');
    await page.getByRole('button', { name: /^unlock$/i }).click();
    await expect(page.getByText('Safety Preview')).toBeVisible();
    await expect(page.getByText('https://example.com/pw-vault')).toBeVisible();

    // Click Proceed -> hits /r/:slug?confirm=1 -> consumes 1-time link & renders iframe
    await page.getByRole('button', { name: /proceed to destination/i }).click();
    await page.waitForURL(new RegExp(`/r/${slug}`));
    await expect(page.locator(`iframe[src="https://example.com/pw-vault"]`)).toBeVisible();

    // Second visit to /:slug shows expired
    await page.goto(`/${slug}`);
    await expect(page.getByText('Connection Terminated')).toBeVisible();
  });

  test('4. Blocked link displays Access Blocked across frontend route and /r/:slug', async ({ page }) => {
    const slug = `e2e-blocked-${Date.now()}`;
    await Link.create({
      title: 'Blocked E2E Link',
      slug,
      targetUrl: 'https://example.com/blocked-page',
      ownerEmail: USER_EMAIL,
      createdBy: regularUser._id,
      status: 'blocked',
      moderationStatus: 'removed',
    });

    await page.goto(`/${slug}`);
    await expect(page.getByText('Access Blocked')).toBeVisible();

    const resp = await page.request.get(`http://localhost:5056/r/${slug}`);
    expect(resp.status()).toBe(403);
  });

  test('5. Zero-Trust recipient-bound invitation flow with OTP, device cookie, and one-time /secure-view', async ({ page }) => {
    await page.route('https://example.com/**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<html><body><h1>Zero Trust Vault Target</h1></body></html>',
      })
    );

    const slug = `e2e-zt-${Date.now()}`;
    const invToken = `e2e-inv-token-${Date.now()}`;
    const ztLink = await Link.create({
      title: 'Zero-Trust Secret File',
      slug,
      targetUrl: 'https://example.com/zt-secret',
      ownerEmail: USER_EMAIL,
      createdBy: regularUser._id,
      isRecipientBound: true,
      allowedVerificationMethods: ['email_otp'],
      isOneTime: true,
      maxClicks: 1,
      status: 'active',
    });

    const inv = await Invitation.create({
      linkId: ztLink._id,
      recipientEmail: 'recipient@example.com',
      recipientName: 'Trusted Recipient',
      token: invToken,
    });

    await page.goto(`/invite/${invToken}`);
    await expect(page.getByText('Secure Invitation')).toBeVisible();
    await expect(page.getByText('Zero-Trust Secret File')).toBeVisible();

    // Wait for auto-OTP dispatch to store hashed OTP, then overwrite with known OTP code
    await expect(page.getByText(/OTP sent/i)).toBeVisible();
    const knownCode = '135791';
    await Invitation.updateOne(
      { _id: inv._id },
      { $set: { currentOtp: hashOtp('recipient@example.com', 'zero_trust', knownCode), otpAttempts: 0 } }
    );

    await page.getByPlaceholder('6-digit code').fill(knownCode);
    await page.getByRole('button', { name: /verify identity/i }).click();

    await expect(page.getByText('Access Granted')).toBeVisible();
    const targetHref = await page.getByRole('link', { name: /continue to target/i }).getAttribute('href');
    expect(targetHref).toContain(`/secure-view/${invToken}?ticket=`);

    await page.getByRole('link', { name: /continue to target/i }).click();
    await page.waitForURL(new RegExp(`/secure-view/${invToken}`));
    await expect(page.locator(`iframe[src="https://example.com/zt-secret"]`)).toBeVisible();

    // Replaying exact /secure-view ticket URL is rejected
    const replayRes = await page.goto(targetHref);
    expect(replayRes.status()).toBe(403);
    await expect(page.locator('body')).toContainText('expired or already consumed');
  });

  test('6. Admin console overview, moderation, security IP blocker, and live user controls', async ({ page }) => {
    // Log in as Admin
    await page.goto('/admin/login');
    await page.getByPlaceholder('root@vanishlink.sys').fill(ADMIN_EMAIL);
    await page.getByPlaceholder('Your personal password').fill(ADMIN_PASSWORD);
    await page.locator('button[type="submit"]').click();

    await expect(page).toHaveURL(/\/admin$/);
    await expect(page.getByRole('heading', { name: 'Admin Dashboard' })).toBeVisible();

    // Admin Security IP Blocker
    await page.goto('/admin/security');
    await expect(page.getByRole('heading', { name: /Security & IP Management/i })).toBeVisible();
    await page.getByPlaceholder('e.g., 192.168.1.100').fill('198.51.100.42');
    await page.getByPlaceholder('e.g., Spam attack, Malicious behavior').fill('E2E Test Block');
    await page.getByRole('button', { name: /block ip address/i }).click();
    await expect(page.getByText('198.51.100.42', { exact: true })).toBeVisible();
    await page.locator('button[title="Unblock this IP"]').first().click();
    await expect(page.getByText('198.51.100.42', { exact: true })).not.toBeVisible();

    // Admin User Controls displays active status & allows viewing regular users cleanly
    await page.goto('/admin/users');
    await expect(page.getByRole('heading', { name: 'User Access Controls' })).toBeVisible();
    await expect(page.getByText(USER_EMAIL)).toBeVisible();

    // Admin Audit Logs
    await page.goto('/admin/logs');
    await expect(page.getByRole('heading', { name: 'System Audit Logs' })).toBeVisible();
    await expect(page.getByText('BLOCK_IP').first()).toBeVisible();
  });

  test('7. Settings password rotation keeps user authenticated cleanly across navigation & reload', async ({ page }) => {
    const rotEmail = `e2e-rot-${Date.now()}@vanishlink.test`;
    const initialPw = 'InitialPass123';
    const nextPw = 'RotatedPass456';
    await User.create({
      name: 'Rotation User',
      email: rotEmail,
      password: initialPw,
      role: 'user',
      status: 'active',
    });

    await page.goto('/login');
    await page.getByPlaceholder('you@example.com').fill(rotEmail);
    await page.getByPlaceholder('••••••••').fill(initialPw);
    await page.locator('button[type="submit"]').click();
    await expect(page).toHaveURL(/\/dashboard$/);

    await page.goto('/dashboard/settings');
    await page.getByPlaceholder('••••••').nth(0).fill(initialPw);
    await page.getByPlaceholder('••••••').nth(1).fill(nextPw);
    await page.getByRole('button', { name: /change password/i }).click();
    await expect(page.getByText('Password updated')).toBeVisible();

    await page.reload();
    await expect(page).toHaveURL(/\/dashboard\/settings$/);
    await page.goto('/dashboard/links');
    await expect(page).toHaveURL(/\/dashboard\/links$/);
    await expect(page.getByRole('heading', { name: 'My Links' })).toBeVisible();
  });

  test('8. Moderation block & Admin reactivate synchronize /r/:slug availability live', async ({ page }) => {
    const slug = `e2e-modsync-${Date.now()}`;
    const targetLink = await Link.create({
      title: 'Moderation Sync Link',
      slug,
      targetUrl: 'https://example.com/modsync-target',
      ownerEmail: USER_EMAIL,
      createdBy: regularUser._id,
      status: 'active',
    });

    // Block via Admin Link Management (or approve moderation report)
    await page.goto('/admin/login');
    await page.getByPlaceholder('root@vanishlink.sys').fill(ADMIN_EMAIL);
    await page.getByPlaceholder('Your personal password').fill(ADMIN_PASSWORD);
    await page.locator('button[type="submit"]').click();
    await expect(page).toHaveURL(/\/admin$/);

    await page.goto('/admin/links');
    const row = page.locator('tr', { hasText: `/${slug}` });
    await expect(row).toBeVisible();
    await row.locator('button[title="Block link"]').click();

    const blockedResp = await page.request.get(`http://localhost:5056/r/${slug}`);
    expect(blockedResp.status()).toBe(403);

    // Unblock -> resets status & moderationStatus so /r/:slug works immediately
    await row.locator('button[title="Unblock link"]').click();
    await expect.poll(async () => {
      const r = await page.request.get(`http://localhost:5056/r/${slug}`);
      return r.status();
    }).toBe(200);

    await Link.deleteOne({ _id: targetLink._id });
  });

  test('9. Mobile viewport 390x844 has no horizontal overflow across landing, dashboard & admin views', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    const landingOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    expect(landingOverflow).toBe(true);

    await page.goto('/login');
    await page.getByPlaceholder('you@example.com').fill(USER_EMAIL);
    await page.getByPlaceholder('••••••••').fill(USER_PASSWORD);
    await page.locator('button[type="submit"]').click();
    await expect(page).toHaveURL(/\/dashboard$/);

    for (const route of ['/dashboard', '/dashboard/links', '/dashboard/settings']) {
      await page.goto(route);
      await page.waitForLoadState('networkidle');
      const ok = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
      expect(ok).toBe(true);
    }

    await page.goto('/admin/login');
    await page.getByPlaceholder('root@vanishlink.sys').fill(ADMIN_EMAIL);
    await page.getByPlaceholder('Your personal password').fill(ADMIN_PASSWORD);
    await page.locator('button[type="submit"]').click();
    await expect(page).toHaveURL(/\/admin$/);

    for (const route of ['/admin', '/admin/links', '/admin/settings', '/admin/logs']) {
      await page.goto(route);
      await page.waitForLoadState('networkidle');
      const ok = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
      expect(ok).toBe(true);
    }
  });

  test('10. Malformed URL encoding returns 400, SystemSettings toggles persist across reload, and AuditLogs filter CREATE_USER', async ({ page }) => {
    page.on('pageerror', (err) => console.error('[E2E pageerror]', err.message));
    const malformedResp = await page.request.get('http://localhost:5056/r/%E0%A4%A');
    expect(malformedResp.status()).toBe(400);

    await page.goto('/admin/login');
    await page.getByPlaceholder('root@vanishlink.sys').fill(ADMIN_EMAIL);
    await page.getByPlaceholder('Your personal password').fill(ADMIN_PASSWORD);
    await page.locator('button[type="submit"]').click();
    await expect(page).toHaveURL(/\/admin$/);

    await page.goto('/admin/settings');
    await page.waitForLoadState('networkidle');
    const qrCheckbox = page.getByLabel('Enable QR Code Generation');
    await expect(qrCheckbox).toBeChecked();
    await qrCheckbox.uncheck();
    await page.getByRole('button', { name: /save changes/i }).click();
    await expect(page.getByText(/Settings updated/i).first()).toBeVisible();

    await page.reload();
    await page.waitForLoadState('networkidle');
    await expect(page.getByLabel('Enable QR Code Generation')).not.toBeChecked();

    // Restore default QR setting
    await page.getByLabel('Enable QR Code Generation').check();
    await page.getByRole('button', { name: /save changes/i }).click();
    await expect(page.getByText(/Settings updated/i).first()).toBeVisible();

    // Create a user via authenticated Admin API -> verify CREATE_USER filter in AuditLogs UI
    const adminToken = await page.evaluate(() => localStorage.getItem('vanishlink_token'));
    const createdEmail = `e2e-audit-${Date.now()}@vanishlink.test`;
    const createUserResp = await page.request.post('http://localhost:5056/api/admin/users', {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: { name: 'E2E Audit Target', email: createdEmail, role: 'user', status: 'active' },
    });
    expect(createUserResp.status()).toBe(201);

    await page.goto('/admin/logs');
    await expect(page.getByRole('option', { name: 'Create User' })).toBeAttached();
    await page.getByLabel('Filter by audit action').selectOption('CREATE_USER');
    await expect(page.getByText(/CREATE_USER/).first()).toBeVisible();
    await expect(page.getByText(new RegExp(createdEmail))).toBeVisible();
  });
});
