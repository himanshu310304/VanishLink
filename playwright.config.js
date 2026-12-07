import fs from 'fs';
import path from 'path';
import { defineConfig } from '@playwright/test';

const macChromiumCandidates = [
  path.join(
    process.env.HOME || '',
    'Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'
  ),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];

const localExecutable = !process.env.CI
  ? macChromiumCandidates.find((p) => p && fs.existsSync(p))
  : undefined;

const E2E_MONGO_URI =
  process.env.E2E_MONGO_URI || 'mongodb://127.0.0.1:27017/vanishlink_e2e';
const E2E_JWT_SECRET =
  process.env.E2E_JWT_SECRET || 'vanishlink-e2e-test-jwt-secret-key-min-32-chars';
const E2E_ADMIN_KEY =
  process.env.E2E_ADMIN_KEY || 'vanishlink-e2e-admin-key';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 45000,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:4173',
    trace: 'on-first-retry',
    headless: true,
    ...(localExecutable ? { launchOptions: { executablePath: localExecutable } } : {}),
  },
  webServer: [
    {
      command: `MONGO_URI="${E2E_MONGO_URI}" PORT=5056 FRONTEND_URL="http://localhost:4173" JWT_SECRET="${E2E_JWT_SECRET}" ADMIN_SECURITY_KEY="${E2E_ADMIN_KEY}" NODE_ENV=development SKIP_DOTENV=true node server/index.js`,
      url: 'http://localhost:5056/api/health',
      reuseExistingServer: false,
      timeout: 25000,
    },
    {
      command: 'VITE_API_URL="http://localhost:5056/api" npx vite --port 4173 --strictPort --host localhost',
      url: 'http://localhost:4173',
      reuseExistingServer: false,
      timeout: 25000,
    },
  ],
});
