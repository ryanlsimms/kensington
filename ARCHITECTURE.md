# Architecture

A map of the source tree for contributors. For commands and the high-level project description see `CLAUDE.md` and `README.md`.

## Source layout

```
esm/                          ESM source (the authoritative one — cjs/ and dist/ are generated)
  index.js                    Package entry. Exports Kensington, t, signal, computed, effect, applyPendingReactiveUpdates, hydration helpers. Inspect is only at `kensington/inspect`, so production code never loads it
  inspect-register.js         `kensington/inspect`. Loads inspect.js and installs the global, and is listed in sideEffects so bundlers keep it. Also the entry for dist/kensington-inspect.js
  inspect.js                  Public inspect entry points (inspect, inspect.why, inspect.checkpoint, inspect.repeat) and lookups, built on the modules in lib/inspect. inspect() returns a read-only text view of the reactive graph. Also defines installInspect(), which inspect-register.js calls to define the `__kensington_inspect__` global and start the bridge client while inspect is active
  reactive.js                 Public re-export of the reactive core (Signal, signal, computed, effect, applyPendingReactiveUpdates, isKensingtonSignal). Backing file for the `kensington/reactive` subpath. Provided so consumers who need only the reactive primitives can import them without the tag pipeline
  kensington.js               GENERATED — the Kensington class with every tag as a method
  attributes.js               GENERATED — per-element attribute spec maps
  tag-classes/                The classes that an element instance can be
    content-tag.js            Default tag. Holds attributes, content, lifecycle callbacks. toString() and toElement()
    void-tag.js                Self-closing tags (br, img, input). No content, no closing tag
    html-with-doctype-tag.js  <html> wrapper that prepends <!DOCTYPE html> on toString
    literal-tag.js             Raw HTML string (.literal() / .unsafeLiteral()). Re-parses on signal change
    comment-tag.js             Inline HTML comments (.inlineComment()). Strips `--` and updates nodeValue on signal change
  lib/
    reactive/                 Signals + DOM lifecycle. The reactive runtime
      signal.js               Signal class, signal(), computed(), effect(), applyPendingReactiveUpdates(). Automatic microtask batching with an explicit synchronous update helper, SSR mode counter, and per-effect sync/async loop guards. Warns on same-run read/write and .set() inside computed
      runtime-context.js      Passive validation scope shared across runtime copies and accessible windows
      runtime-guard.js        Instance scoped diagnostics for tag rendering and binding updates. Omitted from slim builds
      lifecycle.js            Per-element effect/callback orchestrator. Owns the persist mechanism end-to-end
      dom-tracker.js          Shared MutationObserver. Stops effects on removal, fires connect callbacks on insertion
      reconcile.js            Array reconciler. Keyed by an internal `_kensingtonKey` property stamped on tags by `map-with-key.js`. Reuses cached tag instances per key. Calls stopRemoved synchronously on removed nodes so effects stop before the MutationObserver fires
      map-with-key.js         Keyed list rendering. A key whose mapFn read no signal caches a plain tag forever; a key whose mapFn did read a signal is upgraded to a computed kept alive by a permanent-subscriber effect so the outer render's own reads can't let it sleep between renders
      warnings.js             Throttled console.error/warn helpers (loop detection, invalid usage, duplicate keys) shared by signal.js and map-with-key.js
      ssr.js                  SSR mode counter. effect()/computed() become no-ops/frozen values while renderForHydration runs, so per-request rendering can't leak subscribers onto module-level signals
      hydration-scope.js      Per-mount signal/computed registries used by HMR and SSR hydration. Not swept per render; disposed only when the mount is removed
      preserve-state.js       captureState/restoreState. Focus + selection, scroll position, form control values. Used by reconcile's rebuildNode (mapWithKey re-emits a fresh tag) and by HMR's hot-swap
    inspect/                  kensington/inspect. Only hook.js is imported by the reactive core. Everything else is reached through esm/inspect.js
      hook.js                 Recording side of kensington/inspect. Decides once at load whether inspect is active (KENSINGTON_INSPECT=1 in Node, ?__kensington_inspect__=1 in a browser tab), keeps the weak registry, the warning buffer, and the flush tick. While active it wraps timers, queueMicrotask, Promise.prototype.then, Date.now, performance.now, customElements.define, and window and document listeners, leaving a mock already in place alone. It reads write and listener stacks once their task is over and holds stopped bindings' signals weakly, so it keeps no app object alive. Every helper accepts undefined and returns at once, so an inactive runtime pays one check per call site. The slim build swaps it for a stub
      source.js               Resolves the user source location that created a signal or effect by parsing the stored Error stack lazily, only when inspect() is called
      format.js               Text and JSON output for inspect (summary, listings, detail, why, repeat, self-help strings). Reads nothing reactive
      shared.js               Constants and small helpers that inspect and bin/ share (global and param names, bridge port and path, option lists, the local-host rule, entityName, plural). No side effects, so bin/ can import it without turning inspect on
      entities.js             The registry walk and the entity snapshot each inspect view starts from, with deltas against a baseline
      baseline.js             The rolling baseline and checkpoints that every "since" is measured from
      summary.js              The summary's sections. Imported by inspect.js, and by why.js for the hydrations and leads it shares
      why.js                  inspect.why(). Walks a chain and names the first break. Imported only by inspect.js
      page.js                 The page against the state, stopped bindings back on the page, element targets, and whether an element is on the page. Imported by inspect.js, summary.js, why.js, and repeat.js
      repeat.js               inspect.repeat(). Imported only by inspect.js
      bridge-client.js        Client side of the kensington-inspect bridge, for a browser page (WebSocket, replies by POST) or a Node process (node:http from process.getBuiltinModule, with unref'd sockets and timers, over a Server-Sent Events stream). Connects to 127.0.0.1, answers each request by calling the in-page function its bridge route names (inspect, inspect.why, or inspect.checkpoint), and retries a few times quickly and then every 10 seconds in a page or every 30 seconds in Node
    render/                   Turning tag instances into output (HTML strings or DOM elements)
      validate.js             Attribute name and value checks. Uses showInvalid for the on/warn/error contract
      serialize.js            toString() pipeline. Short-content fast path, indentation, literal handling, encoding
      attributes.js           Attribute object → array of [name, value] pairs and → serialized string. Nested namespaces, class arrays, style objects
      stringify-content-array.js  Joins tag/literal/string/Signal children for the toString() multi-line path
      hydration.js            Server-side render (renderForHydration), browser-side rehydration (registerComponents), and HMR (__kInstrument, hmrReplaceComponent, liveInstances registry)
    util/                     Small generic helpers with no dependencies on reactive/ or render/
      he.js                   Wrapper over the `he` HTML-encoder package
      indent.js               Indents a multi-line string by N spaces
      show-invalid.js         The single validation entry point. off → no-op, warn → logger, error → throw
      text-utils.js           camelCase ↔ kebab-case, preserveSpaces, line-break regexes, getAttrName
      style-utils.js          Plain object → CSS string. camelCase keys, drops null/undefined/false
      get-prototype-methods.js  Walks the prototype chain to bind every tag method in the Kensington constructor
      filter-stack.js         Strips kensington-internal frames from warning/error stacks so they point at caller code. Falls back to the unfiltered stack in browser bundles, where library and user code share one URL and frames can't be told apart
  vite/                       The kensington/vite subpath export. Vite plugin for component HMR
    index.js                  kensingtonHmr({ include }). apply: 'serve' only. Lazy-loads optional peer deps (acorn, magic-string). Rewrites matched files to wrap exports with __kInstrument and appends import.meta.hot.accept blocks calling hmrReplaceComponent
  live/                       The kensington/live subpath. A small server/client runtime for signals shared across browsers
    index.js                  Unified entry: liveSignal, connectLive, liveServer
    client.js                 WebSocket transport (connectLive). Reconnect/backoff, write buffering, CAS retry loop
    server.js                 Server handle (liveServer). Registry, version counter, broadcast, canRead/canWrite policy
    state.js                  Module-level transport registry. Placeholder signals (pre-transport) that get transparently upgraded in place once a transport connects
    protocol.js               Wire message constants (MSG_SET, MSG_SET_OK, MSG_SET_FAIL, ...), encode/decode, shape guards. Server ordered updates
    persistence/
      memory.js                Synchronous in-memory adapter
      sqlite.js                Lazy-loads better-sqlite3; debounces writes to coalesce bursts into single transactions
    warn.js                   Once-per-name console.warn helpers for conflicting persist/initial-value declarations
    constants.js               DEFAULT_LIVE_PATH
generate/                     Code generation. Reads spec data, emits esm/kensington.js, attributes.js, tag-info.js, types.d.ts, attributes.d.ts, bin/lib/svg-element-case.js
  bin/
    write-code-files.js       The build entry point (npm run build). Fetches @webref/css and @webref/idl, parses spec data, runs every builder below, writes esm/, cjs/, dist/
    fetch-all.js              Refreshes generate/fetched-data/*.json from the HTML/SVG/MathML living standards (npm run fetch)
    build-browser.js          Rolls up esm/ into the dist/ browser bundles (full, slim, plus minified variants, and dist/kensington-inspect.js) via Rollup. Each dist file includes its own copy of `esm/lib/reactive/*.js`. Their mutable state is shared through `shared-state.js`, so effects, pending updates, and hydration scopes behave as one runtime when entry points are mixed
    build-cjs.js              Rolls up esm/ into cjs/ via Rollup
  fetched-data/                Cached HTML/SVG/MathML spec data (committed)
  build-kensington.js          Template that emits the Kensington class body (esm/kensington.js)
  build-attributes.js          Template that emits the per-element attribute spec maps (esm/attributes.js)
  build-attributes-declarations.js  Template that emits attributes.d.ts
  build-declarations.js        Template that emits types.d.ts
  build-svg-element-case.js    Template that emits bin/lib/svg-element-case.js (SVG tag-name casing lookup for the CLI)
  build-tag-info.js            Template that emits esm/tag-info.js (tag name → [tag name, tag type] map used by the slim Proxy build)
  parse-data.js                Normalizes spec data into the shape the builders expect
  parse-css-property-types.js  Derives `{ value, type }` entries from @webref/css property syntax; used for SVG presentation attributes and CSS-sourced HTML attributes
  parse-idl-types.js           Last-resort type fallback from @webref/idl for attributes not typed by the HTML spec or CSS data
bin/                          The kensington CLIs. Independent of esm/ and do not share code
  html-to-kensington.js       Entry. Reads HTML, calls convert-html.js, formats, prints or writes
  kensington-inspect.js       Entry for `npx kensington-inspect`. Parses --port, which overrides KENSINGTON_INSPECT_PORT, refuses production, starts the bridge
  lib/                        CLI internals (parse5 → Kensington calls, ESLint/Prettier integration, clipboard, inspect-bridge.js which binds 127.0.0.1 and refuses a request whose Host is not a loopback name, whose Origin is another site, or that a browser on another site sent without an Origin according to its Sec-Fetch-Site and Sec-Fetch-Mode headers, inspect-websocket.js which is the minimal WebSocket server side the bridge uses for browser pages, source-maps.js which rewrites bundle positions in inspect output using the dev server's source maps)
tests/
  esm/                        Unit tests against esm/ (node:test)
  cjs/                        Unit tests against cjs/ (node:test, type=commonjs)
  typescript/                 Type tests (tsc --noEmit)
  browser/                    Playwright tests
  html-to-kensington-test.js  CLI integration tests
docs/                         The hand-written documentation site
```

## Data flow

A user calls `t.div(...)`. That call chain:

1. `t.div(opts, content)` is a closure made by `Kensington.createTag` (in `kensington.js`).
2. The closure constructs a `ContentTag` (or `VoidTag` etc.) from `tag-classes/`.
3. `ContentTag` constructor calls `collectContent(items)` to flatten nested arrays and strip falsy items.
4. `createTag` runs `tag.validate()` if `validationLevel !== 'off'`. The body lives in `render/validate.js`, which calls `attributeIsValid` and `attributeValueIsValid` for each attribute, then `validateAttributeByType` against the spec map.
5. The tag instance is returned. It now sits in memory waiting for `toString()` or `toElement()` to be called.

### `toString()`

1. `validateContent()` filters non-renderable items.
2. `render/serialize.js#renderToString` opens the tag, calls `attributeString(tag)` (which calls `render/attributes.js#attributesStringFromObject`), then writes content.
3. Three content paths: literal (script/style), short single-line, or multi-line via `stringifyContentArray` + `indent`.
4. Closes the tag and returns the string.

### `toElement()`

1. `validateContent()` filters non-renderable items.
2. Creates the DOM element (with or without namespace).
3. Creates a `Lifecycle` (`reactive/lifecycle.js`), lazily, on first signal binding — a fully static tag never allocates one.
4. For each attribute: plain value → `setAttribute`. Signal value → `lifecycle.signalEffect(sig, apply, label)`. Function value matching `^on[a-z]` → `addEventListener`.
5. For each entry in the `on` events object: → `addEventListener`.
6. For each prop in the `prop` object: plain → property assignment (`el[name] = value`, checked for existence/writability against the live element, never a `setAttribute`). Signal → `lifecycle.signalEffect`.
7. For each content item: tag → recurse into its `toElement()`. Signal → comment anchor pair + `lifecycle.signalEffect` that calls `reconcile`. Plain → text node.
8. `lifecycle.finalize({ connectCallbacks, disconnectCallbacks, onCleared, onReconnect })` registers the stop chain with `dom-tracker`, wires the persist rebuild if needed, and sets up the connect callback path.
9. Returns the element.

Re-calling `toElement()` on a tag that already built a node reuses that node in most cases; see the cache-check invariant below for the exact rules.

## HMR

`kensington/vite`'s `kensingtonHmr({ include })` plugin (`esm/vite/index.js`) parses each matched component file to an AST and rewrites every top-level component export to flow through `__kInstrument(name, fn)`, then appends an `import.meta.hot.accept` block that calls `hmrReplaceComponent(name, mod.<access>.__kFn)` on save. `include` accepts a glob string, an array of globs, or a callback `(server) => string | string[] | null` (used by adapters that read globs from late-binding runtime config). It only runs while Vite serves (`apply: 'serve'`); production builds skip the transform entirely. `acorn` and `magic-string` are optional peer deps, loaded lazily so installing kensington without them stays harmless.

`__kInstrument` (in `esm/lib/render/hydration.js`) wraps a component so that a client-side call enters a hydration scope keyed by a fresh mount id, calls the original function, and stamps the returned element with `data-k-mount-target=<mountId>`, recording the live instance (`{ mountId, mountNodes, fn, state }`) in a module-level map. SSR (`isSSRMode()`) and re-entrant calls (`_inHydrationScope()`) skip instrumentation. `registerComponents` (the SSR-hydration entry point) records live instances the same way, so hot-swap behaves uniformly whether a component was server-rendered or mounted client-only.

`hmrReplaceComponent(name, newFn)` walks every live instance under that name: it captures user-visible DOM state (`preserve-state.js#captureState`), re-renders inside the *same* hydration scope — so keyed `signal`/`computed` instances are reused rather than recreated and their values survive the swap — replaces the live nodes in place, and restores the captured state. Disconnected instances are pruned and their hydration scopes disposed via `_disposeHydrationScope`; effects on the discarded DOM are stopped automatically by `dom-tracker`'s `MutationObserver`.

## Live signals

`kensington/live` lets one named `Signal` synchronize across browser tabs and clients. `liveServer(opts)` (`esm/live/server.js`) owns the authoritative value and a version counter per name, a `canRead`/`canWrite` policy, and an optional persistence adapter (`persistence/memory.js` or `persistence/sqlite.js`, both `get`/`set`/`delete`/`entries`/`close`). `attach(httpServer)` wires a `ws` `WebSocketServer` with ping/pong heartbeat. Outbound broadcasts are coalesced per microtask into a single `MSG_BATCH_UPDATE` when more than one name changes in the same tick. Names declared `persist: false` are dropped from the registry 30 seconds after every subscriber (client or server-side observer) is gone.

`connectLive(opts)` in `esm/live/client.js` is a single WebSocket per tab transport with exponential backoff reconnect and outbound write buffering while disconnected. `sig.set(fn)` goes through a CAS retry loop that runs the updater again with the server authoritative value after a conflict. `sig.set(value)` is a direct write. Both return a `Promise` that resolves on `MSG_SET_OK` and rejects with a `LiveSetRejected` error on `MSG_SET_FAIL`. The client first restores the server value or its own initial value when the server has no stored value. Reconnect snapshots also reset update ordering after a server restart.

`liveSignal(initial, name)` (`esm/live/state.js`) returns a real registry-backed signal once a transport is registered. Called before that — e.g. at module scope, before `connectLive` runs — it returns a placeholder tagged `_isLivePlaceholder` that is transparently upgraded in place the moment a transport registers, so `export const x = liveSignal(0, 'x')` works regardless of import order. **`live.delete(name)` on the server is registry cleanup only.** It does not call `_setFromRemote` on cached subscribers and does not broadcast; existing subscribers keep their last value. Use `live.set(name, null)` when subscribers must observe a removal.

## Where things live

| If you're working on…                              | Look at…                                              |
| -------------------------------------------------- | ----------------------------------------------------- |
| The reactive system (signals, effects, computed)   | `lib/reactive/signal.js`                              |
| When effects stop or pause (DOM lifecycle)         | `lib/reactive/lifecycle.js` + `lib/reactive/dom-tracker.js` |
| Signal-array rendering and keyed reconciliation    | `lib/reactive/reconcile.js`                           |
| Keyed list rendering perf model (static vs. reactive rows) | `lib/reactive/map-with-key.js`                |
| Attribute validation rules                         | `lib/render/validate.js`                              |
| HTML string output                                 | `lib/render/serialize.js`                             |
| Attribute object → string/array conversion         | `lib/render/attributes.js`                            |
| SSR and rehydration                                | `lib/render/hydration.js`                             |
| Component HMR runtime                              | `lib/render/hydration.js` (`__kInstrument`, `hmrReplaceComponent`, `liveInstances`) |
| Vite plugin that rewrites component exports        | `esm/vite/index.js`                                   |
| Per-mount keyed signal/computed scopes for HMR     | `lib/reactive/hydration-scope.js`                     |
| Debugging the reactive graph (inspect output)      | `inspect.js` + `lib/inspect/format.js`       |
| What inspect records, and when it is active        | `lib/inspect/hook.js`                        |
| The terminal bridge for inspect                    | `bin/lib/inspect-bridge.js` + `bin/lib/inspect-websocket.js` + `bin/lib/source-maps.js` + `lib/inspect/bridge-client.js` |
| Cross-browser synced signals ("live signals")      | `live/` (`server.js` for the server handle, `client.js` for the transport, `state.js` for `liveSignal`) |
| HTML entity encoding                               | `lib/util/he.js`                                      |
| The on/warn/error validation contract              | `lib/util/show-invalid.js`                            |
| A new tag-class flavor                             | `tag-classes/`                                        |
| How tags become methods on the Kensington class    | `generate/build-kensington.js` (template)             |
| Type declarations                                  | `generate/build-declarations.js` (template)           |
| The CLI converter                                  | `bin/`                                                |

## Invariants worth knowing

- **Generated files are not edited by hand.** `esm/kensington.js`, `esm/attributes.js`, `cjs/`, `dist/`, and `types.d.ts` are all output of `npm run build`.
- **`validationLevel: 'off'` must never throw.** All runtime validation goes through `showInvalid`, which silently skips at `'off'`. Hard invariants (bad constructor input) can still throw at the boundary.
- **`Signal` values are accepted everywhere a plain value is accepted.** `attributeValueIsValid` returns true for Signals unconditionally. Resolution happens at render time.
- **The `persist` mechanism lives entirely in `lifecycle.js`.** It pauses effects on removal and resumes them on reconnection, rebuilds the disconnect-callback chain on every cycle, and restores `#domElement` via the `onReconnect` callback. No other file should know about pause-vs-stop selection.
- **Signal content and direct signal mounting share `reconcile.js`.** Stable keyed tags reuse their nodes. Fresh tags for existing keys replace the old nodes. State is captured for all replacements before DOM mutations; form state is restored before focus and scroll. Scalar text updates reuse text nodes. `stopRemoved` stops removed bindings synchronously, before the MutationObserver fires.
- **`_reads` tracks which signals were read via `.get()` in the current reactive run.** `track()` resets the set at the start of each run. `Signal.set()` checks `currentEffect._reads` to warn on same-run read/write cycles, and checks `inComputedFn` to warn on writes inside a `computed()` body. Both are `console.error` warnings, not throws.
- **`.value` and `.toJSON()` do NOT subscribe.** Only `.get()` and `.toString()` register reactive dependencies. This is intentional — see the docstring in `signal.js`.
- **`inspect()` is observational.** It reads signals only through `_peek`, `_depIdsSnapshot`, and `_inspectScheduler` in `signal.js`, `runDepIds` in `lib/inspect/hook.js`, `subscriberIds` in `lib/inspect/entities.js`, and the `_inspectMeta` and `_inspectRead` methods, never `.get()` or `.value`. It must not subscribe, wake a sleeping computed, run a pending update, or touch the scheduler. `tests/esm/inspect-observational-test.js` enforces this. Runaway detection reads the clock once per 256 events of one kind on one entity, so counting costs one comparison per event. Runtime code never writes to an inspect meta directly. It calls helpers in `lib/inspect/hook.js` that do nothing while inspect is off, without allocating. A call site passes the signal or run itself, never `this.#meta` or a field of the shared state, and the helper looks up what it needs. The slim build replaces the helpers with empty functions, and the minifier removes a call to one only when its arguments have no side effects, so a private field read in an argument would stay in the slim bundle. `resumeRun(run)` is the one helper whose stub does work. It calls `run()`. The `#meta` field and the `_inspectMeta`, `_inspectRead`, `_readInternal`, and `_setInternal` methods on `Signal` stay in every build. `inspect.js` and its modules are reachable only through `kensington/inspect`, so no core bundle carries them.
- **HMR is opt-in via the Vite plugin.** Importing `kensington` never pulls in `acorn` or `magic-string`. Those are optional peer deps and only load when `kensington/vite` is used. `__kInstrument` and `hmrReplaceComponent` are no-ops in SSR mode (`isSSRMode()`) and re-entrant calls (`_inHydrationScope()`), so production hot paths are unaffected.
- **Hydration scopes are not swept per render.** A `computed`'s keyed registry drops entries that weren't accessed on the latest run. Hydration scopes do NOT. They are tied to a mount id and disposed only when the mount is removed via `_disposeHydrationScope`. Re-rendering a component during a hot-swap intentionally keeps every keyed signal alive, even if the new module doesn't read it.
- **`ContentTag#toElement()`'s cache check has four branches, not a single yes/no.** A cached element still connected to the real DOM is returned as-is (flagged via `showInvalid`, since reusing a live node usually means the caller lost track of it). `persist: true` always returns the cached node with its effects paused rather than stopped. A disconnected node whose descendants have stale (permanently stopped) bindings is rebuilt from scratch. A disconnected node with no stale bindings is reused as-is. Skipping this check would let a static parent reuse a cached element whose signal-bearing descendants had their effects permanently stopped when they were removed.
- **`mapWithKey` gives every row structural reactivity.** Each key owns an internal `itemSignal` (registered in the outer computed's keyed-signal registry, so kensington auto-suppresses the signal-in-computed warning and auto-sweeps on key removal). `mapFn(item, key)` runs inside a per-key inner computed that reads `itemSignal.get()`, so the reactive dependency is set up by the wrapper rather than inferred from what `mapFn` happens to touch. A list-owned keepAwake effect prevents the inner from sleeping across outer evaluations. It pauses when the list sleeps and stops when the list stops. Shared row dependency changes coalesce into one synchronous outer evaluation, with immediate reads refreshing pending work. An unchanged sequence of rendered entries reuses the prior output array. When the outer array delivers a new object for a key, the wrapper writes it through only when a shallow (own-enumerable-key) diff shows the fields actually changed — a fresh literal with identical content is a no-op, so reorderings preserve tag identity and DOM nodes. The library-managed write uses `itemSignal._setInternal(item)` to bypass the set-in-computed guard, which stays active for user code.
- **Live signals: `delete(name)` on the server does not notify anyone.** It only clears server-side registry/store/subscriber bookkeeping; existing subscribers (client or server-side cached signals) keep their last value. Use `live.set(name, null)` if subscribers must observe a removal.
- **`prop` values are applied via property assignment (`el[name] = value`), not `setAttribute`.** Existence and writability are checked against the live element at render time, and the key never appears in `toString()` output or the HTML attribute pipeline.
- **All ESM entry points resolve one reactive core.** Full and slim dist files each include the reactive modules, and keep tracking, pending effects, batching, hydration scopes, and SSR state in one shared-state registry, so they act as one runtime. Runtime Guard diagnostics are the exception. Slim replaces `runtime-guard.js` with an off scope wrapper. The shared `runtime-context.js` carries a checker only while a validated tag renders or a binding created in that scope runs. Each signal scheduler has its own token. The checker compares tokens and follows the owning instance's validation level and logger. Off scopes suppress inherited validation, so nested tags from another instance keep their own policy. Standalone reactive operations have no instance policy. Separate physical package copies and CommonJS runtimes remain incompatible within one reactive graph even when checks are disabled. Regression coverage lives in `tests/treeshake/signal-identity-test.js`, `tests/treeshake/treeshake-test.js`, and the instance validation tests.
