# Examples for reactive data

> Use this file for runnable reactive examples, such as a counter, live filter, keyed todo list, live validation, hydrated forms and buttons, sortable table, accordion, context, hash router, and returning a signal from a component. The rules behind them are in [../reactive/signals.md](../reactive/signals.md).

### Hydration. Form with server-side validation

The form is rendered on the server with `renderForHydration` and mounted as a reactive component on the client. Submitting calls `fetch` with the form data as JSON. On validation failure the server returns `{ errors }` and the `errors` signal updates, reactively showing each message and adding an error class to the affected field. Input values are preserved because the form element stays in place. No DOM swap, no re-render. On success the server returns `{ success: true }` and the client navigates away.

```javascript
// components/registration-form.js
import { t, signal } from 'kensington';

export function registrationForm() {
  const errors = signal({});

  async function submit(e) {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target));
    const res = await fetch('/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (data.errors) {
      errors.set(data.errors);
    } else {
      window.location = '/register/success';
    }
  }

  return t.form({ class: 'form', onsubmit: submit }, [
    formField('name',     'Full name', 'text',     errors),
    formField('email',    'Email',     'email',    errors),
    formField('password', 'Password',  'password', errors),
    t.button({ type: 'submit' }, 'Create account'),
  ]);
}

function formField(name, label, type, errors) {
  const error = errors.transform(e => e[name]);
  return t.div({
    class: error.transform(e => e ? 'field field--error' : 'field'),
  }, [
    t.label({ for: name }, label),
    t.input({ id: name, name, type }),
    error.transform(e => e ? t.p({ class: 'field-error' }, e) : null),
  ]);
}
```

```javascript
// server.js
import { renderForHydration, t } from 'kensington';
import { registrationForm } from './components/registration-form.js';

app.use(express.json());

app.get('/register', (req, res) => {
  res.send(layout('Register', renderForHydration(registrationForm, {})));
});

app.post('/register', async (req, res) => {
  const { name, email, password } = req.body;
  const errors = {};

  if (!name?.trim())                errors.name     = 'Name is required.';
  if (!email?.includes('@'))        errors.email    = 'Enter a valid email address.';
  if ((password?.length ?? 0) < 8) errors.password = 'Password must be at least 8 characters.';

  if (Object.keys(errors).length) {
    return res.json({ errors });
  }

  await db.createUser({ name, email, password });
  res.json({ success: true });
});
```

```javascript
// client.js
import { registerComponents } from 'kensington';
import { registrationForm } from './components/registration-form.js';

registerComponents({ registrationForm });
```

### Returning a signal from a component function

`signal.transform(...)`, `computed(...)`, and any signal-producing call return a `ReadonlySignal<T>`. At runtime a signal has `.toElement()`, `.mount(target)`, and `.toString()`, so it can be rendered directly with no wrapping element in the DOM. It is also valid as content of any tag (kensington swaps the rendered child reactively).

```typescript
const view = isOpen.transform(o => o ? t.div('Open') : t.div('Closed'));
document.body.append(view.toElement());
// Rendered DOM: <!---->  <div>Closed</div>  <!---->
// On set(true): the inner <div> is swapped in place between the same two anchors.
```

This is the canonical pattern for inline conditional subtree swap. The transform returns a different tag per value of the signal; the returned tag is rendered between two anchor comment nodes; subsequent value changes replace the inner tree. Use it for "name display vs rename input", "loading spinner vs loaded content", "expanded panel body vs collapsed", and similar one-of-N selections where each branch is its own subtree.

Inside a `mapWithKey` `mapFn` (recursive trees, list rows), this pattern composes safely. Each `mapWithKey` key owns a stable tag instance, and the inner `transform` lives on that tag and runs only when its signal changes. Pass a key to `transform` (the row id, plus a suffix if the row has more than one inline transform) so the inner derivation is reused across `mapFn` re-runs:

```typescript
const rows = items.mapWithKey('id', item => {
  const renaming = signal(false, item.id);
  const display = renaming.transform(
    r => r ? t.input({ prop: { value: item.name } }) : t.span(item.name),
    `${item.id}-display`,
  );
  return t.li([t.span(item.icon), display, t.button({ onclick: () => renaming.set(v => !v) }, 'edit')]);
});
```

At the type level, **do not annotate the function's return as `ContentTag`** when you intend to return a signal. `ReadonlySignal<T>` is not structurally a `ContentTag` (the two `toElement()` signatures differ: `ContentTag.toElement(): Element`, `Signal.toElement(): Node`). Annotate as `ReadonlySignal<unknown>` (or a more specific type) instead. The returned value still flows into any tag's content slot, gets mounted via `view.toElement()`, etc.

