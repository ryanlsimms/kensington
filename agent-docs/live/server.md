# Live signals on the server

> Use this file for `liveServer` setup with Express or Hono, persistence, `canRead` and `canWrite`, connection hooks, server-side `live.get` and `live.set`, server-side subscriptions, per-user names, and SSR state threading. The client side is in [basics.md](basics.md).

## Server entry

### Node + Express + `ws`

```js
import http from 'node:http';
import express from 'express';
import { renderForHydration } from 'kensington';
import { liveServer } from 'kensington/live';
import { counter } from './shared/counter.js';

const app = express();

const live = await liveServer({
  persistence: { kind: 'memory' },               // or { kind: 'sqlite', path: './data/live.db' }
  onConnect: (ws, req) => ({ user: decodeSession(req.headers.cookie) }),
  canRead:  (name, ctx) => ctx.user != null,
  canWrite: (name, ctx) => ctx.user != null,
});

app.get('/', (req, res) => {
  const state = { count: live.get('counter') ?? 0 };
  res.type('html').send(renderForHydration(counter, state));
});

const server = http.createServer(app);
await live.attach(server);                       // mounts the WebSocketServer at path '/__kensington/live'
server.listen(3000);
```

### Bun + Hono

```ts
import { Hono } from 'hono';
import { renderForHydration } from 'kensington';
import { liveServer } from 'kensington/live';
import { counter } from './shared/counter.ts';

const app = new Hono();

const live = await liveServer({
  persistence: { kind: 'memory' },
  onConnect: (ws, req) => ({ user: decodeSession(req.headers.get('cookie')) }),
  canRead:  (name, ctx) => ctx.user != null,
  canWrite: (name, ctx) => ctx.user != null,
});

app.get('/', c => {
  const state = { count: live.get('counter') ?? 0 };
  return c.html(renderForHydration(counter, state));
});

export default {
  port: 3000,
  fetch(req, server) {
    if (new URL(req.url).pathname === '/__kensington/live' && server.upgrade(req, { data: { req } })) {
      return;                                    // upgrade returns synchronously; close the fetch handler
    }
    return app.fetch(req, { server });
  },
  websocket: live.bunWebsocket(),
};
```

The `data: { req }` payload is required so `onConnect(ws, req)` can see the original headers. Without it, `req` arrives as `undefined`.

### Persistence backend

The server-side `persistence` option selects WHERE persisted writes land. Per-signal `{ persist: true }` (see "Persistence policy" below) opts into using whichever backend is configured.

- `{ kind: 'memory' }` (default). Loses state on process restart. Fine for demos and tests.
- `{ kind: 'sqlite', path: './data/live.db', flushInterval: 250 }`. Writes are debounced (default 250ms) and written in a single transaction. Reads go through an in-memory mirror that's warmed from the database on startup. Requires `better-sqlite3` (optional peer dependency. `npm install better-sqlite3`).

There is intentionally no third-party adapter interface in v1. If you need redis/postgres/etc., re-implement the small adapter shape (`get / set / delete / all / list / close`) directly inside your project.

### Persistence policy

The third argument to `liveSignal(initial, name, { persist })` declares the per-name policy. Default false. Mirrors the `persist` flag on `ContentTag` options. The cheap option is the default at both layers. False on a tag means "stop effects on DOM removal"; false on a live signal means "drop the entry when nobody's listening." `persist: true` is the explicit opt-in for archival behavior.

```js
// Transient. Default. Lives in memory only. Server restart wipes it.
// Dropped from the server registry 30s after the last subscriber leaves.
const cursor = liveSignal({ x: 0, y: 0 }, `cursor:user:${tabId}`);

// Persisted. Writes flow to the configured backend (memory or sqlite). The
// registry entry stays alive until an explicit `live.delete(name)`.
const stickyNote = liveSignal({ x, y, text }, `sticky:${id}`, { persist: true });
```

What each value means concretely.

`persist: false` (default).

- **Backend writes.** Skipped. Even with `persistence: { kind: 'sqlite' }` configured, an transient name never hits disk.
- **Registry lifetime.** Dropped 30s after the last subscriber unsubscribes. The grace period covers brief reconnects and the local sleep-wake cycle. A new subscriber inside the grace window cancels the pending drop and keeps the entry.
- **Cross-boot persistence.** None. Server restart wipes the value.

`persist: true`.

- **Backend writes.** Every `.set()` flows to the configured backend. With a memory backend, that's still in-memory only. The flag and the backend are orthogonal. The flag declares intent. The backend decides destination.
- **Registry lifetime.** Indefinite. The entry stays until `live.delete(name)` or process shutdown.
- **Cross-boot persistence.** With sqlite, yes. The server warms the registry from disk on boot.

