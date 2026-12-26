import buildProject from './build-project.ts';
import calculate from './calculate.ts';
import calendar from './calendar.ts';
import convertUnits from './convert-units.ts';
import createImage from './create-image.ts';
import email from './email.ts';
import lookAtScreen from './look-at-screen.ts';
import memory from './memory.ts';
import notes from './notes.ts';
import openWebsite from './open-website.ts';
import reminders from './reminders.ts';
import showDocument from './show-document.ts';
import systemStatus from './system-status.ts';
import taskManager from './task-manager.ts';
import time from './time.ts';
import todos from './todos.ts';
import weather from './weather.ts';
import webSearch from './web-search.ts';
import type { Args, Property, Tool } from './types.ts';
import { ToolError } from './types.ts';

/** To add a tool: create a file beside this one, import it and add it here. */
export const TOOLS: Tool[] = [time, weather, reminders, notes, todos, calculate, convertUnits, openWebsite, systemStatus, memory,
  webSearch, showDocument, taskManager, lookAtScreen, createImage, email, calendar, buildProject];

export const toolByName = (name: string) => TOOLS.find((t) => t.name === name);

/** The tools worth offering for this conversation. */
export const toolDefinitions = (recent?: string) => TOOLS.filter((t) => !t.when || recent === undefined || t.when.test(recent)).map((t) => ({
  type: 'function',
  function: {
    name: t.name,
    description: t.description,
    parameters: { type: 'object', properties: t.properties, required: t.required ?? [] },
  },
}));

/** Checks model-written arguments against the tool's schema. Nothing unvalidated reaches a tool. */
export function validateArgs(tool: Tool, json: string): Args {
  let raw: unknown;
  try {
    raw = JSON.parse(json || '{}');
  } catch {
    throw new ToolError('The arguments were not valid JSON.');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new ToolError('The arguments must be an object.');
  const out: Args = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!Object.hasOwn(tool.properties, key)) throw new ToolError(`Unknown argument "${key}".`);
    if (value === null || value === undefined) continue;
    out[key] = check(key, value, tool.properties[key]!);
  }
  for (const key of tool.required ?? []) if (out[key] === undefined) throw new ToolError(`"${key}" is required.`);
  return out;
}

function check(key: string, value: unknown, p: Property) {
  if (p.type === 'string') {
    if (typeof value !== 'string') throw new ToolError(`"${key}" must be text.`);
    if (value.length > (p.maxLength ?? 1000)) throw new ToolError(`"${key}" is too long.`);
    if (p.enum && !p.enum.includes(value)) throw new ToolError(`"${key}" must be one of: ${p.enum.join(', ')}.`);
    return value;
  }
  if (p.type === 'boolean') {
    if (typeof value !== 'boolean') throw new ToolError(`"${key}" must be true or false.`);
    return value;
  }
  const n = typeof value === 'string' && value.trim() ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new ToolError(`"${key}" must be a number.`);
  if (p.type === 'integer' && !Number.isInteger(n)) throw new ToolError(`"${key}" must be a whole number.`);
  if (p.minimum !== undefined && n < p.minimum) throw new ToolError(`"${key}" must be at least ${p.minimum}.`);
  if (p.maximum !== undefined && n > p.maximum) throw new ToolError(`"${key}" must be at most ${p.maximum}.`);
  return n;
}
