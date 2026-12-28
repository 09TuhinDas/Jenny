import type { Context } from 'hono'
import { html } from 'hono/html'
import type { JSX } from 'hono/jsx/jsx-runtime'

type Status = 200 | 400 | 401 | 404 | 409 | 410 | 429 | 500 | 502
export const page = (c: Context, body: JSX.Element, status: Status = 200) => c.html(html`<!doctype html>${body}`, status)

export const spokenLine = (texted: boolean) =>
  texted ? "Sorry we missed your call. We're texting you right now." : 'Sorry we missed your call. Please try us again later.'
