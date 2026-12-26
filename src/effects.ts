import type { AudioSource, InterfaceConfig, Phase, Point, Rect } from './types.ts';

/**
 * Animates the original image without redrawing it.
 *
 * Two canvases sit over the picture at its native resolution:
 *  - `base` (normal blending) moves or dims copies of the picture's own pixels.
 *  - `light` (screen blending) adds light, mostly through masks made from the picture's own lines.
 */
export interface Signals {
  phase: Phase;
  source: AudioSource | null;
  activeRegions: Set<string>;
  hoverRegion: string | null;
  errorAt: number;
}

const TAU = Math.PI * 2;
const BOOT_ORDER = ['titlePlate', 'statusBar', 'chatPanel', 'core', 'systemPanel', 'globe', 'waveform'];
export const BOOT_MS = 3600;

const clamp = (x: number) => Math.max(0, Math.min(1, x));
const smooth = (x: number) => { const t = clamp(x); return t * t * (3 - 2 * t); };
type Ctx = CanvasRenderingContext2D;

function layer(w: number, h: number): [HTMLCanvasElement, Ctx] {
  const c = document.createElement('canvas');
  c.width = Math.round(w);
  c.height = Math.round(h);
  return [c, c.getContext('2d')!];
}

export class Effects {
  fps = 60;
  private base: Ctx;
  private light: Ctx;
  private W: number;
  private H: number;
  private weights: Record<Phase, number> = { booting: 1, idle: 0, listening: 0, thinking: 0, tool: 0, speaking: 0 };
  private glow: Record<string, number> = {};
  private level = 0;
  private ringAngle = 0;
  private sweepAngle = 0;
  private bootAt = 0;
  private last = 0;
  private raf = 0;
  private pointer = { x: 0, y: 0, tx: 0, ty: 0 };
  private motes: { x: number; y: number; vx: number; vy: number; r: number; seed: number }[];
  private freq = new Uint8Array(256);
  private wave = new Float32Array(512);
  private still = matchMedia('(prefers-reduced-motion: reduce)');

  /** The picture's lines as light: `hot` is sharp, `soft` is blurred. */
  private hot!: HTMLCanvasElement;
  private soft!: HTMLCanvasElement;
  private core!: { r: Rect; cx: number; cy: number; k: number; ringMask: HTMLCanvasElement; parts: Record<'hotFixed' | 'hotRing' | 'softFixed' | 'softRing', HTMLCanvasElement> };
  private bufRing!: [HTMLCanvasElement, Ctx];
  private bufHot!: [HTMLCanvasElement, Ctx];
  private bufSoft!: [HTMLCanvasElement, Ctx];
  private bufSweep!: [HTMLCanvasElement, Ctx];
  private bufFull!: [HTMLCanvasElement, Ctx];
  private spark!: HTMLCanvasElement;
  private routes: { points: Point[]; lengths: number[]; total: number }[];

  constructor(
    base: HTMLCanvasElement, light: HTMLCanvasElement,
    private img: HTMLImageElement, private cfg: InterfaceConfig,
    private stage: HTMLElement, private read: () => Signals,
  ) {
    this.W = base.width = light.width = cfg.image.width;
    this.H = base.height = light.height = cfg.image.height;
    this.base = base.getContext('2d')!;
    this.light = light.getContext('2d')!;
    this.routes = Object.values(cfg.paths).map((path) => {
      const points = path.map(([x, y]) => [(x / 100) * this.W, (y / 100) * this.H] as Point);
      const lengths = points.slice(1).map((p, i) => Math.hypot(p[0] - points[i]![0], p[1] - points[i]![1]));
      return { points, lengths, total: lengths.reduce((a, b) => a + b, 0) };
    });
    this.motes = Array.from({ length: 38 }, () => ({
      x: Math.random() * this.W, y: Math.random() * this.H,
      vx: (Math.random() - 0.5) * 9, vy: -3 - Math.random() * 8, r: 3 + Math.random() * 6, seed: Math.random() * TAU,
    }));
    this.prepare();
    addEventListener('pointermove', this.onPointer);
  }

  start() {
    this.bootAt = this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }
  dispose() {
    cancelAnimationFrame(this.raf);
    removeEventListener('pointermove', this.onPointer);
  }
  private onPointer = (e: PointerEvent) => {
    this.pointer.tx = (e.clientX / innerWidth - 0.5) * -12;
    this.pointer.ty = (e.clientY / innerHeight - 0.5) * -12;
  };

