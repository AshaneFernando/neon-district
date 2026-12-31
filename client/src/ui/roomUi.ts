import { CHAT_LIMIT, CODE_LENGTH, NAME_LIMIT, parseCode, REPORT_LINES, type ReportReason } from '@calder/shared';
import { platform, webUrl } from '../core/platform.ts';
import { saveSettings, TERMS, type Settings } from '../core/settings.ts';
import { api } from '../net/api.ts';
import { HostRole } from '../net/host.ts';
import type { ChatLine, Online } from '../net/online.ts';
import { tintFor } from '../player/crowd.ts';
import type { Voice } from '../voice/voice.ts';
import type { Ui } from './ui.ts';
import { VoiceUi } from './voiceUi.ts';

const REASONS: Record<ReportReason, string> = { harassment: 'Bullying or harassment', hate: 'Hate speech', sexual: 'Sexual content', threat: 'Threats', voice: 'Something said in voice chat', cheating: 'Cheating', other: 'Something else' };

export const ROOM_HTML = `
<div class="notice" role="status"></div>
<div class="chat" hidden>
  <ol aria-live="polite" aria-label="Chat"></ol>
  <form hidden><input type="text" maxlength="${CHAT_LIMIT}" autocomplete="off" enterkeyhint="send" aria-label="Chat message" placeholder="Message everyone in the room"><button>Send</button></form>
</div>
<div class="screen friends" role="dialog" aria-label="Play with friends" hidden>
  <div class="panel">
    <h2>Play with friends</h2>
    <label class="field">Your name <input name="name" maxlength="${NAME_LIMIT}" autocomplete="nickname" spellcheck="false"></label>
    <form class="join"><label class="field">Room code <input name="code" maxlength="${CODE_LENGTH + 1}" autocomplete="off" autocapitalize="characters" spellcheck="false"></label><button class="primary">Join</button></form>
    <p class="or">Or start a new room and share its code. Up to 8 can play.</p>
    <label class="row">Players can fight each other <input type="checkbox" name="pvp" checked></label>
    <div class="buttons"><button class="create">Create a room</button><button class="back">Back</button></div>
    <p class="trouble" role="alert"></p>
  </div>
</div>
<div class="screen terms" role="dialog" aria-label="Before you chat" hidden>
  <div class="panel">
    <h2>Before you chat</h2>
    <p>Text and voice chat are only for people aged 13 or over.</p>
    <ul>
      <li>Be decent. No bullying, hate, threats or sexual content.</li>
      <li>Never share your full name, address, phone number or passwords.</li>
      <li>You can block or report anyone from the menu.</li>
      <li>Voice is never recorded by the game, but the people who hear you could record it.</li>
      <li>Messages go to everyone in the room and are not kept. If you report someone, up to ${REPORT_LINES} of their recent messages and both room names are saved so the report can be reviewed. <a href="${webUrl('privacy.html')}" target="_blank" rel="noopener">More about privacy</a></li>
    </ul>
    <div class="buttons"><button class="agree">I'm 13 or over and I agree</button><button class="child">I'm under 13</button><button class="later">Not now</button></div>
  </div>
</div>
<div class="screen report" role="dialog" aria-label="Report a player" hidden>
  <form class="panel">
    <h2>Report <span></span></h2>
    <label class="field">What happened? <select name="reason">${Object.entries(REASONS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
    <p>Their recent chat messages are sent with the report. Voice is not recorded, so none is included. They will also be blocked for you.</p>
    <div class="buttons"><button class="primary">Send report</button><button type="button" class="cancel">Cancel</button></div>
    <p class="trouble" role="alert"></p>
  </form>
</div>`;

export interface RoomUiHooks {
  /** Joined or created a room, so start playing. */
  entered: () => void;
  /** Closed without joining. */
  back: () => void;
  /** Typing needs the keyboard, and the game must not react to it. */
  typing: (on: boolean) => void;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  e.textContent = text;
  if (className) e.className = className;
  return e;
};
const button = (text: string, act: () => void): HTMLButtonElement => {
  const b = el('button', text);
  b.type = 'button';
  b.addEventListener('click', act);
  return b;
};
const colour = (id: number): string => `#${tintFor(id).toString(16).padStart(6, '0')}`;

/** Rooms, chat, the terms screen, blocking and reporting. */
export class RoomUi {
  private noticeTimer = 0;
  private afterTerms: (() => void) | null = null;
  private wantsText = true;
  private reporting = 0;
  private readonly input: HTMLInputElement;
  private readonly form: HTMLFormElement;
  readonly voiceUi: VoiceUi;

