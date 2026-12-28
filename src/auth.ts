import type { Context, MiddlewareHandler } from 'hono'
import { deleteCookie, getSignedCookie, setSignedCookie } from 'hono/cookie'

type Ctx = Context<{ Bindings: Env }>

const COOKIE = 'session'
const SESSION_SECONDS = 7 * 24 * 60 * 60
const MAX_ATTEMPTS = 5
const WINDOW_SECONDS = 15 * 60

// Safari drops Secure cookies on http://localhost, so local development goes without.
const isLocal = (c: Ctx) => ['localhost', '127.0.0.1'].includes(new URL(c.req.url).hostname)
const prefix = (c: Ctx) => (isLocal(c) ? undefined : 'host')

const sha256 = (s: string) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))

export const requireAdmin: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  // An unset password would otherwise match an empty one.
  if (!c.env.ADMIN_PASSWORD || !c.env.SESSION_SECRET) {
    return c.text('ADMIN_PASSWORD and SESSION_SECRET must be set', 500)
  }
  if (c.req.path === '/admin/login') return next()
  const expires = await getSignedCookie(c, c.env.SESSION_SECRET, COOKIE, prefix(c))
  if (!expires || Number(expires) < Date.now()) return c.redirect('/admin/login')
  await next()
  c.header('Cache-Control', 'no-store')
}

/** Checks the password and starts a session. Returns an error message, or null on success. */
export async function login(c: Ctx, password: string): Promise<{ error: string; status: 401 | 429 } | null> {
  const ip = c.req.header('CF-Connecting-IP') ?? 'local'
  // Record the attempt before checking it, so parallel guesses can't slip under the limit.
  const [, , count] = await c.env.DB.batch<{ n: number }>([
    c.env.DB.prepare('DELETE FROM login_attempts WHERE at <= unixepoch() - ?').bind(WINDOW_SECONDS),
    c.env.DB.prepare('INSERT INTO login_attempts (ip) VALUES (?)').bind(ip),
    c.env.DB.prepare('SELECT count(*) AS n FROM login_attempts WHERE ip = ?').bind(ip),
  ])
  if (count.results[0].n > MAX_ATTEMPTS) {
    return { error: 'Too many attempts. Try again in 15 minutes.', status: 429 }
  }
  if (!crypto.subtle.timingSafeEqual(await sha256(password), await sha256(c.env.ADMIN_PASSWORD))) {
    return { error: 'Wrong password.', status: 401 }
  }
  await c.env.DB.prepare('DELETE FROM login_attempts WHERE ip = ?').bind(ip).run()
  await setSignedCookie(c, COOKIE, String(Date.now() + SESSION_SECONDS * 1000), c.env.SESSION_SECRET, {
    prefix: prefix(c),
    path: '/',
    secure: !isLocal(c),
    httpOnly: true,
    sameSite: 'Strict',
    maxAge: SESSION_SECONDS,
  })
  return null
}

export function logout(c: Ctx) {
  deleteCookie(c, COOKIE, { prefix: prefix(c), path: '/', secure: !isLocal(c) })
}
