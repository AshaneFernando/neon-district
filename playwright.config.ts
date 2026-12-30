import { defineConfig, devices } from '@playwright/test';

const gpu = { launchOptions: { args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] } };

export default defineConfig({
  testDir: 'e2e',
  timeout: 40_000,
  // Each page renders 3D, so too many at once would starve each other.
  workers: 3,
  fullyParallel: true,
  reporter: 'list',
  use: { baseURL: 'http://localhost:4173', viewport: { width: 1280, height: 720 } },
  webServer: { command: 'npm run preview', url: 'http://localhost:4173', reuseExistingServer: false, timeout: 60_000 },
  projects: [
    { name: 'chrome', use: { channel: 'chrome', ...gpu }, grepInvert: /@touch|@crowd/ },
    { name: 'edge', use: { channel: 'msedge', ...gpu }, grep: /@smoke/ },
    { name: 'firefox', use: { browserName: 'firefox' }, grep: /@smoke/ },
    { name: 'webkit', use: { browserName: 'webkit' }, grep: /@smoke/ },
    { name: 'android', use: { ...devices['Pixel 7 landscape'], channel: 'chrome', ...gpu }, grep: /@touch/ },
    // Several players or a speed measurement per test, so these run last and one at a time.
    { name: 'crowd', use: { channel: 'chrome', ...gpu }, grep: /@crowd/, workers: 1, fullyParallel: false, dependencies: ['chrome', 'edge', 'firefox', 'webkit', 'android'] },
  ],
});
