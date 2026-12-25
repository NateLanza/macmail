import { defineConfig } from 'playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  forbidOnly: Boolean(process.env.CI),
  // Each test starts its own copy of the app, and only the one in front opens links.
  workers: 1,
  retries: 0,
  reporter: 'list',
  // On a Mac the notification check may wait 45 seconds for a person, and the others up to 60.
  timeout: 120_000,
});
