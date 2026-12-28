import type { PropsWithChildren } from 'hono/jsx'

const CSS = `
:root { color-scheme: light; --ink: #14323b; --quiet: #48626a; --mist: #edf2f3; --line: #c5d3d6; --pilot: #1a56b8; --flame: #b93a0a; --good: #17694a; }
* { box-sizing: border-box; }
body { margin: 0; background: #fff; color: var(--ink); font: 1rem/1.55 "Segoe UI Variable Text", "Segoe UI", "Avenir Next", Avenir, Roboto, sans-serif; }
h1 { font-size: 1.75rem; line-height: 1.2; font-weight: 650; letter-spacing: -.015em; margin: 0 0 1.25rem; text-wrap: balance; }
h2 { font-size: 1.15rem; line-height: 1.3; font-weight: 650; margin: 2rem 0 .6rem; }
p, ul, ol { margin: 0 0 1rem; }
a { color: var(--pilot); text-underline-offset: .15em; }
:focus-visible { outline: 3px solid var(--pilot); outline-offset: 2px; }
code { font-size: .875rem; overflow-wrap: anywhere; background: var(--mist); padding: .1rem .3rem; border-radius: 3px; }

.bar { background: var(--ink); color: #fff; }
.bar > div { max-width: 70rem; margin: 0 auto; padding: .7rem 1.25rem; display: flex; flex-wrap: wrap; gap: .4rem 1.5rem; align-items: center; }
.bar a { color: #fff; text-decoration: none; padding: .25rem 0; }
.bar a:hover { text-decoration: underline; }
.bar a[aria-current] { box-shadow: inset 0 -3px #f08a4b; }
.bar strong { font-size: 1.1rem; margin-right: .5rem; }
.bar form { margin-left: auto; }
.bar button { background: none; border-color: #ffffff66; color: #fff; padding: .25rem .75rem; }
.bar :focus-visible { outline-color: #fff; }
main { max-width: 70rem; margin: 0 auto; padding: 2rem 1.25rem 4rem; }
main.narrow { max-width: 42rem; }

label { display: block; font-weight: 600; margin: 1rem 0 .3rem; }
label.check { font-weight: 400; margin: .5rem 0; display: flex; gap: .6rem; align-items: baseline; }
input:not([type=checkbox]), select, textarea { font: inherit; color: inherit; width: 100%; padding: .55rem .65rem; border: 1px solid #7d959c; border-radius: 4px; background: #fff; }
[aria-invalid] { border-color: var(--flame) !important; }
button, .button { font: inherit; font-weight: 600; display: inline-block; padding: .55rem 1.1rem; border: 1px solid #7d959c; border-radius: 4px; background: #fff; color: var(--ink); cursor: pointer; text-decoration: none; }
button:hover, .button:hover { border-color: var(--ink); }
button.main { background: var(--pilot); border-color: var(--pilot); color: #fff; }
button.main:hover { background: #134391; }
button.risk { color: var(--flame); border-color: var(--flame); }
fieldset { border: 0; border-top: 1px solid var(--line); margin: 0 0 2rem; padding: 0; min-width: 0; }
legend { font-size: 1.15rem; font-weight: 650; padding: 0 .75rem 0 0; }
.hours { display: grid; grid-template-columns: 2.5rem 1fr 1fr; gap: .5rem; align-items: center; margin-top: .5rem; }
.pair { display: grid; gap: 0 1.25rem; }
.actions { display: flex; flex-wrap: wrap; gap: .75rem; align-items: center; margin: 1rem 0; }
.actions form { margin: 0; }

.hint { font-size: .9rem; color: var(--quiet); margin: .25rem 0; }
.error { color: var(--flame); font-weight: 600; margin: .3rem 0; }
.notice { background: var(--mist); border-left: 5px solid var(--ink); padding: .7rem 1rem; margin: 0 0 1.25rem; }
.notice.bad { border-color: var(--flame); }
.notice.good { border-color: var(--good); }
.notice > :last-child { margin-bottom: 0; }

.scroll { overflow-x: auto; margin-bottom: 1.25rem; }
td code { white-space: nowrap; }
table { width: 100%; border-collapse: collapse; }
th { text-align: left; font-size: .9rem; font-weight: 600; color: var(--quiet); }
th, td { padding: .65rem .75rem .65rem 0; border-bottom: 1px solid var(--line); vertical-align: top; }
.num { text-align: right; font-variant-numeric: tabular-nums; }
dl { display: grid; grid-template-columns: max-content 1fr; gap: .35rem 1.25rem; margin: 0 0 1.5rem; }
dt { color: var(--quiet); }
dd { margin: 0; overflow-wrap: anywhere; }

.split { display: grid; gap: 2.5rem; }
.split > * { min-width: 0; }
aside h2:first-child { margin-top: 0; }

.thread { list-style: none; margin: 0 0 1.5rem; padding: 0; display: flex; flex-direction: column; gap: .9rem; }
.thread > li { max-width: 34rem; }
.thread p { margin: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
.in .bubble, .out .bubble { padding: .6rem .9rem; border-radius: 16px; width: fit-content; }
.in .bubble { background: var(--mist); border-bottom-left-radius: 3px; }
.out { align-self: flex-end; }
.out .bubble { background: var(--pilot); color: #fff; border-bottom-right-radius: 3px; margin-left: auto; }
.out .hint { text-align: right; }
.thread .hint { margin: .2rem .25rem 0; }
.event { align-self: stretch; max-width: none !important; border-left: 5px solid #f08a4b; padding: .15rem 0 .15rem .9rem; }
.event.done { border-color: var(--good); }
.event summary { cursor: pointer; }

@media (min-width: 40rem) { .pair { grid-template-columns: 1fr 1fr; } }
@media (min-width: 60rem) { .split { grid-template-columns: minmax(0, 1fr) 21rem; gap: 4rem; } }
`

type LayoutProps = PropsWithChildren<{ title: string; heading?: string; nav?: 'clients' | 'simulator' | 'setup'; wide?: boolean }>

/** `nav` marks an admin page. */
export const Layout = ({ title, heading, nav, wide, children }: LayoutProps) => (
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>{`${title} | Jenisys`}</title>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
    </head>
    <body>
      <header class="bar">
        <div>
          <strong>Jenisys</strong>
          {nav && (
            <>
              <a href="/admin" aria-current={nav === 'clients' ? 'page' : undefined}>Clients</a>
              <a href="/admin/simulate" aria-current={nav === 'simulator' ? 'page' : undefined}>Simulator</a>
              <a href="/admin/setup" aria-current={nav === 'setup' ? 'page' : undefined}>Setup</a>
              <form method="post" action="/admin/logout"><button>Log out</button></form>
            </>
          )}
        </div>
      </header>
      <main class={wide ? undefined : 'narrow'}>
        <h1>{heading ?? title}</h1>
        {children}
      </main>
    </body>
  </html>
)
