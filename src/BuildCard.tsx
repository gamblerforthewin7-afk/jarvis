import { useEffect, useState } from 'react';
import type { Assistant, Snapshot } from './assistant.ts';
import type { BuildState } from './types.ts';
import './build.css';

/** Long enough that a double click on one change cannot approve the next. */
const ARM_MS = 800;
const CLASS = { ' ': '', '+': 'added', '-': 'removed' };

function Review({ request, project, beside, answer }: { request: NonNullable<BuildState['request']>; project: string; beside: boolean; answer: (allowed: boolean) => void }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setArmed(true), ARM_MS);
    return () => clearTimeout(timer);
  }, []);
  const count = (mark: string) => request.lines.filter((l) => l.mark === mark).length;
  return (
    <section className={`consent review ${beside ? 'beside' : ''}`} role="alert">
      <p><b>May Claude {request.action} {request.file}?</b></p>
      <p>In project "{project}". {count('+')} lines added, {count('-')} removed. Nothing is written unless you allow it.</p>
      <pre tabIndex={0} aria-label="Proposed change">{request.lines.map((l, i) => <span key={i} className={CLASS[l.mark]}>{l.mark} {l.text}</span>)}</pre>
      <div>
        <button className="yes" disabled={!armed} onClick={() => answer(true)}>Allow this change</button>
        <button onClick={() => answer(false)}>Don't allow</button>
      </div>
    </section>
  );
}

/** Shows that Claude is working, and asks about each file. Only a press of the button can approve one. */
export function BuildCard({ s, assistant }: { s: Snapshot; assistant: Assistant }) {
  const { build } = s;
  if (!build) return null;
  const { request, project, files } = build;
  return (
    <>
      <div className="building" role="status">
        <span>Claude is building {project}. {request ? 'Waiting for you.' : files.length ? `${files.length} ${files.length === 1 ? 'file' : 'files'} so far.` : 'Working.'}</span>
        <button onClick={() => assistant.stopBuild()}>Stop</button>
      </div>
      {request && <Review key={request.id} request={request} project={project} beside={s.panelOpen} answer={(ok) => assistant.answerBuild(request.id, ok)} />}
    </>
  );
}
