# Live signals patterns

> Use this file for per-entity domain factories, `liveSignal` inside a reactive callback, presence lists, identity from `connectLive` to `onConnect`, `.stop()`, auto-disposal, and the auto-unsubscribe trap. Basics are in [basics.md](basics.md). Presence with heartbeat is in [../recipes/presence.md](../recipes/presence.md).

## Organizing per-entity signals with a domain factory

Parameterized live signals (names scoped by auction id, document id, room id) get repetitive when declared inline. The same `liveSignal(initial, builderFor(id), { persist, canWrite })` shape appears in every server-effect, every component, every route handler. First-declaration-wins keeps the runtime correct, but the policy lives in N places and drifts the moment anyone forgets to mirror a change.

The recommended shape is **one factory per entity**, returning a plain object whose properties are the live signals. Every consumer receives the domain object as a parameter. Only the boundary that knows the id calls the factory.

```js
// shared/auction.js. Single source of truth for every auction-scoped signal.
import { liveSignal } from 'kensington/live';

const cache = new Map();

export function makeAuction(id) {
  const cached = cache.get(id);
  if (cached !== undefined) {
    return cached;
  }
  const auction = build(id);
  cache.set(id, auction);
  return auction;
}

function build(id) {
  return {
    id,
    item:        liveSignal(null,           `auction:${id}:item`,        { persist: true, canWrite: 'server-only' }),
    currentBid:  liveSignal(null,           `auction:${id}:current-bid`, { persist: true, canWrite: 'server-only' }),
    bidHistory:  liveSignal([],             `auction:${id}:bid-history`, { persist: true, canWrite: 'server-only' }),
    status:      liveSignal('live',         `auction:${id}:status`,      { persist: true, canWrite: 'server-only' }),
    viewers:     liveSignal({ users: [] },  `auction:${id}:viewers`,     { persist: true }),

    // Per-user signals nest one level deeper.
    forUser(userId) {
      return {
        proposedBid: liveSignal(null,  `auction:${id}:proposed-bid:user:${userId}`),
        winning:     liveSignal(false, `auction:${id}:winner:user:${userId}`, { canWrite: 'server-only' }),
      };
    },
  };
}
```

Then every consumer:

```js
// Component. The one place that converts a JSON id from `state` into a live handle.
import { makeAuction } from './auction.js';

function auctionPage(state) {
  const auction = makeAuction(state.auctionId);
  const me = auction.forUser(env.userId);
  // ... reads and writes look like regular signals ...
  auction.currentBid.get();
  auction.viewers.set(prev => ({ users: [...prev.users, env.userId] }));
  me.proposedBid.set({ amount: 200, ts: Date.now() });
}
```

```js
// Server-effect. Accepts the auction object directly. No makeAuction call inside.
export function startBidValidator(auction, userId) {
  const me = auction.forUser(userId);
  return effect(() => {
    const bid = me.proposedBid.get();
    if (bid === null) { return; }
    // ... validate ...
    auction.currentBid.set(accepted);
  });
}
```

```js
// Server boot. ONE call per id. Pass the resulting object to each effect.
const auctions = new Map();
for (const id of knownIds) {
  auctions.set(id, makeAuction(id));
}
for (const [id, auction] of auctions) {
  startCountdown(auction);
  startBidValidator(auction, userId);
  watchViewersAndSeedPerUserEffects(auction);
}

app.get('/auction/:id', (req, res) => {
  const auction = auctions.get(req.params.id);
  // ... auction.item.value, auction.currentBid.value, etc. ...
});
```

### Why this works

- **One declaration per signal.** The name, initial, persist, and canWrite live in `build()` exactly once. Change a policy by editing one line.
- **Single call boundary.** The factory runs once per id at the place that knows the id (server boot, component receiving SSR state). Pass the handle through. Downstream destructures what it needs.
- **Wrapper identity stable.** The cache means `makeAuction(id)` from three modules returns the same wrapper. Useful when anything keys off the auction reference.
- **The library doesn't know or care.** The factory is plain JS. `liveSignal`'s name-keyed registry guarantees the signals are shared regardless of how many wrappers exist.

### The component is the unavoidable call site

