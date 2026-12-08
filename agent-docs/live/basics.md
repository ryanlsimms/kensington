# Live signals basics

> Use this file for `liveSignal` on the client, the client entry, esbuild bundling, write ordering, atomic `.set(fn)`, connection drop and status, transport control, serializable values, and mixing live and local signals. Server setup is in [server.md](server.md). Larger patterns and the auto-unsubscribe trap are in [patterns.md](patterns.md).

## Summary

```js
// Shared component file
import { t, signal } from 'kensington';
import { liveSignal } from 'kensington/live';

export function counter(state, ctx) {
  const count = liveSignal(state.count ?? 0, 'counter');   // shared, synced
  const draft = signal('');                                // local-only
  return t.button({ onclick: () => count.set(c => c + 1) }, count);
}
```

The only new primitive is `liveSignal(initial, name, options?)`. Everything else is standard kensington: `.get()`, `.set()`, `.transform()`, and `.mapWithKey()` all work on a live signal exactly as on a regular signal. Use `.get()` to read, as with any signal. Computeds derived from a live signal stay local; each client recomputes from identical inputs.

The third argument is an options bag. Today it accepts one field, `persist` (boolean, default false). See "Persistence policy" below.

**Naming is scoping.** The runtime is oblivious to URL, user, room, or document. The user encodes scope in the name. Common patterns: `'counter:global'`, `'drafts:user:7'`, `'doc:42:title'`, `'cell:sheet:5:A1:raw'`.

