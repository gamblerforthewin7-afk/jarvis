import { useCallback, useEffect, useRef, useState } from 'react';

interface Entry { id: number; text?: string; content?: string; role?: string; done?: number; due_at?: number; created_at: number }
const TABS = [
  ['memories', 'Memories', 'Nothing is remembered about you yet. Say "remember that…" to add something.'],
  ['notes', 'Notes', 'No notes yet.'],
  ['todos', 'To-dos', 'The list is clear.'],
  ['reminders', 'Reminders', 'No timers or reminders are pending.'],
  ['messages', 'History', 'No conversation yet.'],
] as const;
type Tab = (typeof TABS)[number][0];

const stamp = (ms: number) => new Date(ms).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** Everything JARVIS has stored, with a way to erase it. */
export function Archive({ version, onClose }: { version: number; onClose: () => void }) {
  const [tab, setTab] = useState<Tab>('memories');
  const [data, setData] = useState<Record<Tab, Entry[]> | null>(null);
  const [failed, setFailed] = useState(false);
  const [accounts, setAccounts] = useState(false);
  const [arming, setArming] = useState<string | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  const load = useCallback(() => {
    fetch('/api/data').then((r) => (r.ok ? r.json() : Promise.reject())).then((d) => { setData(d); setFailed(false); }, () => setFailed(true));
  }, []);
  useEffect(load, [load, version]);
  useEffect(() => closeRef.current?.focus(), []);

  const erase = async (key: string) => {
    if (arming !== key) return setArming(key); // The first click arms, the second erases.
    setArming(null);
    const res = await fetch(`/api/data/${key}`, { method: 'DELETE' }).catch(() => null);
    if (!res?.ok) setFailed(true);
    load();
  };

  const [, title, empty] = TABS.find(([id]) => id === tab)!;
  const items = data?.[tab] ?? [];
  return (
    <aside className="archive" aria-label="Archive">
      <header>
        <h2>Archive</h2>
        <button ref={closeRef} onClick={onClose}>Close</button>
      </header>
      <nav>
        {TABS.map(([id, label]) => (
          <button key={id} aria-pressed={!accounts && id === tab} onClick={() => { setTab(id); setAccounts(false); setArming(null); }}>{label}</button>
        ))}
        <button aria-pressed={accounts} onClick={() => setAccounts(true)}>Accounts</button>
      </nav>
      {accounts ? <Accounts /> : <>
      {failed && <p className="empty">The archive could not be reached.</p>}
      <ul>
        {(tab === 'messages' ? [...items].reverse() : items).map((it) => (
          <li key={it.id}>
            <div>
              <p className={it.done ? 'done' : ''}>{it.text ?? it.content}</p>
              <small>{it.role ? `${it.role === 'user' ? 'You' : 'JARVIS'}, ` : it.due_at ? 'Due ' : ''}{stamp(it.due_at ?? it.created_at)}</small>
            </div>
            <button className={arming === `${tab}/${it.id}` ? 'armed' : ''} onClick={() => erase(`${tab}/${it.id}`)}>
              {arming === `${tab}/${it.id}` ? 'Confirm' : 'Erase'}
            </button>
          </li>
        ))}
        {data && !items.length && <li className="empty">{empty}</li>}
      </ul>
      {items.length > 0 && (
        <footer>
          <button className={arming === tab ? 'armed' : ''} onClick={() => erase(tab)}>
            {arming === tab ? `Permanently erase all ${title.toLowerCase()}?` : `Erase all ${title.toLowerCase()}`}
          </button>
        </footer>
      )}
      </>}
    </aside>
  );
}

/** Connecting Google. The sign-in happens on Google's own page; JARVIS never sees your password. */
function Accounts() {
  const [google, setGoogle] = useState<{ configured: boolean; connected: boolean } | null>(null);
  const [message, setMessage] = useState('');
  const load = useCallback(() => { fetch('/api/google').then((r) => r.json()).then(setGoogle, () => setMessage('The server could not be reached.')); }, []);
  useEffect(() => {
    load();
    addEventListener('focus', load); // Coming back from Google's page refreshes this.
    return () => removeEventListener('focus', load);
  }, [load]);
  const connect = async () => {
    const tab = window.open('', '_blank'); // Opened now, while the click still counts, or it would be blocked.
    const res = await fetch('/api/google/connect', { method: 'POST' }).then((r) => r.json(), () => ({ error: 'The server could not be reached.' }));
    if (res.url && tab) { tab.opener = null; tab.location.href = res.url; }
    else { tab?.close(); setMessage(res.error ?? 'Your browser blocked the Google page. Allow pop-ups for this address and try again.'); }
  };
  const remove = async () => {
    const res = await fetch('/api/google', { method: 'DELETE' }).then((r) => r.json(), () => null);
    setMessage(res?.revoked ? 'Disconnected, and access withdrawn at Google.' : 'Removed from this computer. To be certain, also remove JARVIS at myaccount.google.com/connections.');
    load();
  };
  return (
    <div className="empty">
      <p><b>Google: {!google ? 'checking' : google.connected ? 'connected' : google.configured ? 'ready to connect' : 'not set up'}</b></p>
      <p>JARVIS can read Gmail but not send, change or delete it. He can see and add calendar events. He asks you every time before using either.</p>
      {google && !google.configured && <p>First add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to the .env file. The README has the steps.</p>}
      {google?.configured && !google.connected && <p><button onClick={() => void connect()}>Connect Google</button></p>}
      {google?.connected && <p><button onClick={() => void remove()}>Disconnect Google</button></p>}
      {message && <p>{message}</p>}
    </div>
  );
}
