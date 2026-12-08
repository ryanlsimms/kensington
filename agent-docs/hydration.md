# Hydration

> Use this file when the app renders on the server with `renderForHydration` and takes over on the client with `registerComponents`, wraps that output in a full page, or threads transport, identity, or env into a component. Client-only apps do not need it. Tradeoffs are in [hydration-tradeoffs.md](hydration-tradeoffs.md). HMR is in [hmr.md](hmr.md).

## Where to look

| Task | Section |
|---|---|
| Basic SSR and client takeover setup | [Hydration](#hydration) |
| Wrap `renderForHydration` output in a full HTML document | [Full page template](#full-page-template) |
| Multiple components or multiple mounts on one page | [Full page template](#full-page-template) |
| Thread transport, userId, or other env into a component | [Pattern 0. options.context](#pattern-0-optionscontext-default) |
| HMR hot-swap during development | [hmr.md](hmr.md) |
| Client-only state (localStorage, draft, random) in an SSR component | [hydration-tradeoffs.md](hydration-tradeoffs.md), "Client-only initial state" |
| Edge runtime (Cloudflare Workers, Deno Deploy) with no per-request module state | [hydration-tradeoffs.md](hydration-tradeoffs.md), "Stateless edge runtimes" |
| Server and client render subtrees that look the same but differ in structure | [hydration-tradeoffs.md](hydration-tradeoffs.md), "Asymmetric server / client renderers" |
| `fn.name` is empty or minified, so the component is not found on the client | [hydration-tradeoffs.md](hydration-tradeoffs.md), "`fn.name` is fragile" |

## Hydration

Hydration is the SSR-then-take-over story: the server renders HTML with `renderForHydration`, the client takes over with `registerComponents`. **Client-only SPAs do not need any of this.** If the server only serves a static shell (or you have no server at all, e.g. a PWA loaded from a service worker cache), build the page in the browser with `tagInstance.toElement()` and append it to `document.body`. `renderForHydration` and `registerComponents` are for the SSR-plus-takeover case only. The hash router example in [examples/reactive.md](examples/reactive.md#reactive-data-hash-router-as-signals) is the canonical client-only routing pattern.

The same component function runs on server and client unchanged.

```javascript
// components/comment-count.js
import { t, signal } from 'kensington';

export function commentCount({ postId, count: initial }) {
  const count = signal(initial);
  return t.button({
    type: 'button',
    onclick: () => count.set(n => n + 1),
  }, [count, ' comments']);
}
```

```javascript
// server.js
import { renderForHydration, t } from 'kensington';
import { commentCount } from './components/comment-count.js';

res.send(
  t.body([
    t.article(post.body),
    renderForHydration(commentCount, { postId: post.id, count: post.commentCount }),
  ]).toString()
);
```

```javascript
// client.js
import { registerComponents } from 'kensington';
import { commentCount } from './components/comment-count.js';

registerComponents({ commentCount });
```

### Full page template

`renderForHydration` returns a fragment — the component's HTML plus a `<script>` state block — not a full document. The server route must wrap it in a complete HTML document and include the client bundle as a `<script type="module">`.

```javascript
// server.js — complete route handler
import { renderForHydration, t } from 'kensington';
import { myComponent } from './shared/my-component.js';

app.get('/', (req, res) => {
  const component = renderForHydration(myComponent, { /* state */ }, 'myComponent');

  const page = t.htmlWithDocType({ lang: 'en' }, [
    t.head([
      t.meta({ charset: 'utf-8' }),
      t.meta({ name: 'viewport', content: 'width=device-width, initial-scale=1' }),
      t.title('My App'),
      t.link({ rel: 'stylesheet', href: '/style.css' }),
    ]),
    t.body([
      component,
      t.script({ type: 'module', src: '/client.js' }),
    ]),
  ]);

  res.type('html').send(page.toString());
});
```

`registerComponents` runs when `client.js` loads. It walks the page, finds the mount marker the server embedded, and hands off to the client component. Without the `<script type="module">` tag, no takeover happens and the page stays static.

The key in `registerComponents` must match the name passed to `renderForHydration`. Pass an explicit third argument whenever the call site may be reached by the browser (component functions are renamed by minifiers) or when using anonymous functions or aliased imports: `renderForHydration(fn, state, 'myName')`. Server-side calls where the code is never minified can rely on `fn.name`, but the explicit form is always safe.

Multiple `registerComponents` calls are supported and share one observer. Register each component name once. A duplicate name produces a warning and is ignored, even if the function is the same. Its original function, context, and nonce stay unchanged. New names in the same call still register. Registrations last for the document's lifetime and the function returns nothing. Hydration resolves the latest function from the shared registry, so HMR can update components without registering them again. Each mount uses the nonce from its component's original registration.

The same component name can appear at any number of mount points in a single page. Call `renderForHydration` once per mount with whatever state each instance needs; the server emits a unique marker per call. `registerComponents` walks the page on the client, finds every marker for that name, and mounts each instance independently with its own hydration scope. Keyed signals and computeds (`signal(initial, key)`, `computed(fn, key)`) are scoped per mount, so two `searchBox` instances on the same page do not share state. If you have several differently-named components on the page (e.g. `inspector`, `treePane`, `themeToggle`), register them in a single call: `registerComponents({ inspector, treePane, themeToggle })`. One call is enough regardless of how many mounts each component has.

Stateless mounts. When a component's state is entirely module-level (selection signals, theme signals, registries) and the component function takes no parameters, pass `{}` as the state argument: `renderForHydration(themeToggle, {}, 'themeToggle')`. The state argument is mandatory in the type signature but the empty object is valid; nothing inside the component needs to read it. Common for toolbars, theme toggles, and tree panes that get their data from module-level signals seeded by other code.

```javascript
// server.js. Many mounts of the same component name plus several distinct components.
res.send(
  t.body([
    t.header(renderForHydration(themeToggle, { initial: req.cookies.theme ?? 'light' }, 'themeToggle')),
    t.main([
      renderForHydration(treePane, { rootNodes }, 'treePane'),
      renderForHydration(inspector, { selected }, 'inspector'),
    ]),
    t.footer([
      renderForHydration(searchBox, { id: 'top', placeholder: 'Find nodes' }, 'searchBox'),
      renderForHydration(searchBox, { id: 'bottom', placeholder: 'Find again' }, 'searchBox'),
    ]),
  ]).toString()
);
```

```javascript
// client.js. One call covers every marker for every name on the page.
import { registerComponents } from 'kensington';
import { themeToggle } from './components/theme-toggle.js';
import { treePane }    from './components/tree-pane.js';
import { inspector }   from './components/inspector.js';
import { searchBox }   from './components/search-box.js';

registerComponents({ themeToggle, treePane, inspector, searchBox });
```

The two `searchBox` mounts above each get their own `{ id, placeholder }` state and their own keyed-signal registry. A `signal(0, 'cursor')` inside `searchBox` is two independent signals across the two mounts.

### Threading external dependencies into a registered component

A component often needs things the server can't serialize. A live connection-status signal. A router. An analytics client. A per-tab user id. State arrives as a JSON-serialized blob; these "env" values live in process memory and must be picked up at the component, not piped through state.

**The framework's `options.context` argument is the answer.** Both `renderForHydration(fn, state, name, { context })` and `registerComponents({ fn }, { context })` accept a context bag that is passed to the component as its second argument. The bag is never serialized; the server provides its own, the client provides its own, and the framework wires the appropriate one in for each environment.

The legacy patterns ("dual-env module" and "wrapper closure") are documented below as fallback patterns for codebases that pre-date the `context` arg, but new code should use `options.context`.

#### Pattern 0. options.context. (Default.)

```js
// shared/env.js. Two factories. Same shape. Different runtime values.
import { signal } from 'kensington';

export function makeServerEnv() {
  return { userId: 'ssr', userName: signal(''), transport: null };
}
export function makeClientEnv({ userId, transport }) {
  return { userId, userName: signal(localStorage.getItem('name') ?? ''), transport };
}
```

```js
// shared/todo-list.js. Component signature is (state, env).
export function todoList(state, env) {
  // env.userId, env.userName.get(), env.transport just work.
}
```

```js
// server.js
import { renderForHydration } from 'kensington';
import { makeServerEnv } from './shared/env.js';
import { todoList } from './shared/todo-list.js';

const env = makeServerEnv();
res.send(renderForHydration(todoList, state, 'todoList', { context: env }));

// client.js
import { registerComponents } from 'kensington';
import { connectLive } from 'kensington/live';
import { makeClientEnv } from './shared/env.js';
import { todoList } from './shared/todo-list.js';

const transport = connectLive({ /* ... */ });
const env = makeClientEnv({ userId: getTabId(), transport });
registerComponents({ todoList }, { context: env });
```

**Why this works.** The framework holds the context separately from state and forwards it to every component invocation (initial hydrate, HMR hot-swap, dynamic insertion). It is never embedded in the SSR JSON script block.

**Why this is the default.**

- **No closures at the framework boundary.** `renderForHydration(todoList, state, 'todoList', { context: env })` is first-class; `registerComponents({ todoList }, { context: env })` is a one-liner.
- **No module-level mutable state.** No `setEnv`/`getEnv` singleton to race on concurrent requests.
- **Per-request env works the same way.** The server can build a fresh env inside each route handler and pass it; concurrent requests cannot cross-contaminate because the framework holds the per-name context, not user code.
- **The signature is explicit.** `function todoList(state, env)` declares both inputs. A reader sees the dependency at the function boundary, not by following imports.

#### What goes where

- **`state` (first arg)**: serializable per-request data the client hydrates from. Request id, initial counts, pre-fetched data. Round-trips through JSON. Limited to plain values.
- **`context` (second arg)**: non-serializable runtime bag. Transport handles, signals, factories, identity. Same shape on both sides, different values. Never serialized.

#### What not to do

- **Do not return `htmlWithDocType` (or any full document) from a component function.** `renderForHydration` stamps a `data-k-mount-target` attribute on the component's root opening tag. That injection fails if the serialized output starts with `<!DOCTYPE` instead of an element tag, and the framework throws with a clear message. The component must return a fragment, such as `t.div`, `t.main`, or `t.section`. Build the full HTML document in the server route and embed `renderForHydration`'s `LiteralTag` output inside `t.body(...)`. Example: `t.body([ component, t.script({ src: '/client.js', type: 'module' }) ])`.
- **Do not read browser globals (`localStorage`, `sessionStorage`, `location`, `document`, etc.) inside component functions.** Component functions run on the server during `renderForHydration` where those globals don't exist. Read them in the env factory (`makeClientEnv`) and pass the values in through `context`. The component stays pure; the env factory owns all environment access.
- **Do not pass a runtime bag through `state`.** Signals serialized through `JSON.stringify` lose their methods; the framework fires `renderForHydration "..." N values — Signal will lose its methods` to catch this.
- **Do not use a `setEnv`/`getEnv` singleton.** Module-mutable state masquerading as a context system. Only works because SSR rendering happens to be synchronous today; one async sneak-in cross-contaminates concurrent requests.
- **Do not wrap the registered fn in a closure to inject env.** `renderForHydration(state => appPage(env, state), state, 'appPage')` is awkward at the call site and the second arg `context` exists to make it unnecessary.
- **Do not import runtime data as module-scope state inside component files** (transport handles, identity-derived signals, etc.). The temptation reads as "import what you need." The problem is that the same component file runs on both server and client, and module-scope state in a shared file means concurrent SSR renders share the same instance. Keep `liveSignal` declarations module-scope (the placeholder + lazy-upgrade flow exists for them) and route everything else through the env bag.
- **Do not `.set()` during SSR.** The `set-during-ssr` warning catches it. If the server needs to push canonical values, do it via the explicit `liveServer.set(name, value)` API outside any render path.


#### Legacy patterns (avoid in new code)

Two patterns cover this. **The dual-env-module pattern is the default.** **The wrapper-closure pattern is the escape hatch for per-request env.**

#### Pattern 1. Dual-env module. (Legacy.)

A single shared module declares each env key with its server-side and client-side behavior side by side, branched by `isBrowser`. Components import env directly from the module. No wrapper closure at any call site. The component is just `(state) => Tag`.

```js
// shared/env.js. One source of truth. Imported by every component.
import { isBrowser, signal } from 'kensington';

const TAB_KEY = 'liveAuctionTabId';
const NAME_KEY = 'liveAuctionName';

function browserTabId() {
  let id = sessionStorage.getItem(TAB_KEY);
  if (id === null) {
    id = `u-${Math.random().toString(36).slice(2, 10)}`;
    sessionStorage.setItem(TAB_KEY, id);
  }
  return id;
}

export const env = {
  userId: isBrowser ? browserTabId() : 'ssr',
  userName: signal(isBrowser ? (localStorage.getItem(NAME_KEY) ?? '') : ''),
};

export function setEnvUserName(name) {
  if (!isBrowser) { return; }
  localStorage.setItem(NAME_KEY, name);
  env.userName.set(name);
}
```

```js
// shared/todo-list.js. Component imports env directly.
import { env } from './env.js';

export function todoList(state) {
  // env.userId, env.userName.get(), etc. just work on both sides.
}
```

```js
// server.js. No wrapper closure. No env arg.
res.send(renderForHydration(todoList, state, 'todoList'));

// client.js. No wrapper closure. No env bag.
registerComponents({ todoList });
```

**Why this works.** Kensington already has a per-side singleton for live transports (set by `liveServer()` on the server, `connectLive()` on the client). Env keys ride the same singleton pattern. `isBrowser` is the dispatch on the rare key that has truly different code paths per side.

**Why this is the default.**

- **No wrapper closures.** Components are `(state) => Tag`. The shape the framework expects matches what the component file declares.
- **One env declaration, two sides.** The dual nature is explicit and local. A reader sees both branches in one file.
- **No library API surface added.** Pure userland convention.
- **Test ergonomics are decent.** Mock the env module if needed; otherwise tests import env normally.

**What this gives up.**

- **Module-level singleton.** If env needs to vary per request (multi-tenant SSR, per-user feature flags resolved at request time), the dual-env module can't express that. The env values are computed at module-load time.
- **Init timing requires laziness.** Keys that depend on transports must use getters (`get status() { return liveTransport.status; }`) so they are resolved at first access, after `liveServer()` / `connectLive()` has run.
- **Implicit dependency.** A component reads env from an import. The dependency is visible at the top of the file but not at the function signature. The trade-off vs. an explicit second argument is the cost of the convention.

#### Pattern 2. Wrapper closure. (Per-request env. Escape hatch.)

When env varies per request (per-user, per-tenant, per-locale), the dual-env-module's module-level singleton breaks. Use a wrapper closure at the `renderForHydration` call site to thread per-request env into the component.

```js
// shared/todo-list.js. Component takes (state, env).
export function todoList(state, env) {
  // env.tenant, env.locale, etc. vary per request.
}
```

```js
// server.js. Per-request env constructed inside the route handler.
app.get('/dashboard', async (req, res) => {
  const tenant = await resolveTenant(req);
  const locale = req.headers['accept-language'] ?? 'en';
  const env = { tenant, locale };

  const state = { items: live.get('items') ?? [] };
  res.send(renderForHydration(s => todoList(s, env), state, 'todoList'));
});
```

```js
// client.js. The client side typically does NOT have per-request env, so it
// keeps using the dual-env-module pattern. If for some reason the client
// also needs varying env (e.g. routing into different per-tenant code paths
// from a SPA), the wrapper applies the same way.
const env = { tenant: getTenantFromUrl(), locale: navigator.language };
registerComponents({
  todoList: state => todoList(state, env),
});
```

**When to reach for this.**

- Multi-tenant SSR where each request renders against a different tenant configuration.
- Per-user feature flags resolved fresh inside the request handler.
- Locale/timezone derived from request headers, not from process-global config.
- A/B test buckets assigned per request.

**Mixing the two.** Common shape. Dual-env module for the universal keys (`userId`, `userName`, `live`), wrapper closure for the per-request keys. The component takes `(state, env)`. It reads universal keys from the module and per-request keys from the env arg. Avoid this if you can keep it simple. Use one pattern per component when possible.

### Component authoring rules

The same component function runs on both server and client. Write components so they work in both environments:

- Create signals inside the component function body, not at module level.
- Server-render functions must be read-only over signals. `.set()` called inside `renderForHydration` fires a throttled `set-during-ssr` warning because the write leaks state across requests for module-scope signals and broadcasts on every render for `liveSignal`. Seed per-request state by passing it to the `signal()` constructor (`signal(initialFromState)`); server-side `liveSignal` mutations belong in route handlers or startup code, not inside the render body.
- Wrap any browser-only side effects in `effect()` . `effect()` is a no-op during `renderForHydration`, so it is safe to reference `document`, `window`, or `localStorage` inside one. Direct references to browser globals in the function body outside an `effect()` will throw on the server.
- For browser-only code that cannot go inside `effect()` (module-level code, `computed()` values, direct assignments), use the `isBrowser` export: `if (isBrowser) { ... }`.
- State passed to `renderForHydration` must be JSON-serializable. It warns on lossy values (Date, Map, Set, RegExp, undefined, function, Symbol, non-finite numbers, class instances) and throws on unserializable ones (BigInt, circular references).

```javascript
export function dashboard({ tasks: initialTasks }) {
  const tasks = signal(initialTasks);  // signal created inside the function

  effect(() => {
    // safe. Effect() is suppressed on the server
    document.title = `${tasks.get().length} tasks`;
  });

  return t.div({ class: 'dashboard' }, [/* ... */]);
}
```
