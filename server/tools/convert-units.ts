import { ToolError, defineTool, text } from './types.ts';

/** Every unit as a multiple of its group's base unit. */
const GROUPS: Record<string, number>[] = [
  { mm: 0.001, cm: 0.01, m: 1, km: 1000, inch: 0.0254, foot: 0.3048, yard: 0.9144, mile: 1609.344, 'nautical mile': 1852 },
  { mg: 1e-6, g: 0.001, kg: 1, tonne: 1000, ounce: 0.028349523125, pound: 0.45359237, stone: 6.35029318 },
  { ml: 0.001, l: 1, 'cubic metre': 1000, teaspoon: 0.00492892159375, tablespoon: 0.01478676478125, cup: 0.2365882365,
    'fluid ounce': 0.0295735295625, pint: 0.473176473, quart: 0.946352946, gallon: 3.785411784, 'imperial pint': 0.56826125, 'imperial gallon': 4.54609 },
  { 'm/s': 1, 'km/h': 1 / 3.6, mph: 0.44704, knot: 1852 / 3600 },
  { 'sq m': 1, 'sq km': 1e6, 'sq ft': 0.09290304, acre: 4046.8564224, hectare: 1e4, 'sq mile': 2589988.110336 },
  { ms: 0.001, second: 1, minute: 60, hour: 3600, day: 86400, week: 604800, year: 31557600 },
  { byte: 1, kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3, tib: 1024 ** 4 },
  { joule: 1, kj: 1000, calorie: 4.184, kcal: 4184, kwh: 3.6e6 },
  { pa: 1, kpa: 1000, bar: 1e5, psi: 6894.757293168, atm: 101325 },
  { watt: 1, kw: 1000, hp: 745.69987158227 },
];
const ALIASES: Record<string, string> = {
  millimetre: 'mm', centimetre: 'cm', metre: 'm', kilometre: 'km', in: 'inch', '"': 'inch', ft: 'foot', feet: 'foot', "'": 'foot', yd: 'yard', mi: 'mile', nmi: 'nautical mile',
  milligram: 'mg', gram: 'g', kilogram: 'kg', kilo: 'kg', t: 'tonne', 'metric ton': 'tonne', oz: 'ounce', lb: 'pound', st: 'stone',
  millilitre: 'ml', litre: 'l', tsp: 'teaspoon', tbsp: 'tablespoon', 'fl oz': 'fluid ounce', gal: 'gallon', pt: 'pint', qt: 'quart',
  kmh: 'km/h', kph: 'km/h', 'kilometre per hour': 'km/h', 'mile per hour': 'mph', 'metre per second': 'm/s', kt: 'knot',
  m2: 'sq m', 'square metre': 'sq m', km2: 'sq km', 'square kilometre': 'sq km', ft2: 'sq ft', 'square foot': 'sq ft', 'square feet': 'sq ft', ha: 'hectare', 'square mile': 'sq mile',
  millisecond: 'ms', s: 'second', sec: 'second', min: 'minute', h: 'hour', hr: 'hour', b: 'byte', kilobyte: 'kb', megabyte: 'mb', gigabyte: 'gb', terabyte: 'tb',
  j: 'joule', kilojoule: 'kj', cal: 'calorie', kilocalorie: 'kcal', 'kilowatt hour': 'kwh', w: 'watt', kilowatt: 'kw', horsepower: 'hp',
  c: 'celsius', '°c': 'celsius', centigrade: 'celsius', f: 'fahrenheit', '°f': 'fahrenheit', k: 'kelvin',
};
const TEMPERATURES: Record<string, [(x: number) => number, (c: number) => number]> = {
  celsius: [(x) => x, (c) => c],
  fahrenheit: [(x) => ((x - 32) * 5) / 9, (c) => (c * 9) / 5 + 32],
  kelvin: [(x) => x - 273.15, (c) => c + 273.15],
};
const known = (u: string) => Object.hasOwn(TEMPERATURES, u) || GROUPS.some((g) => Object.hasOwn(g, u));

function normalise(input: string): string {
  const u = input.toLowerCase().trim().replace(/^degrees? /, '').replace(/liter/g, 'litre').replace(/meter/g, 'metre');
  for (const form of [u, u.replace(/s\b/g, ''), u.replace(/es\b/g, '')]) {
    const name = Object.hasOwn(ALIASES, form) ? ALIASES[form]! : form;
    if (known(name)) return name;
  }
  throw new ToolError(`I do not know the unit "${input}".`);
}

export function convert(value: number, from: string, to: string): number {
  const a = normalise(from);
  const b = normalise(to);
  let result: number;
  if (Object.hasOwn(TEMPERATURES, a) && Object.hasOwn(TEMPERATURES, b)) {
    result = TEMPERATURES[b]![1](TEMPERATURES[a]![0](value));
  } else {
    const group = GROUPS.find((g) => Object.hasOwn(g, a) && Object.hasOwn(g, b));
    if (!group) throw new ToolError(`${from} and ${to} measure different things.`);
    result = (value * group[a]!) / group[b]!;
  }
  return Number(result.toPrecision(8));
}

export default defineTool({
  name: 'convert_units',
  description: 'Convert length, mass, volume, speed, area, time, data, energy, pressure, power or temperature. Not currency.',
  region: 'waveform',
  when: /\d|convert|how many|\bin (?:miles|kilomet|met|feet|inch|pounds|kilo|gram|celsius|fahrenheit|lit|gallon|ounce)/i,
  properties: { value: { type: 'number' }, from: { type: 'string', maxLength: 40 }, to: { type: 'string', maxLength: 40 } },
  required: ['value', 'from', 'to'],
  run: (args) => ({ result: convert(Number(args.value), text(args, 'from'), text(args, 'to')), unit: args.to }),
});
