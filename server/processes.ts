import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { ToolError } from './tools/types.ts';

const run = promisify(execFile);
const SYSTEM32 = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');

export interface ProcessRow { name: string; cpu: number; memoryMb: number; count: number; hasWindow: boolean; canClose: boolean }
export interface ProcessReport { rows: ProcessRow[]; cpu: number; memoryUsedGb: number; memoryTotalGb: number; total: number }

/** Windows itself, security software and JARVIS's own processes. These are never closed. */
const PROTECTED = /^(?:system|idle|registry|smss|csrss|wininit|winlogon|services|lsass|lsaiso|svchost|fontdrvhost|dwm|explorer|sihost|taskhostw|ctfmon|conhost|runtimebroker|spoolsv|audiodg|memory compression|secure system|searchhost|startmenuexperiencehost|shellexperiencehost|textinputhost|applicationframehost|systemsettings|msmpeng|mpdefendercoreservice|nissrv|securityhealth\w*|node|powershell|pwsh|cmd|windowsterminal|openconsole|taskmgr|onedrive|claude)$/i;
const SAFE_NAME = /^[\w .+()-]{1,80}$/;

// Fixed text: nothing from the user or the model is ever placed in this script.
const SCRIPT = `
$ErrorActionPreference='SilentlyContinue'
$a=@{}; Get-Process | ForEach-Object { $a[$_.Id]=$_.CPU }
$t=[Diagnostics.Stopwatch]::StartNew(); Start-Sleep -Milliseconds 900
$b=Get-Process; $s=$t.Elapsed.TotalSeconds
$b | Where-Object { $_.Id -ne $PID -and $_.Id -ne 0 } | Group-Object ProcessName | ForEach-Object {
  $c=0.0; $m=0.0; $w=$false
  foreach($p in $_.Group){ if($a.ContainsKey($p.Id) -and $p.CPU){ $c+=[Math]::Max(0,$p.CPU-$a[$p.Id]) }; $m+=$p.WorkingSet64; if($p.MainWindowHandle -ne 0){ $w=$true } }
  [pscustomobject]@{ n=$_.Name; c=$c/$s; m=$m; k=$_.Count; w=$w }
} | ConvertTo-Json -Compress`;

export async function readProcesses(signal: AbortSignal): Promise<ProcessReport> {
  if (process.platform !== 'win32') throw new ToolError('Reading Task Manager only works on Windows.');
  let raw: { n: string; c: number; m: number; k: number; w: boolean }[];
  try {
    const { stdout } = await run(path.join(SYSTEM32, 'WindowsPowerShell\\v1.0\\powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', SCRIPT], { signal, timeout: 30_000, windowsHide: true, maxBuffer: 4_000_000 });
    raw = JSON.parse(stdout);
  } catch (e) {
    if (signal.aborted) throw e;
    throw new ToolError('Windows did not return the list of running programs.');
  }
  const cores = os.cpus().length;
  const gb = (n: number) => Number((n / 1024 ** 3).toFixed(1));
  const rows = raw.map((r) => ({
    name: r.n, cpu: Number(((r.c / cores) * 100).toFixed(1)), memoryMb: Math.round(r.m / 1024 ** 2), count: r.k,
    hasWindow: r.w, canClose: r.w && !PROTECTED.test(r.n) && SAFE_NAME.test(r.n),
  }));
  return {
    rows, total: raw.reduce((n, r) => n + r.k, 0), cpu: Math.min(100, Math.round(rows.reduce((n, r) => n + r.cpu, 0))),
    memoryUsedGb: gb(os.totalmem() - os.freemem()), memoryTotalGb: gb(os.totalmem()),
  };
}

export const busiest = (rows: ProcessRow[], by: 'cpu' | 'memory', limit: number) =>
  [...rows].sort((a, b) => (by === 'cpu' ? b.cpu - a.cpu : b.memoryMb - a.memoryMb)).slice(0, limit);

/** Refuses anything that is not an ordinary program name, before permission is even requested. */
export function closableName(input: string): string {
  const name = input.trim().replace(/\.exe$/i, '');
  if (!SAFE_NAME.test(name)) throw new ToolError('That is not a program name.');
  if (PROTECTED.test(name)) throw new ToolError(`${name} is part of Windows, security software or JARVIS itself, so I will not close it.`);
  return name;
}

/** Asks a program to close, exactly like its own X button, so it can still offer to save work. Never forces. */
export async function closeProgram(name: string, signal: AbortSignal) {
  const target = (await readProcesses(signal)).rows.find((r) => r.name.toLowerCase() === name.toLowerCase());
  if (!target) throw new ToolError(`${name} is not running.`);
  if (!target.canClose) throw new ToolError(`${name} has no window I can close politely, so I have left it alone.`);
  await run(path.join(SYSTEM32, 'taskkill.exe'), ['/IM', `${target.name}.exe`], { windowsHide: true, timeout: 10_000 }).catch(() => {});
  const still = (await readProcesses(signal)).rows.find((r) => r.name === target.name && r.hasWindow);
  return still ? { closed: false, note: `${target.name} is still open. It may be asking whether to save something.` } : { closed: true, name: target.name };
}
