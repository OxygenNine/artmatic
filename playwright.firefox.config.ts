import { defineConfig } from '@playwright/test';

const firefoxBin = process.env.FIREFOX_BIN;

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 45_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  use: {
    browserName: 'firefox',
    headless: true,
    baseURL: 'http://localhost:4173',
    ...(firefoxBin ? { launchOptions: { executablePath: firefoxBin } } : {}),
  },
});
