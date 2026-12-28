const encoder = new TextEncoder()
const hmacKey = (env: Env) =>
  crypto.subtle.importKey('raw', encoder.encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (ch) => ch.charCodeAt(0))

const LINK_SECONDS = 72 * 3600

/** Signed link token, valid for 72 hours. `purpose` stops a token for one kind of link working on another. */
export async function makeToken(env: Env, purpose: 'confirm' | 'google', id: number) {
  const payload = `${id}.${Math.floor(Date.now() / 1000) + LINK_SECONDS}`
  const signature = await crypto.subtle.sign('HMAC', await hmacKey(env), encoder.encode(`${purpose}.${payload}`))
  return `${payload}.${toBase64(new Uint8Array(signature)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '')}`
}

/** Returns the id, or null if the token is forged, expired or for something else. */
export async function readToken(env: Env, purpose: 'confirm' | 'google', token: string): Promise<string | null> {
  const [id, expires, signature] = token.split('.')
  if (!signature || Number(expires) < Date.now() / 1000) return null
  try {
    const given = fromBase64(signature.replace(/-/g, '+').replace(/_/g, '/'))
    const data = encoder.encode(`${purpose}.${id}.${expires}`)
    return (await crypto.subtle.verify('HMAC', await hmacKey(env), given, data)) ? id : null
  } catch {
    return null
  }
}

const aesKey = (env: Env) => {
  if (!env.TOKEN_ENC_KEY) throw new Error('TOKEN_ENC_KEY is not set')
  return crypto.subtle.importKey('raw', fromBase64(env.TOKEN_ENC_KEY), 'AES-GCM', false, ['encrypt', 'decrypt'])
}
export async function encrypt(env: Env, text: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(env), encoder.encode(text))
  return `${toBase64(iv)}.${toBase64(new Uint8Array(data))}`
}
export async function decrypt(env: Env, stored: string) {
  const [iv, data] = stored.split('.').map(fromBase64)
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, await aesKey(env), data))
}
