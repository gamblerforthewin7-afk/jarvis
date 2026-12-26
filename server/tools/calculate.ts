import { ToolError, defineTool, text } from './types.ts';

const FUNCTIONS: Record<string, (x: number) => number> = {
  sqrt: Math.sqrt, cbrt: Math.cbrt, abs: Math.abs, round: Math.round, floor: Math.floor, ceil: Math.ceil,
  ln: Math.log, log: Math.log10, exp: Math.exp, sin: Math.sin, cos: Math.cos, tan: Math.tan,
  asin: Math.asin, acos: Math.acos, atan: Math.atan, rad: (d) => (d * Math.PI) / 180,
};
const CONSTANTS: Record<string, number> = { pi: Math.PI, e: Math.E };
const startsOperand = (t?: string) => t !== undefined && /^[\d.a-z(]/.test(t);

/** A small recursive-descent parser. Model output is never evaluated as code. */
export function evaluate(source: string): number {
  const src = source.toLowerCase()
    .replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-').replace(/\*\*/g, '^')
    .replace(/(\d),(?=\d{3}(?!\d))/g, '$1');
  const tokens = src.match(/\d+\.?\d*(?:e[+-]?\d+)?|\.\d+|[a-z]+|\S/g) ?? [];
  let i = 0;
  let depth = 0;
  const eat = (t: string) => tokens[i] === t && ++i > 0;
  const fail = (): never => { throw new ToolError(`I could not read the expression "${source}".`); };

  function sum(): number {
    let v = product();
    for (;;) {
      if (eat('+')) v += product();
      else if (eat('-')) v -= product();
      else return v;
    }
  }
  function product(): number {
    let v = unary();
    for (;;) {
      if (eat('*')) v *= unary();
      else if (eat('/')) v /= unary();
      else if (eat('%')) v %= unary(); // Only a remainder reaches here; percentages are taken in unary().
      else return v;
    }
  }
  function unary(): number {
    if (++depth > 200) fail();
    try {
      if (eat('-')) return -unary();
      if (eat('+')) return unary();
      let v = atom();
      while (tokens[i] === '%' && !startsOperand(tokens[i + 1])) { i++; v /= 100; }
      return eat('^') ? v ** unary() : v;
    } finally {
      depth--;
    }
  }
  function atom(): number {
    const t = tokens[i++];
    if (t === undefined) return fail();
    if (/^\.?\d/.test(t)) return Number(t);
    if (t === '(') return closed();
    if (Object.hasOwn(CONSTANTS, t)) return CONSTANTS[t]!;
    if (Object.hasOwn(FUNCTIONS, t) && eat('(')) return FUNCTIONS[t]!(closed());
    return fail();
  }
  function closed(): number {
    const v = sum();
    if (!eat(')')) fail();
    return v;
  }
  const value = sum();
  if (i !== tokens.length) fail();
  if (!Number.isFinite(value)) throw new ToolError('That has no finite answer.');
  return Number(value.toPrecision(12));
}

export default defineTool({
  name: 'calculate',
  description: 'Exact arithmetic. Supports + - * / ^ %, brackets, sqrt, log, ln, trig in radians, rad(), pi. "15% * 80" works.',
  region: 'waveform',
  when: /\d|percent|plus|minus|times|divide|multipl|square|root|\bsum\b|total|average|calculat|how (?:much|many)|half|double/i,
  properties: { expression: { type: 'string', maxLength: 300 } },
  required: ['expression'],
  run: (args) => ({ result: evaluate(text(args, 'expression')) }),
});
