# Quick examples

> Use this file for short examples of the most common patterns, such as reactive text, a controlled input, conditional rendering, a keyed list, effects, a static page, SSR with client takeover, and a live signal. Longer examples are in [html.md](html.md), [reactive.md](reactive.md), and [typescript.md](typescript.md).

Short inline examples for the most common patterns. For the full rule set, pitfall catalogue, and edge cases, follow the link at the end of each example.

### Reactive text and attributes

```javascript
import { t, signal, computed } from 'kensington';

const count = signal(0);
const label = computed(() => count.get() === 1 ? 'item' : 'items');
const cls = count.transform(n => n > 0 ? 'badge badge--active' : 'badge', 'cls');

const el = t.div([
  t.button({ onclick: () => count.set(n => n + 1) }, 'Add'),
  t.p({ class: cls }, [count, ' ', label]),  // signal as content updates live
]).toElement();
document.body.append(el);
```

Signals can appear anywhere in content or as any attribute value. `.get()` inside a `computed` or `.transform()` subscribes so it re-runs when the signal changes. See [Signal API](../reactive/signals.md#signal-api) for the full API including `.stop()`, `.value` (escape hatch), and TypeScript inference traps.

### Controlled input

```javascript
const query = signal('');

t.div([
  t.input({
    type: 'search',
    prop: { value: query },            // DOM property binding, not the value HTML attribute
    oninput: e => query.set(e.target.value),
  }),
  t.p(computed(() => `You typed: ${query.get()}`)),
]).toElement();
```

Use `prop: { value: sig }` to bind a signal to the live `el.value`. The HTML `value` attribute only sets the initial default; `prop` writes to the DOM property directly on every signal change. For number inputs, checkboxes, and `<select>`, see [reactive/dom-properties.md](../reactive/dom-properties.md).

### Conditional rendering

```javascript
const loggedIn = signal(false);

// A transform that returns a tag or null swaps the subtree in place.
t.nav([
  loggedIn.transform(v =>
    v ? t.button({ onclick: () => loggedIn.set(false) }, 'Log out')
      : t.button({ onclick: () => loggedIn.set(true) }, 'Log in'),
    'login-btn',  // key required: this transform runs inside a reactive context
  ),
]).toElement();

// A signal holding a Tag or null also works directly as content.
const view = signal(t.p({ class: 'spinner' }, 'Loading…'));
fetch('/api/data')
  .then(r => r.json())
  .then(data => { view.set(t.p(data.message)); });
t.div(view).toElement();
```

For conditional subtrees that themselves contain a `mapWithKey`, the display-toggle pattern is faster than a null-swap because it keeps the keyed cache warm. See [Keyed lists](../reactive/lists.md#keyed-lists), "Conditional subtrees".

### Reactive keyed list

```javascript
const items = signal([{ id: 1, name: 'Alice' }, { id: 2, name: 'Bob' }]);

const list = t.ul(items.mapWithKey('id', item => t.li(item.name)));
list.toElement();

// Add an item (new reference triggers reconciliation).
items.set(prev => [...prev, { id: 3, name: 'Carol' }]);
// Remove.
items.set(prev => prev.filter(i => i.id !== 2));
```

Each `mapWithKey` key identifies a row. `mapFn` re-runs when the row's own enumerable fields change (shallow diff by `Object.is`) or a signal read by the callback changes. Kensington updates compatible DOM in place and preserves focus when a row moves. Reorderings and edits both work through the natural immutable-update pattern (`prev.map(r => r.id === x ? { ...r, foo: v } : r)`). If the signal holds an envelope shape like `{ tabs: [...] }` rather than a plain array, project first: `presence.transform(p => p.tabs, 'tabs').mapWithKey('id', ...)`. See [Keyed lists](../reactive/lists.md#keyed-lists) for the full rule, per-row local state, and how to drive rows from outside the list.

### Tag-owned effects

Use `tag.effect(fn)` for reactive side effects tied to a tag. Register before `.toElement()`; the callback starts when connected, receives the element, and reruns when signals change. It returns the tag for chaining.

```javascript
return t.div(content).effect(() => {
  updateChart(data.get());
});
```

Owned effects stop on normal removal. With own or inherited `persist: true`, they pause while disconnected and resume with current signal values. They do not run during SSR, so initialize render-time state directly or with `computed()`. Owned effects run before connected callbacks; use paired lifecycle callbacks if the effect depends on their setup. Use `addDisconnectedCallback` to cancel timers, listeners or requests separately. See [Tag-owned effects](../reactive/effects.md#tag-owned-effects) for removal timing and error behavior.

### Effect with cleanup

```javascript
const count = signal(0);
const panel = t.div(count);

let id;
panel.addConnectedCallback(() => {
  id = setInterval(() => count.set(n => n + 1), 1000);
});
panel.addDisconnectedCallback(() => clearInterval(id));
document.body.append(panel.toElement());
```

`addConnectedCallback` is for any side effect whose lifetime matches a DOM element: timers, `IntersectionObserver`, `ResizeObserver`, third-party widget init, `effect()` calls. Pair setup with `addDisconnectedCallback` for teardown. See [addConnectedCallback / addDisconnectedCallback](../reactive/effects.md#addconnectedcallback--adddisconnectedcallback).

### Static server-rendered page

```javascript
import express from 'express';
import { t } from 'kensington';

const app = express();

app.get('/', (req, res) => {
  res.type('html').send(
    t.htmlWithDocType({ lang: 'en' }, [
      t.head([
        t.meta({ charset: 'utf-8' }),
        t.meta({ name: 'viewport', content: 'width=device-width, initial-scale=1' }),
        t.title('My App'),
        t.link({ rel: 'stylesheet', href: '/style.css' }),
      ]),
      t.body(t.main([
        t.h1('Hello'),
        t.p('Rendered on the server.'),
      ])),
    ]).toString()
  );
});

app.listen(3000);
```

For a multi-route app, factor the `htmlWithDocType` wrapper into a `layout(title, content)` function. See [frameworks.md](../frameworks.md) and [Layout](../recipes/styled.md#layout-with-shared-header-and-footer).

### SSR + client takeover

```javascript
// shared/counter.js. The same file runs unchanged on server and client
import { t, signal } from 'kensington';

export function counter({ initial }) {
  const count = signal(initial);
  return t.div([
    t.button({ onclick: () => count.set(n => n + 1) }, '+'),
    t.p([count, ' clicks']),
  ]);
}
```

```javascript
// server.js. Route handler
import { renderForHydration, t } from 'kensington';
import { counter } from './shared/counter.js';

app.get('/', (req, res) => {
  // renderForHydration returns a fragment (component + state block), NOT a full document.
  // Always wrap it in htmlWithDocType with a script[type="module"] for client takeover.
  const component = renderForHydration(counter, { initial: 0 }, 'counter');
  res.type('html').send(
    t.htmlWithDocType({ lang: 'en' }, [
      t.head([t.meta({ charset: 'utf-8' }), t.title('Counter')]),
      t.body([
        component,
        t.script({ type: 'module', src: '/client.js' }),
      ]),
    ]).toString()
  );
});
```

```javascript
// client.js
import { registerComponents } from 'kensington';
import { counter } from './shared/counter.js';

registerComponents({ counter });
```

For threading env (transport, userId) into the component, multiple components on one page, HMR, or edge-runtime SSR, see [hydration.md](../hydration.md).

### Live signal (shared across browsers)

```javascript
// shared/counter.js. Runs on both server and client
import { t } from 'kensington';
import { liveSignal } from 'kensington/live';

export function counter() {
  const count = liveSignal(0, 'counter');  // same value on all connected browsers
  return t.div([
    t.button({ onclick: () => count.set(n => n + 1) }, '+'),
    t.p([count, ' clicks']),
  ]);
}
```

```javascript
// server.js. Add before server.listen
import http from 'node:http';
import { liveServer } from 'kensington/live';

const live = await liveServer({ persistence: { kind: 'memory' } });
const server = http.createServer(app);
await live.attach(server);
server.listen(3000);
```

```javascript
// client.js. Call before registerComponents
import { connectLive } from 'kensington/live';
connectLive();
registerComponents({ counter });
```

Module-scope `liveSignal` declarations are safe before `connectLive` / `liveServer`. The placeholder upgrades automatically. For `canWrite`, presence, atomic `.set(fn)`, bundler setup (esbuild), and the auto-unsubscribe trap, see [live-signals.md](../live-signals.md).
