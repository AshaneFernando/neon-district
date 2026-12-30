/**
 * Calls back about 60 times a second even while the page is hidden, when browsers stop drawing and slow normal timers.
 * It keeps a room alive when its host switches tabs.
 */
export class BackgroundTicker {
  private worker: Worker | null = null;

  constructor(private readonly tick: () => void) {}

  start(): void {
    if (this.worker) return;
    const url = URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 16)'], { type: 'text/javascript' }));
    this.worker = new Worker(url);
    URL.revokeObjectURL(url);
    this.worker.onmessage = () => this.tick();
  }

  stop(): void {
    this.worker?.terminate();
    this.worker = null;
  }
}
