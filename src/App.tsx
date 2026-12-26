import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import { Archive } from './Archive.tsx';
import type { Assistant, Snapshot } from './assistant.ts';
import { BuildCard } from './BuildCard.tsx';
import { Calibration } from './Calibration.tsx';
import { Consent, Display } from './Display.tsx';
import { BOOT_MS, Effects } from './effects.ts';
import type { InterfaceConfig, Rect } from './types.ts';

const at = (r: Rect): CSSProperties => ({ left: `${r.x}%`, top: `${r.y}%`, width: `${r.w}%`, height: `${r.h}%` });

function label(s: Snapshot): string {
  if (s.phase === 'booting') return '';
  if (!s.connected) return 'Reconnecting';
  if (!s.activated) return 'Click the core to begin';
  return {
    idle: s.mic === 'on' ? 'Standing by' : s.mic === 'muted' ? 'Microphone muted' : 'Standing by, text only',
    listening: 'Listening', thinking: 'Thinking', tool: 'Working', speaking: 'Speaking',
  }[s.phase];
}

export function App({ assistant, config, image }: { assistant: Assistant; config: InterfaceConfig; image: HTMLImageElement }) {
  const s = useSyncExternalStore(assistant.subscribe, assistant.getSnapshot);
  const base = useRef<HTMLCanvasElement>(null);
  const light = useRef<HTMLCanvasElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const hover = useRef<string | null>(null);
  const [archive, setArchive] = useState(false);
  const [calibrating, setCalibrating] = useState(() => new URLSearchParams(location.search).has('calibrate'));

  useEffect(() => {
    const fx = new Effects(base.current!, light.current!, image, config, stage.current!, () => ({
      phase: assistant.getSnapshot().phase, source: assistant.source, activeRegions: assistant.activeRegions,
      hoverRegion: hover.current, errorAt: assistant.errorAt,
    }));
    fx.start();
    if (import.meta.env.DEV) Object.assign(window, { jarvis: { assistant, fx } });
    const boot = setTimeout(() => assistant.bootFinished(), BOOT_MS);
    return () => { clearTimeout(boot); fx.dispose(); };
  }, [assistant, config, image]);

  useEffect(() => {
    const free = (e: KeyboardEvent) => !(e.target as HTMLElement).closest('input, textarea, aside, .consent, .calibration, button:not(.core)');
    const down = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.code === 'KeyD') {
        e.preventDefault();
        setCalibrating((v) => !v);
      } else if (e.code === 'Escape') {
        setArchive(false);
        assistant.openDisplay(false);
        assistant.stopTalking();
      } else if (e.code === 'Space' && free(e)) {
        e.preventDefault();
        if (!e.repeat) assistant.hold(true);
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      if (free(e)) e.preventDefault();
      assistant.mic.hold(false);
    };
    const blur = () => assistant.mic.hold(false);
    addEventListener('keydown', down);
    addEventListener('keyup', up);
    addEventListener('blur', blur);
    return () => { removeEventListener('keydown', down); removeEventListener('keyup', up); removeEventListener('blur', blur); };
  }, [assistant]);

  const hotspot = (region: string, name: string, onClick: () => void, extra = '') => (
    <button className={`hotspot ${extra}`} style={at(config.regions[region]!)} aria-label={name} title={name} onClick={onClick}
      onPointerEnter={() => { hover.current = region; }} onPointerLeave={() => { hover.current = null; }}
      onFocus={(e) => { if (e.target.matches(':focus-visible')) hover.current = region; }} onBlur={() => { hover.current = null; }} />
  );
  const shown = s.phase !== 'booting';

  return (
    <div className="stage" ref={stage} style={{ '--line': config.colors.line, '--text': config.colors.text, '--ratio': config.image.width / config.image.height, aspectRatio: `${config.image.width} / ${config.image.height}` } as CSSProperties}>
      <img src={config.image.src} alt="J.A.R.V.I.S. interface" draggable={false} />
      <canvas ref={base} aria-hidden />
      <canvas ref={light} className="light" aria-hidden />

      <div className={`live ${shown ? 'on' : ''}`}>
        <Clock style={at(config.live.clock!)} />
        <p className={`state ${s.phase}`} style={at(config.live.stateLabel!)} role="status">{label(s)}</p>
        <div className="captions" style={at(config.live.captions!)}>
          <Captions s={s} />
        </div>
      </div>

      {hotspot('core', s.activated ? 'Talk to JARVIS' : 'Bring JARVIS online', () => void assistant.coreClick(), 'core')}
      {hotspot('systemPanel', 'Ask for a system report', () => assistant.sendText('Give me a brief system status report.'))}
      {hotspot('globe', 'Open the archive', () => setArchive((v) => !v))}
      {hotspot('waveform', s.mic === 'muted' ? 'Unmute the microphone' : 'Mute the microphone', () => void assistant.toggleMute())}

      <div className={`live ${shown ? 'on' : ''}`}>
        <Input style={at(config.live.input!)} onSend={(t) => assistant.sendText(t)} />
        <div className="controls" style={at(config.live.controls!)}>
          <button onClick={() => void assistant.toggleMute()} disabled={!s.activated} aria-pressed={s.mic === 'muted'}>
            {s.mic === 'on' ? 'Mic on' : s.mic === 'muted' ? 'Mic muted' : 'Mic off'}
          </button>
          <button onClick={() => setArchive((v) => !v)} aria-expanded={archive}>Archive</button>
          {s.panels.length > 0 && <button onClick={() => assistant.openDisplay(true)} aria-expanded={s.panelOpen}>Display</button>}
        </div>
      </div>
      {s.panelOpen && <Display s={s} assistant={assistant} />}
      <Consent s={s} assistant={assistant} />
      {!s.permission && !s.capture && <BuildCard s={s} assistant={assistant} />}
      {archive && <Archive version={s.dataVersion} onClose={() => setArchive(false)} />}
      {calibrating && <Calibration config={config} onClose={() => setCalibrating(false)} />}
    </div>
  );
}

function Captions({ s }: { s: Snapshot }): ReactNode {
  if (s.missing.length && !s.userLine && !s.reply)
    return (
      <p className="notice">
        To bring me fully online, add <b>{s.missing.join(', ')}</b> to the <b>.env</b> file in the project folder and save it. I will notice at once.
      </p>
    );
  return (
    <>
      {s.userLine && <p className="user">{s.userLine}</p>}
      {s.reply && <p className="reply">{s.reply.length > 240 ? '… ' + s.reply.slice(s.reply.indexOf(' ', s.reply.length - 230)) : s.reply}</p>}
      {s.notice && <p className="notice">{s.notice}</p>}
    </>
  );
}

function Clock({ style }: { style: CSSProperties }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <div className="clock" style={style}>
      <b>{now.toLocaleTimeString('en-GB')}</b>
      <span>{now.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</span>
    </div>
  );
}

function Input({ style, onSend }: { style: CSSProperties; onSend: (text: string) => void }) {
  const [text, setText] = useState('');
  return (
    <form className="input" style={style} onSubmit={(e) => { e.preventDefault(); onSend(text); setText(''); }}>
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Type a message" aria-label="Message JARVIS" autoComplete="off" spellCheck={false} maxLength={4000} />
    </form>
  );
}
