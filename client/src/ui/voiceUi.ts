import { platform } from '../core/platform.ts';
import { saveSettings, type Settings } from '../core/settings.ts';
import type { Online } from '../net/online.ts';
import { tintFor } from '../player/crowd.ts';
import type { MicState, Voice } from '../voice/voice.ts';
import type { Ui } from './ui.ts';

/** Sits in the menu. Settings with a name are saved by the menu itself. */
export const VOICE_HTML = `
<section class="voice-panel" aria-label="Voice chat" hidden>
  <div class="voice-top"><h3>Voice chat</h3><button type="button" class="voice-switch"></button></div>
  <p class="voice-text" role="status"></p>
  <button type="button" class="voice-retry" hidden>Try the microphone again</button>
  <div class="voice-options" hidden>
    <div class="row voice-mine"><button type="button" class="voice-mute" aria-pressed="false">Mute my microphone</button><div class="mic-level" title="Moves when your microphone picks up sound" aria-hidden="true"><i></i></div></div>
    <label class="row">Who hears me <select name="voiceChannel"><option value="near">People nearby</option><option value="room">Everyone in the room</option></select></label>
    <label class="row">Microphone is on <select name="voiceMode"><option value="push">While I hold the talk key</option><option value="open">All the time</option></select></label>
    <label class="row">Microphone <select class="mic-list"></select></label>
    <label class="row">Voice volume <input type="range" name="voiceVolume" min="0" max="2" step="0.1"></label>
    <label class="row">Nearby voices come from the speaker's direction (turn off if you hear echo) <input type="checkbox" name="voiceAround"></label>
  </div>
</section>`;

export const VOICE_HUD = `
<ul class="voices" aria-hidden="true"></ul>
<div class="mic-state" role="status" hidden></div>
<button class="mic touch-only" hidden>Talk</button>`;

const TROUBLE: Partial<Record<MicState, string>> = {
  asking: 'Your browser is asking to use the microphone. You can already hear others.',
  denied: 'The microphone is blocked, so others cannot hear you. You can still hear them. To talk, allow the microphone in your browser\'s site settings, then try again.',
  missing: 'No microphone was found. You can still hear others.',
  busy: 'The microphone could not be opened. Another app may be using it. You can still hear others.',
  insecure: 'Browsers only allow the microphone on secure (https) pages. You can still hear others.',
};

/** Voice settings in the menu, and signs on screen for who is talking. */
export class VoiceUi {
  private shown = '';
  private listed = 0;

  constructor(private readonly ui: Ui, private readonly settings: Settings, private readonly online: Online, private readonly voice: Voice, askTerms: (then: () => void) => void) {
    const click = (s: string, act: () => void): void => ui.get(s).addEventListener('click', act);
    click('.voice-switch', () => {
      if (voice.on) voice.disable();
      else askTerms(() => void voice.enable());
    });
    click('.voice-retry', () => void voice.openMic());
    click('.voice-mute', () => voice.muteSelf(!voice.selfMuted));
    const list = this.list;
    list.addEventListener('change', () => {
      settings.micId = list.value;
      saveSettings(settings);
      void voice.openMic();
    });
    const talk = ui.get('.mic');
    talk.addEventListener('touchstart', (e) => {
      e.preventDefault();
      voice.wake();
      voice.hold(true);
    }, { passive: false });
    for (const type of ['touchend', 'touchcancel'] as const) talk.addEventListener(type, () => { if (settings.voiceMode === 'push') voice.hold(false); });
    talk.addEventListener('contextmenu', (e) => e.preventDefault());
    this.refresh();
  }

  private get list(): HTMLSelectElement {
    return this.ui.get('.mic-list') as HTMLSelectElement;
  }

  /** Changes who hears this player, from the keyboard. */
  switchChannel(): void {
    const { settings } = this;
    settings.voiceChannel = settings.voiceChannel === 'near' ? 'room' : 'near';
    saveSettings(settings);
    (this.ui.get('[name=voiceChannel]') as HTMLSelectElement).value = settings.voiceChannel;
  }