  private px(r: Rect): Rect {
    return { x: (r.x / 100) * this.W, y: (r.y / 100) * this.H, w: (r.w / 100) * this.W, h: (r.h / 100) * this.H };
  }

  // ---- One-off preparation from the original pixels ----
  private prepare() {
    const { W, H, img, cfg } = this;
    const [hot, h] = layer(W, H);
    h.drawImage(img, 0, 0, W, H);
    const px = h.getImageData(0, 0, W, H);
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(cfg.colors.hot.slice(i, i + 2), 16));
    for (let i = 0; i < px.data.length; i += 4) {
      const bright = Math.max(px.data[i]!, px.data[i + 1]!) / 255;
      px.data[i] = r!;
      px.data[i + 1] = g!;
      px.data[i + 2] = b!;
      px.data[i + 3] = bright ** 1.3 * 255;
    }
    h.putImageData(px, 0, 0);
    this.hot = hot;
    this.soft = this.blur(hot);

    const c = this.px(cfg.regions.core!);
    const k = c.h / c.w;
    const [ringMask, m] = layer(c.w, c.h);
    const { inner, outer } = cfg.rings.rotating;
    const feather = 0.025;
    m.translate(c.w / 2, c.h / 2);
    m.scale(1, k);
    const band = m.createRadialGradient(0, 0, 0, 0, 0, c.w / 2);
    for (const [at, a] of [[inner - feather, 0], [inner, 1], [outer, 1], [outer + feather, 0]] as const) band.addColorStop(at, `rgba(0,0,0,${a})`);
    m.fillStyle = band;
    m.fillRect(-c.w, -c.w, c.w * 2, c.w * 2);

    const cut = (mode: GlobalCompositeOperation) => {
      const [out, o] = layer(c.w, c.h);
      o.drawImage(hot, c.x, c.y, c.w, c.h, 0, 0, c.w, c.h);
      o.globalCompositeOperation = mode;
      o.drawImage(ringMask, 0, 0);
      return out;
    };
    const hotFixed = cut('destination-out');
    const hotRing = cut('destination-in');
    this.core = {
      r: c, cx: c.x + c.w / 2, cy: c.y + c.h / 2, k, ringMask,
      parts: { hotFixed, hotRing, softFixed: this.blur(hotFixed), softRing: this.blur(hotRing) },
    };
    this.bufRing = layer(c.w, c.h);
    this.bufHot = layer(c.w, c.h);
    this.bufSoft = layer(c.w, c.h);
    this.bufSweep = layer(c.w, c.h);
    this.bufFull = layer(W, H);