```typescript
import type { ReadonlySignal } from 'kensington';

// Right. Return type matches what the function actually returns.
function status(): ReadonlySignal<unknown> {
  return isOpen.transform(o => o ? t.div('Open') : t.div('Closed'));
}

// Right. Used directly as content of a parent tag. No wrapper required at this site either.
const page = t.div([status(), t.button({ onclick: () => isOpen.set(v => !v) }, 'Toggle')]);
```

For a component handle that wants to expose other methods alongside its rendered output, type the field as `ReadonlySignal<unknown>` or `Content`:

```typescript
export interface PickerHandle {
  tag: ReadonlySignal<unknown>;   // rendered subtree; reactive
  open(cb: (x: Item) => void): void;
  close(): void;
}
```

### Reactive data. Counter

```javascript
import { t, signal, computed, effect } from 'kensington';

const count = signal(0);
const label = computed(() => count.get() === 1 ? 'click' : 'clicks');

effect(() => { document.title = `${count.get()} ${label.get()}`; });

document.body.append(
  t.div([
    t.p([count, ' ', label]),
    t.button({ type: 'button', onclick: () => count.set(n => n + 1) }, '+'),
    t.button({ type: 'button', onclick: () => count.set(0) }, 'Reset'),
  ]).toElement()
);
```

### Reactive data. Live filter

```javascript
import { t, signal, computed } from 'kensington';

const items = ['Apple', 'Banana', 'Cherry', 'Date', 'Elderberry'];
const query = signal('');

const rows = computed(() => {
  const q = query.get().toLowerCase();
  return items
    .filter(name => !q || name.toLowerCase().includes(q))
    .map(name => t.li(name));
});

document.body.append(
  t.div([
    t.input({ type: 'search', placeholder: 'Filter...', oninput: e => query.set(e.target.value) }),
    t.ul(rows),
  ]).toElement()
);
```

### Reactive data. Keyed todo list

```javascript
import { t, signal } from 'kensington';

let nextId = 1;
const todos = signal([]);

function addTodo(text) {
  todos.set(list => [...list, { id: nextId++, text, done: false }]);
}

function toggleTodo(id) {
  todos.set(list => list.map(item => item.id === id ? { ...item, done: !item.done } : item));
}

function removeTodo(id) {
  todos.set(list => list.filter(item => item.id !== id));
}

const rows = todos.mapWithKey('id', item =>
  t.li([
    t.span({ style: { textDecoration: item.done ? 'line-through' : 'none' } }, item.text),
    t.button({ type: 'button', onclick: () => toggleTodo(item.id) }, 'Done'),
    t.button({ type: 'button', onclick: () => removeTodo(item.id) }, 'Remove'),
  ])
);

const input = t.input({ type: 'text', placeholder: 'New item...' });

document.body.append(
  t.div([
    t.div([
      input,
      t.button({
        type: 'button',
        onclick: () => {
          const el = input.getDomElement();
          if (el?.value.trim()) { addTodo(el.value.trim()); el.value = ''; }
        },
      }, 'Add'),
    ]),
    t.ul(rows),
  ]).toElement()
);
```

### Reactive data. Form with live validation

```javascript
import { t, signal, computed } from 'kensington';

const email    = signal('');
const password = signal('');

const emailOk    = email.transform(v => v.includes('@') && v.includes('.'));
const passwordOk = password.transform(v => v.length >= 8);
const formOk     = computed(() => emailOk.get() && passwordOk.get());

document.body.append(
  t.form([
    t.div([
      t.label({ for: 'email' }, 'Email'),
      t.input({ id: 'email', type: 'email', oninput: e => email.set(e.target.value) }),
      t.span({
        class: emailOk.transform(v => v ? 'hint hint--ok' : 'hint hint--error'),
      }, emailOk.transform(v => v ? '✓' : 'Enter a valid email')),
    ]),
    t.div([
      t.label({ for: 'pw' }, 'Password'),
      t.input({ id: 'pw', type: 'password', oninput: e => password.set(e.target.value) }),
      t.span({
        class: passwordOk.transform(v => v ? 'hint hint--ok' : 'hint hint--error'),
      }, passwordOk.transform(v => v ? '✓' : 'At least 8 characters')),
    ]),
    t.button({ type: 'submit', disabled: formOk.transform(v => !v) }, 'Sign up'),
  ]).toElement()
);
```