  constructor(private readonly ui: Ui, private readonly settings: Settings, private readonly online: Online, private readonly voice: Voice, private readonly hooks: RoomUiHooks) {
    const get = <T extends HTMLElement>(s: string): T => ui.get(s) as T;
    this.input = get('.chat input');
    this.form = get('.chat form');
    const name = get<HTMLInputElement>('.friends [name=name]'), code = get<HTMLInputElement>('.friends [name=code]');
    name.value = settings.name;
    for (const s of ['.boot .with-friends', '.pause .with-friends']) get(s).addEventListener('click', () => this.openFriends());
    get('.friends .back').addEventListener('click', () => {
      get('.friends').hidden = true;
      this.hooks.back();
    });
    get('.friends .create').addEventListener('click', () => void this.enter(() => online.create(this.keepName(name), get<HTMLInputElement>('.friends [name=pvp]').checked)));
    get<HTMLFormElement>('.friends .join').addEventListener('submit', (e) => {
      e.preventDefault();
      const parsed = parseCode(code.value);
      if (!parsed) this.trouble('.friends', `Room codes have ${CODE_LENGTH} letters and numbers.`);
      else void this.enter(() => online.join(parsed, this.keepName(name)));
    });
    get('.terms .agree').addEventListener('click', () => this.answer('on'));
    get('.terms .child').addEventListener('click', () => this.answer('child'));
    get('.terms .later').addEventListener('click', () => this.answer('ask'));
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (this.input.value.trim()) this.online.role.say(this.input.value);
      this.closeInput();
    });
    this.input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') this.closeInput();
    });
    this.input.addEventListener('blur', () => this.closeInput());
    get('.talk').addEventListener('click', () => this.talk());
    get<HTMLFormElement>('.report form').addEventListener('submit', (e) => {
      e.preventDefault();
      void this.sendReport(get<HTMLSelectElement>('.report select').value as ReportReason);
    });
    get('.report .cancel').addEventListener('click', () => (get('.report').hidden = true));
    this.voiceUi = new VoiceUi(ui, settings, online, voice, (then) => (this.agreed ? then() : this.askTerms(then, false)));
    this.refresh();
  }

  private get agreed(): boolean {
    return this.settings.terms >= TERMS && this.settings.chat !== 'child';
  }

  /** Fills in a code from an invitation link. */
  invite(code: string): void {
    (this.ui.get('.friends [name=code]') as HTMLInputElement).value = code;
    this.openFriends();
  }

  private openFriends(): void {
    this.trouble('.friends', '');
    this.ui.get('.friends').hidden = false;
    (this.ui.get('.friends [name=name]') as HTMLInputElement).focus();
  }

  private keepName(input: HTMLInputElement): string {
    this.settings.name = input.value.trim();
    saveSettings(this.settings);
    return this.settings.name;
  }

  private trouble(screen: string, text: string): void {
    this.ui.get(`${screen} .trouble`).textContent = text;
  }

  private async enter(join: () => Promise<void>): Promise<void> {
    const controls = this.ui.get('.friends').querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input');
    for (const c of controls) c.disabled = true;
    this.trouble('.friends', 'Connecting…');
    try {
      await join();
      this.trouble('.friends', '');
      this.ui.get('.friends').hidden = true;
      this.hooks.entered();
      this.notice(`Room ${this.online.room?.code ?? ''}. Invite friends from the menu.`);
    } catch (error) {
      this.trouble('.friends', error instanceof Error ? error.message : 'Something went wrong. Try again.');
    } finally {
      for (const c of controls) c.disabled = false;
    }
  }

  notice(text: string): void {
    const n = this.ui.get('.notice');
    n.textContent = text;
    n.classList.add('on');
    clearTimeout(this.noticeTimer);
    this.noticeTimer = window.setTimeout(() => n.classList.remove('on'), 5000);
  }

  /** Opens the message box, or the terms the first time. */
  talk(): void {
    if (!this.online.room) return;
    if (this.settings.chat === 'child') return this.notice('Chat is off for players under 13.');
    if (this.settings.chat !== 'on') return this.askTerms(() => this.talk());
    this.form.hidden = false;
    this.hooks.typing(true);
    this.input.focus();
  }

  private closeInput(): void {
    if (this.form.hidden) return;
    this.form.hidden = true;
    this.input.value = '';
    // A hidden box keeps the keyboard until the next frame unless told to let go.
    this.input.blur();
    this.hooks.typing(false);
  }

  /** @param text Whether text chat should be turned on too if it was turned off before. */
  private askTerms(then: () => void, text = true): void {
    this.afterTerms = then;
    this.wantsText = text;
    this.hooks.typing(true);
    this.ui.get('.terms').hidden = false;
    // No answer is highlighted, so nobody agrees or gives an age by pressing Enter.
    (document.activeElement as HTMLElement | null)?.blur();
  }

  private answer(chat: 'on' | 'child' | 'ask'): void {
    const { settings } = this;
    if (chat === 'child') settings.chat = 'child';
    if (chat === 'on') {
      settings.terms = TERMS;
      if (this.wantsText || settings.chat === 'ask') settings.chat = 'on';
    }
    saveSettings(settings);
    if (chat === 'child') this.voice.disable();
    this.ui.get('.terms').hidden = true;
    this.hooks.typing(false);
    this.refresh();
    const then = this.afterTerms;
    this.afterTerms = null;
    if (chat === 'on') then?.();
  }

  line(l: ChatLine): void {
    if (this.settings.chat !== 'on') return;
    const item = el('li'), who = el('b', l.name);
    who.style.setProperty('--who', colour(l.from));
    item.append(who, ` ${l.text}`);
    const list = this.ui.get('.chat ol');
    list.append(item);
    while (list.children.length > 7) list.firstChild!.remove();
    window.setTimeout(() => item.classList.add('old'), 12_000);
  }

  /** Redraws the room list in the menu. */
  refresh(): void {
    const { online, settings } = this, { room } = online;
    this.ui.setControl(online.role.kind === 'host', room !== null);
    this.ui.get('.chat').hidden = !room || settings.chat !== 'on';
    this.ui.get('.talk').hidden = !room;
    this.voiceUi.refresh();
    if (!room) this.ui.get('.chat ol').replaceChildren();
    const panel = this.ui.get('.room-panel');
    panel.hidden = !room;
    if (!room) return panel.replaceChildren();
    const code = el('p', 'Room ', 'code');
    code.append(el('strong', room.code));
    const actions = el('div', '', 'buttons');
    actions.append(button('Copy invite link', () => void this.copyInvite(room.code)));
    if (settings.chat !== 'child') actions.append(button(settings.chat === 'on' ? 'Turn text chat off' : 'Turn text chat on', () => {
      if (settings.chat === 'on' || this.agreed) {
        settings.chat = settings.chat === 'on' ? 'off' : 'on';
        saveSettings(settings);
        this.refresh();
      } else this.askTerms(() => undefined);
    }));
    const { role } = online;
    if (role instanceof HostRole) actions.append(button(role.pvp ? 'Turn fighting off' : 'Turn fighting on', () => {
      role.setPvp(!role.pvp);
      this.refresh();
    }));
    actions.append(button('Leave room', () => online.leave()));
    const list = el('ul', '', 'players');
    for (const p of online.roster) list.append(this.playerRow(p.id, p.name));
    panel.replaceChildren(code, list, el('p', role.pvp ? 'Players can fight each other here, except in safe zones.' : 'Fighting is off in this room.'), actions);
  }

  private playerRow(id: number, name: string): HTMLElement {
    const { online } = this;
    const row = el('li'), label = el('span', name), mine = id === online.me.id;
    row.dataset.id = String(id);
    label.style.setProperty('--who', colour(id));
    row.append(label, el('small', this.notes(id)));
    const { voice } = this, blocked = online.blocked.has(id);
    if (!mine && voice.on && !blocked) row.append(button(voice.muted.has(id) ? 'Unmute' : 'Mute', () => voice.mute(id, !voice.muted.has(id))));
    if (!mine) row.append(button(online.blocked.has(id) ? 'Unblock' : 'Block', () => online.block(id, !online.blocked.has(id))), button('Report', () => this.openReport(id, name)));
    if (!mine && voice.on && !blocked && !voice.muted.has(id)) {
      const volume = el('label', 'Voice volume ', 'their-volume'), range = el('input');
      Object.assign(range, { type: 'range', min: '0', max: '2', step: '0.1', value: String(voice.volumes.get(id) ?? 1), ariaLabel: `Voice volume of ${name}` });
      range.addEventListener('input', () => voice.volumes.set(id, Number(range.value)));
      volume.append(range);
      row.append(volume);
    }
    return row;
  }

  private notes(id: number): string {
    const { online } = this, mine = id === online.me.id;
    return [mine ? 'you' : '', id === online.room?.host ? 'host' : '', !mine && online.pings.has(id) ? `${online.pings.get(id)} ms` : '', this.voice.hasMic(id) ? 'voice on' : ''].filter(Boolean).join(', ');
  }

  /** Changes only the numbers, so buttons keep their focus. */
  refreshPings(): void {
    for (const row of this.ui.get('.players').querySelectorAll<HTMLElement>('li')) row.querySelector('small')!.textContent = this.notes(Number(row.dataset.id));
  }

  private async copyInvite(code: string): Promise<void> {
    const url = new URL(webUrl(''), location.href);
    url.search = '';
    url.hash = `room=${code}`;
    this.notice((await platform.copy(url.href)) ? 'Invite link copied.' : `Share this code: ${code}`);
  }

  private openReport(id: number, name: string): void {
    this.reporting = id;
    this.ui.get('.report h2 span').textContent = name;
    this.trouble('.report', '');
    this.ui.get('.report').hidden = false;
    this.ui.get('.report select').focus();
  }

  private async sendReport(reason: ReportReason): Promise<void> {
    const { online } = this, id = this.reporting, session = online.room?.session;
    if (!session) return this.trouble('.report', 'You have left the room, so this report cannot be sent.');
    try {
      await api.report(session, id, reason, online.lines.filter((l) => l.from === id).slice(-REPORT_LINES).map((l) => l.text));
      online.block(id, true);
      this.ui.get('.report').hidden = true;
      this.notice('Report sent. That player is now blocked for you.');
    } catch {
      this.trouble('.report', 'The report could not be sent. Try again in a moment.');
    }
  }
}
