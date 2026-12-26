import { Mic, type Segment } from './mic.ts';
import { Player } from './player.ts';
import type { AudioSource, BuildState, Panel, PermissionRequest, Phase } from './types.ts';
import { WakeWord } from './wake.ts';

const FOLLOW_UP_MS = 8000;
const CAPTION_LIFE_MS = 14_000;
const WAKE_GRACE_MS = 1600;
const MAX_PANELS = 12;
const MAX_SHOT_PX = 1600;

export interface Snapshot {
  phase: Phase;
  activated: boolean;
  connected: boolean;
  missing: string[];
  mic: 'off' | 'on' | 'denied' | 'muted';
  userLine: string;
  reply: string;
  notice: string;
  /** Changes whenever stored data may have changed. */
  dataVersion: number;
  permission: PermissionRequest | null;
  /** What Claude Code is building, and the change it wants to make, if any. */
  build: BuildState | null;
  /** JARVIS is waiting for the user to choose what to share. */
  capture: boolean;
  panels: Panel[];
  panelIndex: number;
  panelOpen: boolean;
}

/** Everything about the conversation. React only draws what this class reports. */
export class Assistant {
  readonly mic = new Mic();
  readonly player = new Player();
  /** Regions of the image currently glowing for a tool. */
  readonly activeRegions = new Set<string>();
  errorAt = -Infinity;

  private snap: Snapshot = {
    phase: 'booting', activated: false, connected: false, missing: [], mic: 'off',
    userLine: '', reply: '', notice: '', dataVersion: 0,
    permission: null, build: null, capture: false, panels: [], panelIndex: 0, panelOpen: false,
  };
  private listeners = new Set<() => void>();
  private ws: WebSocket | null = null;
  private retry = 0;
  private turn = 0;
  private cancelled = 0;
  private hearing = false;
  private overlapped = false;
  private windowTimer = 0;
  private windowUntil = 0;
  private captionTimer = 0;
  private noticeTimer = 0;
  private speechEndedAt = 0;
  private wake: WakeWord | null = null;
  private wakeMode = 'auto';
  private language = 'en';
  private held: { segment: Segment; until: number } | null = null;
  private lastGroqWake = 0;

  constructor() {
    this.mic.onStart = () => this.speechStarted();
    this.mic.onEnd = (s) => this.speechEnded(s);
    this.player.onFirstSound = () => {
      this.set({ phase: 'speaking' });
      if (this.speechEndedAt) this.sendJson({ type: 'timing', turn: this.turn, ms: Math.round(performance.now() - this.speechEndedAt) });
      this.speechEndedAt = 0;
    };
    this.player.onDrained = () => this.replyFinished();
    setInterval(() => this.updateCaption(), 80);
    this.connect();
  }

