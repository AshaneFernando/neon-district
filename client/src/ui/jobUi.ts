import { JOB, jobPlaces, MISSIONS, type Job, type JobEnd, type JobResult } from '@calder/shared';
import { platform } from '../core/platform.ts';
import type { Ui } from './ui.ts';

export const JOB_HUD = `
<div class="side">
  <canvas class="map" hidden role="img" aria-label="Map"></canvas>
  <div class="task" hidden><strong></strong><p></p><div><b></b><span></span></div></div>
</div>
<div class="job-prompt" role="status" hidden></div>
<div class="count" role="status" hidden></div>
<div class="banner" role="status" hidden><strong></strong><span></span></div>`;
export const JOB_MENU = `
<details class="jobs"><summary>Jobs</summary><button class="give-up" hidden>Give up this job</button><ul></ul></details>`;

const FAILED: Record<Exclude<JobEnd, 'done'>, string> = { late: 'Too late', broken: 'The goods are broken', out: 'Knocked out', quit: 'Job given up' };
const PLACES = ['', '1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th', '10th', '11th', '12th'];
const clock = (s: number): string => `${Math.floor(s / 60)}:${String(Math.floor(s) % 60).padStart(2, '0')}`;
interface Record_ { done: number; best: number }

export interface JobView {
  job: Job | undefined;
  /** Seconds until this part of the job runs out. */
  left: number;
  metres: number | null;
  /** Kind of car being driven, or null. */
  vehicle: string | null;
  /** Place in the race so far. */
  position: number;
  next: number;
  /** Mission whose start is in reach, or -1, and whether others are already waiting there. */
  near: number;
  joining: boolean;
  /** Name of the key that starts jobs. Empty on touch screens, which show a button. */
  key: string;
}

/** What to do now, how it went, and the list of jobs. */
export class JobUi {
  /** Asks for the way to a mission's start. */
  onFind: (n: number) => void = () => undefined;
  onGiveUp: () => void = () => undefined;
  onSound: (sound: 'tick' | 'go' | 'done' | 'fail') => void = () => undefined;
  private readonly records: Record<string, Record_>;
  private readonly shown = new Map<string, string>();
  private bannerUntil = 0;
  /** The last job failed, and until when it can be tried again. */
  private again: { n: number; until: number } | null = null;
  private counted = 0;
  private goUntil = 0;

  constructor(private readonly ui: Ui) {
    this.records = platform.load('jobs', {} as Record<string, Record_>);
    if (!platform.isTouch()) ui.get('.side').append(ui.get('.feed'));
    ui.get('.give-up').addEventListener('click', () => this.onGiveUp());
    this.list();
  }

  private set(selector: string, value: string): void {
    if (this.shown.get(selector) === value) return;
    this.shown.set(selector, value);
    const el = this.ui.get(selector);
    el.textContent = value;
    el.hidden = value === '';
  }

  get canRetry(): boolean {
    return this.again !== null && performance.now() < this.again.until;
  }

