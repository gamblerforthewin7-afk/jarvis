import { makeAnalyser, readLevel } from './audio.ts';
import type { AudioSource } from './types.ts';

const RATE = 24_000;
const CHARS_PER_SECOND = 15;

interface Item {
  seq: number;
  text: string;
  pcm: ArrayBuffer[];
  complete: boolean;
  useBrowserVoice: boolean;
  startsAt: number | null;
  endsAt: number;
}

/** Plays one turn's sentences back to back on the audio clock, with no gaps or overlaps. */
export class Player implements AudioSource {
  analyser: AnalyserNode | null = null;
  onFirstSound: () => void = () => {};
  onDrained: () => void = () => {};

  private ctx: AudioContext | null = null;
  private out: GainNode | null = null;
  private sources = new Set<AudioBufferSourceNode>();
  private items: Item[] = [];
  private current = 0;
  private nextTime = 0;
  private turnEnded = true;
  private sounded = false;
  private utterance: SpeechSynthesisUtterance | null = null;
  private wordPulse = 0;
  private timer = 0;
  private buf = new Float32Array(512);

  /** Must be called from a click or key press, or the browser keeps audio blocked. */
  async unlock() {
    if (!this.ctx) {
      // Running the context at the voice's own rate avoids resampling clicks between chunks.
      this.ctx = new AudioContext({ sampleRate: RATE, latencyHint: 'interactive' });
      this.analyser = makeAnalyser(this.ctx);
      this.analyser.connect(this.ctx.destination);
    }
    await this.ctx.resume();
  }

  level() {
    if (this.utterance) {
      // The browser's own voice exposes no audio, only word boundaries; the glow follows those.
      this.wordPulse *= 0.93;
      return this.wordPulse;
    }
    return readLevel(this.analyser, this.buf, 4.5);
  }

  begin() {
    this.stop();
    this.turnEnded = false;
    this.sounded = false;
  }

  sentence(seq: number, text: string) {
    this.items.push({ seq, text, pcm: [], complete: false, useBrowserVoice: false, startsAt: null, endsAt: 0 });
  }
  audio(seq: number, pcm: ArrayBuffer) {
    this.items.find((i) => i.seq === seq)?.pcm.push(pcm);
    this.pump();
  }
  sentenceEnd(seq: number, fallback: boolean) {
    const item = this.items.find((i) => i.seq === seq);
    if (item) {
      item.complete = true;
      item.useBrowserVoice = fallback;
    }
    this.pump();
  }
  endTurn() {
    this.turnEnded = true;
    this.pump();
  }

  /** Silences everything at once. Returns the words that had been spoken by then. */
  stop(): string {
    const heard = this.spokenText();
    clearTimeout(this.timer);
    if (this.ctx && this.out) {
      const { currentTime } = this.ctx;
      this.out.gain.setValueAtTime(1, currentTime);
      this.out.gain.linearRampToValueAtTime(0, currentTime + 0.025);
    }
    this.sources.forEach((s) => { s.onended = null; s.stop(this.ctx!.currentTime + 0.03); });
    this.sources.clear();
    this.out = null;
    if (this.utterance) {
      this.utterance.onend = this.utterance.onerror = null;
      this.utterance = null;
      speechSynthesis.cancel();
    }
    this.items = [];
    this.current = 0;
    this.nextTime = 0;
    this.turnEnded = true;
    return heard;
  }

  /** The reply as far as it has been voiced, for captions that keep pace with the speech. */
  spokenText(): string {
    const now = this.ctx?.currentTime ?? 0;
    const parts: string[] = [];
    for (const item of this.items) {
      if (item.startsAt === null || now < item.startsAt) break;
      if (item.useBrowserVoice ? !!item.endsAt : item.complete && now >= item.endsAt) {
        parts.push(item.text);
        continue;
      }
      const known = item.complete && !item.useBrowserVoice ? item.endsAt - item.startsAt : 0;
      const seconds = known || item.text.length / CHARS_PER_SECOND;
      const count = Math.ceil(item.text.length * Math.min(1, (now - item.startsAt) / seconds));
      const cut = item.text.indexOf(' ', count);
      parts.push(cut < 0 ? item.text : item.text.slice(0, cut));
    }
    return parts.join(' ');
  }

  private pump() {
    const { ctx } = this;
    if (!ctx || this.utterance) return;
    for (;;) {
      const item = this.items[this.current];
      if (!item) {
        if (this.turnEnded) this.drainWhenSilent();
        return;
      }
      if (item.useBrowserVoice) {
        const wait = (this.nextTime - ctx.currentTime) * 1000;
        if (wait > 5) {
          clearTimeout(this.timer);
          this.timer = window.setTimeout(() => this.pump(), wait);
          return;
        }
        return this.speakWithBrowser(item);
      }
      for (const pcm of item.pcm.splice(0)) this.schedule(item, pcm);
      if (!item.complete) return;
      item.startsAt ??= ctx.currentTime;
      item.endsAt = Math.max(this.nextTime, item.startsAt);
      this.current++;
    }
  }

  private schedule(item: Item, pcm: ArrayBuffer) {
    const ctx = this.ctx!;
    const ints = new Int16Array(pcm);
    if (!ints.length) return;
    const buffer = ctx.createBuffer(1, ints.length, RATE);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < ints.length; i++) data[i] = ints[i]! / 32768;
    if (!this.out) {
      this.out = ctx.createGain();
      this.out.connect(this.analyser!);
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.out);
    // A small cushion when starting from silence absorbs uneven network delivery.
    const at = this.nextTime > ctx.currentTime ? this.nextTime : ctx.currentTime + 0.06;
    source.start(at);
    this.nextTime = at + buffer.duration;
    item.startsAt ??= at;
    this.sources.add(source);
    source.onended = () => this.sources.delete(source);
    this.sound();
  }

  private speakWithBrowser(item: Item) {
    const u = new SpeechSynthesisUtterance(item.text);
    const voices = speechSynthesis.getVoices();
    u.voice = voices.find((v) => v.lang === 'en-GB' && /ryan|george|daniel|thomas|\bmale/i.test(v.name))
      ?? voices.find((v) => v.lang === 'en-GB') ?? voices.find((v) => v.lang.startsWith('en')) ?? null;
    u.rate = 1.02;
    u.pitch = 0.9;
    const finish = () => {
      if (this.utterance !== u) return;
      clearTimeout(this.timer);
      this.utterance = null;
      item.endsAt = this.ctx!.currentTime;
      this.current++;
      this.pump();
    };
    u.onboundary = () => { this.wordPulse = 0.7; };
    u.onend = finish;
    u.onerror = finish;
    this.utterance = u;
    item.startsAt = this.ctx!.currentTime;
    this.sound();
    speechSynthesis.speak(u);
    // Some systems have no voice installed and never fire an event.
    this.timer = window.setTimeout(finish, 3000 + (item.text.length / CHARS_PER_SECOND) * 2000);
  }

  private sound() {
    if (this.sounded) return;
    this.sounded = true;
    this.onFirstSound();
  }

  private drainWhenSilent() {
    clearTimeout(this.timer);
    const wait = Math.max(0, (this.nextTime - this.ctx!.currentTime) * 1000);
    this.timer = window.setTimeout(() => this.onDrained(), wait);
  }
}
