import { defineConfig, devices } from '@playwright/test';

/** A made-up microphone that beeps, allowed without asking. */
const pretendMic = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'];
const pretendMicFirefox = { 'media.navigator.streams.fake': true, 'media.navigator.permission.disabled': true };
const gpu = { launchOptions: { args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', ...pretendMic] } };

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
    { name: 'firefox', use: { browserName: 'firefox', launchOptions: { firefoxUserPrefs: pretendMicFirefox } }, grep: /@smoke/ },
    { name: 'webkit', use: { browserName: 'webkit' }, grep: /@smoke/ },
    { name: 'android', use: { ...devices['Pixel 7 landscape'], channel: 'chrome', ...gpu }, grep: /@touch/ },
    // Safari's engine at the size of an iPhone. Not the same as a real one, but it finds layout and script problems.
    { name: 'iphone', use: { ...devices['iPhone 13 landscape'] }, grep: /@iphone/ },
    // Several players or a speed measurement per test, so these run last and one at a time.
    { name: 'crowd', use: { channel: 'chrome', ...gpu }, grep: /@crowd/, workers: 1, fullyParallel: false, dependencies: ['chrome', 'edge', 'firefox', 'webkit', 'android', 'iphone'] },
  ],
});
