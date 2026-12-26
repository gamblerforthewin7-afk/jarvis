import { ServiceError } from './errors.ts';
import { synthesize, usesLive } from './fish.ts';

export interface SpeakerEvents {
  /** This sentence is next to be heard. */
  sentence(seq: number, text: string): void;
  audio(seq: number, pcm: Buffer): void;
  /** fallback is true when Fish produced nothing and the browser should speak instead. */
  end(seq: number, fallback: boolean): void;
  problem(error: ServiceError): void;
}
interface Item { seq: number; text: string; chunks: Buffer[]; done: boolean; failed: boolean; announced: boolean }

/** Synthesises sentences ahead of time but always delivers them strictly in order. */
export class Speaker {
  private queue: Item[] = [];
  private seq = 0;
  private running = 0;
  private waiting: (() => void)[] = [];
  private jobs: Promise<void>[] = [];
  private reported = false;
  private events: SpeakerEvents;
  private signal: AbortSignal;

  constructor(events: SpeakerEvents, signal: AbortSignal) {
    this.events = events;
    this.signal = signal;
  }

  say(text: string) {
    const item: Item = { seq: this.seq++, text, chunks: [], done: false, failed: false, announced: false };
    this.queue.push(item);
    this.jobs.push(this.produce(item));
  }

  async finish() {
    await Promise.all(this.jobs);
  }

  private async produce(item: Item) {
    // The live connection handles one sentence at a time; over HTTP the next one is prepared in parallel.
    while (this.running >= (usesLive() ? 1 : 2)) await new Promise<void>((r) => this.waiting.push(r));
    this.running++;
    try {
      if (this.signal.aborted) return;
      await synthesize(item.text, (pcm) => { item.chunks.push(pcm); this.deliver(); }, this.signal);
    } catch (e) {
      if (this.signal.aborted) return;
      item.failed = true;
      if (!this.reported) {
        this.reported = true;
        this.events.problem(e instanceof ServiceError ? e : new ServiceError('fish_down', 'The voice service failed.'));
      }
    } finally {
      this.running--;
      this.waiting.shift()?.();
      item.done = true;
      this.deliver();
    }
  }

  private deliver() {
    while (!this.signal.aborted && this.queue.length) {
      const item = this.queue[0]!;
      if (!item.announced && (item.chunks.length || item.done)) {
        item.announced = true;
        this.events.sentence(item.seq, item.text);
      }
      for (const pcm of item.chunks.splice(0)) this.events.audio(item.seq, pcm);
      if (!item.done) return;
      this.events.end(item.seq, item.failed);
      this.queue.shift();
    }
  }
}
