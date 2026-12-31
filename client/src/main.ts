import { jobPlaces } from '@calder/shared';
import { APP, platform } from './core/platform.ts';
import { loadSettings } from './core/settings.ts';
import { Game } from './game.ts';
import { Ui } from './ui/ui.ts';

// Only the built game has this file, so development always shows the latest code.
if (import.meta.env.PROD && !APP && 'serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch((error: unknown) => console.warn('Offline play is not available', error));

const settings = loadSettings();
const ui = new Ui(settings);
const canvas = document.getElementById('view') as HTMLCanvasElement;

try {
  if (!document.createElement('canvas').getContext('webgl2')) throw new Error('webgl2');
  const game = await Game.load(canvas, ui, settings);
  // Lets automated tests read the game. Only present when asked for.
  if (new URLSearchParams(location.search).has('debug')) Object.assign(window, { calder: game, jobPlaces });
  ui.ready();
  if (import.meta.env.PROD && !APP) void platform.saveOffline(() => ui.showOffline()).catch(() => undefined);
  game.openInvite();
} catch (error) {
  console.error(error);
  ui.fail(error instanceof Error && error.message === 'webgl2'
    ? 'This browser cannot run 3D graphics (WebGL 2). Update it, or turn on hardware acceleration in its settings.'
    : 'The game could not load. Check your connection and reload the page.');
}