    const [spark, s] = layer(64, 64);
    const dot = s.createRadialGradient(32, 32, 0, 32, 32, 32);
    dot.addColorStop(0, cfg.colors.hot);
    dot.addColorStop(0.18, cfg.colors.line);
    dot.addColorStop(0.45, cfg.colors.line + '30');
    dot.addColorStop(1, cfg.colors.line + '00');
    s.fillStyle = dot;
    s.fillRect(0, 0, 64, 64);
    this.spark = spark;
  }

  private blur(src: HTMLCanvasElement) {
    const [out, o] = layer(src.width, src.height);
    o.filter = 'blur(9px)';
    o.drawImage(src, 0, 0);
    o.filter = 'none';
    o.globalCompositeOperation = 'source-in';
    o.fillStyle = this.cfg.colors.line;
    o.fillRect(0, 0, src.width, src.height);
    return out;
  }

  // ---- Every frame ----
  private frame = (now: number) => {
    this.raf = requestAnimationFrame(this.frame);
    const dt = Math.min(0.05, (now - this.last) / 1000);
    if (now > this.last) this.fps += (1000 / (now - this.last) - this.fps) * 0.05;
    this.last = now;
    const s = this.read();
    const w = this.weights;
    const ease = 1 - Math.exp(-dt / 0.15); // About 450 ms to settle.
    for (const p of Object.keys(w) as Phase[]) w[p] += ((p === s.phase ? 1 : 0) - w[p]) * ease;
    const target = s.source?.level() ?? 0;
    this.level += (target - this.level) * (target > this.level ? 0.5 : 0.18);

    const { base, light, W, H } = this;
    base.clearRect(0, 0, W, H);
    light.globalCompositeOperation = 'source-over';
    light.globalAlpha = 1;
    light.clearRect(0, 0, W, H);
    light.globalCompositeOperation = 'lighter';

    const t = now / 1000;
    const busy = w.thinking + w.tool;
    const move = this.still.matches ? 0 : 1;
    this.ringAngle += dt * move * (1 - w.booting) * (0.05 + w.listening * 0.12 + busy * 0.75 + w.speaking * (0.12 + this.level * 0.5));
    this.sweepAngle += dt * move * (0.35 + w.listening * 0.5 + busy * 3.2 + w.speaking * 0.6);

    this.drawCore(t, busy, move);
    this.drawVoiceLine(s.source);
    this.drawBars(s.source);
    this.drawRegions(s, dt, t);
    if (move) {
      this.drawPulses(t, busy);
      this.drawMotes(dt, t);
      this.drawIdleSweep(t);
    }
    this.drawError(now - s.errorAt);
    this.drawBoot(now - this.bootAt);
    this.drawParallax(move);
  };

  private spin(ctx: Ctx, source: CanvasImageSource, crop?: Rect) {
    const { r, k } = this.core;
    ctx.save();
    ctx.translate(r.w / 2, r.h / 2);
    ctx.scale(1, k); // The rings in the picture are slightly flattened, so turn them in that same space.
    ctx.rotate(this.ringAngle);
    ctx.scale(1, 1 / k);
    if (crop) ctx.drawImage(source, crop.x, crop.y, crop.w, crop.h, -r.w / 2, -r.h / 2, r.w, r.h);
    else ctx.drawImage(source, -r.w / 2, -r.h / 2);
    ctx.restore();
  }

  private drawCore(t: number, busy: number, move: number) {
    const { light, weights: w, level } = this;
    const { r, cx, cy, parts, ringMask } = this.core;

    // The inner arcs turn using the picture's own pixels, feathered at both edges to leave no seam.
    const [ring, rc] = this.bufRing;
    rc.globalCompositeOperation = 'source-over';
    rc.clearRect(0, 0, r.w, r.h);
    this.spin(rc, this.img, r);
    rc.globalCompositeOperation = 'destination-in';
    rc.drawImage(ringMask, 0, 0);
    this.base.drawImage(ring, r.x, r.y);

    for (const [[, c], fixed, turning] of [[this.bufHot, parts.hotFixed, parts.hotRing], [this.bufSoft, parts.softFixed, parts.softRing]] as const) {
      c.clearRect(0, 0, r.w, r.h);
      c.drawImage(fixed, 0, 0);
      this.spin(c, turning);
    }

    const breath = 0.5 + 0.5 * Math.sin(t * 1.3) * move;
    const swell = 1 + level * 0.045 * move;
    light.globalAlpha = clamp(0.1 + breath * 0.2 + w.listening * 0.2 + w.speaking * 0.12 + busy * 0.1 + level * 0.8);
    light.drawImage(this.bufSoft[0], cx - (r.w / 2) * swell, cy - (r.h / 2) * swell, r.w * swell, r.h * swell);
    light.globalAlpha = clamp(w.listening * 0.12 + level * 0.65);
    if (light.globalAlpha > 0.01) light.drawImage(this.bufHot[0], r.x, r.y);

    // Light orbiting the rings, visible only where the picture has lines.
    const strength = move * (0.28 + w.listening * 0.15 + busy * 0.7);
    const [sweep, sc] = this.bufSweep;
    const beams = busy > 0.3 ? 2 : 1;
    const gradient = sc.createConicGradient(this.sweepAngle, r.w / 2, r.h / 2);
    for (let i = 0; i < beams; i++) {
      gradient.addColorStop(i / beams, 'rgba(255,255,255,0)');
      gradient.addColorStop((i + 0.55) / beams, 'rgba(255,255,255,0)');
      gradient.addColorStop((i + 0.97) / beams, 'rgba(255,255,255,1)');
      gradient.addColorStop((i + 1) / beams, 'rgba(255,255,255,0)');
    }
    for (const [src] of [this.bufSoft, this.bufHot]) {
      sc.globalCompositeOperation = 'copy';
      sc.drawImage(src, 0, 0);
      sc.globalCompositeOperation = 'destination-in';
      sc.fillStyle = gradient;
      sc.fillRect(0, 0, r.w, r.h);
      // Keep the light on the rings, off the lettering in the middle.
      sc.globalCompositeOperation = 'destination-out';
      sc.fillStyle = '#000';
      sc.beginPath();
      sc.ellipse(r.w / 2, r.h / 2, (r.w / 2) * this.cfg.rings.dotted.inner, (r.h / 2) * this.cfg.rings.dotted.inner, 0, 0, TAU);
      sc.fill();
      light.globalAlpha = clamp(strength);
      light.drawImage(sweep, r.x, r.y);
    }
  }

  /** The picture's flare swells, and a line of light along it traces the live waveform. */
  private drawVoiceLine(source: AudioSource | null) {
    const on = this.weights.speaking + this.weights.listening;
    const { light, level } = this;
    const f = this.px(this.cfg.regions.flare!);
    const cy = f.y + f.h / 2;
    if (level > 0.01) {
      const h = f.h * (1 + level * 1.6);
      light.globalAlpha = clamp(level * 1.2);
      light.drawImage(this.img, f.x, f.y, f.w, f.h, f.x, cy - h / 2, f.w, h);
    }
    if (on < 0.05 || !source?.analyser) return;
    source.analyser.getFloatTimeDomainData(this.wave as Float32Array<ArrayBuffer>);
    light.beginPath();
    const steps = 128;
    for (let i = 0; i <= steps; i++) {
      const p = i / steps;
      const y = cy + this.wave[i * 3]! * Math.sin(p * Math.PI) ** 1.5 * 95;
      if (i) light.lineTo(f.x + p * f.w, y);
      else light.moveTo(f.x, y);
    }
    for (const [width, colour, alpha] of [[7, this.cfg.colors.line, 0.16], [1.8, this.cfg.colors.hot, 0.85]] as const) {
      light.lineWidth = width;
      light.strokeStyle = colour;
      light.globalAlpha = clamp(on) * alpha;
      light.stroke();
    }
  }

  /** Turns the picture's bar chart into a live one by dimming its bars above the current level. */
  private drawBars(source: AudioSource | null) {
    const on = clamp(this.weights.speaking + this.weights.listening);
    if (on < 0.02) return;
    source?.analyser?.getByteFrequencyData(this.freq as Uint8Array<ArrayBuffer>);
    const r = this.px(this.cfg.regions.waveformBars!);
    const n = 20;
    const step = r.w / n;
    this.base.fillStyle = `rgba(0,0,0,${0.78 * on})`;
    for (let i = 0; i < n; i++) {
      const v = source ? clamp((this.freq[2 + Math.round((i / n) ** 1.4 * 90)]! / 255) * 1.25) : 0;
      const top = r.h * (1 - v);
      this.base.fillRect(r.x + i * step, r.y, step, top);
      if (v > 0.05) {
        this.light.globalAlpha = 0.5 * on;
        this.light.drawImage(this.hot, r.x + i * step, r.y + top, step, r.h - top, r.x + i * step, r.y + top, step, r.h - top);
      }
    }
  }

  private drawRegions(s: Signals, dt: number, t: number) {
    for (const name of Object.keys(this.cfg.regions)) {
      const goal = s.activeRegions.has(name) ? 0.75 + 0.25 * Math.sin(t * 7) : s.hoverRegion === name ? 0.4 : 0;
      const v = (this.glow[name] ?? 0) + (goal - (this.glow[name] ?? 0)) * (1 - Math.exp(-dt / 0.12));
      this.glow[name] = v;
      if (v > 0.01) this.lightRegion(name, v);
    }
  }
  private lightRegion(name: string, amount: number) {
    const r = this.px(this.cfg.regions[name]!);
    if (name === 'core') {
      // The arcs have turned since the picture was taken, so light them where they are now.
      this.light.globalAlpha = clamp(amount);
      this.light.drawImage(this.bufSoft[0], r.x, r.y);
      this.light.globalAlpha = clamp(amount * 0.6);
      this.light.drawImage(this.bufHot[0], r.x, r.y);
      return;
    }
    this.light.globalAlpha = clamp(amount);
    this.light.drawImage(this.soft, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
    this.light.globalAlpha = clamp(amount * 0.6);
    this.light.drawImage(this.hot, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
  }

  /** Data running along the lines already in the picture. */
  private drawPulses(t: number, busy: number) {
    const { light } = this;
    this.routes.forEach((route, n) => {
      const count = busy > 0.3 ? 4 : 1;
      const speed = 0.035 + (busy > 0.3 ? 0.18 : 0);
      for (let i = 0; i < count; i++) {
        let p = (t * speed + i / count + n * 0.37) % 1;
        if (n % 2) p = 1 - p;
        const fade = Math.sin(p * Math.PI) ** 0.4;
        let d = p * route.total;
        let seg = 0;
        while (seg < route.lengths.length - 1 && d > route.lengths[seg]!) d -= route.lengths[seg++]!;
        const [a, b] = [route.points[seg]!, route.points[seg + 1]!];
        const q = d / route.lengths[seg]!;
        light.globalAlpha = clamp((0.4 + busy * 0.6) * fade);
        const size = 30 + busy * 14;
        light.drawImage(this.spark, a[0] + (b[0] - a[0]) * q - size / 2, a[1] + (b[1] - a[1]) * q - size / 2, size, size);
      }
    });
  }

  private drawMotes(dt: number, t: number) {
    for (const m of this.motes) {
      m.x = (m.x + m.vx * dt + this.W) % this.W;
      m.y = (m.y + m.vy * dt + this.H) % this.H;
      this.light.globalAlpha = 0.1 + 0.16 * (0.5 + 0.5 * Math.sin(t * 0.8 + m.seed));
      this.light.drawImage(this.spark, m.x - m.r, m.y - m.r, m.r * 2, m.r * 2);
    }
  }

  /** Every so often at rest, a band of light crosses the whole interface. */
  private drawIdleSweep(t: number) {
    const p = (t % 15) / 2.6;
    if (p > 1 || this.weights.idle < 0.3) return;
    const [buf, c] = this.bufFull;
    const x = -300 + p * (this.W + 600);
    const g = c.createLinearGradient(x - 170, 0, x + 170, 90);
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(0.5, 'rgba(255,255,255,1)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    c.globalCompositeOperation = 'copy';
    c.drawImage(this.hot, 0, 0);
    c.globalCompositeOperation = 'source-over';
    c.clearRect(this.core.r.x, this.core.r.y, this.core.r.w, this.core.r.h);
    c.drawImage(this.bufHot[0], this.core.r.x, this.core.r.y);
    c.globalCompositeOperation = 'destination-in';
    c.fillStyle = g;
    c.fillRect(0, 0, this.W, this.H);
    this.light.globalAlpha = 0.5 * this.weights.idle;
    this.light.drawImage(buf, 0, 0);
  }

  private drawError(ms: number) {
    if (ms > 900) return;
    const flicker = this.still.matches ? 0.5 : Math.sin(ms * 0.045) * Math.sin(ms * 0.017) > -0.1 ? 1 : 0.25;
    const { cx, cy, r } = this.core;
    const g = this.light.createRadialGradient(cx, cy, 0, cx, cy, r.w * 0.62);
    g.addColorStop(0, 'rgba(255,96,0,0.55)');
    g.addColorStop(1, 'rgba(255,96,0,0)');
    this.light.globalAlpha = (1 - ms / 900) * flicker;
    this.light.fillStyle = g;
    this.light.fillRect(cx - r.w, cy - r.h, r.w * 2, r.h * 2);
  }

  private drawBoot(ms: number) {
    if (ms > BOOT_MS) return;
    const { base, light, W, H } = this;
    base.fillStyle = `rgba(0,0,0,${1 - smooth((ms - 1300) / 1900)})`;
    base.fillRect(0, 0, W, H);
    if (this.still.matches) return;
    BOOT_ORDER.forEach((name, i) => {
      const p = (ms - 450 - i * 260) / 900;
      const rect = this.cfg.regions[name];
      if (p <= 0 || p >= 1 || !rect) return;
      const r = this.px(rect);
      light.globalAlpha = Math.sin(p * Math.PI) ** 0.6;
      light.drawImage(this.img, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
      this.lightRegion(name, Math.sin(p * Math.PI) * 0.7);
    });
    const y = (ms / 1900) * (H + 160) - 80;
    if (y < H + 80) {
      const g = light.createLinearGradient(0, y - 80, 0, y + 6);
      g.addColorStop(0, this.cfg.colors.line + '00');
      g.addColorStop(0.92, this.cfg.colors.line + '38');
      g.addColorStop(1, this.cfg.colors.hot);
      light.globalAlpha = 0.7;
      light.fillStyle = g;
      light.fillRect(0, y - 80, W, 86);
    }
  }

  private drawParallax(move: number) {
    const p = this.pointer;
    p.x += (p.tx * move - p.x) * 0.06;
    p.y += (p.ty * move - p.y) * 0.06;
    this.stage.style.transform = `translate3d(${p.x.toFixed(2)}px, ${p.y.toFixed(2)}px, 0)`;
  }
}
