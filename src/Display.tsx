import { useMemo, useState, type ReactNode } from 'react';
import type { Assistant, Snapshot } from './assistant.ts';
import { parseInline, parseMarkdown, type Block } from './markdown.ts';
import type { Panel } from './types.ts';

const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; } };
const Link = ({ url, children }: { url: string; children: ReactNode }) => <a href={url} title={url} target="_blank" rel="noopener noreferrer">{children}</a>;

function Text({ children }: { children: string }) {
  return parseInline(children).map((p, i) =>
    p.kind === 'link' ? <Link key={i} url={p.url}>{p.text} <small>({host(p.url)})</small></Link>
    : p.kind === 'bold' ? <b key={i}>{p.text}</b> : p.kind === 'italic' ? <i key={i}>{p.text}</i>
    : p.kind === 'code' ? <code key={i}>{p.text}</code> : <span key={i}>{p.text}</span>);
}

function Content({ block: b }: { block: Block }) {
  switch (b.kind) {
    case 'heading': return <h4><Text>{b.text}</Text></h4>;
    case 'code': return <pre>{b.text}</pre>;
    case 'list': {
      const items = b.items.map((t, i) => <li key={i}><Text>{t}</Text></li>);
      return b.ordered ? <ol>{items}</ol> : <ul>{items}</ul>;
    }
    case 'table': return (
      <div className="scroll"><table>
        <thead><tr>{b.head.map((h, i) => <th key={i}><Text>{h}</Text></th>)}</tr></thead>
        <tbody>{b.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}><Text>{c}</Text></td>)}</tr>)}</tbody>
      </table></div>
    );
    default: return <p><Text>{b.text}</Text></p>;
  }
}

function Document({ panel, ask }: { panel: Extract<Panel, { kind: 'document' }>; ask: (t: string) => void }) {
  const sections = useMemo(() => parseMarkdown(panel.markdown), [panel]);
  const [copied, setCopied] = useState('');
  const copy = () => navigator.clipboard.writeText(panel.markdown).then(() => setCopied('Copied'), () => setCopied('Copying was blocked'));
  return (
    <>
      {sections.map((s, i) => s.title ? (
        <details key={i} open>
          <summary><Text>{s.title}</Text></summary>
          {s.blocks.map((b, j) => <Content key={j} block={b} />)}
          <button className="more" onClick={() => ask(`On the display, explain "${s.title}" from "${panel.title}" in more detail.`)}>Explain further</button>
        </details>
      ) : <div key={i}>{s.blocks.map((b, j) => <Content key={j} block={b} />)}</div>)}
      {!!panel.sources?.length && (
        <section className="sources">
          <h4>Sources</h4>
          <ul>{panel.sources.map((s) => <li key={s.url}><Link url={s.url}>{s.title} <small>({host(s.url)})</small></Link></li>)}</ul>
        </section>
      )}
      <footer>
        <button onClick={copy}>{copied || 'Copy'}</button>
        <button onClick={() => ask(`Put a shorter version of "${panel.title}" on the display.`)}>Shorter</button>
        <button onClick={() => ask(`Put a simpler explanation of "${panel.title}" on the display, for a beginner.`)}>Simpler</button>
      </footer>
    </>
  );
}

