import { defineConfig } from '@playwright/test';

// Runs against the production build. Each test gets a fresh browser context, so a fresh OPFS database.
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  use: { baseURL: 'http://localhost:4173', browserName: 'chromium', trace: 'off' },
  webServer: {
    command: 'npm run build && npx vite preview --port 4173 --strictPort',
    url: 'http://localhost:4173',
    reuseExistingServer: !process.env.CI,
  },
});
