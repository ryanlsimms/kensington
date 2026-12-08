# Starter scaffold

> Use this file to bootstrap a new project, and for the recommended ESLint plugin setup. The scaffold is one complete app with SSR + client-takeover + live signals + Vite HMR + ESLint, structured so each file does one job. Copy verbatim, then delete the parts you do not need.

This scaffold answers, in order. What is the project layout. What goes in `package.json`. What does the Vite config look like. What does the ESLint config look like. What does the server entry look like. What does the client entry look like. What does one shared component file look like. Where do shared signals and env factories live.

A real app extends this template with routes, more components, persistence, and styling. The first six files below are the smallest configuration that runs.

## Project layout

```
my-app/
├── package.json
├── vite.config.js
├── eslint.config.js
├── server.js                  // server entry. Express + liveServer + Vite middleware
├── client.js                  // client entry. connectLive + registerComponents
├── shared/
│   ├── env.js                 // makeServerEnv / makeClientEnv (the context bag)
│   ├── signals.js             // module-scope liveSignal declarations
│   └── components/
│       └── counter.js         // shared component. Runs unchanged on server and client
└── public/                    // static assets served by Vite (CSS, images, fonts)
    └── style.css
```

The `shared/` directory holds files imported by both `server.js` (via `renderForHydration`) and `client.js` (via `registerComponents`). Anything that touches DOM globals at module load (browser-only utilities) lives outside `shared/`, in client-only modules.

## `package.json`

```json
{
  "name": "my-app",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "node server.js",
    "build": "vite build",
    "start": "NODE_ENV=production node server.js",
    "lint": "eslint . && kensington-check-reactive shared --quiet"
  },
  "dependencies": {
    "express": "^4.19.0",
    "kensington": "*"
  },
  "devDependencies": {
    "@eslint/js": "^9.0.0",
    "acorn": "^8.12.0",
    "better-sqlite3": "^11.0.0",
    "eslint": "^9.0.0",
    "kensington-eslint-plugin": "^0.5.0",
    "kensington-express": "*",
    "magic-string": "^0.30.0",
    "vite": "^5.4.0",
    "ws": "^8.18.0"
  }
}
```

`acorn` and `magic-string` are optional peer deps of `kensington/vite` (the HMR plugin loads them lazily). `better-sqlite3` and `ws` are optional peer deps of `kensington/live` (the server loads them lazily). Listed here so a fresh `npm install` produces a working app.

## `vite.config.js`

```javascript
import { defineConfig } from 'vite';
import { kensingtonHmr } from 'kensington/vite';

export default defineConfig({
  plugins: [
    kensingtonHmr({ include: 'shared/components/**/*.js' }),
  ],
  build: {
    outDir: 'dist/client',
    rollupOptions: {
      input: { client: './client.js' },
    },
  },
});
```

`kensingtonHmr({ include })` wraps every top-level component export in the matched files so saves hot-swap the live mount in place. The plugin is `apply: 'serve'` only; production builds skip the transform entirely. See [hmr.md](hmr.md).

## `eslint.config.js`

```javascript
import js from '@eslint/js';
import kensington from 'kensington-eslint-plugin';

export default [
  js.configs.recommended,
  kensington.configs.strict,
];
```

