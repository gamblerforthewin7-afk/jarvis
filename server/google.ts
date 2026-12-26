import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { env } from './config.ts';
import { ToolError } from './tools/types.ts';

/** Read-only mail, and calendar events. JARVIS cannot send, change or delete email with this access. */
const SCOPES = 'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/calendar.events';

interface Saved { refresh_token: string; client_id: string }
let access: { token: string; until: number } | null = null;
let attempt: { state: string; verifier: string; until: number } | null = null;

// Kept in your user folder rather than the project, which may be synced to the cloud.
const file = () => path.join(env('JARVIS_SECRETS_DIR') || path.join(os.homedir(), '.jarvis'), 'google.json');
const redirect = () => `http://127.0.0.1:${env('JARVIS_PORT')}/api/google/callback`;
const url64 = (b: Buffer) => b.toString('base64url');

function saved(): Saved | null {
  try {
    const s = JSON.parse(fs.readFileSync(file(), 'utf8')) as Saved;
    return s.client_id === env('GOOGLE_CLIENT_ID') ? s : null;
  } catch {
    return null;
  }
}
export const googleStatus = () => ({ configured: !!env('GOOGLE_CLIENT_ID') && !!env('GOOGLE_CLIENT_SECRET'), connected: !!saved() });

/** Fails early, before asking permission for something that cannot work yet. */
export function requireGoogle() {
  const s = googleStatus();
  if (!s.configured) throw new ToolError('Tell the user plainly: Google is not set up yet. GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are missing from the .env file; the README explains how to get them.');
  if (!s.connected) throw new ToolError('Tell the user plainly: Google is not connected yet. The user must open the Archive, choose Accounts and press Connect Google.');
}

export function beginConnect(): string {
  if (!googleStatus().configured) throw new ToolError('Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to the .env file first.');
  attempt = { state: url64(randomBytes(24)), verifier: url64(randomBytes(48)), until: Date.now() + 10 * 60_000 };
  return `${env('GOOGLE_AUTH_URL')}?${new URLSearchParams({
    client_id: env('GOOGLE_CLIENT_ID'), redirect_uri: redirect(), response_type: 'code', scope: SCOPES, state: attempt.state,
    code_challenge: url64(createHash('sha256').update(attempt.verifier).digest()), code_challenge_method: 'S256',
    access_type: 'offline', prompt: 'consent',
  })}`;
}

async function tokenRequest(body: Record<string, string>) {
  const res = await fetch(env('GOOGLE_TOKEN_URL'), {
    method: 'POST', signal: AbortSignal.timeout(15_000),
    body: new URLSearchParams({ client_id: env('GOOGLE_CLIENT_ID'), client_secret: env('GOOGLE_CLIENT_SECRET'), ...body }),
  });
  const data = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string };
  return { ok: res.ok && !!data.access_token, data };
}

export async function finishConnect(q: { state?: string; code?: string; error?: string }) {
  const a = attempt;
  attempt = null; // Each sign-in link works once.
  if (!a || a.until < Date.now() || q.state !== a.state) throw new ToolError('That sign-in link has expired. Press Connect Google again.');
  if (!q.code) throw new ToolError('Google was not connected, because access was not granted.');
  const { ok, data } = await tokenRequest({ grant_type: 'authorization_code', code: q.code, code_verifier: a.verifier, redirect_uri: redirect() });
  if (!ok || !data.refresh_token) throw new ToolError(`Google refused the sign-in (${data.error ?? 'no token returned'}).`);
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify({ refresh_token: data.refresh_token, client_id: env('GOOGLE_CLIENT_ID') } satisfies Saved), { mode: 0o600 });
  access = { token: data.access_token!, until: Date.now() + ((data.expires_in ?? 3600) - 60) * 1000 };
}

export async function disconnect() {
  const s = saved();
  access = null;
  fs.rmSync(file(), { force: true });
  if (!s) return true;
  const res = await fetch(env('GOOGLE_REVOKE_URL'), { method: 'POST', body: new URLSearchParams({ token: s.refresh_token }), signal: AbortSignal.timeout(10_000) }).catch(() => null);
  return !!res?.ok;
}

async function accessToken(): Promise<string> {
  requireGoogle();
  if (access && Date.now() < access.until) return access.token;
  const { ok, data } = await tokenRequest({ grant_type: 'refresh_token', refresh_token: saved()!.refresh_token });
  if (!ok) {
    if (data.error === 'invalid_grant') {
      fs.rmSync(file(), { force: true });
      throw new ToolError('Google access has expired. The user must connect Google again, under Accounts in the Archive.');
    }
    throw new ToolError('Google could not confirm the sign-in just now.');
  }
  access = { token: data.access_token!, until: Date.now() + ((data.expires_in ?? 3600) - 60) * 1000 };
  return access.token;
}

export async function google(service: 'gmail' | 'calendar', pathAndQuery: string, signal: AbortSignal, body?: object): Promise<any> {
  const token = await accessToken();
  let res: Response;
  try {
    res = await fetch(env(service === 'gmail' ? 'GOOGLE_GMAIL_URL' : 'GOOGLE_CALENDAR_URL') + pathAndQuery, {
      method: body ? 'POST' : 'GET', signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch (e) {
    if (signal.aborted) throw e;
    throw new ToolError('Google could not be reached.');
  }
  if (res.ok) return res.json();
  console.error(`[google] ${service} HTTP ${res.status}`);
  if (res.status === 401) access = null;
  if (res.status === 403) throw new ToolError(`Google refused. The ${service === 'gmail' ? 'Gmail' : 'Google Calendar'} API may not be enabled in the user's Google Cloud project.`);
  throw new ToolError(`Google returned an error (${res.status}).`);
}