### Reactive data. Hydrated like button

Optimistic update with revert on error. The component runs unchanged on server and client.

```javascript
// components/like-button.js
import { t, signal } from 'kensington';

export function likeButton({ postId, likeCount, userLiked }) {
  const likes = signal(likeCount);
  const liked = signal(userLiked);

  function toggle() {
    const next = !liked.get();
    liked.set(next);
    likes.set(n => n + (next ? 1 : -1));

    fetch(`/api/posts/${postId}/like`, { method: next ? 'POST' : 'DELETE' })
      .catch(() => {
        liked.set(!next);
        likes.set(n => n + (next ? -1 : 1));
      });
  }

  return t.button({
    type: 'button',
    class: liked.transform(v => v ? 'like-btn like-btn--active' : 'like-btn'),
    ariaPressed: liked.transform(String),
    onclick: toggle,
  }, [t.span({ ariaHidden: 'true' }, '♥'), ' ', likes]);
}
```

```javascript
// server.js
import { renderForHydration, t } from 'kensington';
import { likeButton } from './components/like-button.js';

app.get('/posts/:id', async (req, res) => {
  const post      = await db.getPost(req.params.id);
  const userLiked = await db.hasLiked(req.user?.id, post.id);

  res.send(
    t.htmlWithDocType({ lang: 'en' }, [
      t.head([
        t.meta({ charset: 'utf-8' }),
        t.title(post.title),
        t.script({ src: '/client.js', type: 'module' }),
      ]),
      t.body(
        t.article([
          t.h1(post.title),
          renderForHydration(likeButton, { postId: post.id, likeCount: post.likeCount, userLiked }),
        ])
      ),
    ]).toString()
  );
});
```

```javascript
// client.js
import { registerComponents } from 'kensington';
import { likeButton } from './components/like-button.js';

registerComponents({ likeButton });
```

### Reactive data. Sortable table

Two signals drive both the rows and the column headers. Each header creates its own `computed` that tracks only the signals it reads. The active header tracks both `sortCol` and `sortAsc`; inactive headers track only `sortCol`. Stale subscriptions are cleaned up automatically between runs.

```javascript
import { t, signal, computed } from 'kensington';

const people = [
  { name: 'Alice', age: 32, role: 'Admin'  },
  { name: 'Bob',   age: 28, role: 'Editor' },
  { name: 'Carol', age: 41, role: 'Viewer' },
];

const sortCol = signal('name');
const sortAsc = signal(true);

const rows = computed(() => {
  const col = sortCol.get();
  const asc = sortAsc.get();
  return [...people]
    .sort((a, b) => {
      const cmp = String(a[col]).localeCompare(String(b[col]));
      return asc ? cmp : -cmp;
    })
    .map(p => t.tr([t.td(p.name), t.td(String(p.age)), t.td(p.role)]));
});

function sortHeader(col, label) {
  const heading = computed(() =>
    sortCol.get() === col ? `${label} ${sortAsc.get() ? '↑' : '↓'}` : label
  );
  return t.th({
    style: { cursor: 'pointer' },
    onclick: () => {
      if (sortCol.get() === col) {
        sortAsc.set(v => !v);
      } else {
        sortCol.set(col);
        sortAsc.set(true);
      }
    },
  }, heading);
}

document.body.append(
  t.table([
    t.thead(t.tr([sortHeader('name', 'Name'), sortHeader('age', 'Age'), sortHeader('role', 'Role')])),
    t.tbody(rows),
  ]).toElement()
);
```

### Reactive data. Making static HTML elements reactive

When most of a page is static HTML, use `effect()` directly against existing DOM elements rather than rebuilding markup with `.toElement()`. A signal holds the shared state; each element gets its own `effect` that reads the signal and updates the DOM.

```javascript
import { signal, effect } from 'kensington';

// Tab switcher. Read initial state from the HTML so the page works before JS runs
const activeTab = signal(
  document.querySelector('.tab--active')?.dataset.tab ?? 'overview'
);

document.querySelectorAll('[data-tab]').forEach(btn => {
  btn.addEventListener('click', () => activeTab.set(btn.dataset.tab));
  effect(() => {
    btn.classList.toggle('tab--active', btn.dataset.tab === activeTab.get());
  });
});

document.querySelectorAll('[data-panel]').forEach(panel => {
  effect(() => {
    panel.classList.toggle('panel--hidden', panel.dataset.panel !== activeTab.get());
  });
});
```

