import { defineConfig, devices } from '@playwright/test';

const gpu = { launchOptions: { args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] } };

export default defineConfig({
  testDir: 'e2e',
  timeout: 40_000,
  // Each test renders 3D, so too many at once would starve each other.
  workers: 5,
  fullyParallel: true,
  reporter: 'list',
  use: { baseURL: 'http://localhost:4173', viewport: { width: 1280, height: 720 } },
  webServer: { command: 'npm run preview', url: 'http://localhost:4173', reuseExistingServer: false },
  projects: [
    { name: 'chrome', use: { channel: 'chrome', ...gpu }, grepInvert: /@touch/ },
    { name: 'edge', use: { channel: 'msedge', ...gpu }, grep: /@smoke/ },
    { name: 'firefox', use: { browserName: 'firefox' }, grep: /@smoke/ },
    { name: 'webkit', use: { browserName: 'webkit' }, grep: /@smoke/ },
    { name: 'android', use: { ...devices['Pixel 7 landscape'], channel: 'chrome', ...gpu }, grep: /@touch/ },
  ],
});
