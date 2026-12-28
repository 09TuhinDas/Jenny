/** Checks X-Twilio-Signature: base64 HMAC-SHA1 over the URL plus every parameter, sorted by name. */
export async function validSignature(token: string, url: string, params: Record<string, string>, signature: string) {
  const data = url + Object.keys(params).sort().map((key) => key + params[key]).join('')
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', encoder.encode(token), { name: 'HMAC', hash: 'SHA-1' }, false, ['verify'])
  try {
    const given = Uint8Array.from(atob(signature), (ch) => ch.charCodeAt(0))
    return await crypto.subtle.verify('HMAC', key, given, encoder.encode(data))
  } catch {
    return false // not base64
  }
}

/** 555-0100 to 555-0199 are reserved for fiction, so the simulator uses them and nothing is ever sent to them. */
export const isTestNumber = (number: string) => /^\+1\d{3}55501\d{2}$/.test(number)

export const isSimulating = (env: Env) => String(env.SIMULATE) !== 'false'

/** The only place a text leaves the app. Returns the message SID, or throws if Twilio didn't accept it. */
export async function sendSms(env: Env, from: string | null, to: string, body: string): Promise<string> {
  if (isSimulating(env) || isTestNumber(to)) return `SIM${crypto.randomUUID()}`
  if (!from || !env.TWILIO_ACCOUNT_SID || !env.TWILIO_AUTH_TOKEN) throw new Error('Twilio is not set up for this client')
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Messages.json`, {
    method: 'POST',
    headers: { Authorization: `Basic ${btoa(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`)}` },
    body: new URLSearchParams({
      From: from,
      To: to,
      Body: body,
      // Twilio needs a public address, so local runs go without delivery tracking.
      ...(env.APP_URL.startsWith('https:') && { StatusCallback: `${env.APP_URL}/twilio/status` }),
    }),
    signal: AbortSignal.timeout(8000),
  })
  const result = await res.json<{ sid?: string; code?: number }>().catch(() => null)
  if (!res.ok || !result?.sid) throw new Error(`Twilio refused the text (HTTP ${res.status}, code ${result?.code ?? 'none'})`)
  return result.sid
}
