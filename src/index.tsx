import { type Context, Hono } from 'hono'
import { csrf } from 'hono/csrf'
import { html } from 'hono/html'
import { secureHeaders } from 'hono/secure-headers'
import type { JSX } from 'hono/jsx/jsx-runtime'
import { login, logout, requireAdmin } from './auth'
import { CHECKLIST, type Form, NEW_CLIENT, getClient, listClients, parseClient, saveClient, toForm } from './clients'
import { ClientPage, ClientsPage, LoginPage, NewClientPage, PrivacyPage, SmsTermsPage } from './views'

const app = new Hono<{ Bindings: Env }>()

app.use(
  secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'none'"],
      styleSrc: ["'unsafe-inline'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      baseUri: ["'none'"],
    },
  }),
)

const page = (c: Context, body: JSX.Element, status: 200 | 400 | 401 | 409 | 429 = 200) =>
  c.html(html`<!doctype html>${body}`, status)

app.get('/privacy', (c) => page(c, <PrivacyPage email={c.env.CONTACT_EMAIL} />))
app.get('/sms-terms', (c) => page(c, <SmsTermsPage email={c.env.CONTACT_EMAIL} />))

app.use('/admin/*', csrf(), requireAdmin)

app.get('/admin/login', (c) => page(c, <LoginPage />))
app.post('/admin/login', async (c) => {
  const { password } = await c.req.parseBody()
  const failed = await login(c, String(password ?? ''))
  return failed ? page(c, <LoginPage error={failed.error} />, failed.status) : c.redirect('/admin')
})
app.post('/admin/logout', (c) => {
  logout(c)
  return c.redirect('/admin/login')
})

app.get('/admin', async (c) => page(c, <ClientsPage clients={await listClients(c.env.DB)} />))

const TAKEN = { twilio_number: 'Another client already uses this number.' }

app.get('/admin/clients/new', (c) => page(c, <NewClientPage form={NEW_CLIENT} errors={{}} />))
app.post('/admin/clients/new', async (c) => {
  const form = (await c.req.parseBody()) as Form
  const { client, errors } = parseClient(form)
  if (Object.keys(errors).length) return page(c, <NewClientPage form={form} errors={errors} />, 400)
  const id = await saveClient(c.env.DB, client)
  return id ? c.redirect(`/admin/clients/${id}`) : page(c, <NewClientPage form={form} errors={TAKEN} />, 409)
})

app.get('/admin/clients/:id{[0-9]+}', async (c) => {
  const client = await getClient(c.env.DB, c.req.param('id'))
  return client ? page(c, <ClientPage client={client} form={toForm(client)} errors={{}} />) : c.notFound()
})
app.post('/admin/clients/:id{[0-9]+}', async (c) => {
  const id = c.req.param('id')
  const current = await getClient(c.env.DB, id)
  if (!current) return c.notFound()
  const form = (await c.req.parseBody()) as Form
  const { client, errors } = parseClient(form)
  if (Object.keys(errors).length) return page(c, <ClientPage client={current} form={form} errors={errors} />, 400)
  return (await saveClient(c.env.DB, client, id))
    ? c.redirect(`/admin/clients/${id}`)
    : page(c, <ClientPage client={current} form={form} errors={TAKEN} />, 409)
})

app.post('/admin/clients/:id{[0-9]+}/:action{pause|resume}', async (c) => {
  const { id, action } = c.req.param()
  await c.env.DB.prepare('UPDATE clients SET active = ? WHERE id = ?').bind(action === 'resume' ? 1 : 0, id).run()
  return c.redirect(`/admin/clients/${id}`)
})

app.post('/admin/clients/:id{[0-9]+}/checklist', async (c) => {
  const id = c.req.param('id')
  const ticked = (await c.req.formData()).getAll('done')
  const done = Object.keys(CHECKLIST).filter((key) => ticked.includes(key))
  await c.env.DB.prepare('UPDATE clients SET checklist = ? WHERE id = ?').bind(JSON.stringify(done), id).run()
  return c.redirect(`/admin/clients/${id}`)
})

app.post('/admin/clients/:id{[0-9]+}/delete', async (c) => {
  const client = await getClient(c.env.DB, c.req.param('id'))
  if (!client) return c.notFound()
  try {
    await c.env.DB.prepare('DELETE FROM clients WHERE id = ?').bind(client.id).run()
  } catch (e) {
    if (!String(e).includes('FOREIGN KEY constraint failed')) throw e
    const notice = 'This client has calls or conversations, so it was not deleted. Pause it instead.'
    return page(c, <ClientPage client={client} form={toForm(client)} errors={{}} notice={notice} />, 409)
  }
  return c.redirect('/admin')
})

export default app
