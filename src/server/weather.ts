import { DateTime } from 'luxon'
import type { Weather } from '../shared/types.ts'
import { type Ctx, HttpError, getSettings } from './context.ts'

const FRESH = 15 * 60_000
const STALE = 3 * 60 * 60_000

/** Open-Meteo needs no account or key. It is sent the hub's rounded location and nothing else. */
export function createWeather({ db, hub, now }: Pick<Ctx, 'db' | 'hub' | 'now'>, fetcher: typeof fetch) {
  let cache: { key: string; at: number; data: any } | null = null
  let nextTry = 0
  let loading = false

  const load = async (url: string) => {
    const res = await fetcher(url, { signal: AbortSignal.timeout(8_000) })
    if (!res.ok) throw new Error(`Open-Meteo returned ${res.status}`)
    return await res.json() as any
  }

  async function refresh(key: string, lat: number, lon: number): Promise<void> {
    loading = true
    try {
      const data = await load(`https://api.open-meteo.com/v1/forecast?${new URLSearchParams({
        latitude: lat.toFixed(2), longitude: lon.toFixed(2), current: 'temperature_2m,weather_code',
        hourly: 'temperature_2m,precipitation_probability,weather_code', daily: 'temperature_2m_max,temperature_2m_min',
        forecast_days: '2', timezone: 'UTC', timeformat: 'unixtime',
      })}`)
      cache = { key, at: now().getTime(), data }
      hub.publish('home')
    } catch {
      nextTry = now().getTime() + 60_000
    } finally {
      loading = false
    }
  }

  return {
    /** Never waits on the network: returns what we have and announces when newer data arrives. */
    current(): Weather | null {
      const { lat, lon, place } = getSettings(db)
      if (lat === null || lon === null) return null
      const key = `${lat},${lon}`
      const at = now().getTime()
      const age = cache?.key === key ? at - cache.at : Infinity
      if (age > FRESH && !loading && (at > nextTry || cache?.key !== key)) void refresh(key, lat, lon)
      if (!cache || age > STALE) return null
      const { current, hourly, daily } = cache.data
      const hours = (hourly.time as number[]).map((t, i) => ({
        time: DateTime.fromSeconds(t, { zone: 'utc' }).toISO()!, temp: Math.round(hourly.temperature_2m[i]),
        rain: hourly.precipitation_probability[i] ?? 0, code: hourly.weather_code[i],
      })).filter((h) => Date.parse(h.time) > at).slice(0, 3)
      return {
        place: place ?? '', temp: Math.round(current.temperature_2m), code: current.weather_code, hours,
        high: Math.round(daily.temperature_2m_max[0]), low: Math.round(daily.temperature_2m_min[0]), fetchedAt: new Date(cache.at).toISOString(),
      }
    },

    async search(name: string) {
      try {
        const data = await load(`https://geocoding-api.open-meteo.com/v1/search?${new URLSearchParams({ name, count: '6', language: 'en' })}`)
        return (data.results ?? []).map((r: any) => ({ place: r.name, region: [r.admin2 ?? r.admin1, r.country].filter(Boolean).join(', '), lat: r.latitude, lon: r.longitude }))
      } catch {
        throw new HttpError(502, 'Could not look up that place. Check the server’s internet connection.')
      }
    },
  }
}