The persistence backend (`persistence: { kind: 'memory' | 'sqlite' }`) and the per-signal `persist` flag are orthogonal. The backend says WHERE. The flag says WHETHER. A `persist: true` signal against a memory backend writes to memory (same observable result as the default, but the intent is recorded for the day someone swaps to sqlite). A `persist: false` signal against a sqlite backend never touches disk.

**First declaration wins.** The policy is a property of the name, not of the call site. If `liveSignal('counter', { persist: true })` is declared once and another call passes `{ persist: false }` for the same name, the first wins and a once-per-name warning fires. Set `persist` explicitly at every call site for the same name to silence the warning.

**Disk-warmed names are policy-blank.** On boot, the server reads existing values from sqlite into the in-memory registry but does NOT preset their policy. The first declaration after boot (client SUBSCRIBE or server-side `liveSignal()` call) sets the policy. If no declaration arrives, the policy stays unset. Treated as false for write decisions, but the entry stays in the registry until an explicit declaration says otherwise. This means a code change from `persist: true` to `persist: false` cleanly takes effect on next boot. Old data on disk stays readable until the new transient declaration arrives and its grace-period drop fires.

**Server-side `live.set(name, value, { persist? })`.** The imperative server API accepts the same option. If the policy was already declared (via a client subscribe or a prior server-side `liveSignal`), the option is checked against the stored value and warns on mismatch. Otherwise the option sets the policy.

When to use each.

- **`persist: false`** for high-write, low-value-after-the-moment data. Cursor positions. Selection rings. "User is typing" indicators. Transient focus state. Anything where last-write-wins seconds-old data isn't worth a disk write or a memory slot once nobody's reading.
- **`persist: true`** for state that should survive a refresh, a reconnect after the grace window, or a server restart. Sticky notes. Document titles. Chat messages. User preferences. Anything where the value defines the application's state, not just its current moment.

### `canRead` / `canWrite`

`canRead` defaults to allow-all. `canWrite` accepts three forms.

```ts
type CanWrite =
  | 'any'                                                              // default. any authenticated client may write.
  | 'server-only'                                                      // no client may write. server writers (live.set, server-side liveSignal.set) still apply.
  | ((name: string, ctx: any, transition: { prev, next }) => boolean); // custom predicate. function form gets the proposed transition.
```

Both layers accept the same shape. `canWrite` lives on `liveServer({ canWrite })` (global) AND on `liveSignal(..., { canWrite })` (per-signal). A client write must pass BOTH the global predicate and the per-signal predicate. Default at each layer is `'any'`.

```js
const live = await liveServer({
  persistence: { kind: 'sqlite', path: './data/live.db' },
  onConnect: (ws, req) => ({ user: decodeSession(req.headers.cookie) }),
  canRead: (name, ctx) => ctx.user != null,
  canWrite: (name, ctx) => ctx.user != null,                           // global: must be authenticated.
});

const currentBid = liveSignal(null, 'auction:current-bid', {
  persist: true,
  canWrite: (name, ctx, { prev, next }) => {                           // per-signal: business rules.
    if (next.userId !== ctx.user.id) { return false; }
    if (next.amount < (prev?.amount ?? 0) + MIN_INCREMENT) { return false; }
    if (prev?.userId === ctx.user.id) { return false; }
    return true;
  },
});

const bidHistory = liveSignal([], 'auction:bid-history', {
  persist: true,
  canWrite: 'server-only',                                             // only server-side writers apply.
});

const proposedBid = liveSignal(null, `proposed-bid:user:${env.userId}`, {
  canWrite: (name, ctx) => name.endsWith(`:user:${ctx.user.id}`),      // owner-only.
});
```

`ctx` is whatever `onConnect(ws, req)` returned. If `onConnect` isn't provided, `ctx` is `{}`.

The third argument `transition` is `{ prev, next }`. `prev` is the current registry value (or `undefined` for fresh names). `next` is the proposed value. Use it to validate transitions: monotonic counters, bidding floors, append-only lists, anything where "is this a legal next state given the current one" is the right question.

The two-argument form `(name, ctx) => boolean` continues to work — predicates that ignore the third argument keep their existing behavior.

**`canWrite` is server-enforced.** The function runs on the server, never on the client. A client cannot bypass `canWrite` by tampering with its local copy — the server has its own copy and runs that one. The function declared in shared code DOES ship to the client's JS bundle, so its rules are visible to an attacker. That's information disclosure, not a security bypass. For predicates whose rules are secrets (fraud heuristics, hidden thresholds), define them in server-only code rather than shared modules.

