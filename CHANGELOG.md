# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [2.0.0-signals.32] - 2026-12-21

### Added
- Boolean shorthand for `autocapitalize`, `autocomplete`, `autocorrect`, `crossorigin`, `download`, `hidden`, `popover`, `preload`, and `sandbox`.

### Changed
- Validate `autocomplete` by element and input type, including signal updates.

### Fixed
- Explicit custom validators override built-in boolean shorthand.
- Accept valid empty and canonical boolean attribute values. TypeScript supports `null` and `undefined` for omission.

## [2.0.0-signals.31] - 2026-12-08

### Added
- Added `tag.effect(fn)` for reactive side effects owned by a tag. Effects start on connection, stop on normal removal, and pause/resume with own or inherited `persist: true`.
- Added `dispatchOnPropChange: true` to opt into bubbling `input` or `change` events after signal-driven form property updates. Events are inferred from the control and property; unsupported combinations report through `validationLevel`.
- Added `inspect()` (`kensington/inspect`) and `npx kensington-inspect` for agentic debugging

### Changed
- Reactive input and textarea property bindings skip value property updates when value already matches.
- ARIA attributes are treated as specific attributes rather than a namespace.
- Tag-specific DOM return types and spec-derived HTML element type fallbacks.

### Removed
- Removed the in-browser devtools panel. `kensington/devtools`, `enableDevtools()`, `window.__KENSINGTON_DEVTOOLS__`, and `dist/kensington-devtools.js` are gone. Use `kensington/inspect` instead.

### Fixed
- Object-valued live signals read only through a computed or `.transform()` no longer loop on unsubscribe and subscribe frames after a write. Each live signal also sends a single subscribe at startup instead of three.
- A computed read only by another computed no longer reruns each time that reader reruns while its own sources are unchanged.
- `require('kensington')` and `require('kensington/attributes')` now type-check in CommonJS TypeScript projects compiled with `module` set to `node16`.
- The `out-of-scope-reactive-reference` warning no longer fires for an unkeyed transform or computed that reads a keyed signal created in the same `mapWithKey` row or computed run.
- Upgrade-safe custom element `prop` bindings and iframe cleanup.
- Explicit boolean attribute tokens, including `aria-pressed="false"` and `translate="no"`.
- Computed and transform runs dispose their unkeyed signals, derivations, and nested keyed lists when replaced, including resources that never acquired a subscriber.
- Keyed list updates retain compatible DOM elements and preserve focus on reorder. Changed `prop` values take precedence over captured form state.
- Keyed-row preservation on descendant validation errors.
- Keyed signals created in a `mapWithKey` row or computed no longer keep their initial value in memory after their key leaves the list.
- Subtree removal now cleans up tracked descendants and template bindings even when parent teardown changes the DOM.
- Failed renders release bindings that were already installed on the abandoned subtree.
- Missing validation warning messages in Firefox.
- A content binding whose marker comments were removed by other code now skips its update instead of throwing.
- `require('kensington')` no longer throws `Invalid URL` under jsdom when `document.baseURI` is `about:blank`, as in jest-environment-jsdom.
- `set-in-computed` is no longer raised for a write from an effect created inside a computed. `effect-in-computed` already names that mistake.
- The CommonJS build no longer requires `url`, so `require('kensington')` can be bundled for the browser.
- Stale files from earlier builds no longer ship in `cjs/`.

## [2.0.0-signals.30] - 2026-10-26

### Added
- MathML `a` tag.

### Changed
- Browser distribution is back to being self-contained.

### Fixed
- Keyed-list reconciliation now preserves row order after certain reorders and inserts.

## [2.0.0-signals.28] - 2026-09-22

### Performance
- Keyed lists coalesce shared row dependency updates into one synchronous list evaluation and reuse unchanged output arrays.
- List-owned row computations sleep when the list loses its subscribers and are disposed when the list stops.
- Keyed row replacements capture DOM state before mutations, avoiding repeated layouts while preserving form state, focus and scroll.
- Direct signal mounting uses the same reconciliation as signal content inside a tag, preserving existing nodes and focus when appending rows.
- Reactive text retains its text node. Equivalent attribute and style updates skip redundant writes while still repairing external DOM edits.
- Effects already waiting in the current flush absorb earlier writes without running twice.
- Live broadcasts send each signal's final value once per recipient per flush, preserving write acknowledgements and origin exclusions.

### Changed
- `t.script().toString()` now reports script content containing `</script>` when `validationLevel` is `'warn'` or `'error'`, while preserving the original raw output.

### Added
- Added `Signal.subscribe()` as an alias for `Signal.get()`, making trigger-only reads in effects explicit.

### Fixed
- `kensington/live` now closes and reopens the client WebSocket around browser `pagehide` / `pageshow` lifecycle events, preventing console errors when a page is restored from the back-forward cache.

## [2.0.0-signals.27] - 2026-09-14

### Added
- Added `applyPendingReactiveUpdates()` to `kensington` and `kensington/reactive`. It immediately processes pending DOM updates and user effects when code needs them completed before the next line.
- Added TypeScript declarations for `kensington/reactive`.
- Added a `nonce` option to `registerComponents` for Content Security Policies that restrict inline styles.
- Added Runtime Guard diagnostics for reactive values from separate Kensington runtimes used during tag rendering and binding updates. The instance validation level controls reporting. Slim builds omit the diagnostics.
- `<template>` `for` attribute

### Changed
- **BREAKING:** `registerComponents` now returns nothing. The registration `stop()` handle has been removed and registrations last for the document's lifetime.
- Registering a component name again now produces a warning and ignores the duplicate.

### Fixed
- Hydration no longer replays CSS transitions or animations when replacing server-rendered content. Skipped and failed mounts remain unaffected.
- Separate `registerComponents` calls keep CSP nonces associated with the component names they register.
- An effect that throws during its initial run no longer remains subscribed.
- Late events from replaced WebSocket connections no longer interfere with the active connection.
- Manual live-transport reconnects now reject sent-but-unacknowledged writes instead of leaving their promises pending forever.
- Rejected fresh live writes now restore the client initial value. Empty reconnect snapshots also reset update ordering after a memory backed server restart.

## [2.0.0-signals.26] - 2026-08-25

### Added
- New public subpath `kensington/reactive` exposing the reactive core (`Signal`, `signal`, `computed`, `effect`, `isKensingtonSignal`, and internal helpers). Consumers who need only the reactive primitives can import from this subpath.

### Fixed
- `renderForHydration` now accepts only element-tag roots and rejects document-shell roots (`html`, `head`, and `body`), preventing untrackable fragment mounts during hydration and HMR.
- `t.template(...).toElement()` now stores static and reactive children in `template.content`. For example, `t.template(t.li('New task')).toElement().content.cloneNode(true)` now clones the expected `<li>` instead of an empty fragment. Effects are cleaned up when the template is removed.
- The slim bundles (`dist/kensington.slim.js` and `dist/kensington.slim.min.js`) now externalize every module under `esm/lib/reactive/` via relative paths. Consumers can safely alias `kensington -> kensington/dist/slim/min` alongside `kensington/live` (or any other subpath); the reactive core loads exactly once across entry points, so `signal.set()` from one entry point wakes `effect()` registered from another.