Server-side code passes the auction object as a parameter. No `makeAuction` call lives inside the effects. The component is different. It receives a JSON `state.auctionId` from `renderForHydration` and has to convert that into a live handle. `makeAuction(state.auctionId)` is the one inherent call. The cache reduces every render past the first to a Map lookup.

### When to use the pattern

- Any live signal whose name is parameterized by an entity id. Auctions, documents, rooms, sheets, threads, projects, conversations.
- Any group of related signals (state, history, presence, derived flags) that conceptually belong to the same entity.

When NOT to use it: single-instance signals (a global counter, a process-wide config flag, a "current logged-in user" record). Export the signal directly:

```js
// shared/counter.js
export const counter = liveSignal(0, 'counter', { persist: true });

// elsewhere
import { counter } from './counter.js';
counter.set(n => n + 1);
```

That shape is indistinguishable from a regular `signal()`. The domain-factory pattern only earns its keep when parameterization forces a factory anyway.

### What collapses

The previous SSR-state-threading recommendation (next section) effectively goes away. The component constructs the auction handle from `state.auctionId` and reads `.value` directly. The server-side liveSignal seeds itself from the registry, so SSR sees current values without explicit threading. The `state` object collapses to just the id:

```js
// before, with manual state threading
const state = {
  auctionId: id,
  item:       live.get(itemName(id))       ?? null,
  currentBid: live.get(currentBidName(id)) ?? null,
  history:    live.get(bidHistoryName(id)) ?? [],
  status:     live.get(statusName(id))     ?? 'live',
};

// after, with the factory pattern
const state = { auctionId: id };
// The component does: const auction = makeAuction(state.auctionId);
// reads auction.item.value, auction.currentBid.value, etc.
```

## `liveSignal` inside a reactive callback

`liveSignal(initial, name)` has the same lazy-registry hazard as plain `signal()`. The first call for a given name creates a fresh `Signal` in the transport's per-name Map; subsequent calls for the same name return the cached instance. If the first call happens inside a `computed`, `effect`, `.transform()` callback, or a `mapWithKey` mapFn, you're creating a reactive primitive inside a reactive scope — and the lint plugin doesn't know to flag it because the call site looks like a Map lookup, not a constructor call.