**Don't use `isBrowser` inside `canWrite`.** `canWrite` always runs on the server, where `isBrowser === false`. `canWrite: !isBrowser` evaluates to `true` and allows all client writes — the opposite of the intent. Use `canWrite: 'server-only'` for "no client can write."

**Rejected client writes** are returned to the originator as `MSG_SET_FAIL` carrying the server version number and any authoritative stored or declared value for both `.set(value)` and `.set(fn)`. The client rolls back the optimistic local apply via `_setFromRemote` and rejects the Promise with a `LiveSetRejected` Error containing `signalName`, `reason`, `attemptedValue`, and `authoritativeValue`. When the server has no stored or declared value, the client returns to its own declared initial value. A newer pending write keeps its optimistic value visible while awaiting its own result. The error still records the rollback value in `authoritativeValue`. Other clients see nothing because the rejected value never reaches the registry. `MSG_ERROR` is reserved for `canRead` subscription rejection and is logged through `console.error`.

`LiveSetRejected` is exported as an importable interface from `kensington/live`. Import it for type-safe error narrowing:

```ts
import type { LiveSetRejected } from 'kensington/live';

try {
  await seat.set(userId);
} catch (err) {
  if (err instanceof Error && err.name === 'LiveSetRejected') {
    const e = err as LiveSetRejected<string>;
    console.log(e.signalName, e.reason, e.attemptedValue, e.authoritativeValue);
  }
}
```

`instanceof LiveSetRejected` is not available — `LiveSetRejected` is an interface, not a class. The `name === 'LiveSetRejected'` check plus the `as LiveSetRejected<T>` cast is the canonical narrowing pattern. The generic `T` matches the signal's value type.

**`canWrite` can read other live state.** The predicate runs synchronously on the server with access to the `live` handle (via closure). Reading `live.get('other:name')` inside the predicate body is safe and composes cleanly. Common pattern: a per-slot write predicate that gates on a separate `meta` signal's `state` field (poll-must-be-open, document-must-be-editable, auction-must-be-active). The read is a plain registry lookup — no subscription, no cycle. Example:

```ts
const liveHandle = await liveServer({ ... });
const vote = liveSignal(null, `vote:poll:${pollId}:user:${userId}`, {
  canWrite: (_name, ctx, { next }) => {
    if (ctx.userId !== userId) { return false; }
    if (next === null) { return true; }                       // allow clear on cleanup paths
    const meta = liveHandle.get(`poll:${pollId}:meta`);
    return meta?.state === 'open';
  },
});
```

`canWrite` must remain synchronous. Returning a Promise is not supported; the predicate is invoked inline during write processing and the registry write blocks on its result.

### Connection lifecycle hooks

`onConnect(ws, req) => ctx | Promise<ctx>`. Called once per WebSocket open. The returned object is threaded into `canRead`, `canWrite`, and `onSocketClose`. Use it to read cookies, validate tokens, attach a user id, anything per-connection.

`onSocketClose(ctx, ws) => void`. Called once per WebSocket close, with the `ctx` from `onConnect`. Use it to clean up per-user state instantly on disconnect (presence slots, locks, in-flight writes) without waiting for transient-drop TTLs. Closes the "abrupt-tab-close leaves stale data" window. Throws inside the callback are caught and logged.

`heartbeatInterval` (default `30_000` ms, `false` to disable). The `attach()` path pings every connected socket on the interval; any socket that does not pong before the next tick is terminated, which fires `onSocketClose`. Without this, silent drops (NAT timeouts, suspended laptops, dead Wi-Fi) leave the socket open from the server's perspective. Locks and presence held by the dead user never release until the OS eventually surfaces the close (minutes to hours, depending on TCP keepalive config). With this, the heartbeat surfaces the dead connection in ~one interval. No effect on `bunWebsocket()`. Configure Bun's `idleTimeout` and `sendPings` in your `Bun.serve` config for the same behavior on that path.

```js
const live = await liveServer({
  persistence: { kind: 'sqlite', path: './data/live.db' },
  onConnect:    (ws, req) => ({ user: decodeSession(req.headers.cookie) }),
  onSocketClose: ctx => {
    if (ctx.user) {
      // set(null) so any server-side aggregator watching these slots
      // re-derives with the user gone. live.delete would skip the
      // notification. See "live.delete is registry cleanup" below.
      live.set(`presence:user:${ctx.user.id}`, null);
      live.set(`typing:user:${ctx.user.id}`, null);
    }
  },
});
```

### Server-side `live.get` / `live.set`