function Processes({ panel, ask }: { panel: Extract<Panel, { kind: 'processes' }>; ask: (t: string) => void }) {
  const [sort, setSort] = useState(panel.sort);
  const value = (r: (typeof panel.rows)[number]) => (sort === 'cpu' ? r.cpu : r.memoryMb);
  const rows = [...panel.rows].sort((a, b) => value(b) - value(a));
  const top = Math.max(1, ...rows.map(value));
  const head = (id: 'cpu' | 'memory', name: string) => (
    <th aria-sort={sort === id ? 'descending' : 'none'}><button aria-pressed={sort === id} onClick={() => setSort(id)}>{name}</button></th>
  );
  return (
    <>
      <p>Processor {panel.cpu}%. Memory {panel.memoryUsedGb} of {panel.memoryTotalGb} GB. {panel.total} processes.</p>
      <table className="processes">
        <thead><tr><th>Program</th>{head('cpu', 'CPU')}{head('memory', 'Memory')}<th /></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name} style={{ backgroundSize: `${(value(r) / top) * 100}% 2px` }}>
              <td>{r.name}{r.count > 1 && <small> ({r.count})</small>}</td>
              <td>{r.cpu}%</td>
              <td>{r.memoryMb.toLocaleString('en-GB')} MB</td>
              <td>{r.canClose && <button aria-label={`Close ${r.name}`} onClick={() => ask(`Close the program ${r.name}.`)}>Close</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <footer><button onClick={() => ask('Analyse the task manager again.')}>Refresh</button></footer>
    </>
  );
}

function Body({ panel, ask }: { panel: Panel; ask: (t: string) => void }) {
  switch (panel.kind) {
    case 'document': return <Document panel={panel} ask={ask} />;
    case 'processes': return <Processes panel={panel} ask={ask} />;
    case 'image': return (
      <>
        <img src={panel.src} alt={panel.prompt} />
        <p>{panel.prompt}</p>
        <footer>
          <a href={panel.src} download="jarvis-picture.jpg">Save</a>
          <button onClick={() => ask(`Create another picture, a different take on: ${panel.prompt}`)}>Another version</button>
        </footer>
      </>
    );
    case 'list': return panel.items.length
      ? <ul className="cards">{panel.items.map((it, i) => <li key={i}><b>{it.title}</b><small>{it.subtitle}</small>{it.body && <p>{it.body}</p>}</li>)}</ul>
      : <p>Nothing found.</p>;
  }
}

/** Where JARVIS puts anything better read than heard. */
export function Display({ s, assistant }: { s: Snapshot; assistant: Assistant }) {
  const [wide, setWide] = useState(false);
  const panel = s.panels[s.panelIndex];
  if (!panel) return null;
  return (
    <aside className={`archive display ${wide ? 'wide' : ''}`} aria-label="Display">
      <header>
        <h2>{panel.title}</h2>
        <nav>
          {s.panels.length > 1 && (
            <>
              <button disabled={s.panelIndex === 0} onClick={() => assistant.browse(-1)}>Back</button>
              <button disabled={s.panelIndex === s.panels.length - 1} onClick={() => assistant.browse(1)}>Next</button>
            </>
          )}
          <button aria-pressed={wide} onClick={() => setWide((w) => !w)}>{wide ? 'Smaller' : 'Larger'}</button>
          <button onClick={() => assistant.openDisplay(false)}>Close</button>
        </nav>
      </header>
      <div className="body" key={s.panelIndex} tabIndex={0}><Body panel={panel} ask={(t) => assistant.sendText(t)} /></div>
    </aside>
  );
}

const ALLOW = { private: 'Allow once', action: 'Allow', delete: 'Delete' };

/** Nothing is focused automatically, so a stray key press can never grant anything. */
export function Consent({ s, assistant }: { s: Snapshot; assistant: Assistant }) {
  const place = `consent ${s.panelOpen ? 'beside' : ''}`;
  if (s.capture)
    return (
      <section className={place} role="alert">
        <p><b>May I look at your screen?</b></p>
        <p>You choose which window or screen. One still picture is taken and sent to Groq; it is not saved. Hide anything private first.</p>
        <div><button className="yes" onClick={() => void assistant.shareScreen()}>Choose what to share</button><button onClick={() => assistant.declineScreen()}>Don't share</button></div>
      </section>
    );
  const p = s.permission;
  if (!p) return null;
  return (
    <section className={place} role="alert">
      <p><b>May I {p.what}?</b></p>
      {p.note && <p>{p.note}</p>}
      <div><button className="yes" onClick={() => assistant.answer(true)}>{ALLOW[p.kind]}</button><button onClick={() => assistant.answer(false)}>Don't allow</button></div>
    </section>
  );
}