The fix is the same as for the regular lazy-registry pattern (see [Lazy registries called from reactive callbacks](../reactive/lists.md#lazy-registries-called-from-reactive-callbacks)): **eager-seed every name you'll need before any reactive code reads it.** For a spreadsheet, that means iterating `range(rows) × range(cols)` once at component mount and calling `getRaw(addr)` on each; for a presence list, iterate the known users on connect and call `liveSignal(initial, \`sel:user:\${id}\`)` once for each.

After seeding, every later `liveSignal(initial, sameName)` call is a Map lookup that returns the existing Signal. No primitive creation inside the reactive scope, no warning.

**The rule applies to every lazy `liveSignal()` helper, not just the headline one.** If your app has multiple lazy registries — `getWeek(emp, proj, week)` for grid cells, `getRemoteSelection(userId)` for per-user presence rings, `getNotification(id)` for inbox items — every one of them needs the same eager-seed treatment. The bug is class-agnostic. An agent who reads the seed-before-mutate pattern for the headline registry and applies it there only is going to ship a runtime warning the first time any *other* lazy registry gets touched from a reactive callback.

A worked example for the second-class case (per-user selection signals driven by a `presence` list):

```javascript
const remoteSelections = new Map();
function getRemoteSelection(userId) {
  let s = remoteSelections.get(userId);
  if (s === undefined) {
    // kensington-check-reactive-ignore
    s = liveSignal(null, `sel:user:${userId}`);
    remoteSelections.set(userId, s);
  }
  return s;
}

// Wrong. ringForCell is a computed; calling getRemoteSelection(u.id) lazily
// from inside it creates a liveSignal inside the reactive callback the first
// time a new user appears in presence.
function ringForCell(empId, projId, dayIso) {
  return computed(() => {
    for (const u of presence.get().users) {
      const sel = getRemoteSelection(u.id).get();   // ← lazy creation inside computed
      ...
    }
  }, `ring:${empId}:${projId}:${dayIso}`);
}

// Right. Seed all known users' selection signals OUTSIDE any reactive
// callback whenever the presence list changes. Use a top-of-component
// effect that defers the seed work to a microtask so the creation runs
// outside the effect's reactive scope.
let lastPresenceKey = '';
addConnectedCallback(() => {
  const presenceEffect = effect(() => {
    const users = presence.get().users;
    const key = users.map(u => u.id).sort().join(',');
    if (key === lastPresenceKey) { return; }
    lastPresenceKey = key;
    // Defer outside the effect's reactive scope. The microtask runs after
    // the effect finishes, with currentEffect === null, so the liveSignal
    // creation inside getRemoteSelection() does not trip signal-in-effect.
    queueMicrotask(() => {
      for (const u of users) {
        getRemoteSelection(u.id);   // ← creates outside reactive scope
      }
    });
  });
  /* capture the stop handle and call it from addDisconnectedCallback */
});
```

The same shape works for any registry whose key set is discovered at runtime (search results, async-fetched lists, server-pushed items). The `addConnectedCallback` + `effect` + `queueMicrotask` pattern is verbose but the alternative — calling `getRemoteSelection(u.id)` from inside a render computed — fires the runtime warning on every new user.

Keep `queueMicrotask` here. Its purpose is to run registry creation after the effect finishes, outside its reactive scope. `applyPendingReactiveUpdates()` does not provide that separation and does nothing when called inside the effect. See [Choosing how to wait](../reactive/effects.md#choosing-how-to-wait) for the distinction from immediate DOM updates and `await Promise.resolve()`.

### Presence list + `mapWithKey` worked example

The most common shape combines a `persist: true` presence list (CAS-merged via `.set(fn)`) with per-tab lazy signals (one keep-alive per visible row), rendered with `mapWithKey('id', ...)`. There are three steps to get right and they don't compose if any one of them is missing.

```js
import { effect, isBrowser, t } from 'kensington';
import { liveSignal } from 'kensington/live';

// 1. Domain factory. One cache, one factory, single source of truth.
const presence = liveSignal({ tabs: [] }, 'presence:tabs', { persist: true });
const perTabCache = new Map();
function forTab(id) {
  let entry = perTabCache.get(id);
  if (entry === undefined) {
    // kensington-check-reactive-ignore. Seeded eagerly before mapWithKey runs.
    entry = {
      name: liveSignal('', `tab:${id}:name`, { persist: true }),
      lastBeat: liveSignal(0, `tab:${id}:lastBeat`),
    };
    perTabCache.set(id, entry);
  }
  return entry;
}

export function presenceGrid() {
  // 2. Synchronous seed BEFORE the first mapWithKey run. The first render
  //    of the grid touches every cell; if forTab(id) lazy-creates inside the
  //    mapFn, the creation lands inside the mapWithKey wrapper's reactive
  //    scope and fires the signal-in-computed warning. Pre-seeding from
  //    presence.value (untracked) avoids it.
  if (isBrowser) {
    for (const tab of presence.value.tabs) { forTab(tab.id); }
  }

  // 3. Late-arriving tabs are seeded by an effect that DEFERS the creation
  //    via queueMicrotask. The effect runs whenever presence changes; the
  //    microtask runs OUTSIDE the effect's reactive scope, so forTab()'s
  //    liveSignal creations are not flagged.
  const root = t.div({ class: 'presence-grid' },
    presence.mapWithKey('id', tab => tabCell(tab, forTab(tab.id))),
  );
  root.addConnectedCallback(() => {
    let lastKey = '';
    const seed = effect(() => {
      const tabs = presence.get().tabs;
      const key = tabs.map(t => t.id).sort().join(',');
      if (key === lastKey) { return; }
      lastKey = key;
      queueMicrotask(() => {
        for (const tab of tabs) { forTab(tab.id); }
      });
    });
    root.addDisconnectedCallback(() => seed.stop());
  });
  return root;
}

function tabCell(tab, sigs) {
  // Per-cell keep-alive. Without it, transient unmounts during reorders
  // would drop lastBeat to zero subscribers, the transport would send
  // MSG_UNSUBSCRIBE, and remote updates between unmount and remount would
  // never re-broadcast. See "The auto-unsubscribe trap" below.
  let keep = null;
  const cell = t.div({ class: 'tab-cell', data: { tabId: tab.id } }, [
    t.span(sigs.name),
    t.span(sigs.lastBeat.transform(t => `${Date.now() - t}ms ago`, `beat-fmt:${tab.id}`)),
  ]);
  cell.addConnectedCallback(() => {
    keep = effect(() => { sigs.name.get(); sigs.lastBeat.get(); });
  });
  cell.addDisconnectedCallback(() => { if (keep !== null) { keep.stop(); keep = null; } });
  return cell;
}
```

Three load-bearing pieces: (1) the cache + factory; (2) synchronous seed of the *initial* tab set from `presence.value` before the first `mapWithKey` run; (3) a `queueMicrotask`-deferred reseed effect for late-arriving tabs. The cell-level keep-alive is the fourth piece, scaling per visible row instead of per known tab.

### Plumbing identity from `connectLive` to `onConnect`

Every app that wants per-tab scope (locks, presence, owner-only writes) has to thread an identifier through the WebSocket handshake. There is no built-in identity layer; the recipe:

```js
// client side. sessionStorage so the id is stable across reloads within the same tab.
function tabId() {
  let id = sessionStorage.getItem('kensingtonTabId');
  if (id === null) {
    id = `t-${Math.random().toString(36).slice(2, 10)}`;
    sessionStorage.setItem('kensingtonTabId', id);
  }
  return id;
}
const transport = connectLive({
  url: `/__kensington/live?u=${encodeURIComponent(tabId())}&n=${encodeURIComponent(displayName())}`,
});
```

```js
// server side. Parse off req.url; onConnect's return is the ctx for every
// canRead, canWrite, and onSocketClose call on this socket.
const live = await liveServer({
  onConnect: (_ws, req) => {
    const params = new URL(req.url ?? '/', 'http://x').searchParams;
    return { userId: params.get('u') ?? '', name: params.get('n') ?? '' };
  },
  canWrite: (_name, ctx) => typeof ctx.userId === 'string' && ctx.userId !== '',
});
```

For real auth, swap the query-string identity for a cookie / JWT / session token check inside `onConnect`. Reject the connection by throwing; the transport's reconnect will keep retrying so the rejection should be permanent (e.g., a wrong session token), otherwise surface the failure to the user via the reactive `status` signal (which transitions to `'disconnected'` after the reconnect cap is exhausted).

### Joining a presence list on connect

Once identity is threaded, the client needs to add itself to the presence signal when the connection is established. The pattern is an `effect` that watches the status signal and performs a CAS add on the first `'connected'` transition.

```js
// shared/app-page.js
import { effect, isBrowser } from 'kensington';
import { liveSignal } from 'kensington/live';

const presence = liveSignal({ tabs: [] }, 'presence:tabs', {
  persist: true,
  canWrite: (_name, ctx) => typeof ctx.userId === 'string' && ctx.userId !== '',
});

export function appPage(state, env) {
  const { userId, status } = env;

  // Only runs in the browser. During SSR, isBrowser is false and effect() is a
  // no-op, so the join never fires server-side.
  if (isBrowser) {
    // Stable color stored in sessionStorage so it doesn't change on reconnect.
    let color = sessionStorage.getItem('tabColor') ?? '';
    if (!color) {
      color = `hsl(${Math.floor(Math.random() * 360)}, 65%, 55%)`;
      sessionStorage.setItem('tabColor', color);
    }

    effect(() => {
      if (status.get() !== 'connected') return;
      // CAS add: only insert if this tab isn't already in the list.
      void presence.set(prev => {
        if (prev.tabs.some(t => t.id === userId)) return prev;
        return {
          tabs: [...prev.tabs, { id: userId, name: env.userName ?? '', color, joinedAt: Date.now() }],
        };
      });
    });
  }

  // ...
}
```

The corresponding server-side removal in `onSocketClose`:

```js
const live = await liveServer({
  onConnect: (_ws, req) => {
    const params = new URL(req.url ?? '/', 'http://x').searchParams;
    return { userId: params.get('u') ?? '' };
  },
  onSocketClose: ctx => {
    if (ctx.userId) {
      void presence.set(prev => ({
        tabs: prev.tabs.filter(t => t.id !== ctx.userId),
      }));
    }
  },
});
```

**Why `isBrowser` guards the join effect.** During SSR, `effect()` is a no-op. But `isBrowser` is still worth the explicit guard because it prevents the color/sessionStorage code from running on the server (where `sessionStorage` is undefined), keeps the server-side module free of client-side side effects, and documents the intent.

**Why the CAS check matters.** The effect re-runs whenever `status` changes to `'connected'`, including on reconnect after a network drop. The `prev.tabs.some(t => t.id === userId)` guard prevents duplicate entries when the server's `onSocketClose` and the reconnect happen close together (the entry may still be in the list if the server hasn't processed the close yet). The `.set(fn)` CAS retry loop means the add is atomic even if two tabs connect simultaneously.

**The remove belongs on the server, not the client.** A `beforeunload` event on the client is unreliable (the browser may not fire it on mobile or crash). `onSocketClose` on the server fires deterministically when the connection closes for any reason, including process kill, network drop, and heartbeat timeout.

## `.stop()` and auto-disposal

Calling `.stop()` on a `liveSignal` does the full teardown: clears local subscribers, removes the name from the transport's registry, and sends an `unsubscribe` to the server. After `.stop()` the signal is dead; future reads return the cached last value but no updates arrive.

You usually don't need to call `.stop()` explicitly. When the live signal's local subscriber count drops to zero (the DOM subtree binding it is removed, computeds derived from it auto-dispose), the transport sends an `unsubscribe` to the server on its own. Any subsequent reactive read (a new `computed` or DOM binding picking up the signal again) sends a fresh `subscribe`, the server replies with a snapshot, and the signal applies it via the remote-update path. Same pattern as kensington's `computed()` auto-disposal — sleep on zero subscribers, wake on first subscriber.

The local `signals` registry inside the transport keeps the signal instance alive across sleep/wake cycles, so identity is stable across reconnects and re-subscriptions. The cycle only tears down when you call `.stop()` explicitly.

### The auto-unsubscribe trap. Transient teardown during construction

Auto-unsubscribe is a feature, not a bug. For a viewport-virtualized grid (see `live-allocations`), it bounds the WebSocket subscription set to whatever names the visible rows touch — exactly what you want. But for an app where a live signal SHOULD stay subscribed for the whole component lifetime, the auto-unsubscribe can fire by accident if the rendering chain's subscriber count drops to zero transiently during construction or hydration.

Concretely: a chain like `signal-content effect → mapWithKey outer computed → transform → liveSignal` provides exactly one subscriber to the liveSignal. If that chain is torn down and rebuilt during initial render (a re-mount, a hydration replacement, a probe phase, anything that releases and reacquires the chain in the same tick), the live signal's subscriber count goes `1 → 0 → 1` and the transport sends `MSG_UNSUBSCRIBE` followed by `MSG_SUBSCRIBE`. The server processes them in order: it removes your socket from `getSubs(name)`, then adds it back. Usually fine. BUT if multiple teardowns happen and the last operation is an unsubscribe, your socket stays OUT of the subscriber list and future broadcasts skip you. Symptom: in tab A you can `liveSignal(...)` read and see snapshots arrive at load, but updates from other clients never come in, even though your local subscriber chain is alive. Reloading the tab gets you a fresh subscription and "fixes" the problem.

You can spot the trap in the dev tools network tab. Look at the WS messages for the live-signals path during page load. If you see a `{"type":"unsubscribe","name":"<your-name>"}` going OUT from the client during construction (i.e., before any user action that should release the signal), the transient teardown happened.

**The fix: pin a persistent local subscriber.** Add a top-level `effect()` inside the component that reads the live signals you want to stay subscribed. The effect's read becomes a permanent subscriber, the live signal's count never hits zero, no transient unsubscribe is sent.

```js
import { effect, isBrowser } from 'kensington';
import { liveSignal } from 'kensington/live';

export function room(state) {
  const presence = liveSignal({ users: [] }, 'presence:list');
  const cursors  = liveSignal({}, 'cursors:everyone'); // persist:false default. Cleaned 30s after last subscriber.

  // Pin the subscriptions. Without this, the rendering chain provides the
  // only subscriber and a transient teardown sends UNSUBSCRIBE to the
  // server. With this, the local sub count stays >= 1 for the component's
  // lifetime; no spurious unsubscribe; broadcasts continue to arrive.
  /** @type {{ stop: () => void } | null} */
  let keepAlive = null;
  if (isBrowser) {
    keepAlive = effect(() => {
      presence.get();
      cursors.get();
    });
  }

  // ... rest of the component ...

  root.addDisconnectedCallback(() => {
    if (keepAlive !== null) { keepAlive.stop(); }
  });

  return root;
}
```

**The same trap on user action, not just construction.** Any rendering pattern that conditionally mounts the only subscriber to a live signal will hit this. The canonical case is an inline-edit cell that swaps `t.input(...)` for the display branch via a `.transform`:

```js
const body = me.editing.transform(isEd => {
  if (isEd) { return t.input(...); }
  return t.div(cell.value.transform(format, `disp:${addr}`)); // ONLY subscriber to cell.value
}, `body:${addr}`);
```

When the user begins editing, the body re-emits the input. The display branch unmounts, its keyed `cell.value.transform` is swept (its key was not accessed in the edit-mode run), `cell.value`'s subscriber count drops to zero, and the client sends `MSG_UNSUBSCRIBE`. Any updates broadcast by other clients during the edit window are not delivered. On commit, the body re-emits the display branch and the client sends `MSG_SUBSCRIBE` again, but the snapshot the server sends races the server-side derivation (e.g. a formula evaluator) that the commit itself triggered. The server may snapshot the pre-commit value, the client may apply it, and the post-commit `MSG_UPDATE` may arrive while the client is rendering the snapshot or be reordered behind it. The symptom is exactly what reloading the tab "fixes": cells that were edited don't show their new computed value until refresh.

The fix is the same shape. Add a per-cell `effect()` that reads the signals you want to stay subscribed for the whole element's lifetime, started in `addConnectedCallback` and stopped in `addDisconnectedCallback`:

```js
let keepAlive = null;
tag.addConnectedCallback(() => {
  if (keepAlive !== null) { return; }
  keepAlive = effect(() => { cell.value.get(); cell.raw.get(); });
});
tag.addDisconnectedCallback(() => {
  if (keepAlive !== null) { keepAlive.stop(); keepAlive = null; }
});
```

In a viewport-virtualized grid the per-cell keep-alive scales with visible cells only. Cells outside the viewport never run their connect callback, so the auto-unsubscribe still happens for them. Use this pattern whenever any branch of your rendering can unmount the only subscriber to a live signal.

**The third case: top-level keep-alive over signals consumed only by child components.** When a page-level component constructs a live signal and passes it down (as a prop, via a domain factory, or via direct module-level reference), the rendering chain that subscribes lives inside a child. Any conditional rendering in that child — a router transition, a tab switch, a modal close, anything that unmounts the child subtree — drops the live signal's only subscriber. If the page-level component intends the signal to stay subscribed for the page's lifetime regardless of which children are mounted, pin it at the page level too:

```js
// app-page.ts. Top-level component for the whole page.
export function appPage() {
  const presence = liveSignal({ tabs: [] }, 'presence:tabs', { persist: true });
  // ... child components consume presence ...

  let pageKeepAlive = null;
  const root = t.div({ class: 'app-page' }, [/* children */]);
  root.addConnectedCallback(() => {
    pageKeepAlive = effect(() => { presence.get(); });
  });
  root.addDisconnectedCallback(() => {
    if (pageKeepAlive !== null) { pageKeepAlive.stop(); pageKeepAlive = null; }
  });
  return root;
}
```

This belt-and-suspenders pattern guards against any reorganization of the children that would otherwise be invisible at review time. The cost is one permanent subscriber per signal you want pinned page-wide. Worth it for signals whose `MSG_UNSUBSCRIBE` would be operationally costly (presence rosters, lock registries, anything where dropping the subscription temporarily would orphan server-side state).

When to use this: any app where the live signal's lifetime should equal the component's lifetime, not the rendering chain's. Multi-user presence, shared cursors, chat rooms, inline-edit cells in a spreadsheet, anywhere "stay subscribed even if nothing renders this right now" is the intended semantic. Skip it for the viewport-virtualization case where you genuinely want the unsubscribe (the auto-unsubscribe is the whole point there).

The kensington-eslint-plugin does not catch the missing keep-alive. The discipline is yours, and the symptom is delayed and easy to attribute to network or server bugs. The dev-tools-WS-frame check is the fastest diagnostic.