For SSR state threading (so the first paint reflects the current registry value), call `live.get(name)` synchronously inside the route handler and thread the value into the `state` argument of `renderForHydration`. The client picks up the same value when its `liveSignal(initial, name)` is read at hydration; the snapshot the server sends over the WebSocket on connect either matches (silent) or supersedes (the live signal jumps to the newer value).

**Until the first `.set()` lands, the registry has no entry for the name and `live.get(name)` returns `undefined`.** This is true even though the Signal returned by `liveSignal(initial, name)` reads as `initial`. The server remembers that declared initial value and includes it in snapshots until a write seeds the registry. Use `live.get(name) ?? initial` in SSR route handlers. Do not skip the first server write just because `sig.value === newValue`. Without that write, `live.get` remains undefined. If the server has neither a registry entry nor a declared initial value, snapshots explicitly report the missing name and clients restore their own initial value.

`live.set(name, value)` is the canonical way to mutate from the server side (cron jobs, webhooks, admin endpoints). It updates the registry, persists, and broadcasts to all subscribed clients exactly as a client-initiated set would.

`live.list(prefix)` returns `[[name, value], ...]` for every name in the in-memory registry that starts with the prefix. Includes transient entries (`persist: false`) since the registry holds both kinds. Useful for SSR state pull-down, presence-style discovery, and any "what names exist right now under this prefix" query.

`live.delete(name)` removes from the registry, persistence, and the cached server-side Signal table. Use when the underlying entity (a deleted document, a removed user) goes away.

**`delete` is registry cleanup, not a value transition.** It does NOT notify existing subscribers and does NOT broadcast a "deleted" frame to clients. Cached server-side Signals (the ones returned by `liveSignal()` on the server) keep their last known value because no `_setFromRemote` is fired; client-side Signals likewise keep their last value. If a reactive aggregator was reading the deleted name, its derived view will continue to count the stale value.

**Use `live.set(name, null)` when you want the deletion to propagate.** A set to null fires the normal write pipeline (broadcast, subscribers notified, server-side observers re-run). Reactive aggregators tallying the slot will re-derive with the slot gone. The transient-drop grace period eventually reclaims the now-null entry. The same applies to clearing a user's slot on `onSocketClose`. Prefer `live.set(name, null)` over `live.delete(name)` whenever a server-side `effect()` or a connected client should observe the change.

`delete` is still the right call for names that should disappear without anyone reacting (admin-initiated removal of a poll that no aggregator watches; cleanup of stale debug entries).

`live.close()` tears down the WebSocket server created by `attach()` (terminates open clients, then closes the WSS), flushes pending sqlite writes, and closes the database. Call it from your SIGINT / SIGTERM handler before `httpServer.close()` so the HTTP server actually drains (open WebSocket upgrades otherwise keep `httpServer.close()` waiting forever).

### Server-side `liveSignal` as a reactive subscription

Outside of `renderForHydration`, `liveSignal(initial, name)` on the server returns a long-lived Signal that subscribes to registry updates. Client writes, other server-side writes via `live.set`, and writes from other server-side `liveSignal` instances all propagate into the local Signal. Wrap a `effect()` around it to react.

```js
import { effect } from 'kensington';
import { liveServer } from 'kensington/live';
import { liveSignal } from 'kensington/live';

const live = await liveServer({ persistence: { kind: 'sqlite', path: './data.db' } });

// Top-of-server boot. Outside any SSR call.
const counter = liveSignal(0, 'counter', { persist: true });

effect(() => {
  // Re-runs every time anyone writes to 'counter' (client or server).
  metrics.gauge('counter', counter.get());
  audit.log('counter changed', counter.get());
});
```

Same call shape everywhere. Two requests for the same auction id (or any same-name lookup, server-side) return the same cached Signal that subscribes to registry updates.

Lifecycle.

- **Caching.** Server-side `liveSignal('foo')` returns the same instance across calls regardless of whether the call is inside `renderForHydration`. The cache is process-global. Identical to how the client transport caches Signals per name. (Earlier versions had a per-request fresh Signal inside SSR mode; that distinction is gone since liveSignal is inherently a shared-by-name primitive.)
- **`.stop()`.** Tears down the subscription and removes the Signal from the cache. The next `liveSignal('foo')` call builds a new instance and re-subscribes.
- **Transient names with server observers stay alive.** The grace-period drop logic counts both client subscribers and server observers. A name declared `persist: false` whose only watcher is a server-side `effect()` stays in the registry as long as the effect is running. Stopping the effect (or calling `sig.stop()`) lets the grace-period drop fire.
- **Self-writes don't double-notify.** A server-side Signal that calls `sig.set(5)` flows through `applySet`. `applySet` notifies the observer callback. The callback calls `sig._setFromRemote(5)`, which sees the value equals the current local value and short-circuits. User effects re-run exactly once per write.