## [2.0.0-signals.25] - 2026-08-21

## Changed
- `mapWithKey` now passes the key as a second argument to the mapping function

### Fixed
- `mapWithKey` now re-runs when the outer array delivers a new object for that key. The old behavior only re-ran rows whose mapping function happened to read a signal, which meant the natural `signal([{...}, {...}])` shape silently produced stale rows.

## [2.0.0-signals.24] - 2026-08-19

### Added
- Reusable SVG attribute-definition maps are now exported from `kensington/attributes`.
- `maction` and `mfenced` MathML tags
- new MathMl attributes added

### Fixed
- `toString()` and `toElement()` now preserve the correct HTML, SVG, or MathML namespace for nested elements and literal fragments. Invalid namespace nesting is reported through `validationLevel`.
- `toElement()` now assigns the correct namespace URI to `xlink:*`, `xml:*`, and `xmlns*` attributes, including reactive updates.
- HTML scripts created by `unsafeLiteral().toElement()` now execute or load consistently when inserted. Foreign-content scripts retain native browser behavior.
- SVG attribute maps and types now remain complete, preserve element-specific definitions, and isolate mutable definition arrays between public maps.

## [2.0.0-signals.23] - 2026-07-21

### Added
- `kensington/live` client transport retries immediately when the window regains focus or the tab becomes visible again, instead of waiting out the remaining backoff delay. Controlled by the `reconnect.onFocus` option (default true).

### Removed
- BREAKING. `kensington/live` trimmed its transport surface. Removed `transport.disconnect()`, `transport.pauseSend()` / `transport.resumeSend()`, the `connectLive({ onFrame })` callback, and the server's `live.policyOf(name)` and `live.contextFor(ws)` accessors. Use `transport.close()` / `transport.reconnect()` for lifecycle control.

## [2.0.0-signals.22] - 2026-07-02

### Added
- `renderForHydration` and `registerComponents` now accept an `options.context` argument.
- `kensington/live`. New subpath for state shared across browsers. `liveSignal(initial, name, options?)` reads like a regular signal but synchronizes through a server registry. `connectLive()` on the client and `liveServer()` on the server complete the setup. Protocol is plain JSON with server assigned version numbers. `better-sqlite3` and `ws` are optional peer dependencies. See docs.
  - Persistence backends: memory or sqlite. Per-signal `persist` flag; transient names drop 30s after the last subscriber leaves.
  - Per-signal and per-server `canRead` / `canWrite` policies (`'any'`, `'server-only'`, or a predicate).
  - Reactive connection `status` on both client and server handles. Connection-level errors log via `console.error`; the `status` signal is the canonical surface for connection state.
  - SSR state threading via `live.get` / `live.set` / `live.list` / `live.delete`.
  - Node (`ws` peer dep) and Bun-native attach modes.
  - Client transport controls: `reconnect()`, `disconnect()`, `pauseSend()` / `resumeSend()`, `unsubscribe(name)`, `onFrame` callback, `ReconnectOptions.maxRetries`.
  - Server: `heartbeatInterval` (default 30s), `onSocketClose(ctx, ws)`, `policyOf(name)`.
  - Structural `AttachedWebSocket` / `AttachedWebSocketServer` types re-exported so consumers don't cast through `ws.WebSocket`.
- Whole-object signals work with `style`, the `aria` shorthand, and nested attribute objects such as `{ data: { bs: signal(...) } }`.
- `isKensingtonSignal` exported from the package root.
- `addConnectedCallback<E>` / `addDisconnectedCallback<E>` are now generic over the element type.

### Fixed
- `renderForHydration` now throws a clearer error when the component returns a full HTML document (via `htmlWithDocType`) instead of a fragment, pointing the user at wrapping the component's output in `t.body(...)` in the route.
- `Signal.set()` called inside `renderForHydration` now fires a throttled `set-during-ssr` warning. Server-render functions are expected to be read-only over signals. Writing during SSR leaks state across requests for module-scope signals.
- `Signal.get()` now fires `_onFirstSubscriber` on a 0 → 1 transition, matching `_bindingSubscribe`. A signal whose subscriber dropped and was re-added via `.get()` could otherwise stay unsubscribed.
- Spurious `computed-in-computed` and `out-of-scope-reactive-reference` warnings on legitimate patterns: nested `mapWithKey`, and internal computeds (class lists, attribute composition, the `mapWithKey` wrapper) reading user-keyed primitives.
- Warnings resolve to source `.ts` / `.tsx` / `.jsx` positions in browser devtools, and the stack-frame filter no longer strips every user frame in bundled deployments.

### Changed
- `AGENTS.md` improved for navigability
- `GlobalEvents.on` handler signature widened from `(event: Event) => void` to `(event: any) => void`.
- `computed-in-computed` and `transform-in-computed` warnings now defer to subscription time and fire only when a user `effect` or user `computed` subscribes to the inner.

## [2.0.0-signals.21] - 2026-06-22

### Fixed
- `class: ['static-name', someSignal]` now updates the live DOM class when the signal changes. Previously a signal inside a class array was silently dropped during attribute serialization. Affects any pattern that mixes static class names with reactive class names in one array, including the `styled(tag, styles)` recipe whose generated class is combined with the caller's `class` attribute.

### Added
- `Signal.prototype.toElement()` and `Signal.prototype.mount(target)`. A signal whose value is renderable can now be rendered directly without a wrapping tag. `toElement()` returns a `DocumentFragment` containing two comment-node anchors with reactive content between them; `mount(target)` appends that fragment into a target element. Adoption into a real parent after construction is supported. The effect stops automatically when the start anchor (or any ancestor) is removed from the DOM, via `dom-tracker`. Each change clears the prior siblings and renders the new value fresh; keyed reconciliation is intentionally not applied at this level (use `t.div([signal.mapWithKey(...)])` for that). The change means a component function annotated `(): ContentTag` can return `signal.transform(v => v ? tagA : tagB)` directly, with no wrapping `t.div([signal])` required.
- SVG attribute types `<list-of-coordinates>` and `<list-of-numbers>` now widen to `number | string`, matching the existing `<coordinate>` and `<number>` mappings. Fixes the asymmetry where `t.text({ x: 20 })` failed type-check while `t.rect({ x: 20 })` typechecked. The runtime always accepted numbers; only the types were stricter.
- `Signal.prototype.mapWithKey(keyOrProp, mapFn)`. Keyed list mapper for signals that hold arrays. The first argument is either a function `(item) => key` or a property-name string like `'id'`. Returns a `ReadonlySignal<Tag[]>`. Pass the result directly into tag content (`t.ul(rows)`). On first sight of a key, `mapFn` is run under a tracking probe. If it touches no reactive primitives, the resulting tag is cached and reused unchanged across renders. If `mapFn` reads a signal via `.get()` or creates a keyed `signal(initial, key)` / `computed(fn, key)`, the entry upgrades to a per-key inner computed that re-runs when its tracked signals change. The reconciler rebuilds only the affected rows in place, with focus, scroll, input value, checked/indeterminate, `<select>` value, and `<details>`/`<dialog>` open preserved.