Effects created this way are not auto-stopped when the element is removed from the DOM. For page-lifetime effects that is fine. If cleanup is needed, store the return value and call `.stop()` manually, or use `addDisconnectedCallback` on a Kensington-created ancestor.

### Reactive data. Accordion with per-element signals

Each accordion item gets its own signal, seeded from its `aria-expanded` attribute so the HTML is the source of truth. An `effect` keeps `aria-expanded` and the `hidden` property in sync on every change.

```javascript
import { signal, effect } from 'kensington';

document.querySelectorAll('.accordion-toggle').forEach(btn => {
  const panel = document.getElementById(btn.getAttribute('aria-controls'));
  const open = signal(btn.getAttribute('aria-expanded') === 'true');

  btn.addEventListener('click', () => open.set(v => !v));

  effect(() => {
    const isOpen = open.get();
    btn.setAttribute('aria-expanded', String(isOpen));
    panel.hidden = !isOpen;
  });
});
```

### Reactive data. Context

The `createContext` pattern builds a signal stack so components read the nearest provider's value during synchronous construction. Consumers hold the signal reference and update reactively. `provide()` always wraps its argument in a new signal.

```javascript
import { signal, t } from 'kensington';

function createContext(defaultValue) {
  // each nested .provide call pushes a new value onto the stack at the beginning of the content block
  // and pops it off at the end of the content block
  const _stack = [signal(defaultValue)];

  return {
    get() {
      return _stack.at(-1);
    },

    provide(value, fn) {
      const ctx = signal(value);
      _stack.push(ctx);
      try {
        return fn(ctx);
      } finally {
        _stack.pop();
      }
    },

    set(val) {
      return this.get().set(val);
    },
  };
}

const ThemeContext = createContext('light');
const UserContext  = createContext({ name: 'Guest', role: 'viewer' });

function card() {
  const theme = ThemeContext.get();
  const user  = UserContext.get();
  return t.div({ class: theme.transform(v => `card card--${v}`) }, [
    t.p(user.transform(u => `${u.name} (${u.role})`)),
    t.small(theme),
  ]);
}

const app = t.div([
  t.button({
    type: 'button',
    onclick: () => ThemeContext.set(v => v === 'light' ? 'dark' : 'light'),
  }, 'Toggle theme'),

  card(), // reads default context

  ThemeContext.provide('dark', () =>
    card(), // pinned to dark regardless of toggle
  ),

  UserContext.provide({ name: 'Alice', role: 'admin' }, () =>
    ThemeContext.provide('dark', () =>
      card(), // both contexts overridden
    ),
  ),
]);

document.body.append(app.toElement());
```

### Reactive data. Hash router as signals

For client-only SPAs that route via `window.location.hash`, expose the parsed route AS signals so consuming components subscribe naturally. The wrong shape is a single `currentRoute` signal whose `.params` is a plain object — downstream code can't subscribe to a specific param without re-reading the whole route. The right shape is a small registry of derived signals.

```javascript
import { signal, computed } from 'kensington';

// Module-level. Lives for the lifetime of the page.
const rawHash = signal(window.location.hash.slice(1) || '/');
window.addEventListener('hashchange', () => rawHash.set(window.location.hash.slice(1) || '/'));

// Match patterns once, derive named signals from the raw hash.
export const path = rawHash.transform(parsePath, 'router-path');
export const params = rawHash.transform(parseParams, 'router-params');

// Convenience: per-param helpers if a handful of consumers each read one param.
export function paramSignal(name) {
  return params.transform(p => p[name] ?? null, `router-param-${name}`);
}

function parsePath(hash) { return hash.split('?')[0]; }
function parseParams(hash) {
  const q = hash.split('?')[1] ?? '';
  const out = {};
  for (const pair of q.split('&').filter(Boolean)) {
    const [k, v] = pair.split('=');
    out[decodeURIComponent(k)] = decodeURIComponent(v ?? '');
  }
  return out;
}
```

Consumers then bind reactively without unpacking the whole route:

```javascript
const exerciseId = paramSignal('id');
const detailView = exerciseId.transform(id => id ? loadExercise(id) : welcomeScreen());
document.body.append(detailView.toElement());
```

Reading `params.value` (snapshot) at construction time fails the same way as any non-signal prop. Always read via `.get()` inside a computed/transform, or pass the signal itself into a tag's content/attribute slot. If you need a single derived value used by many consumers, expose it as a named module-level signal (`activeExerciseId`, `currentTabName`) rather than asking each consumer to derive it from `params`.