  refresh(): void {
    const { ui, voice, settings } = this, live = voice.mic === 'live', trouble = TROUBLE[voice.mic];
    ui.get('.voice-panel').hidden = !this.online.room || settings.chat === 'child';
    ui.get('.voice-switch').textContent = voice.on ? 'Turn voice off' : 'Turn voice on';
    ui.get('.voice-text').textContent = !voice.on ? 'Talk with the people in this room. Your browser will ask to use the microphone.'
      : trouble ?? (settings.voiceMode === 'open' ? 'Your microphone is on all the time. Use Mute whenever you want privacy.' : platform.isTouch() ? 'Hold the Talk button to speak.' : 'Hold B to speak. Press N to change who hears you.');
    ui.get('.voice-retry').hidden = !voice.on || !trouble || voice.mic === 'asking';
    ui.get('.voice-options').hidden = !voice.on;
    ui.get('.voice-mine').hidden = !live;
    const mute = ui.get('.voice-mute');
    mute.textContent = voice.selfMuted ? 'Unmute my microphone' : 'Mute my microphone';
    mute.setAttribute('aria-pressed', String(voice.selfMuted));
    ui.get('.mic').hidden = !voice.on || !live;
    if (voice.on && live) void this.listMicrophones();
  }

  private async listMicrophones(): Promise<void> {
    const turn = ++this.listed, found = await platform.microphones().catch(() => []);
    if (turn !== this.listed) return;
    const options = found.map((m) => new Option(m.name, m.id));
    if (!found.some((m) => m.id === 'default')) options.unshift(new Option('Automatic', ''));
    this.list.replaceChildren(...options);
    this.list.value = found.some((m) => m.id === this.settings.micId) ? this.settings.micId : options[0]!.value;
  }

  /** Called every frame. Changes the page only when something is different. */
  update(menuOpen: boolean): void {
    const { voice, settings, ui, online } = this;
    voice.checking = menuOpen;
    if (menuOpen) {
      ui.get('.mic-level i').style.transform = `scaleX(${Math.min(1, voice.level * 6).toFixed(2)})`;
      for (const row of ui.get('.players').querySelectorAll<HTMLElement>('li')) row.classList.toggle('talking', voice.speaking.has(Number(row.dataset.id)));
    }
    const reach = settings.voiceChannel === 'near' ? 'people nearby' : 'everyone', open = settings.voiceMode === 'open';
    const touch = platform.isTouch();
    const mine = !voice.on ? '' : voice.mic !== 'live' ? 'Listening only'
      : voice.selfMuted ? `Microphone muted${open && !touch ? ' (B to unmute)' : ''}`
        : voice.talking ? `${open ? 'Microphone on' : 'Talking'}, to ${reach}` : `${touch ? 'Hold Talk' : 'Hold B'} to talk to ${reach}`;
    const others = [...voice.speaking].filter((id) => id !== online.me.id).sort((a, b) => a - b);
    const next = JSON.stringify([mine, voice.talking, menuOpen, others]);
    if (next === this.shown) return;
    this.shown = next;
    const state = ui.get('.mic-state'), talk = ui.get('.mic');
    state.hidden = !mine || menuOpen;
    state.textContent = mine;
    state.classList.toggle('on', voice.talking);
    talk.classList.toggle('on', voice.talking);
    talk.textContent = open ? (voice.selfMuted ? 'Unmute' : 'Mute') : 'Talk';
    ui.get('.voices').replaceChildren(...(menuOpen ? [] : others).map((id) => {
      const item = document.createElement('li');
      item.textContent = online.nameOf(id);
      item.style.setProperty('--who', `#${tintFor(id).toString(16).padStart(6, '0')}`);
      return item;
    }));
  }
}