Use cases.

- **Telemetry, metrics, audit logs.** React to every client write.
- **Webhook fan-out.** Forward changes to Slack, Kafka, an event bus.
- **Server-side derivation.** `effect(() => { c.set(deriveFn(a.get(), b.get())); })` makes `c` server-authoritative. Same shape as a kensington-on-the-client `computed`.
- **Cross-system replication.** Forward writes to a second live server, a search index, a CDN cache.

What does NOT work.

- **Reading server-side subscribers from inside `renderForHydration`.** Effects are no-ops in SSR mode. A subscription set up at boot continues running, but a fresh effect created inside an SSR route won't subscribe.
- **Pre-existing references after `live.delete(name)`.** `delete` clears the cache and the observer entry. The Signal you held still works as a local Signal but no longer receives registry updates AND its last value is not cleared. Reactive aggregators reading that Signal will continue to see the stale value. If subscribers need to react to the removal, write `live.set(name, null)` instead; `delete` is for registry hygiene when no one is watching.

### Per-user `liveSignal` names with an SSR placeholder identity

A shared component that reads or writes a per-user signal (`liveSignal(false, \`winner:user:${env.userId}\`)`) faces an awkward question. The server has no per-tab identity at SSR time. The client knows its tab id via `sessionStorage`. So the same call site runs with different `userId` values on each side.

The shape that works:

```js
// shared/auction-page.js
export function auctionPage(state, env) {
  // env.userId differs between SSR and client takeover. That's fine.
  // The SSR call constructs a cached Signal under 'winner:user:ssr'.
  // The client call constructs a cached Signal under
  // 'winner:user:<real-tab-id>'. Two different names, two different
  // signals, no collision.
  const winning = liveSignal(false, `winner:user:${env.userId}`);
  // ...
}

// server.js
res.send(renderForHydration(
  s => auctionPage(s, { userId: 'ssr', userName: '', status: live.status }),
  { auctionId: id },
  'auctionPage',
));

// client.js
registerComponents({
  auctionPage: s => auctionPage(s, { userId: getTabId(), userName: getUserName(), status: live.status }),
});
```

The `winner:user:ssr` entry sticks around on the server (cached like any other named signal). It carries no information and harms nothing. If you want to avoid the placeholder-id entry, gate the call with `isBrowser`:

```js
import { isBrowser } from 'kensington';
const winning = isBrowser
  ? liveSignal(false, `winner:user:${env.userId}`)
  : signal(false);
```

The server then never creates `winner:user:ssr`. The downside is the SSR rendered HTML doesn't reflect the real signal. Usually a non-issue for per-user state since the value is per-tab anyway and the first paint shows the placeholder. Pick based on whether SSR-side correctness for that signal matters.

## SSR state threading (v1)

**Prefer the domain-factory pattern above.** When the component constructs its live handle via `makeX(state.id)` and reads `.value` directly, SSR consistency falls out for free. The server-side liveSignal seeds itself from the registry, so `auction.item.value` during SSR is the same value the client will see on hydration. No state threading needed beyond the id.

The original SSR-state-threading guidance still applies in two narrow cases:

1. **Stateless edge-runtime SSR**, where the server has no in-process registry to read from. In this case the `state` blob is the only source of truth at render time. Construct it from a remote fetch and thread it through. See "Stateless edge runtimes" in [hydration-tradeoffs.md](../hydration-tradeoffs.md).
2. **Single-instance signals that don't use a domain factory.** A global counter, a process-wide config. Just declare the signal at module level and import it.

If you DO thread current values through `state.foo`, two rules:

- **Stable initial in the component.** Names written by a top-of-server `liveSignal(initial, name)` + `effect(...)` have the boot-time `initial` recorded in the server's `initialValues` map on first call. A later SSR-side `liveSignal(state.foo ?? 0, name)` that passes a different primitive trips the `initial-value-mismatch` warning. Fix: pass the same stable initial in the shared component as the boot-time declaration uses.
- **Object / array initials are exempt** from the mismatch check by design. `state.history ?? []` and `state.item ?? null` are fine even if the live values differ. The check is specifically for primitives.

```js
// Stable initial. The registry value is the seed automatically; the
// state.* value is redundant and risks the mismatch warning.
const remaining = liveSignal(0, timeRemainingName(auctionId));
```

The plan's "transparent auto-injection" (no manual state threading at all) is deferred to v2. With the domain-factory pattern in place, the auto-injection plan loses most of its motivation.
