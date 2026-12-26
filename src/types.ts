export type Phase = 'booting' | 'idle' | 'listening' | 'thinking' | 'tool' | 'speaking';
export interface Rect { x: number; y: number; w: number; h: number }
export interface Band { inner: number; outer: number }
export type Point = [number, number];

export interface InterfaceConfig {
  image: { src: string; width: number; height: number };
  colors: { line: string; text: string; hot: string; background: string };
  regions: Record<string, Rect>;
  live: Record<string, Rect>;
  rings: { rotating: Band; dotted: Band; outer: Band };
  paths: Record<string, Point[]>;
}

/** Live audio, read once per animation frame. */
export interface AudioSource {
  /** Loudness, 0 to 1. */
  level(): number;
  analyser: AnalyserNode | null;
}

export type { Panel } from '../server/tools/types.ts';
export type { BuildState } from '../server/builder.ts';
export interface PermissionRequest { id: number; kind: 'private' | 'action' | 'delete'; what: string; note: string }