### Changed
- BREAKING. Keyed list reconciliation has moved to `signal.mapWithKey`. The previous behaviour of treating a `data-key` HTML attribute as a reconciliation hint is gone. Keys now live on the tag instance via an internal property and are read by the reconciler from a `WeakMap` keyed on the live DOM node, so the rendered DOM is left clean of bookkeeping. Migrate keyed lists to `mapWithKey`.
- BREAKING. The reconciler no longer recursively patches existing nodes. Each key resolves to either a cached tag instance (its DOM node is reused as-is) or, when `mapFn` re-emits, a fresh tag whose row is rebuilt in place via `preserve-state` so user-visible DOM state survives. Workloads that relied on in-place attribute patching of reused nodes should now route reactive attributes through signals on the cached tag.
- Stable tag instances passed directly into signal content (without `mapWithKey`) now get the tag itself as an implicit reconciliation key. Re-rendering with the same tag instances preserves their DOM nodes across reorder and partial-list changes instead of building fresh nodes.

### Performance
- Large list operations are dramatically faster across the board. The dom-tracker now walks only the subtree of removed or added nodes via `TreeWalker`, instead of iterating every tracked element in the document on every mutation.
- The reconciler now uses bidirectional matching. Each iteration checks prefix, suffix, head-to-tail, and tail-to-head before falling through to a keymap. Swapping two rows in a 1000-row list is now two DOM mutations instead of ~997. js-framework-benchmark's swap test improved from ~127 ms to ~20 ms.
- Clearing a list is now one `Range.deleteContents()` operation instead of one `.remove()` per row, with a single `TreeWalker` pass to stop the affected effects.
- Per-row reactive overhead is significantly lower. Lifecycle infrastructure (`createLifecycle`) is allocated lazily on first signal binding, so fully static tags pay nothing for it. The stop chain dispatches once per removal rather than allocating a pause-or-stop closure per effect. Signal subscriptions no longer allocate a per-subscription cleanup closure. DOM-binding effects (signal-bound attributes, content, props, and styles) take a fast path that skips the general `track()` machinery since they read exactly one signal by design.

### Fixed
- IIFE bundles (e.g. `esbuild --format=iife`, rollup IIFE output, or any `<script>`-tag deployment) no longer crash on module load. The stack-frame filter previously assumed `import.meta.url` was present, which IIFE output erases. It now reads defensively and falls back to a marker that simply matches nothing.
- Spurious `out-of-scope-reactive-reference` warning that fired on the first run of every keyed inner computed reading a sibling keyed signal (the canonical `signal(false, item.id)` + `computed(fn, item.id)` editable-rows pattern). The owner registration ran after `computed()` returned but the first update ran inside it. The owner is now registered from inside the inner's first-run closure so sibling reads in the same scope are recognised immediately.

## [2.0.0-signals.20] - 2026-06-19

### Fixed
- `toElement()` now uses `isConnected` to detect real-DOM presence. Previously, an element in a detached in-memory tree (parentNode set but not connected) with stopped descendant effects could be returned as stale. Elements with no stale bindings are still reused; elements with stopped descendant effects are discarded and rebuilt.

## [2.0.0-signals.18] - 2026-06-19

### Fixed
- Signal-bound bindings on elements nested inside a conditionally rendered subtree now stay reactive after the subtree is hidden and shown again. Previously the binding could freeze at its last value if the signal lived on a descendant of the conditionally rendered root rather than directly on the root itself. Affects signal-bound attributes, signal-text `inlineComment`s, and `literal()` driven by a signal. The bug was most visible with a sleeping computed in the chain, for example a class driven by `isExpanded` reading both a shared search state and a per-item open flag.

## [2.0.0-signals.17] - 2026-06-18

### Added
- vite plugin.
- support for `kensington-dev-server`.

### Fixed
- `stringifyContentArray` now skips `null` and `undefined` entries, matching the client-side reconciler's behavior. Previously, a reactive Signal in tag content that resolved to `null` during server-side `toString()` would render the literal string `"null"` in the SSR output.
- Tags and signals from a different Kensington module instance (for example, when two packages each carry their own copy of kensington) are now accepted as valid content and attribute values in each other's tag trees. `_isKensingtonTag` and `_isKensingtonSignal` prototype markers replace all `instanceof` checks throughout the library.
- `renderForHydration` state serialization warnings are now grouped by issue type. When many values share the same problem (for example, `undefined` entries across a large list), a single summary line is emitted instead of one line per path. The "no component registered" warning from `registerComponents` is now emitted once per missing component name, not once per mount point on the page.

## [2.0.0-signals.16] - 2026-06-06

### Added
- Keyed computeds and transforms. `computed(fn, key)` and `signal.transform(fn, key)` inside a `computed` callback return the same inner instance across outer re-runs when called with the same key, mirroring `signal(initial, key)`. The fn closure is refreshed on every outer re-run so captured variables stay fresh while the instance identity is stable. Use this for per-item derived values (e.g. `computed(() => filter.get() === item.cat, item.id)`).
- The `key` argument accepts any `Map`-compatible value (`string | number | object | symbol`), exported as the `SignalKey` type. Object keys require a stable reference across outer re-runs; immutable updates that clone the item break the match, so `item.id` is the recommended default.
- Devtools surfaces the key on keyed computeds and transforms in the signals panel, matching the existing display for keyed signals.

