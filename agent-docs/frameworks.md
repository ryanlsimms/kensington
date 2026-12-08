# Server frameworks

> Use this file to wire Kensington into Express, Hono on Node or Bun, Fastify, Elysia, Deno, Node built-in http, or another server framework. For Express, use the [`kensington-express`](#kensington-express-any-express-app) package.

## Express server with multiple routes

```javascript
// server.js
import express from 'express';
import { t } from 'kensington';
import { layout } from './layout.js';

const app = express();
app.use(express.urlencoded({ extended: true }));

app.get('/', (req, res) => {
  res.send(layout('Home', [
    t.h1('Welcome'),
    t.p('Hello from Kensington.'),
    t.a({ href: '/users', class: 'btn' }, 'View users'),
  ]));
});

app.get('/users', async (req, res) => {
  const users = await db.getUsers();
  res.send(layout('Users', [
    t.h1('Users'),
    t.table({ class: 'table' }, [
      t.thead(t.tr(['Name', 'Email', 'Role'].map(h => t.th(h)))),
      t.tbody(users.map(user =>
        t.tr([
          t.td(user.name),
          t.td(user.email),
          t.td({ class: `badge badge--${user.role}` }, user.role),
        ])
      )),
    ]),
    t.a({ href: '/users/new' }, 'Add user'),
  ]));
});

app.listen(3000);
```

## Express. Render helper middleware

Prefer the [`kensington-express`](#kensington-express-any-express-app) package described below. It provides `res.renderView(pageRenderer, locals)` with default layout, per-route layout override, locals merging, and an optional `htmlValidator` for dev-time markup checks. Hand-rolling render middleware is unnecessary for most apps.

## Hono server

```javascript
import { Hono } from 'hono';
import { t } from 'kensington';
import { layout } from './layout.js';

const app = new Hono();

app.get('/users', async (c) => {
  const users = await db.getUsers();
  return c.html(layout('Users', usersTable(users)));
});

function usersTable(users) {
  return t.table([
    t.thead(t.tr(['Name', 'Email'].map(h => t.th(h)))),
    t.tbody(users.map(u => t.tr([t.td(u.name), t.td(u.email)]))),
  ]);
}
```

The same Hono code runs unchanged on Bun. Replace `node server.js` with `bun --watch server.ts` (Bun runs TypeScript natively, no `tsx` or `esbuild` needed), and swap `better-sqlite3` for `bun:sqlite` if a database is involved:

```typescript
// server.ts. Hono on Bun.
import { Hono } from 'hono';
import { serveStatic } from 'hono/bun';
import Database from 'bun:sqlite';
import { t } from 'kensington';

const db = new Database('data.db');
const app = new Hono();

app.use('/static/*', serveStatic({ root: './public' }));
app.get('/', c => c.html(t.html(t.body(t.h1('Hello from Bun'))).toString()));

export default app;  // Bun calls fetch() on the default export.
```

Start with `bun --watch server.ts`. No build step on the server side. The client bundle is produced by `Bun.build({ entrypoints: ['src/client.ts'], outdir: 'public' })` driven by a small `build.ts`.

### Bun + Hono with WebSocket upgrade

Bun's native WebSocket support is exposed via the default-export object, not via Hono's route handlers. Hono handles HTTP; Bun's runtime handles the upgrade. The pattern:

```typescript
import { Hono } from 'hono';

const app = new Hono();
app.get('/', c => c.html(/* shell */));
// ...other HTTP routes...

export default {
  port: 3852,
  fetch(req, server) {
    // Upgrade /ws requests to WebSocket; fall through to Hono for everything else.
    if (new URL(req.url).pathname === '/ws' && server.upgrade(req)) { return; }
    return app.fetch(req, { server });
  },
  websocket: {
    open(ws)      { /* on connect */ },
    message(ws, raw) { /* JSON parse, dispatch */ },
    close(ws)     { /* on disconnect */ },
  },
};
```

`server.upgrade(req)` returns `true` if the upgrade succeeded; if so, return early with no response. Otherwise the request falls through to Hono. The `websocket` object's lifecycle handlers see a `ServerWebSocket`, which has `.send(data)`, `.close()`, `.subscribe(channel)`, and `.publish(channel, data)` for pub/sub-style broadcast. Per-connection state goes on `ws.data` (assigned in `open`).

## Fastify, Elysia, Deno, Node http, and other frameworks

Same shape as Express and Hono. Build the tag tree, call `.toString()`, send it as `text/html; charset=utf-8`. One example shape covers them all:

```javascript
// Fastify (decorate `reply.html` once so routes don't call toString)
app.decorateReply('html', function (c) {
  return this.header('content-type', 'text/html; charset=utf-8')
             .send(typeof c === 'string' ? c : c.toString());
});
app.get('/', async (req, reply) => reply.html(layout('Home', t.h1('Welcome'))));

// Elysia (Bun). Return a Response with the html content-type
new Elysia().get('/', () => new Response(
  layout('Home', t.h1('Welcome')).toString(),
  { headers: { 'content-type': 'text/html; charset=utf-8' } }
));

// Deno (npm:kensington import). Same shape
Deno.serve({ port: 3000 }, () => new Response(
  layout('Home', t.h1('Welcome')).toString(),
  { headers: { 'content-type': 'text/html; charset=utf-8' } }
));

// Node built-in http. Same shape
http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(layout('Home', t.h1('Welcome')).toString());
}).listen(3000);
```

The only framework-specific bits are the body-parser/middleware and the response method (`res.send`, `c.html`, `reply.send`, `return new Response`). Kensington itself is identical across all of them.

## `kensington-express` (any Express app)

Express middleware that attaches `res.renderView(pageRenderer, locals)` and applies a default layout to every response. Avoids hand-rolling `.toString()` calls and lets you swap layouts per route. **Use this in place of writing your own render middleware.**

```bash
npm install kensington-express
```

```js
import express from 'express';
import kensingtonView from 'kensington-express';
import { layout } from './views/layout.js';
import { homePage } from './views/home.js';

const app = express();

// Note. The argument is an OPTIONS OBJECT (`{ defaultLayout, htmlValidator, buildLocals }`),
// not the layout function itself. Passing the layout directly silently skips it.
app.use(kensingtonView({ defaultLayout: layout }));

app.get('/', (req, res) => {
  // Layout wraps the page; locals are merged in this order:
  //   req.route, app.locals, res.locals, options.
  res.renderView(homePage, { title: 'Home', items: [...] });
});

// Per-route layout override:
//   res.renderView(adminPage, { layout: adminLayout, title: 'Admin' });
// Skip the layout for a route:
//   res.renderView(rawPage, { layout: null });
```

Both the layout and the page receive the same merged `locals` object (merged from `req.route`, `app.locals`, `res.locals`, and the options passed to `res.renderView`). Whatever you pass to `res.renderView(page, { title, ... })` is available to BOTH `layout(locals, page)` and `page(locals)`. There is no autobinding of well-known keys like `title`; the layout chooses which keys to use (e.g. `t.title(locals.title)`).

The layout has the signature `layout(locals, page)` and calls `page(locals)` to render the content:

```js
// views/layout.js
import { t } from 'kensington';
export function layout(locals, page) {
  return t.htmlWithDocType({ lang: 'en' }, [
    t.head([t.title(locals.title)]),
    t.body([page(locals)]),
  ]);
}
```

Optional `htmlValidator` runs after the response is sent, useful in dev for catching markup issues without blocking the client.
