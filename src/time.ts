import { DAYS } from './clients'

const formatters = new Map<string, Intl.DateTimeFormat>()

/** Wall-clock parts of a unix time in a timezone. */
export function local(ts: number, tz: string) {
  let format = formatters.get(tz)
  if (!format) {
    format = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
    formatters.set(tz, format)
  }
  const p = Object.fromEntries(format.formatToParts(ts * 1000).map((part) => [part.type, part.value]))
  const date = `${p.year}-${p.month}-${p.day}`
  return { date, time: `${p.hour}:${p.minute}`, hour: Number(p.hour), day: DAYS[(new Date(date).getUTCDay() + 6) % 7] }
}

/** Unix time of a wall-clock date ("2026-12-29") and time ("08:00") in a timezone. */
export function toUnix(date: string, time: string, tz: string): number {
  const wanted = Date.parse(`${date}T${time}:00Z`) / 1000
  let guess = wanted
  // The second pass corrects guesses that landed on the other side of a clock change.
  for (let i = 0; i < 2; i++) {
    const got = local(guess, tz)
    guess += wanted - Date.parse(`${got.date}T${got.time}:00Z`) / 1000
  }
  return guess
}

export const addDays = (date: string, days: number) =>
  new Date(Date.parse(date) + days * 86400_000).toISOString().slice(0, 10)

/** The first moment at or after `ts` when follow-ups may be sent: 8am to 9pm local. */
export function nextTextingTime(ts: number, tz: string): number {
  const { date, hour } = local(ts, tz)
  if (hour < 8) return toUnix(date, '08:00', tz)
  if (hour >= 21) return toUnix(addDays(date, 1), '08:00', tz)
  return ts
}

export const formatWhen = (ts: number, tz: string) => {
  const date = new Date(ts * 1000)
  const day = date.toLocaleDateString('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric' })
  // Newer ICU data puts a narrow space before AM/PM, which would double the price of a text.
  const time = date.toLocaleTimeString('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).replace(/\s/g, ' ')
  return `${day} at ${time}`
}

export const now = () => Math.floor(Date.now() / 1000)