`strict` (not `recommended`) is required for new projects. It promotes reactive-correctness warnings to errors and adds the helper-function-trap rule. See [Recommended packages](#recommended-packages) for the full rationale.

## `server.js`

```javascript
import http from 'node:http';
import express from 'express';
import { renderForHydration, t } from 'kensington';
import { liveServer } from 'kensington/live';
import kensingtonView from 'kensington-express';
import { createServer as createViteServer } from 'vite';
import { makeServerEnv } from './shared/env.js';
import { counter } from './shared/components/counter.js';

const app = express();
const isProd = process.env.NODE_ENV === 'production';

// Dev: Vite middleware serves shared/, public/, and the HMR client runtime.
// Prod: serve the built bundle from dist/client.
if (isProd) {
  app.use(express.static('dist/client'));
} else {
  const vite = await createViteServer({ server: { middlewareMode: true } });
  app.use(vite.middlewares);
}

// Default layout. Wraps every res.renderView() response unless overridden.
function layout(locals, page) {
  return t.htmlWithDocType({ lang: 'en' }, [
    t.head([
      t.meta({ charset: 'utf-8' }),
      t.meta({ name: 'viewport', content: 'width=device-width, initial-scale=1' }),
      t.title(locals.title ?? 'My App'),
      t.link({ rel: 'stylesheet', href: '/style.css' }),
    ]),
    t.body([
      page(locals),
      t.script({ type: 'module', src: isProd ? '/client.js' : '/client.js' }),
    ]),
  ]);
}

app.use(kensingtonView({ defaultLayout: layout }));

app.get('/', (req, res) => {
  const env = makeServerEnv();
  res.renderView(
    () => renderForHydration(counter, { initial: 0 }, 'counter', { context: env }),
    { title: 'Counter' },
  );
});

const httpServer = http.createServer(app);
const live = await liveServer({ persistence: { kind: 'memory' } });
await live.attach(httpServer);

httpServer.listen(3000, () => console.log('http://localhost:3000'));
```

A per-request `env` bag is the canonical way to thread runtime values into shared components. See [Pattern 0. options.context](hydration.md#pattern-0-optionscontext-default).

## `client.js`

```javascript
import { registerComponents } from 'kensington';
import { connectLive } from 'kensington/live';
import { makeClientEnv } from './shared/env.js';
import { counter } from './shared/components/counter.js';

const transport = connectLive();
const env = makeClientEnv({ userId: crypto.randomUUID(), transport });

registerComponents({ counter }, { context: env });
```

`connectLive()` with no args connects to the default path on the current origin. `registerComponents({ counter })` finds every `data-k-mount` element that the server emitted with name `'counter'`, hydrates each one, and hands it the same `env` shape the server constructed.

## `shared/env.js`

```javascript
import { signal } from 'kensington';

export function makeServerEnv() {
  return {
    userId: 'ssr',
    transport: null,
    toasts: signal([]),
  };
}

export function makeClientEnv({ userId, transport }) {
  return {
    userId,
    transport,
    toasts: signal([]),
  };
}
```

Same shape on both sides. Different runtime values. Never serialized. The component reads `env.transport`, `env.userId`, etc. without knowing which environment it is running in.

## `shared/signals.js`

```javascript
import { liveSignal } from 'kensington/live';

// Declare each live signal once. Import the binding from any module that needs it.
export const totalClicks = liveSignal(0, 'total-clicks', { persist: true });
```

Module-scope `liveSignal` declarations are safe to evaluate before `liveServer()` or `connectLive()` registers. The placeholder upgrades automatically once the transport is wired. See [Declare each name once](live/basics.md#live-signals-declare-each-name-once).

## `shared/components/counter.js`

```javascript
import { t, signal, computed } from 'kensington';
import { totalClicks } from '../signals.js';

export function counter({ initial = 0 }, env) {
  const count = signal(initial);
  const label = computed(() => count.get() === 1 ? 'click' : 'clicks');

  return t.section({ class: 'counter' }, [
    t.h2('Counter'),
    t.p([
      t.button({ onclick: () => {
        count.set(n => n + 1);
        totalClicks.set(n => n + 1);
      } }, '+'),
      ' ',
      t.span([count, ' ', label, ' on this tab. ', totalClicks, ' across all tabs.']),
    ]),
    t.p({ class: 'user' }, ['User: ', env.userId]),
  ]);
}
```

The function runs once per mount on the client and once per request on the server. `count` is per-tab. `totalClicks` is shared across every connected browser. `env.userId` differs per client.

## Run

```bash
npm install
npm run dev
# open http://localhost:3000
```

Edits to `shared/components/*.js` hot-swap in place. Edits to `server.js` require restart.

## Where to go from here

- **Routing.** Add more `app.get(...)` handlers, each rendering a different component via `res.renderView`. For client-side routing inside a single component see the [hash router example](examples/reactive.md#reactive-data-hash-router-as-signals).
- **Styling.** Two options. Tailwind ([recipes/styled.md](recipes/styled.md#tailwind-css)) or `styled` for CSS-in-JS with pseudo-selectors and composition ([recipes/styled.md](recipes/styled.md)).
- **Forms.** [useForm](recipes/helpers.md#useform-field-state-validation-errors-submit-lifecycle) and [Form with validation errors](examples/html.md#form-with-validation-errors).
- **More components.** Add files under `shared/components/`. The Vite glob in `vite.config.js` already covers them for HMR. Register each one in `client.js` and import it where the server route needs it.
- **Persistence.** Swap `{ kind: 'memory' }` for `{ kind: 'sqlite', path: './data/live.db' }` once values need to survive restart. See [Persistence backend](live/server.md#persistence-backend).
- **Production build.** `npm run build` outputs `dist/client/`. `npm start` runs the server with `NODE_ENV=production`, serving the built bundle.

## Recommended packages

Two companion packages cover common pain points. Install them upfront when starting a new project.

### `kensington-eslint-plugin` (any project that uses signals)

ESLint rules that catch reactive bugs at lint time. **Install in every project that uses `signal()`/`computed()`/`effect()`.** Catches `.set()` inside a computed derivation, `.get()`-then-`.set()` self-loops, async writes inside effects, missing keys on `signal()` calls inside a computed, helper-function traps that escape lexical analysis, and more.

#### Canonical setup. Copy these three blocks verbatim.

**1. Install. Pin v0.5.0 or newer.** Earlier versions lack `strict`, the helper-trap rule, and the cross-file checker that this guide depends on.

```bash
npm install --save-dev 'kensington-eslint-plugin@^0.5.0'
```

**2. `eslint.config.js`. Use the `strict` config, not `recommended`.**

```js
import js from '@eslint/js';
import kensington from 'kensington-eslint-plugin';

export default [
  js.configs.recommended,
  kensington.configs.strict,             // mandatory for new projects
  // kensington.configs.style,           // optional, opt-in formatting rules
];
```

**3. `package.json` lint script. Chain `kensington-check-reactive` after `eslint .`.** Without it, the cross-file helper-function trap is invisible to per-file ESLint.

```json
"scripts": {
  "lint": "eslint . && kensington-check-reactive src --quiet"
}
```

If any of these three lines is wrong, the protection this guide promises is not in effect.

#### Why strict over recommended

`strict` extends `recommended` with two extra rules and promotes every reactive-correctness `warn` to `error`:

- **`no-helper-function-trap`** (error in strict; warn in recommended). Single-file call-graph analysis catching unkeyed `signal()`/`computed()`/`.transform()` inside helper functions reachable from a reactive callback (`computed(fn)`, `effect(fn)`, `signal.transform(fn)`, `signal.mapWithKey(key, fn)`). The existing `no-new-signal-in-computed` and `no-new-computed-in-computed` rules only catch the LEXICAL case (the call is written directly inside `computed(() => ...)` in the source). The helper-trap rule catches the call-stack case. `function row(item) { signal(false) }` called from `mapWithKey('id', row)`. The lexical rule misses this, and the helper-trap rule catches it. This is the trap nearly every helper-style component falls into.
- **Optional: `require-reactive-key`** (not enabled by any config). Available as a standalone rule for projects that want paranoid refactor-safety: it flags every unkeyed `signal()` / `computed()` / `.transform()` call site, including at module scope. Module-scope keys are no-ops at runtime but the rule guarantees that a future lift into a reactive scope finds a key already in place. Opt in explicitly with `'kensington/require-reactive-key': 'error'` after `kensington.configs.strict` if you want that posture.

  Note: `no-ignored-effect-return` (under strict) fires on top-level `effect(...)` calls whose return value is discarded, even when the effect is meant to live for the page lifetime. The canonical pattern is to assign the return: `const themeEffect = effect(() => {...});`. If the binding is genuinely unused elsewhere, prefix with underscore (`const _themeEffect = ...`) to silence the unused-var rule; the kensington rule is satisfied by any assignment.

Pick stable, descriptive keys: `'theme'`, `'undo-stack'`, `\`cell-${address}-display\``, `\`${item.id}-isActive\``. Treat the second argument as mandatory, not optional.

#### Why chain `kensington-check-reactive`

ESLint runs per file, so even `strict` cannot see when a helper defined in one file is called from a reactive callback in another (helper in `cell.ts`, callback in `grid.ts`). `kensington-check-reactive` (shipped with the plugin v0.5.0+) walks the project, builds a project-wide call graph across imports, and reports unkeyed `signal()`/`computed()`/`.transform()` calls inside any function reachable from a reactive callback anywhere. Chained into `lint`, it adds a sub-second cross-file pass to every `npm run lint`. No new command to remember.

`--quiet` makes it exit-code-only; ESLint's own output stays visible, and the cross-file check fails the script (non-zero exit) on findings. Drop `--quiet` to print findings inline above the lint output. Run standalone with `npx kensington-check-reactive src`.

Suppress per call site with an inline `// kensington-check-reactive-ignore` comment, either at the end of the suppressed line or on the line above. Intended for the lazy-registry pattern documented in [Lazy registries called from reactive callbacks](reactive/lists.md#lazy-registries-called-from-reactive-callbacks); the script can't tell whether the lazy creation has been pre-seeded by the consumer, so the suppression comment is the author's confirmation that the call is safe.

The binary is **experimental** as of v0.5.0. Its CLI flags, output format, and suppression-comment syntax may change in later releases. The chain-into-`lint` recommendation is robust against output-format changes (exit code is the contract).

For git-level enforcement, add a pre-commit hook via [`simple-git-hooks`](https://www.npmjs.com/package/simple-git-hooks):

```json
"scripts": { "prepare": "simple-git-hooks" },
"simple-git-hooks": { "pre-commit": "npm run lint" }
```
