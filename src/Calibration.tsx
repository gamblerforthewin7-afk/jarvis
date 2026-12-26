import { useState, type PointerEvent } from 'react';
import type { InterfaceConfig, Rect } from './types.ts';

type Group = 'regions' | 'live';
const round = (n: number) => Math.round(n * 100) / 100;

/** Ctrl+Shift+D: drag a box to move it, drag its corner to resize it. */
export function Calibration({ config, onClose }: { config: InterfaceConfig; onClose: () => void }) {
  const [draft, setDraft] = useState(() => structuredClone(config));
  const [message, setMessage] = useState('Drag to move, drag a corner to resize.');

  const grab = (e: PointerEvent<HTMLElement>, group: Group, name: string, resize: boolean) => {
    e.preventDefault();
    e.stopPropagation();
    const box = (e.currentTarget.closest('.calibration') as HTMLElement).getBoundingClientRect();
    const from: Rect = draft[group][name]!;
    const [x0, y0] = [e.clientX, e.clientY];
    const move = (ev: globalThis.PointerEvent) => {
      const dx = ((ev.clientX - x0) / box.width) * 100;
      const dy = ((ev.clientY - y0) / box.height) * 100;
      const next = resize
        ? { ...from, w: round(Math.max(0.5, from.w + dx)), h: round(Math.max(0.5, from.h + dy)) }
        : { ...from, x: round(from.x + dx), y: round(from.y + dy) };
      setDraft((d) => ({ ...d, [group]: { ...d[group], [name]: next } }));
    };
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  };

  const save = async () => {
    const res = await fetch('/api/interface-config', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(draft),
    }).catch(() => null);
    if (res?.ok) location.reload();
    else setMessage('Saving failed. Keep every box inside the picture and try again.');
  };
  const exportFile = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(draft, null, 2)], { type: 'application/json' }));
    a.download = 'interface.config.json';
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className="calibration">
      {(['regions', 'live'] as const).flatMap((group) => Object.entries(draft[group]).map(([name, r]) => (
        <div key={group + name} className={`box ${group}`} style={{ left: `${r.x}%`, top: `${r.y}%`, width: `${r.w}%`, height: `${r.h}%`, zIndex: Math.round(1000 - r.w * r.h / 10) }}
          onPointerDown={(e) => grab(e, group, name, false)}>
          <span>{name} {r.x}, {r.y}, {r.w} x {r.h}</span>
          <i onPointerDown={(e) => grab(e, group, name, true)} />
        </div>
      )))}
      <div className="bar">
        <span>{message}</span>
        <button onClick={save}>Save</button>
        <button onClick={exportFile}>Export</button>
        <button onClick={onClose}>Close</button>
      </div>
    </div>
  );
}