### Changed
- The warning for `computed()` or `.transform()` called inside a `computed` without a key is now `console.warn` (was `console.error`). The library handles the unkeyed case via reconciler-driven node replacement, matching the existing behavior for unkeyed `signal()`. The warning text differs between the `computed()` and `.transform()` call sites.
- A reactive primitive (signal, computed, or transform) created inside a `computed` callback and subscribed to from user-land code outside its owner (e.g. an external `effect()`) now emits a runtime warning. DOM-binding effects created during `toElement()` are skipped. Passing the instance directly to a tag is the natural pattern. Covers keyed signals as well as keyed computeds; both share the same lifetime concern (stopped when the key isn't accessed during a re-run).

## [2.0.0-signals.15] - 2026-06-02

### Added
- Keyed signals. `signal(initial, key)` inside a `computed` callback returns the same `Signal` instance across re-runs of that computed when called with the same key. Use this for local state inside `.map()` callbacks (e.g. `signal(false, item.id)`).
- Reconciler now handles unkeyed `signal()` inside a `computed` callback. When a signal reference changes between renders, the reconciler replaces the DOM node instead of patching in place, so the fresh signal's effect drives the new live element. User-visible DOM state is carried over. Pass a `key` to `signal()` to avoid replacement entirely.

### Changed
- The warning for `signal()` called inside a `computed` is now `console.warn` (was `console.error`) and steers the developer toward the new keyed-signal form. The library now handles unkeyed nested signals correctly. The warning is a performance hint rather than an error.

## [2.0.0-signals.14] - 2026-05-31

### Fixed
- Static `prop` values on keyed list items are now reconciled when the item re-renders with a changed value.

## [2.0.0-signals.13] - 2026-05-29

### Fixed
- Reconciler keyed fast-path now recognises `data-key` passed as a nested object (`{ data: { key: id } }`). Previously only the flat forms `{ dataKey: id }` and `{ 'data-key': id }` were matched, so all keyed items were treated as unkeyed on every reconcile. Causing full re-renders and unnecessary effect churn.

### Added
- Reactive per-property style objects. Individual values inside a `style` object now accept signals. Only the changed property is written to the DOM on each signal update.
- Devtools DOM tab now shows `style:propName` binding labels for reactive style properties, matching the `prop:propName` convention.
- Devtools panel pop-out button (↗ in the panel header). Opens the panel in a named popup window so it can sit alongside the page being developed. The popup reconnects automatically when the main page reloads.
- Devtools panel Copy button on the Log tab. Copies the currently visible log entries as tab-separated text to the clipboard, respecting the active filter.
- Event listener tracking for keyed list items. When the reconciler reuses a keyed DOM node, it now transfers event listeners from the old node to the new one, removing stale handlers and adding fresh ones. Inline arrow functions in `.map()` are always up to date on the next click without requiring signals for handler arguments.

### Changed
- `enableDevtools` is no longer a named export of the main `kensington` package. Activate devtools by importing `kensington/devtools` as a side effect, which also mounts the panel.

## [2.0.0-signals.12] - 2026-05-28

### Added
- `kensington/devtools` module export. Importing it mounts the panel overlay in one step. Use a dynamic import guarded by your bundler's dev flag so it tree-shakes out of production builds: `if (import.meta.env.DEV) { await import('kensington/devtools'); }`
- Warning when `signal()` is called inside a `computed` or `effect` callback. A new signal created on every re-run breaks the reconciler snapshot fast-path and leaves orphaned sleeping signals. The warning is throttled and its stack trace is filtered to point to the caller's code.

### Changed
- `renderForHydration` now throws if called in a browser context without an explicit `name` argument. Function names are not reliable after minification, so `fn.name` is no longer used as a fallback in the browser. Server-side calls (where code is not minified) continue to use `fn.name` as the default.
- warnings for potential `.set()` inside of `computed` are throttled
- Validation warnings now pass the full stack trace to the logger as a single call. Previously the logger was called twice per warning, once with the plain message and once with the stack. Stack frames internal to Kensington are stripped so the trace points to the caller's code.
- SVG presentation attributes now match the properties defined as presentation attributes in the SVG spec. Previously all standard CSS properties were accepted as valid SVG attributes. The `style` attribute continues to accept any CSS property.

### Fixed
- Reconcile now flattens nested arrays in signal content, matching the static rendering path. A signal returning `[groupA.map(fn), groupB.map(fn)]` renders all items flat without requiring `...spread` at the call site.
- Reconcile now filters `true` and `''` from signal content, matching the static rendering path. Previously `true` rendered as the text `"true"` and `''` inserted a spurious empty text node.
- Signal effects on child elements are now paused (not stopped permanently) when a parent with `persist: true` is removed from the DOM. Previously only the root element's effects were paused; effects on child elements were permanently stopped on removal.
- Removing and immediately reinserting a node in the same mutation batch no longer stops its signal effects. Previously a `MutationObserver` callback that fired after the reinsert would permanently stop effects on a live element.

## [2.0.0-signals.11] - 2026-05-22

### Fixed
- `.toString()` output no longer adds spurious indentation to lines inside `<pre>` elements when the opening `<pre>` tag shares a line with a preceding element (such as a wrapping `<div>`). Previously only a `<pre>` that began a line triggered the indentation guard.
- The "`.set()` called inside a computed" warning no longer fires a false positive when a computed signal updates its own value in a callback.

## [2.0.0-signals.10] - 2026-05-21

### Fixed
- Signal effects on nodes removed by the reconciler are now stopped synchronously at removal. Previously there was a brief window before the `MutationObserver` cleanup fired where a removed node's effects could still respond to signal changes, causing incorrect mutations in applications with adjacent reactive lists.

## [2.0.0-signals.9] - 2026-05-20

### Added
- `Signal` is now a named export. Import it for `instanceof` checks or JSDoc type annotations alongside `signal`, `computed`, and `effect`.
- `persist: true` tag option. Add `persist: true` to any element's attributes to pause its signal effects on DOM removal instead of stopping them permanently. Effects resume automatically on re-insertion. The primary use case is items in a drag-and-drop sortable list, where the reconciler reorders nodes via `insertBefore`. Silently ignored in `.toString()`.

### Changed
- Keyed list reconciliation now skips rebuilding the DOM when a tag's attributes and content are structurally equal to the previous render.
- `toElement()` no longer accepts a `persist` option. Set `persist: true` in the tag's attributes instead.
- `computed()` and `.transform()` signals now auto-dispose: when the last subscriber (a DOM effect or another computed) is removed, the computed unsubscribes from all its source signals and freezes its value. It revives automatically when a new subscriber reads it inside a reactive context (`effect` or another `computed`), re-running its function and re-subscribing. Reading a sleeping computed via `.get()` outside a reactive context also returns a fresh value by waking briefly and sleeping again, leaving no subscription behind. Previously, computeds remained subscribed to their sources indefinitely regardless of whether anything was reading them.

### Fixed
- `literal()` with a `Signal` now stops its reactive effect when the host subtree is removed from the DOM. Previously the effect ran on detached nodes for every signal change and the subscription was retained indefinitely.
- `computed()` and `transform()` called inside `renderForHydration` no longer subscribe to their source signals. Previously a per-request computed reading a module-level signal would leak one subscriber per request on that source.
- `computed()` created inside an `effect()` body (or inside another `computed()`) is now stopped automatically when the parent re-runs or is stopped. Previously each parent run left the prior computed's update closure subscribed to its source signals, growing the source's subscriber set without bound.
- `toElement()` results are no longer pinned by the internal DOM tracker, so an element that is created and dropped without ever being inserted into the document is now eligible for garbage collection.
- `xmlns` is now a valid attribute on `svg` elements.

## [2.0.0-signals.8] - 2026-05-17

### Added
- `effect()` now returns `{ pause(), resume(), stop() }`. `pause()` temporarily unsubscribes the effect; `resume()` re-runs the callback and re-establishes all signal subscriptions. `stop()` behavior is unchanged from prior releases.
- `addConnectedCallback(fn)` and `addDisconnectedCallback(fn)` on `ContentTag`. Register callbacks that fire when the element is inserted into or removed from the DOM. `fn` receives the live element as its first argument and as `this`. By default, each fires once. With `toElement({ persist: true })` all callbacks re-fire on every insertion or removal cycle.
- `toElement({ persist: true })`. Pass `persist: true` to pause signal effects on DOM removal and resume them automatically on re-insertion. Without this option, effects are stopped permanently on first removal. Works across unlimited remove/re-insert cycles.

### Changed
- Much smaller slim build.
- Better support for tree-shaking.

## [2.0.0-signals.7] - 2026-05-15

### Added
- `Signal.value` property getter. Returns the current value without registering a subscription. Unlike `.get()`, reading `.value` inside `computed()` or `effect()` does not make the signal a dependency of that computation. Use it when the same signal is written to later in the same async flow and subscribing via `.get()` would cause the effect to re-trigger.

## [2.0.0-signals.6] - 2026-05-12

### Added
- `.getDomElement()` on `ContentTag`, `VoidTag`, and `CommentTag`. Returns the element if it is currently connected to the DOM, `null` otherwise. Does not create an element and never throws. Returns `null` in non-browser environments. Use `.toElement()` to get or create the element; use `.getDomElement()` to check whether it is live.

### Changed
- `.toElement()` is now idempotent. The first call creates the element; subsequent calls return the same cached node. For reactive elements (those with signal attributes or signal content), the cache is cleared after the element is removed from the DOM via MutationObserver, so the next `.toElement()` call produces a fresh element with live effects. For non-reactive elements, `.toElement()` continues to return the same node after removal. The element remains valid and can be re-inserted directly.
- Signal-based `inlineComment` elements now stop their reactive effect when removed from the DOM, matching the existing behaviour of reactive `ContentTag` elements.

## [2.0.0-signals.5] - 2026-05-12

### Added
- `on` attribute key for wiring custom event listeners in `toElement()`. Pass a plain object mapping event names verbatim to handler functions: `t.div({ on: { bricksSelectorChange: handler } })`. Event names are passed directly to `addEventListener` with no case transformation, so both camelCase and kebab-case custom event names work correctly.

### Changed
- `on*` function attributes now only wire standard all-lowercase DOM event listeners (e.g. `onclick`, `oninput`). A camelCase key like `onbricksSelectorChange` is no longer silently treated as an event listener. It is instead subject to the normal `validationLevel` contract: silently discarded at `'off'`, warned at `'warn'`, throws at `'error'`. Use the new `on` key for custom event names.

## [2.0.0-signals.4] - 2026-05-11

### Added
- `Signal.toJSON()` returns the current value, making signals transparent to `JSON.stringify`. Nested signal trees serialize correctly without manual `.get()` calls: `JSON.stringify({ done: signal(true) })` → `'{"done":true}'`.
- `Signal.toString()` delegates to `String(this.get())`, so signals work in template literals and string concatenation. Because it calls `.get()`, it participates in dependency tracking . `` `${mySignal}` `` inside a `computed` or `effect` correctly subscribes to the signal.

### Changed
- Keyed list reconciliation now performs a full recursive positional diff on reused nodes rather than replacing their children. Only attributes and text that actually differ are written to the DOM. Signal-managed attributes on reused nodes are preserved correctly and orphaned signal effects on discarded fresh nodes are stopped immediately.

## [2.0.0-signals.3] - 2026-05-11

### Added
- `registerComponents` now sets up a `MutationObserver` so components embedded in dynamically fetched HTML fragments are hydrated automatically without re-calling `registerComponents`. Any `<script type="application/json" data-k-component>` block inserted into the DOM after the initial scan is picked up and hydrated immediately.
- `registerComponents` returns `{ stop() }`. Call `stop()` to disconnect the observer when the component registry is no longer needed.

### Changed
- `registerComponents` injects a single `<style data-k-ssr>` rule into `<head>` that suppresses transitions on `[data-k-mount-target]` elements for the lifetime of the page. Previously each `renderForHydration` call embedded its own copy of the rule inline, producing duplicate style blocks on pages with multiple hydrated components.

## [2.0.0-signals.2] - 2026-05-11

### Added
- `renderForHydration(fn, state, name?)` renders a component to an HTML string and embeds its state as a JSON script block so the browser can hydrate it reactively. The server component may return a single element, an array of elements, or `null` for client-only components. State is validated at render time with warnings for lossy types (Date, Map, Set, undefined, functions) and errors for non-serializable values (BigInt, circular references).
- `registerComponents({ name: fn })` scans the document for components serialized by `renderForHydration` and mounts each one reactively. If the server component returned `null`, the client component is mounted in its place. Warns when a component name has no registered function or when a mount point cannot be found. Defers until `DOMContentLoaded` if called while the document is still loading.
- `isBrowser` exported: `true` in a browser environment, `false` in Node.js. Use to guard `localStorage`, `document`, or other browser-only APIs that cannot be placed inside `effect()`.
- Signal-driven DOM elements now automatically stop their reactive effects when the element is removed from the DOM. A shared `MutationObserver` detects both direct removal (`el.remove()`) and ancestor removal (removing a parent that contains a signal-bound element). Previously effects ran until the element was garbage-collected, which could be indefinitely if any variable held a reference.
- `GlobalAttributes`, `GlobalEvents`, and `UniversalAttributes` are now exported types. Useful when typing custom tag attribute objects that should accept all standard global attributes alongside their own.

### Changed
- Validation checks for `literal()`, `unsafeLiteral()`, and `inlineComment()` now run at render time (`toString()` / `toElement()`) inside the tag classes, not at construction time. `LiteralTag` and `CommentTag` accept `validationLevel` and `logger` from the Kensington instance and use `showInvalid` for all checks. With `validationLevel: 'off'` invalid input renders nothing silently; `'warn'` logs and renders nothing; `'error'` throws. Signal-driven `inlineComment` values now also have their type and `--` content validated on every update, which was previously unchecked.
- `validateContent()` in `ContentTag` no longer always throws regardless of `validationLevel`. Invalid content items are now filtered out and reported via `showInvalid`, following the same `'off'` / `'warn'` / `'error'` contract as attribute validation.
- `computed()` and `signal.transform()` now return `ReadonlySignal<T>` instead of `Signal<T>`. The returned value cannot be passed to `.set()`. Use `signal()` for writable state.
- `GlobalEvents` handler types are now specific: `onclick` accepts `(event: MouseEvent) => void`, `onkeydown` accepts `(event: KeyboardEvent) => void`, etc. Previously all handlers typed their event parameter as `Event`.

### Fixed
- Passing a `Signal` instance as an attribute value no longer triggers a spurious validation warning or error when `validationLevel` is `'warn'` or `'error'`. The validator now accepts any `Signal` as a valid attribute value, since the actual value is resolved at render or DOM time.
- An error thrown inside an `effect()` callback no longer silently drops other effects that were batched in the same microtask flush. The error is still surfaced asynchronously (matching the existing behavior for `computed` errors), but the remaining effects in the batch now complete normally.
- `literal(signal)`: the `<script>` tag check now runs on every signal update in `toElement()`, not just at creation time. Previously a signal that initially held safe HTML could be updated to inject a `<script>` tag without being caught.
- `Signal.subscribe()` removed. It was undocumented, did not integrate with the effect tracking system (causing subscription leaks if called inside an `effect()`), and was not used internally. Use `effect(() => { s.get(); ... })` instead.

## [2.0.0-signals.1] - 2026-05-09

### Added
- `effect(fn)` returns `{ stop() }`. Calling `e.stop()` unsubscribes from all tracked signals and prevents further runs. Useful for teardown in web component `disconnectedCallback`.
- `Signal` and computed signals now have a `.stop()` method. `someSignal.stop()` clears all subscribers. `someComputedSignal.stop()` tears down the derived computation and clears subscribers.
- Multiple `signal.set()` calls in the same synchronous tick are now batched: `effect()` callbacks and DOM updates from signals re-run only once with the final value. `computed` updates remain synchronous.

### Fixed
- `effect` and `computed` now unsubscribe from signals that were read in the previous run but not the current one. Previously, conditional dependencies accumulated across runs, causing effects to re-run for signals they no longer depended on.
- Keyed list reconciliation now syncs the attributes and children of reused nodes when content changes, not just their position. Previously a keyed node that moved but whose content changed retained stale children.
- `false` items in a signal array are now skipped during reconciliation, matching how `null` and `undefined` are handled.
- `.literal(signal).toElement()` now correctly supports multi-root HTML (e.g. multiple `<li>` elements). Previously only the first root node was inserted.
- Signal-driven attributes and content no longer retain a strong reference to their host DOM element. Effects self-stop when the element is garbage-collected, preventing memory leaks in long-lived applications.
- Errors thrown inside `computed(fn)` are now surfaced asynchronously via `queueMicrotask` rather than being silently swallowed, so they appear in the browser console.
- `signal.transform(fn)` now tracks all signals read inside `fn`, not just the source signal. Previously, additional signals read by the transform function were silently ignored when they changed.
- A signal used as element content can now freely switch between an array value and a non-array value. Previously the rendering path was locked to the type of the initial value, causing silent failures when the type changed.

## [1.0.0-beta.4] - 2026-05-15

### Added
- `on` key in the options object for custom event listeners. Pass a plain object mapping event names verbatim to handler functions: `t.div({ on: { bricksSelectorChange: handler } })`. Event names are passed directly to `addEventListener` with no case transformation, so both camelCase and kebab-case custom event names work correctly.
- `prop` key in the options object for direct DOM property assignment. Pass `{ prop: { value: 'hello', checked: true } }` to assign properties via `el[name] = value` rather than `setAttribute`. Silently ignored in `.toString()`. Property existence and writability are validated at render time and reported via `validationLevel`. Known properties on the element's DOM interface are typed in TypeScript; expando properties are also accepted.

### Changed
- `on*` function attributes (e.g. `onclick`, `oninput`) now only wire standard all-lowercase DOM event listeners. A camelCase key like `onMyEvent` is no longer silently treated as an event listener. It is instead subject to the normal `validationLevel` contract: silently discarded at `'off'`, warned at `'warn'`, throws at `'error'`. Use the new `on` key for custom event names.

## [1.0.0-beta.3] - 2026-05-13

### Added
- TypeScript types now enforce HTML content model constraints for structural elements. Strict containers (`table`, `tr`, `ul`, `ol`, `dl`, `select`, `optgroup`, `colgroup`, `picture`, `hgroup`, `html`, and the table section elements) only accept their spec-permitted children. Passing a `div` to `t.tr()` or a `p` to `t.ul()` is now a type error.
- Branded return types for elements that participate in strict content models. `t.td()` returns `TdTag`, `t.li()` returns `LiTag`, `t.img()` returns `ImgTag`, `t.div()` returns `DivTag`, `t.p()` returns `PTag`, and so on. These are exported and can be used to annotate your own functions. All branded types extend `ContentTag` or `VoidTag`, so existing code that types variables as `ContentTag` continues to work.

### Changed
- `htmlWithDocType()` now accepts `HtmlContent` (head and body elements) rather than arbitrary content.

## [2.0.0-signals.0] - 2026-05-08

### Added
- `signal(initial)`, `computed(fn)`, and `effect(fn)` reactive primitives for browser use. Pass a signal as content, an attribute value, a `.literal()` argument, or an `.inlineComment()` argument and the DOM updates automatically when the value changes.
- Keyed list reconciliation: when a signal holds an array, adding `dataKey` to items enables DOM node reuse on reorder, addition, and removal.
- `additionalGlobalAttributes` constructor option. Accepts a plain object mapping attribute names to validator types (the same format used by `createCustomTag`). Attributes in this map are allowed on every element and validated against the provided type. camelCase keys are normalized to kebab-case.
- `kensington/attributes` named exports (`buttonAttributes`, `divAttributes`, etc.) are now documented as public API. Import them to extend a built-in element's attribute set via `createCustomTag`.
- `GlobalAttributes`, `GlobalEvents`, and `UniversalAttributes` are now exported types. Import them to annotate utility functions that accept attribute objects.
- Event handler attributes in `GlobalEvents` now use specific DOM event types (`MouseEvent`, `KeyboardEvent`, `FocusEvent`, etc.) instead of the generic `Event`.
- The `style` attribute type now accepts objects with kebab-case property names (e.g. `{ 'background-color': 'red' }`) in addition to camelCase. Mixed objects are also valid.

### Changed
- `literal()` and `inlineComment()` validation now respects `validationLevel` instead of always throwing. With the default `'off'` level, invalid input (non-string, `<script>` tags, `--` in comments) is silently ignored. Use `validationLevel: 'error'` to throw on invalid input.
- `UniversalAttributes` is now a type intersection (`GlobalAttributes & GlobalEvents & NameSpaceAttributes`) rather than a union. This is more correct: attribute objects satisfy all three simultaneously.

## [1.0.0-beta.2] - 2026-05-12

### Added
- `additionalGlobalAttributes` constructor option. Accepts a plain object mapping attribute names to validator types (the same format used by `createCustomTag`). Attributes in this map are allowed on every element and validated against the provided type. camelCase keys are normalized to kebab-case.
- `kensington/attributes` named exports (`buttonAttributes`, `divAttributes`, etc.) are now documented as public API. Import them to extend a built-in element's attribute set via `createCustomTag`.
- `GlobalAttributes`, `GlobalEvents`, and `UniversalAttributes` are now exported types. Import them to annotate utility functions that accept attribute objects.
- Event handler attributes in `GlobalEvents` now use specific DOM event types (`MouseEvent`, `KeyboardEvent`, `FocusEvent`, etc.) instead of the generic `Event`.
- The `style` attribute type now accepts objects with kebab-case property names (e.g. `{ 'background-color': 'red' }`) in addition to camelCase. Mixed objects are also valid.

### Changed
- `literal()` and `inlineComment()` validation now respects `validationLevel` instead of always throwing. With the default `'off'` level, invalid input (non-string, `<script>` tags, `--` in comments) is silently ignored. Use `validationLevel: 'error'` to throw on invalid input.
- `UniversalAttributes` is now a type intersection (`GlobalAttributes & GlobalEvents & NameSpaceAttributes`) rather than a union. This is more correct: attribute objects satisfy all three simultaneously.

## [1.0.0-beta.1] - 2026-05-09

### Changed
- SVG elements now accept all CSS properties as presentation attributes. The list is now derived from the `@webref/css` living standard (~744 properties), matching the SVG spec which permits any CSS property as a presentation attribute.
- TypeScript types for SVG presentation attributes are more specific. Types are derived from `@webref/css` syntax definitions, so properties like `display`, `visibility`, and `font-size` have proper union or string types rather than falling back to `string`.
- Attribute types for HTML elements are more complete. A new `@webref/idl`-based fallback fills in types for attributes not covered by the HTML spec data or CSS properties, reducing the number of attributes that fall back to plain `string`.
- The `kensington/attributes` module and `types.d.ts` are smaller. Shared SVG presentation attribute types are emitted once and intersected into each SVG element type rather than duplicated per element.

### Fixed
- `html-to-kensington`: SVG elements whose method names differ from their tag names (e.g. `foreignObject`, `linearGradient`) now convert correctly.

## [1.0.0-beta.0] - 2026-05-08

### Added
- Full API documentation site at `docs/index.html`.
- Overhauled README with usage examples and API reference.

## [0.15.4] - 2026-05-12

### Fixed
- Slim build: camelCase SVG attribute names (`viewBox`, `preserveAspectRatio`, `markerWidth`, etc.) are now preserved correctly. Previously they were incorrectly converted to kebab-case (`view-box`, `preserve-aspect-ratio`).

## [0.15.3] - 2026-05-09

### Changed
- SVG elements now accept all CSS properties as presentation attributes. The list is now derived from the `@webref/css` living standard (~744 properties), matching the SVG spec which permits any CSS property as a presentation attribute.
- TypeScript types for SVG presentation attributes are more specific. Types are derived from `@webref/css` syntax definitions.
- The `kensington/attributes` module and `types.d.ts` are significantly smaller. Shared SVG presentation attribute types are emitted once and intersected/spread into each SVG element type, rather than duplicated per element.

## [0.15.2] - 2026-05-07

### Fixed
- `false` in content arrays is now silently ignored, matching the documented behaviour for conditional content (`someCondition && t.span('...')`).
- `class` array values: falsy entries (`false`, `''`) are filtered out before joining. An all-falsy array omits the `class` attribute entirely, consistent with how an empty `style` object is handled.
- `literal()` now throws a clear error when passed a non-string argument, and the `<script>` tag check is now case-insensitive so `<SCRIPT>` is also rejected.
- `createCustomTag` attribute type specs now accept a string or number literal directly (e.g. `{ type: 'primary' }`) without incorrectly flagging it as an invalid type. String literals in arrays already worked; this makes the standalone form consistent.
- `toElement()` now detects a non-browser environment correctly (`typeof document === 'undefined'`) so it throws the intended custom message rather than a `ReferenceError`.
- A nested attribute object whose values are all falsy (e.g. `{ data: { key: null } }`) no longer produces a trailing space in the attribute string (`<div id="x" >` → `<div id="x">`).
- `isValidNamespaceAttribute` no longer throws a `TypeError` when an attribute name consists entirely of uppercase letters or starts with one (e.g. `{ ABC: 'value' }`); it now reports a normal validation error.
- `literal().toElement()` now returns a `DocumentFragment` instead of `firstChild`, so multi-root literals (`literal('<li>a</li><li>b</li>')`) append all nodes correctly instead of silently dropping all but the first.
- `inlineComment` normalises `\r\n` and lone `\r` line endings in the comment text before formatting, so they no longer appear verbatim in the output.
- `html-to-kensington`: grouped hyphenated attribute keys (e.g. `data-col-1`) are now quoted when they are not valid JS identifiers, preventing invalid output like `{ data: { col-1: "a" } }`.
- `html-to-kensington`: the `style` attribute converter now handles semicolons inside quoted CSS values (e.g. `content: "a;b"`) without splitting on them.
- `t.literal().toElement()` and `t.inlineComment().toElement()` now throw `"toElement only supported in browser"` in a non-browser environment instead of a bare `ReferenceError: document is not defined`.
- `t.script(Symbol(...))` and `t.style(Symbol(...))` no longer crash with a `TypeError` in the `contentIsLiteral` rendering path with `validationLevel: 'off'`; the Symbol is coerced to a string via `String()`.
- A null-prototype object (`Object.create(null)`) passed as an attribute value no longer crashes (`val.toString is not a function`). It is now treated as a nested attribute object (same as a plain `{}`) and flattened, or omitted if empty.
- A `Symbol`, plain object, or array as a `style` property value no longer crashes or silently produces invalid CSS (e.g. `color: [object Object]`). Such values are now omitted, consistent with how `null`/`false` are handled. The crash also occurred when `validationLevel: 'error'` tried to include the invalid value in its error message; the message now shows `color: Symbol(red)` rather than throwing.
- `toElement()` now wraps primitive content nodes in `String()` before passing to `document.createTextNode()`, preventing a browser crash when a `Symbol` value reaches the DOM path with `validationLevel: 'off'`.
- `Object.create(null)` (null-prototype object) passed as the first argument to a tag method is now correctly treated as the attributes object. Previously it threw `Cannot convert object to primitive value` because the plain-object check used `?.constructor === Object`, which evaluates to `undefined` on a null-prototype object. The check now uses `Object.getPrototypeOf`.
- An object with an own `constructor` property (e.g. `{ constructor: 'x', id: 'y' }`) is now correctly treated as attributes. Previously the own `constructor` property shadowed `Object.constructor`, causing the object to be treated as content.
- `true` passed as content is now silently ignored, consistent with how `false` is handled. Both arise from conditional content patterns.
- A function value on a non-event attribute (e.g. `{ class: () => 'foo' }`) is now omitted from the DOM attribute array used in `toElement()`, matching the existing `toString()` behaviour. Previously it was passed to `setAttribute`, which coerced it to the function's source code string.
- `NaN`, `Infinity`, and `-Infinity` as attribute values are now omitted from the output (matching the treatment of `null`/`undefined`/`false`) and raise a validation error when `validationLevel` is `'warn'` or `'error'`. Previously they rendered literally as `"NaN"`/`"Infinity"` with no diagnostic.
- `class` attribute as a plain object (e.g. `{ class: { active: true } }`) is now omitted. Previously it generated a nonsense attribute like `class-active`.
- Non-string/non-number entries in a `class` array (objects, `Symbol`, etc.) are now filtered out. Previously they produced `[object Object]` in the class string.
- Arrays passed as a non-`class` attribute value (e.g. `{ id: ['a','b'] }`) are now omitted. With `validationLevel: 'warn'` or `'error'`, a validation message is raised; the message now shows the array (`id=["a","b"]`) rather than its coerced string form.
- A `style` attribute set to an array is now omitted. Same validation behaviour as above.
- `Infinity` and `-Infinity` in a `style` object are now omitted, matching how `NaN` was already handled.
- The `Kensington` constructor now throws immediately for invalid `validationLevel` values (only `'off'`, `'warn'`, `'error'` are accepted), non-integer or negative `indentationLevel`, and non-function `logger`.
- `createCustomTag` now throws immediately for a non-string or empty `tagName`, and for a non-plain-object `allowedAttributes`.
- Passing a falsy value (`0`, `false`, `''`) as a second argument when the first is already content now throws, as does passing any defined third argument regardless of truthiness.
- A `Number`-typed attribute in `createCustomTag` (e.g. `{ count: Number }`) now rejects `NaN` and non-finite values. Previously `NaN` passed the `typeof value === 'number'` check and was silently dropped.
- A null-prototype style object (e.g. `Object.create(null)` with CSS properties) is now accepted as a valid `style` value. Previously the `?.constructor === Object` check missed it, causing it to fail validation and then crash when building the error message.
- A circular reference in a nested attribute object no longer causes a stack overflow. The circular path is silently skipped.
- Empty or whitespace-only attribute key strings are now silently skipped in both serialisers, preventing malformed output like `<div ="val">`.
- `createCustomTag` type-spec validation error now names the offending attribute(s) rather than showing their type values (e.g. `undefined`) in the message.
- The `indentationLevel` constructor error message no longer shows `null` when passed `Infinity` or `NaN`; it now uses `String()` rather than `JSON.stringify()`.
- A nested attribute object shared across two keys (e.g. `{ data: obj, aria: obj }`) now renders correctly for both keys. Previously the second key was silently skipped because cycle detection permanently marked the object as visited.
- An enumerable property with a throwing getter in an attribute object is now silently skipped rather than crashing.
- `new Kensington(null)` no longer crashes with `Cannot read properties of null`; `null` is now treated the same as no options (all defaults).
- A `Symbol` passed as an attribute value no longer crashes when `validationLevel` is `'warn'` or `'error'`; the validation error message now correctly shows e.g. `id="Symbol(x)"`.
- `inlineComment` now handles text containing `"--"` (invalid in HTML comments) according to `validationLevel`: with `'error'` it throws, with `'warn'` it warns and strips the `--` sequences, and with `'off'` it strips them silently.
- A circular reference in a content array no longer causes a stack overflow; the circular path is silently skipped.
- `NaN`, `Infinity`, and `-Infinity` passed as content now raise a validation error when `validationLevel` is `'warn'` or `'error'`. With `validationLevel: 'off'` they render literally, consistent with the permissive contract of that mode.
- Empty or whitespace-only property names in a `style` object (e.g. `{ '': 'red' }`) are now silently skipped, preventing invalid CSS like `": red"` in the output.
- Non-string, non-number values (Symbol, array, object, etc.) passed as a `Number`-typed attribute value (e.g. `{ tabindex: Symbol('x') }`) no longer crash via numeric coercion. They are treated as invalid and raise a proper validation error. Only strings are coerced to check for a numeric string representation.
- A `style` object whose properties include throwing getters no longer crashes. Such properties are silently skipped in both serialisation and validation, consistent with how throwing getters on attribute objects are handled.
- A `class` array (e.g. `{ class: ['container', 'main'] }`) is no longer rejected as an invalid attribute value when `validationLevel` is `'warn'` or `'error'`. Class arrays are a documented input form; the validator was incorrectly checking them against the `String` spec type.
- A null-prototype object or other non-serialisable value as an attribute value no longer crashes the validation error message formatter. The message now shows `[non-serializable]` instead of throwing `Cannot convert object to primitive value`.
- A `Symbol` inside an array attribute value (e.g. `{ tabindex: [Symbol('x'), 'y'] }`) no longer shows as `null` in the validation error message; it is now shown as `Symbol(x)`.
- `Number`-typed attributes (e.g. `tabindex`, `colspan`, `rowspan`) now accept a numeric string (e.g. `tabindex="-1"`) in both the runtime validator and the TypeScript type (``number | `${number}` ``). This was already the runtime behaviour; the TypeScript type now reflects it.
- `createCustomTag` return type now infers both kebab-case and camelCase attribute names, eliminating false IDE type warnings at call sites (e.g. `{ customAttr: 4 }` where the spec key is `custom-attr`).

## [0.15.1] - 2026-05-07

### Added
- `style` object attributes are now typed with [`csstype`](https://www.npmjs.com/package/csstype), providing autocomplete for CSS property names and values in TypeScript.

## [0.15.0] - 2026-05-06

### Added
- `html-to-kensington` CLI: convert HTML to Kensington code via `npx kensington`. Accepts a file argument, pipe/redirect, or interactive terminal paste. The `--copy`/`-c` flag copies output to the clipboard. If ESLint or Prettier is installed in the working directory, the converter runs the formatter over the output.

## [0.14.0] - 2026-05-04

### Added
- `.inlineComment(str)` method creates an HTML comment node. Multi-line strings are formatted across multiple lines. `.toElement()` returns a `Comment` DOM node via `document.createComment()`.

### Fixed
- Disallow functions as attribute values when `.toString()` is called.

## [0.13.0] - 2026-05-04

### Added
- Multiple consecutive spaces in text content are replaced with non-breaking spaces (` `) so spacing is preserved when rendered in a browser. Single spaces are unaffected. Preformatted elements (`pre`, `script`, `style`, `textarea`) are exempt.
- `style` attribute accepts a JS object: `{ style: { backgroundColor: 'red', zIndex: 2 } }` → `style="background-color: red; z-index: 2"`. camelCase keys are converted to kebab-case. Values of `null`, `undefined`, `false`, or empty string are silently omitted. When `validationLevel` is `'warn'` or `'error'`, object values that are not a string, number, `false`, `null`, or `undefined` are flagged as invalid.

## [0.12.1] - 2026-05-02

### Added
- Separate type declarations for the `kensington/attributes` subpath export;
- `typesVersions` field in `package.json` for TypeScript < 4.7 compatibility with subpath exports
- Source maps for all four dist bundles (`dist/*.map`)
- Publishes to npm with provenance attestation
- Documentation for AI Agents

### Changed
- External dependency for `he` removed.

## [0.12.0]

### Added
- Browser distribution bundles: `dist/kensington.js` / `dist/kensington.min.js` (full, with attribute validation data)
- Slim browser bundle: `dist/kensington.slim.js` / `dist/kensington.slim.min.js` (omits validation data, ~77% smaller minified); requires `validationLevel: 'off'`
- `logger` constructor option: receives validation warning messages; defaults to `console.log`

## [0.11.5]

### Added
- Event listener support: function-valued attributes in `toElement()` are wired via `addEventListener` rather than set as attribute strings

## [0.11.4]

### Fixed
- `style` tag content is no longer HTML-encoded

## [0.11.3]

### Fixed
- `he` package import resolved correctly in CJS build

## [0.11.2]

### Changed
- HTML encoding now occurs only during string serialization (`toString()`), not at construction time

## [0.11.1]

### Added
- `toElement()` available in CJS build

## [0.11.0]

### Added
- `toElement()`: renders a tag tree to a live DOM node via `document.createElement` / `createElementNS`

## [0.10.1]

### Fixed
- MathML elements re-included (had been accidentally removed)

### Changed
- Internal string building uses concatenation instead of template literals

## [0.10.0]

### Changed
- Performance improvements

## [0.9.3]

### Added
- Hyphenated `data-*` attributes (e.g. `data-bs-toggle`)
- Function attribute type for custom validation

### Fixed
- SVG filter effect and CSS masking spec fetch URLs updated
- Input `type` attribute validation improved
- `textarea` indentation
- Literal content handling