  // ---- State shared with React ----
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => void this.listeners.delete(fn); };
  getSnapshot = () => this.snap;

  private set(patch: Partial<Snapshot>) {
    if (Object.entries(patch).every(([k, v]) => this.snap[k as keyof Snapshot] === v)) return;
    const before = this.snap.phase;
    this.snap = { ...this.snap, ...patch };
    if (this.snap.phase !== before) this.phaseChanged();
    this.listeners.forEach((fn) => fn());
  }

  private phaseChanged() {
    const { phase } = this.snap;
    this.mic.guarded = phase === 'speaking';
    this.mic.onsetMs = phase === 'speaking' ? 140 : phase === 'thinking' || phase === 'tool' ? 300 : 100;
    this.wake?.listen(phase === 'idle' && this.mic.running);
    this.reportState();
  }
  private reportState() {
    const { phase, activated } = this.snap;
    if (activated) this.sendJson({ type: 'client_state', busy: this.hearing || !(phase === 'idle' || phase === 'listening') });
  }

  get source(): AudioSource | null {
    return this.snap.phase === 'speaking' ? this.player : this.snap.phase === 'listening' ? this.mic : null;
  }

  private notice(text: string, ms = 9000) {
    clearTimeout(this.noticeTimer);
    this.set({ notice: text });
    if (ms) this.noticeTimer = window.setTimeout(() => this.set({ notice: '' }), ms);
  }

  private updateCaption() {
    if (this.snap.phase !== 'speaking') return;
    const reply = this.player.spokenText();
    if (reply) this.set({ reply });
  }
  private keepCaptions() {
    clearTimeout(this.captionTimer);
    this.captionTimer = window.setTimeout(() => {
      if (this.snap.phase === 'speaking') this.keepCaptions();
      else this.set({ userLine: '', reply: '' });
    }, CAPTION_LIFE_MS);
  }

  // ---- What the user can do ----
  bootFinished() {
    if (this.snap.phase === 'booting') this.set({ phase: 'idle' });
  }

  /** First click: unlocks audio, asks for the microphone, then greets. */
  async activate(greet = true) {
    if (this.snap.activated) return;
    this.set({ activated: true });
    await this.player.unlock();
    if (greet) await this.enableMic();
    this.reportState();
    if (greet) this.sendJson({ type: 'greet' });
  }

  private async enableMic() {
    try {
      await this.mic.start();
      this.set({ mic: 'on' });
      this.setUpWake();
    } catch (e) {
      const missing = (e as Error).name === 'NotFoundError';
      this.set({ mic: 'denied' });
      this.notice(missing
        ? 'No microphone was found. Connect one and click the core, or type below the greeting.'
        : 'The microphone is blocked. Click the icon at the left of the address bar, allow the microphone, then click the core. You can still type.', 20_000);
    }
  }

  async coreClick() {
    if (!this.snap.activated) return this.activate();
    await this.player.unlock();
    if (!this.mic.running && this.snap.mic !== 'muted') await this.enableMic();
    const { phase } = this.snap;
    if (phase === 'speaking' || phase === 'thinking' || phase === 'tool') this.interrupt();
    if (phase === 'listening') {
      this.hearing = false;
      this.mic.reset();
      return this.goIdle();
    }
    if (this.snap.mic === 'muted') return this.notice('The microphone is muted.');
    this.openWindow(FOLLOW_UP_MS);
  }

  hold(on: boolean) {
    if (!this.snap.activated) return void (on && this.activate());
    if (!this.mic.running) return void (on && this.notice('The microphone is off.'));
    if (on) {
      this.interrupt();
      this.beginHearing();
    }
    this.mic.hold(on);
  }

  sendText(text: string) {
    if (!text.trim()) return;
    if (!this.snap.connected) return this.notice('I have lost the server. Reconnecting.');
    void this.activate(false);
    void this.player.unlock();
    this.interrupt();
    this.set({ phase: 'thinking' });
    this.sendJson({ type: 'text', text });
  }

  answer(allowed: boolean) {
    const request = this.snap.permission;
    if (!request) return;
    this.interrupt();
    this.set({ permission: null, phase: 'thinking' });
    this.sendJson({ type: 'permission', id: request.id, allowed });
  }

  answerBuild(id: number, allowed: boolean) { this.sendJson({ type: 'build_answer', id, allowed }); }
  stopBuild() { this.sendJson({ type: 'build_stop' }); }

  /** Runs from a click, as browsers require. Takes one frame, then stops sharing at once. */
  async shareScreen() {
    let stream: MediaStream | undefined;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      const video = Object.assign(document.createElement('video'), { srcObject: stream, muted: true });
      await video.play();
      await new Promise((r) => setTimeout(r, 350)); // Let the browser's own picker disappear first.
      const scale = Math.min(1, MAX_SHOT_PX / Math.max(video.videoWidth, video.videoHeight));
      const canvas = new OffscreenCanvas(Math.round(video.videoWidth * scale), Math.round(video.videoHeight * scale));
      canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height);
      const jpeg = await (await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 })).arrayBuffer();
      if (!this.snap.capture) return; // The request was cancelled meanwhile.
      this.sendJson({ type: 'image' });
      this.ws?.send(jpeg);
      this.set({ capture: false });
    } catch {
      this.declineScreen();
    } finally {
      stream?.getTracks().forEach((t) => t.stop());
    }
  }
  declineScreen() {
    if (this.snap.capture) this.sendJson({ type: 'capture_declined' });
    this.set({ capture: false });
  }

  openDisplay(open: boolean) { this.set({ panelOpen: open && this.snap.panels.length > 0 }); }
  browse(step: number) {
    this.set({ panelIndex: Math.max(0, Math.min(this.snap.panels.length - 1, this.snap.panelIndex + step)) });
  }

  stopTalking() {
    if (['speaking', 'thinking', 'tool'].includes(this.snap.phase)) {
      this.interrupt();
      this.goIdle();
    }
  }

  async toggleMute() {
    if (!this.snap.activated) return;
    if (this.snap.mic === 'off' || this.snap.mic === 'denied') return this.enableMic();
    const muted = this.snap.mic !== 'muted';
    this.mic.setMuted(muted);
    this.hearing = false;
    this.set({ mic: muted ? 'muted' : 'on' });
    if (this.snap.phase === 'listening') this.goIdle();
    else this.wake?.listen(this.snap.phase === 'idle' && !muted);
  }

  // ---- Turn-taking ----
  private goIdle() {
    clearTimeout(this.windowTimer);
    this.windowUntil = 0;
    this.set({ phase: 'idle' });
  }

  /** Listens without needing the wake word, for a limited time. */
  private openWindow(ms: number) {
    clearTimeout(this.windowTimer);
    if (!this.mic.running) return this.goIdle();
    this.windowUntil = performance.now() + ms;
    this.set({ phase: 'listening' });
    this.windowTimer = window.setTimeout(() => { if (!this.hearing) this.goIdle(); }, ms);
  }

  private interrupt() {
    const { phase } = this.snap;
    if (phase !== 'speaking' && phase !== 'thinking' && phase !== 'tool') return;
    const heard = this.player.stop();
    this.cancelled = this.turn;
    this.activeRegions.clear();
    this.sendJson({ type: 'interrupt', turn: this.turn, heard });
    if (heard) this.set({ reply: `${heard} —` });
  }

  private speechStarted() {
    const { phase } = this.snap;
    if (phase === 'idle' || phase === 'booting') return; // Possibly the wake word; decided when it ends.
    this.overlapped = phase === 'speaking';
    this.interrupt();
    this.beginHearing();
  }
  private beginHearing() {
    clearTimeout(this.windowTimer);
    this.hearing = true;
    this.set({ phase: 'listening' });
    this.reportState();
  }

  private speechEnded(segment: Segment | null) {
    if (this.hearing) {
      this.hearing = false;
      const left = this.windowUntil - performance.now();
      if (segment) this.sendSpeech(segment, { overlapped: this.overlapped, stripWake: true });
      else if (left > 500 || this.overlapped) this.openWindow(Math.max(left, 4000));
      else this.goIdle();
      this.overlapped = false;
      this.reportState();
      return;
    }
    if (this.snap.phase !== 'idle' || !segment) return;
    if (this.wake) {
      // Recognition can lag behind the audio, so keep the clip briefly in case the name arrives late.
      this.held = { segment, until: performance.now() + WAKE_GRACE_MS };
    } else if (this.wakeMode === 'groq' && segment.ms < 12_000 && performance.now() - this.lastGroqWake > 8000) {
      this.lastGroqWake = performance.now();
      this.sendSpeech(segment, { needWake: true });
    }
  }

  private sendSpeech(segment: Segment, meta: object) {
    if (!this.snap.connected) {
      this.goIdle();
      return this.notice('I have lost the server. Reconnecting.');
    }
    this.speechEndedAt = segment.endedAt;
    if (!('needWake' in meta)) this.set({ phase: 'thinking' });
    this.sendJson({ type: 'audio', ...meta });
    this.ws!.send(segment.wav);
  }

  private setUpWake() {
    this.wake?.listen(false);
    this.wake = null;
    if (this.wakeMode === 'off' || this.wakeMode === 'groq') return;
    const fallBack = () => {
      this.wake = null;
      if (this.wakeMode === 'auto') this.wakeMode = 'groq';
      else this.notice('This browser cannot listen for the wake word. Click the core or hold Space instead.');
    };
    if (!WakeWord.supported) return fallBack();
    this.wake = new WakeWord(this.language);
    this.wake.onUnavailable = fallBack;
    this.wake.onWake = () => {
      if (this.snap.phase !== 'idle') return;
      const { held } = this;
      this.held = null;
      if (this.mic.inSpeech) return this.beginHearing();
      if (held && performance.now() < held.until) return this.sendSpeech(held.segment, { stripWake: true });
      this.openWindow(FOLLOW_UP_MS);
    };
    this.wake.listen(this.snap.phase === 'idle' && this.mic.running);
  }

  private replyFinished() {
    this.updateCaption();
    this.activeRegions.clear();
    if (this.hearing) return;
    if (this.snap.phase === 'speaking') this.openWindow(FOLLOW_UP_MS);
    else {
      // Nothing was said: the sound was noise, or it was not meant for JARVIS.
      const left = this.windowUntil - performance.now();
      if (left > 500 && this.snap.phase !== 'idle') this.openWindow(left);
      else this.goIdle();
    }
  }

  // ---- Server connection ----
  private sendJson(msg: object) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private connect() {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.turn = this.cancelled = 0;
      if (this.snap.notice.startsWith('Connection lost')) this.notice('');
      this.set({ connected: true });
      this.reportState();
    };
    ws.onmessage = (e) => this.receive(e.data);
    ws.onclose = () => {
      if (this.snap.connected) {
        this.player.stop();
        this.activeRegions.clear();
        this.hearing = false;
        this.set({ connected: false, permission: null, build: null, capture: false });
        if (this.snap.phase !== 'booting') this.goIdle();
        this.notice('Connection lost. Reconnecting automatically.', 0);
      }
      window.setTimeout(() => this.connect(), Math.min(8000, 500 * 2 ** this.retry++));
    };
  }

  private receive(data: string | ArrayBuffer) {
    if (typeof data !== 'string') {
      const head = new DataView(data);
      if (head.getUint32(0, true) > this.cancelled) this.player.audio(head.getUint32(4, true), data.slice(8));
      return;
    }
    const msg = JSON.parse(data);
    if (msg.turn !== undefined && msg.turn <= this.cancelled) return;
    switch (msg.type) {
      case 'status': {
        this.language = msg.language;
        const changed = this.wakeMode !== msg.wakeWord && !(this.wakeMode === 'groq' && msg.wakeWord === 'auto');
        if (changed) {
          this.wakeMode = msg.wakeWord;
          if (this.mic.running) this.setUpWake();
        }
        this.set({ missing: msg.missing });
        break;
      }
      case 'turn':
        this.turn = msg.turn;
        this.player.begin();
        break;
      case 'transcript':
        this.set({ userLine: msg.text, reply: '', notice: '', ...(this.hearing ? {} : { phase: 'thinking' as const }) });
        this.keepCaptions();
        break;
      case 'tool':
        if (msg.running) this.activeRegions.add(msg.region);
        // Leave the glow up long enough to be seen, even when the tool is instant.
        else window.setTimeout(() => this.activeRegions.delete(msg.region), 900);
        if (this.snap.phase === 'thinking' || this.snap.phase === 'tool') this.set({ phase: msg.running ? 'tool' : 'thinking' });
        if (!msg.running) this.set({ dataVersion: this.snap.dataVersion + 1 });
        break;
      case 'permission': this.set({ permission: msg.request }); break;
      case 'build': this.set({ build: msg.state }); break;
      case 'capture': this.set({ capture: msg.wanted }); break;
      case 'panel': {
        const panels = [...this.snap.panels, msg.panel as Panel].slice(-MAX_PANELS);
        this.set({ panels, panelIndex: panels.length - 1, panelOpen: true });
        break;
      }
      case 'sentence':
        this.player.sentence(msg.seq, msg.text);
        this.keepCaptions();
        break;
      case 'sentence_end': this.player.sentenceEnd(msg.seq, msg.fallback); break;
      case 'turn_end':
        this.player.endTurn();
        break;
      case 'error':
        this.errorAt = performance.now();
        this.notice(msg.message, 15_000);
        break;
      case 'notice': this.notice(msg.message, 15_000); break;
    }
  }
}