  update(v: JobView): void {
    const { job } = v, m = job ? MISSIONS[job.n]! : null, now = performance.now();
    this.ui.get('.map').hidden = false;
    this.ui.get('.task').hidden = !job;
    if (job && m) {
      this.again = null;
      const far = v.metres === null ? '' : v.metres < 1000 ? `${Math.round(v.metres / 10) * 10} m` : `${(v.metres / 1000).toFixed(1)} km`;
      let text = '', side = far;
      if (m.kind === 'delivery') {
        const stop = m.stops[job.stage];
        text = m.needs && v.vehicle !== m.needs ? 'This load needs the van' : stop?.collect ? `Collect ${stop.name}` : `Deliver to ${stop?.name ?? ''}`;
        if (m.stops.length > 1) side += `, stop ${Math.min(job.stage + 1, m.stops.length)} of ${m.stops.length}`;
        if (m.fragile) side += `, goods ${Math.round(job.cargo * 100)}%`;
      } else if (job.phase === 'gather') text = 'Waiting for friends to join';
      else {
        text = v.position ? `${PLACES[v.position]} of ${job.racers.length}` : 'Get ready';
        side = `Checkpoint ${Math.min(v.next + 1, jobPlaces()[job.n]!.checkpoints.length)} of ${jobPlaces()[job.n]!.checkpoints.length}`;
      }
      this.set('.task strong', m.title);
      this.set('.task p', text);
      this.set('.task b', clock(Math.max(0, v.left)));
      this.set('.task span', side);
      this.ui.get('.task').classList.toggle('hurry', job.phase === 'run' && v.left < 15);
    }
    const n = job?.phase === 'count' ? Math.ceil(v.left) : 0;
    if (n !== this.counted) {
      if (n > 0 && n <= 3) this.onSound('tick');
      if (n === 0 && this.counted > 0 && job) {
        this.goUntil = now + 900;
        this.onSound('go');
      }
      this.counted = n;
    }
    this.set('.count', n > 0 ? String(Math.min(3, n)) : now < this.goUntil ? 'Go!' : '');
    const start = MISSIONS[v.near], key = v.key && `${v.key}  `;
    this.set('.job-prompt', job ? '' : this.canRetry ? `${key}Try ${MISSIONS[this.again!.n]!.title} again` : start ? `${key}${v.joining ? 'Join' : 'Start'} ${start.title}: ${start.brief}` : '');
    const button = this.ui.get('.job'), label = job ? '' : this.canRetry ? 'Retry' : start ? (v.joining ? 'Join' : 'Start') : '';
    button.hidden = !label;
    if (label && button.textContent !== label) button.textContent = label;
    if (this.bannerUntil && now > this.bannerUntil) {
      this.bannerUntil = 0;
      this.ui.get('.banner').hidden = true;
    }
  }

  hide(): void {
    for (const s of ['.map', '.task', '.banner']) this.ui.get(s).hidden = true;
    for (const s of ['.job-prompt', '.count']) this.set(s, '');
    this.bannerUntil = 0;
  }

  /** Shows how this player's own job ended, and keeps the record. */
  result(r: JobResult): void {
    const m = MISSIONS[r.n]!, won = r.end === 'done';
    let detail = `${m.title}, ${clock(r.seconds)}`;
    if (won) {
      const old = this.records[r.n], better = old && r.seconds < old.best;
      this.records[r.n] = { done: (old?.done ?? 0) + 1, best: Math.min(old?.best ?? Infinity, r.seconds) };
      platform.save('jobs', this.records);
      if (better) detail += ', your best time';
    } else {
      detail = m.title;
      if (r.end !== 'quit') this.again = { n: r.n, until: performance.now() + (JOB.retry / 60) * 1000 - 500 };
    }
    this.banner(won ? `${r.place ? `${PLACES[r.place]} place` : 'Delivered'}  +$${r.pay}` : FAILED[r.end as Exclude<JobEnd, 'done'>], detail);
    this.onSound(won ? 'done' : 'fail');
    this.list();
  }

  private banner(title: string, text: string): void {
    const el = this.ui.get('.banner');
    el.querySelector('strong')!.textContent = title;
    el.querySelector('span')!.textContent = text;
    el.hidden = false;
    this.bannerUntil = performance.now() + 5500;
  }

  /** Fills the list in the menu. @param busy The player has a job now. */
  list(busy = false): void {
    this.ui.get('.give-up').hidden = !busy;
    this.ui.get('.jobs summary').textContent = `Jobs: ${MISSIONS.filter((_, n) => this.records[n]).length} of ${MISSIONS.length} done`;
    this.ui.get('.jobs ul').replaceChildren(...MISSIONS.map((m, n) => {
      const item = document.createElement('li'), text = document.createElement('div'), title = document.createElement('b'), about = document.createElement('small'), find = document.createElement('button'), best = this.records[n];
      title.textContent = m.title;
      about.textContent = `${m.kind === 'race' ? 'Race' : 'Delivery'}, up to $${m.kind === 'race' ? m.prizes[0] : Math.round(m.pay * 1.5)}${best ? `. Best time ${clock(best.best)}` : ''}`;
      text.append(title, about);
      find.type = 'button';
      find.textContent = 'Show the way';
      find.setAttribute('aria-label', `Show the way to ${m.title}`);
      find.addEventListener('click', () => this.onFind(n));
      item.append(text, find);
      return item;
    }));
  }
}
