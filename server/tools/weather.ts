import { ToolError, defineTool, text } from './types.ts';

const CODES: Record<number, string> = {
  0: 'clear sky', 1: 'mainly clear', 2: 'partly cloudy', 3: 'overcast', 45: 'fog', 48: 'freezing fog',
  51: 'light drizzle', 53: 'drizzle', 55: 'heavy drizzle', 56: 'freezing drizzle', 57: 'heavy freezing drizzle',
  61: 'light rain', 63: 'rain', 65: 'heavy rain', 66: 'freezing rain', 67: 'heavy freezing rain',
  71: 'light snow', 73: 'snow', 75: 'heavy snow', 77: 'snow grains', 80: 'light showers', 81: 'showers',
  82: 'violent showers', 85: 'light snow showers', 86: 'heavy snow showers', 95: 'thunderstorm',
  96: 'thunderstorm with hail', 99: 'thunderstorm with heavy hail',
};
const describe = (code: number) => CODES[code] ?? 'unclear conditions';

async function get(url: string, signal: AbortSignal) {
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) });
  } catch (e) {
    if (signal.aborted) throw e;
    throw new ToolError('The weather service could not be reached.');
  }
  if (!res.ok) throw new ToolError(`The weather service returned an error (${res.status}).`);
  return res.json() as Promise<any>;
}

export default defineTool({
  name: 'get_weather',
  description: 'Current weather and a forecast for a city. If the city is unknown, ask or check memory.',
  region: 'globe',
  when: /weather|rain|snow|wind|sunny|cloud|storm|forecast|temperature|\bhot\b|\bcold\b|warm|umbrella|coat|jacket|humid|outside|degrees/i,
  properties: {
    city: { type: 'string', maxLength: 100 },
    days: { type: 'integer', description: 'Forecast days including today', minimum: 1, maximum: 7 },
  },
  required: ['city'],
  async run(args, { signal }) {
    const city = text(args, 'city');
    // The geocoder matches bare names only, so "Paris, France" is looked up as "Paris" and then filtered.
    const [name, ...rest] = city.split(',').map((s) => s.trim());
    const geo = await get(`https://geocoding-api.open-meteo.com/v1/search?count=10&language=en&name=${encodeURIComponent(name!)}`, signal);
    const hits: any[] = geo.results ?? [];
    const place = hits.find((h) => rest.length && rest.every((r) =>
      [h.country, h.country_code, h.admin1].some((v) => v?.toLowerCase() === r.toLowerCase()))) ?? hits[0];
    if (!place) throw new ToolError(`No place called "${city}" was found.`);
    const w = await get(
      `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&timezone=auto&forecast_days=${args.days ?? 1}` +
        '&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m' +
        '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max', signal);
    return {
      place: [place.name, place.admin1, place.country].filter(Boolean).join(', '),
      now: {
        conditions: describe(w.current.weather_code),
        temperature_c: Math.round(w.current.temperature_2m),
        feels_like_c: Math.round(w.current.apparent_temperature),
        humidity_percent: w.current.relative_humidity_2m,
        wind_kmh: Math.round(w.current.wind_speed_10m),
      },
      forecast: w.daily.time.map((date: string, i: number) => ({
        date,
        conditions: describe(w.daily.weather_code[i]),
        high_c: Math.round(w.daily.temperature_2m_max[i]),
        low_c: Math.round(w.daily.temperature_2m_min[i]),
        rain_chance_percent: w.daily.precipitation_probability_max[i],
      })),
    };
  },
});