**TypeScript narrowing on initial values.** Same trap as plain `signal()` (see "TypeScript inference for literal initial values" in [Signal API](../reactive/signals.md#signal-api)). `liveSignal({ users: [] }, 'presence:list')` infers `Signal<{ users: never[] }>` and later `.set({ users: [me, you] })` fails to typecheck. Fix the same way at every `liveSignal` call whose initial form doesn't exhibit the full value shape. Pass the type parameter explicitly, or annotate the array inside the initial.

```ts
// Pass the type parameter.
const presence = liveSignal<PresenceList>({ users: [] }, 'presence:list');

// Or annotate the array inside the initial.
const presence = liveSignal({ users: [] as User[] }, 'presence:list');

// Same trap with arrays. `liveSignal([], 'stickies')` infers `Signal<never[]>`.
const stickies = liveSignal<Sticky[]>([], 'sticky-list');
```

The runtime accepts any value. Only the static type is narrow.

**Three calls to set up.** One per environment:

- Component file: `liveSignal(initial, name)`. Works in both server and client.
- Server entry: `liveServer({ persistence, canRead, canWrite, onConnect, onSocketClose, heartbeatInterval })`, then `.attach(httpServer)` (Node) or spread `.bunWebsocket()` into the Bun default-export's `websocket` slot. `.attach()` returns the underlying `ws` `WebSocketServer` so you can iterate `clients` or call `terminate()` directly when implementing admin or diagnostic features.
- Client entry: `connectLive({ url, reconnect, onStatus })` before the first render that touches a live signal.

**One import path. `kensington/live`.** Everything you need is here. `liveSignal`, `connectLive`, `liveServer`, types. Safe to import on both server and client. Works for bundler users (esbuild, Vite, etc.) AND for no-bundler importmap deployments. All node-only dependencies (`ws`, `better-sqlite3`, `node:http`) are loaded via lazy dynamic import inside `liveServer()` and `attach()`, so a browser that fetches `/lib/kensington/esm/live/index.js` from a static-served `node_modules` never resolves them. For bundlers (esbuild `--platform=browser`, Vite browser build), the package exports map includes a `browser` condition on `kensington/live` that automatically resolves to the client-only subpath, so server deps are never bundled. The narrower subpaths `kensington/live/client` and `kensington/live/server` exist for users who want environment boundaries enforced at the import level; the unified path is the default.

Connection status is not a separate export. It is a `.status` field on the handle returned by `connectLive()` (client) and `liveServer()` (server).

**When to use this vs. a regular signal:**

- Local UI state (text-input drafts, hover, expanded toggles) → `signal`.
- State that should survive a refresh OR be visible to other connected tabs → `liveSignal`.
- Derived values (counts, filters, formatted strings) → `computed`. Always recomputes locally from inputs; never use `liveSignal` for derivations.
- Race-sensitive counters or atomic increments → `liveSignal` with caveat (see "Last-write-wins" below).

**When NOT to use it:** character-level collaborative text editing. `liveSignal` set on a whole document body is last-write-wins, which loses characters under concurrent typing. Use op-based sync (see `local-notes/collab-pad/` for an example) instead.

## Client entry

```js
import { registerComponents } from 'kensington';
import { connectLive } from 'kensington/live';
import { counter } from './shared/counter.js';

// No `url` needed — connectLive defaults to '/__kensington/live', matching
// liveServer's default path. Override only when your server mounts elsewhere
// or the WebSocket lives on a different host (e.g. wss://api.example.com/...).
connectLive({
  reconnect: { initialDelay: 250, maxDelay: 30_000, maxRetries: Infinity, onFocus: true },
  onStatus: status => { document.documentElement.dataset.live = status; },
});

registerComponents({ counter });
```

The default path (`'/__kensington/live'`) is deliberately namespaced so it can't collide with user-defined routes (`/live`, `/ws`, `/api/...` etc). Override on both ends if you need a different shape: pass `path` to `liveServer` and `url` to `connectLive`.

`onStatus` receives one of `'connecting'`, `'connected'`, `'reconnecting'`, `'disconnected'`. Render a connection pill from it in your UI. `'disconnected'` is reachable two ways. Either `transport.close()` (terminal until app restart) or `reconnect.maxRetries` exhausted by repeated failed attempts. The latter stops scheduling further attempts; call `transport.reconnect()` to reset the counter and try again, or wait for the window-focus retry described below.

`connectLive` is fire-and-forget. The transport is a singleton, registered globally. `liveSignal` finds it automatically. There's no per-component wiring.

The transport reconnects with exponential backoff. Writes attempted while connecting or reconnecting are buffered and replayed when the connection opens. Writes attempted after the transport reaches `disconnected` are rejected. Inbound updates missed during the disconnect window are caught up by the snapshot the server sends after reconnecting. A snapshot with no stored or declared value restores the client initial value and resets its recorded update version. This lets the client accept new updates after a memory backed server restarts its counter. Newer pending writes stay visible until their own results arrive.

The transport also retries immediately when the window regains focus or the tab becomes visible again (`visibilitychange` and `focus` listeners), skipping the remaining backoff delay. This covers a connection dropped for a long time, such as a laptop sleep or an internet outage while the tab was in the background, so a returning user does not sit on the last scheduled retry. It fires even after `reconnect.maxRetries` is exhausted, since a returning user is a fresh signal worth one more attempt. Pass `reconnect: { onFocus: false }` to `connectLive` to disable it; it is also a no-op outside a browser.

The transport also closes its WebSocket on `pagehide` and reconnects on `pageshow`. This lets a document restored from the browser back-forward cache start with a fresh socket and suppresses the expected browser error from the socket that was frozen or closed during navigation. Live signal subscriptions and values remain attached to the transport while the document is cached.

## Bundler setup (esbuild)

`kensington/live` has a `browser` export condition that resolves to a client-only entry (`esm/live/client.js`), which excludes the server deps (`ws`, `better-sqlite3`, `node:fs`, etc.). With `--platform=browser`, esbuild should activate this condition automatically.

In practice, when kensington is installed via a `file:` symlink (the standard local-dev and monorepo setup), esbuild 0.19.x may resolve via the `import` condition instead, pulling in the full entry that lazy-imports Node builtins. The reliable fix is `--external:"node:*"`:

```bash
esbuild src/client.ts \
  --bundle \
  --outfile=public/client.js \
  --format=esm \
  --platform=browser \
  --external:express \
  --external:ws \
  --external:better-sqlite3 \
  "--external:node:*"
```

The quotes around `"--external:node:*"` prevent the shell from glob-expanding `node:*`. The Node built-in imports inside sqlite.js and server.js are all `await import('node:...')` (lazy, never called in the browser), so marking them external lets the bundle include those files without the browser ever trying to resolve the imports at runtime.

**Do not mark `kensington/live` itself as external** (`--external:kensington/live`). That leaves a bare `import { connectLive } from "kensington/live"` in the output that the browser cannot resolve — the whole client module fails to load and nothing reactive works.

**Vite** automatically uses the `browser` export condition and handles this correctly without extra config.

### Aliasing to the slim bundle

A production Vite build often aliases `kensington -> kensington/dist/slim/min` to drop the tag class from the client bundle. This is safe alongside `kensington/live`: the slim bundle externalizes every `esm/lib/reactive/*.js` module (signal, hydration-scope, ssr, etc.), so it and the live subpath resolve to the same on-disk file for each reactive module. `signal.set()` from the live transport wakes `effect()` from the slim bundle without any extra config.

## How writes are ordered

The server assigns a version number to each accepted write. The latest accepted value wins. For direct value writes (`sig.set(value)`), if two clients call simultaneously, both reach the server, the server applies them in arrival order, and the later value wins. This is correct for "set this to that" intent (theme changes, status flags, direct overrides) but unsafe for read-modify-write intent.

For read-modify-write — where the new value depends on the current value — use `.set(fn)`. See the next section.

## Atomic updates with `.set(fn)`

When the new value depends on the current value (counter increment, append to a list, toggle a flag, merge into an object), pass a function to `.set` instead of a value. The library handles atomicity automatically via compare-and-swap.

```js
counter.set(n => n + 1);
viewers.set(prev => ({ users: [...prev.users, me] }));
reactions.set(prev => ({ ...prev, [me]: emoji }));
items.set(prev => prev.filter(it => it.id !== removedId));
messages.set(prev => [...prev, { id, text, by: me, at: Date.now() }]);
```

### How it works

1. **The function runs locally for an optimistic apply.** The local Signal updates immediately so the UI is responsive. No spinner needed.
2. **The library sends a CAS request** with the version number the client believed was current.
3. **The server checks the version.** If it matches the registry's current version for the name, the write is applied + broadcast. If it doesn't (because another client got there first), the server rejects with the current value and version.
4. **On conflict, the library re-runs `fn` against the new authoritative value** and tries again. This loops until success or until a small retry cap is hit.

The end-to-end guarantee: **`fn` always operates on the server's authoritative value.** Concurrent calls converge to the right answer.

```js
// Both tabs call this within milliseconds of each other.
viewers.set(prev => ({ users: [...prev.users, env.userId] }));

// Server applies tab A: { users: [A] }.
// Server applies tab B: fn runs against { users: [A] }, result { users: [A, B] }.
// Both end up in the list. No race.
```

### What `.set(fn)` returns

A Promise that resolves when the server confirms the write, or rejects on permanent failure (canWrite denied, value not serializable, retry cap exhausted). Most callers ignore the return; if you need to know when the write has landed, `await sig.set(fn)`.

### When to use which form

- **`.set(value)`** for direct assignment. Theme changes, status flags, selection changes, anything that overwrites without caring what was there before.
- **`.set(fn)`** when the new value depends on the current one. Lists, objects, counters, anything where read-modify-write would be a race.

### Caveats

- **The function must be pure AND synchronous.** Side effects inside `fn` will run multiple times if the server reports conflicts and the library retries. Async functions (`async fn` or any function that returns a Promise) silently corrupt the value because the Promise serializes to `{}` on the wire. The lint plugin's `kensington/no-async-set` rule catches the syntactic `async` case; the runtime returns nonsense for any other Promise-shaped return.
- **Large values pay the bandwidth.** With `.set(fn)`, the full computed value travels over the wire each retry. Fine for normal-sized collections; consider a server-side writer pattern for genuinely large state.
- **Trust model is "cooperative."** Any authenticated client can write any value via `.set(fn)`. For state where the server must validate transitions (auctions, money, voting), pair `.set(fn)` with a per-signal `canWrite` predicate. See "canRead / canWrite" above.

### Why this replaces the per-user-slot pattern for cooperative state

Earlier versions of this doc recommended per-user slots + a server-side aggregator for collections like a viewers list. That pattern still works and is still the right call when transitions need server-side validation (auctions, locked records, server-authoritative rules). For purely cooperative state, `.set(fn)` is the simpler primitive: clients write directly to the shared signal, the library handles concurrency, no aggregator boilerplate.

## Connection drop and recovery

On disconnect:
- Status flips to `reconnecting`.
- Writes called while disconnected are buffered in the transport.
- Inbound updates from other clients are lost (server has no per-client write log in v1).

On reconnect:
- Server sends a `snapshot` for every subscribed name.
- Snapshots arrive at the client and apply via `_setFromRemote` (no re-broadcast).
- Multi-value snapshots and `batch-update` frames apply their values immediately. Automatic batching lets effects and DOM bindings observe the final combined state after the current code finishes.
- Buffered outbound writes flush.

Server restart with `{ kind: 'sqlite' }`: registry reloads from the database for every name that was previously written with `persist: true`. Clients reconnect and resync. State survives.

Server restart with `{ kind: 'memory' }`: registry is empty after restart, even for `persist: true` signals. The first client to connect re-creates names via their `liveSignal(initial, ...)` calls. Acceptable for demos. Use sqlite for any real use case.

Transient signals (`persist: false`, the default) never round-trip through the backend regardless of `persistence` config. A server restart wipes them; clients reconnect, re-subscribe, and start producing fresh values via their next `.set()` call.

## Reading the connection status reactively

The status signal lives on the transport handles. Read `connectLive().status` on the client and `liveServer().status` on the server. Both are reactive `Signal<ConnectionStatus>` values:

- On the client: `'connecting' | 'connected' | 'reconnecting' | 'disconnected'`, updating on every WebSocket lifecycle transition.
- On the server: always `'connected'`. The server doesn't have an outbound socket of its own.

A shared component cannot reach the handle on its own. Pass the signal in as data and wire both entry points:

```js
// shared/status-pill.js. Used by both server and client.
import { t } from 'kensington';
/** @typedef {import('kensington/live').ConnectionStatus} ConnectionStatus */
/** @typedef {import('kensington').Signal<ConnectionStatus>} StatusSignal */

/** @param {StatusSignal} status */
export function statusPill(status) {
  return t.span({ class: status.transform(s => `pill pill-${s}`, 'status-class') }, status);
}
```

TypeScript users: import the type from `'kensington/live'` directly. `ConnectionStatus` is exported from both the unified path and the `client.d.ts` subpath.

```js
// server.js
const live = await liveServer({ /* ... */ });
res.send(renderForHydration(state => statusPill(live.status), state, 'statusPill'));
```

```js
// client.js
const live = connectLive();
registerComponents({ statusPill: state => statusPill(live.status) });
```

The `onStatus` callback option on `connectLive` still fires for imperative consumers; the signal and the callback both update on the same transition.

## Transport lifecycle control

The `ClientTransport` returned by `connectLive` exposes three methods beyond the reactive `status` signal. All three are safe to call repeatedly.

- `transport.close()`. Terminal. Stops reconnect attempts, closes the WebSocket. After this, `liveSignal` calls still return a local Signal but no traffic flows. Use on full app teardown (single-page-app route swap, test cleanup).
- `transport.reconnect()`. Drop the current WebSocket and immediately open a new one. The transport handle and subscriptions stay alive. Pending writes reject with `reason: 'disconnected'` because the server may already have applied an unacknowledged write. Replaying an updater could apply it twice. The reconnect snapshot reconciles optimistic local values and update ordering even when the server has no stored value. Backoff resets so the first attempt is fast. Use this for reconnect buttons and for paths that need a fresh snapshot after user identity changes.
- `transport.unsubscribe(name)`. Stop subscribing to a specific name. The local Signal stays valid; it just stops receiving server pushes. Less common than `signal.stop()`, which is the documented way to wind a single live signal down.

## Values must be JSON-serializable

Every value that lands in a `liveSignal` travels over the WebSocket as JSON. The transport rejects writes that would crash or silently mangle on serialization:

- **Circular references, BigInts, Maps, Sets, Dates, class instances** — `JSON.stringify` throws or drops data. `.set()` is refused; a once-per-name `console.warn` fires; the local signal stays at its previous value (so local and remote stay in sync).
- **Functions and Symbols** — at the top level these stringify to `undefined`. Same treatment as above. Inside an object they're silently dropped by `JSON.stringify` (this is standard JSON behavior; the transport doesn't try to second-guess it).
- **Plain objects, arrays, strings, numbers, booleans, `null`** — fine.

For values that need richer types (Dates, Maps, etc), shape them as plain JSON before writing: `livedAt.set(date.toISOString())`, `tags.set([...mySet])`. The receiving side re-hydrates with `new Date(value)` etc. in its render code.

## Mixing live and local signals

A component is free to use both shapes. The reactive graph doesn't care:

```js
export function todos(state, ctx) {
  const items   = liveSignal(state.items ?? [], 'todos:list');  // shared
  const draft   = signal('');                                    // local
  const editing = signal(null);                                  // local

  // Derives across both. Re-runs when either changes. Recomputed locally.
  const visible = computed(() => editing.get() === null ? items.get() : items.get().filter(i => i.id !== editing.get()));
  // ...
}
```

Local signals stay local even when they live inside the same component as a live signal. Computeds derived from a live signal are themselves local; the inputs are synchronized, so every client recomputes identical outputs.

## What's deliberately not here

- **No CRDT / OT.** Plain last-write-wins per name. For collab-editing text, use op-based sync (see `local-notes/collab-pad/`).
- **No optimistic-update primitive.** The local `.set()` IS the optimistic update; the server's snapshot reconciles when it arrives. If you need explicit pending/confirmed states, mirror the live signal with a local one and reconcile manually.
- **No presence helpers.** Easy to build on top: one `liveSignal({ activeIds: [...] }, 'presence:room:5')` set on connect/disconnect.
- **No `defineServerOp` yet.** Phase 3 of the plan. Until then, race-sensitive operations need server-side application code.
- **No per-route or per-component scoping.** Encode it in the name.

## Lint and runtime warnings

The kensington-eslint-plugin ships two rules specific to liveSignal:

- **`kensington/no-async-set`** (`recommended` config, `error`). Flags `.set(async fn)` on any signal. An async updater returns a Promise instead of the next value. For a liveSignal that Promise serializes to `{}` on the wire and silently corrupts every subscriber. Fix: await the async work first, then call `.set(resolvedValue)`.
- The general `signal`/`computed`/`effect` reactive-correctness rules also flag liveSignal in the same situations (signal inside an effect, helper-function trap, etc.). See [reactive/pitfalls.md](../reactive/pitfalls.md) for the full list.

Runtime warnings fire once per name (or once per process, where noted):

- **Initial-value mismatch.** Two callers of `liveSignal('foo', initialA)` and `liveSignal('foo', initialB)` with differing primitive initials. The second caller's initial is ignored. The cached signal's current value is returned.
- **Persist-flag mismatch.** Two callers of `liveSignal('foo', initial, { persist: true })` and `liveSignal('foo', initial, { persist: false })`. The first declaration wins. The policy is global to the name. Pass the same flag at every call site to silence.
- **canWrite-flag mismatch.** Same shape. First declaration wins per name.
- **Unserializable value.** A `.set()` with a value that JSON cannot round-trip. The local set is rejected (no broadcast, no local update) so the in-memory state stays consistent with what other clients see.
- **liveSignal before transport.** `liveSignal()` called before `liveServer({...})` or `connectLive(...)` has registered returns a placeholder `Signal` that automatically rewires to the live registry when a transport later registers. Module-scope declarations like `export const x = liveSignal(0, 'name')` work without import-ordering tricks. Pre-upgrade reads and writes both work locally. On upgrade the placeholder's current value seeds the registry entry, so single-client / fresh-registry flows (tests, first boot) get the pre-upgrade write as their canonical value. If the registry already holds a value for that name, the mirror's first run overwrites the placeholder with the authoritative value and the pre-upgrade local write is silently lost. Pre-upgrade writes do not broadcast.

## Live signals. Declare each name once

When a `liveSignal(initial, name, opts?)` call needs to be referenced from more than one module, declare it once in a shared file and import the exported binding everywhere else. Do not call `liveSignal(...)` again with the same name from a second module just to "get the same instance back." The runtime caches by name so it works at runtime, but the duplication invites drift (different `initial` values, different `canWrite` predicates) and obscures which module owns the declaration.

```javascript
// shared/registry.js
import { liveSignal } from 'kensington/live';

export const capacity = liveSignal(0, 'meta:capacity', { canWrite: 'server-only' });

// server.js
import { capacity } from './shared/registry.js';
capacity.set(60);

// component.js
import { capacity } from './shared/registry.js';
t.span([capacity, ' seats']);
```

Module-scope declarations are safe even before `connectLive()` / `liveServer()` registers; `liveSignal()` returns a placeholder that automatically rewires to the live registry on transport register. So the shared-file pattern works for every consumption site, including server-only writers, SSR render functions, and client-side bindings.
