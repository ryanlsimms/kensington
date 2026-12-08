# Signals

> Use this file for creating, reading, writing, and binding `signal()` and `computed()` values, including the Signal API and signals as content or attribute values. Effects and cleanup are in [effects.md](effects.md). Lists and keyed state are in [lists.md](lists.md). Warnings are in [pitfalls.md](pitfalls.md).

## Summary

### Imports

```javascript
import { t, signal, computed, effect, applyPendingReactiveUpdates, isBrowser } from 'kensington';
import type { Signal, ReadonlySignal, Reactive } from 'kensington';
```

Reactive-only consumers can import from the `kensington/reactive` subpath instead. Same `signal` / `computed` / `effect` / `applyPendingReactiveUpdates` / `Signal` / `isKensingtonSignal` exports; no tag pipeline. Use this when a package needs only the reactive primitives, or when a downstream bundler is already dropping the tag class via tree-shaking and you want the import graph to reflect intent:

```javascript
import { signal, computed, effect, applyPendingReactiveUpdates } from 'kensington/reactive';
```

When imported as ESM from one installed package, the package root, `kensington/reactive`, `kensington/live`, and every full or slim dist build resolve the same stateful reactive modules. Tracking and pending updates therefore share one scheduler. Separate physical package copies and the generated CommonJS runtime still have separate schedulers and must not be mixed in one reactive graph.

Runtime Guard diagnostics follow the instance whose tag is rendering. `validationLevel: 'off'` disables the checks, `warn` reports through that instance's logger, and `error` throws through normal reactive error handling. Bindings created during rendering retain this policy when they update. Each child tag establishes its own policy, including off. Standalone signal, computed, effect, and applyPendingReactiveUpdates calls do not inherit an instance setting. Slim builds replace the guard with an off scope wrapper and do not load its diagnostic implementation. The shared core retains only the passive validation context. Disabling diagnostics does not make incompatible reactive graphs work. Loop protection remains independent.

### Core operations

- `signal(initial, key?)` — writable state. **Read with `.get()`**, or use `.subscribe()` when the read exists only to trigger an effect; both subscribe the current reactive context if one is active and return the current value. Write with `.set(v)` or `.set(prev => next)`. `.stop()` tears down subscribers. `.transform(fn, key?)` chains a derivation. `.value` exists as a non-subscribing peek; it is the exception, not a peer of `.get()` or `.subscribe()`. See [Reading signals](#reading-signals).
- `computed(fn, key?)` — derived state. Auto-disposes when it has no subscribers, re-runs when its tracked signals change.
- `tag.effect(fn)` — registers a tag-owned effect, starts on connection, stops on normal removal, and pauses/resumes with own or inherited persistence. Returns the tag for chaining.
- `effect(fn)` — side effect (DOM updates, fetches, timers). Returns `{ pause, resume, stop }`. Re-runs when tracked signals change.
- `applyPendingReactiveUpdates()` immediately processes pending user effects and DOM bindings. Ordinary writes are automatically batched. Call it from application code when the next line needs the updated DOM.
- `signal.mapWithKey(keyOrProp, mapFn)` — keyed list rendering. The key identifies the row. The mapper reruns when a row field or a signal it reads changes. Kensington updates compatible DOM in place and preserves focus when rows move.
- `tag.addConnectedCallback(el => …)` / `addDisconnectedCallback(() => …)` — lifecycle hooks tied to the live DOM element.

For DOM access before the next line, use `applyPendingReactiveUpdates()`. For a callback that must run later, use `queueMicrotask(callback)`. To yield within an async function, use `await Promise.resolve()` only when a microtask boundary is what you need. These are different operations. Read [Choosing how to wait](effects.md#choosing-how-to-wait) before replacing one with another.

### Use a key for state that should survive a rerender

A computed, transform, or keyed row owns the unkeyed reactive resources its callback creates, including resources allocated by a helper. Use a stable key for state that needs to survive multiple runs. Keep shared state in the surrounding component or module scope.

### Reading signals

**Read signals with `.get()` by default.** It reads the current value and, if you happen to be inside a reactive context, subscribes. Outside a reactive context (event handlers, top-level code, `addConnectedCallback` bodies, async callbacks), `.get()` is functionally identical to `.value` — there is no context to subscribe to, so nothing is tracked. `.subscribe()` is an alias for `.get()` with the same tracking and return value; use it when an effect reads a signal only to establish a trigger dependency:

```javascript
effect(() => {
  refreshTrigger.subscribe();
  refreshResults();
});
```

`.subscribe()` does not register a callback or create a separate subscription handle. It is only a readable name for a tracked value read.

**`.value` is an escape hatch, not a peer of `.get()`.** It exists for one specific case: you are inside a reactive callback (`computed`, `transform`, `effect`, `mapWithKey` mapFn) AND you deliberately do NOT want to subscribe. Examples include reading a signal you are about to `.set()` later in the same callback (avoids a self-trigger loop) or capturing a "frozen" initial value when you genuinely want the rest of the callback to not re-run on changes. If you are not solving one of those problems, use `.get()`.

The failure mode is silent: `computed(() => list.value.filter(...))` never re-runs when `list` changes, because the computed never subscribed. The DOM bound to that computed shows the initial value forever. The eslint plugin cannot catch this (it cannot know your intent). The discipline is yours.

**The `.transform` trap.** `sigA.transform(a => ... sigB.value ...)` only re-runs when `sigA` changes. The transform is a computed off `sigA` alone. Reading `sigB.value` inside it does NOT add a dependency on `sigB`, so changes to `sigB` will not refresh the derived value. If the transform body needs to react to a second signal, read it with `.get()`. If you actually wanted "compute from `sigA`, sampling `sigB` untracked," prefer an explicit `computed(() => fn(sigA.get(), sigB.value))` so the asymmetry is visible at the call site. The shape `sigA.transform(a => sigB.value)` reads as a mistake even when it isn't.

**Do not cargo-cult `.value` from the [Spreadsheet-style inline-edit cell](dom-properties.md#dom-properties-with-prop) recipe.** That recipe uses `.value` deliberately on `prop: { value: draft.value }` so keystrokes (via an `oninput` write to the same `draft` signal) do not rebuild the input and destroy the cursor. The `.value` there is paired with a same-callback `.set()`. Copying `.value` into an unrelated `.transform` or `computed` body without that write pairing is the silent-failure case. The recipe's `[!]` comments mark the spots where untracked reads are intentional; absent that pairing, default to `.get()`.

### Common patterns at a glance

- Live text or attribute: `t.span(sig)`, `t.button({ class: cls, disabled: isLoading })`.
- Live input: `t.input({ type: 'text', prop: { value: sig }, oninput: e => sig.set(e.target.value) })`.
- Conditional subtree containing a keyed list: prefer the **display-toggle** pattern (`style: { display: visible.transform(v => v ? 'block' : 'none', 'k') }`) over `computed(() => visible.get() ? subtree : null)`, which rebuilds the per-key cache on every flip.
- Per-row local state: `signal(false, item.id)` inside a `mapWithKey` mapFn.
- Drag-and-drop sortable items: add `persist: true` to each row tag so effects pause on removal and resume on re-insertion.
- Standalone `effect()` cleanup: capture the return, stop it from `addDisconnectedCallback`. The `kensington/no-ignored-effect-return` lint rule expects an assignment.

## Reactive data

Signals and `computed` work in any JavaScript environment. `.toElement()` and DOM-mutating effects require a browser. During `renderForHydration`, `effect()` is suppressed entirely. Browser-only code inside an `effect()` is safe to call on the server.

```javascript
import { t, signal, computed, effect, applyPendingReactiveUpdates, isBrowser, Signal } from 'kensington';
import { renderForHydration, registerComponents } from 'kensington';
```

## Signal API

> **Decide whether the state should survive a rerender.** A callback owns unkeyed resources for the current run. Give state like an open row toggle a stable key when its value should survive the row renderer running again. The same rule applies to helpers the renderer calls.

```javascript
const n = signal(0);
n.get()                   // read and subscribe if inside computed/effect; plain read otherwise.
n.subscribe()             // same read and tracking; clearer for trigger-only effect dependencies.
n.set(1)                  // set
n.set(v => v + 1)         // update via function
n.stop()                  // clear all subscribers; signal retains current value
n.toJSON()                // returns the current value; makes signals transparent to JSON.stringify
n.toString()              // returns String(this.get()); works in template literals and string concatenation

n.value                   // ESCAPE HATCH. Reads without subscribing. See "Reading signals" before reaching for this.

const double = n.transform(v => v * 2)                       // derived; chainable
const label  = computed(() => n.get() === 1 ? 'item' : 'items')  // read multiple signals

// Keyed form. Inside a computed, returns the same instance per key across re-runs.
// Outside a computed the key is ignored and a fresh signal is returned each call.
const editing = signal(false, item.id)

// Keyed computed form. Inside a computed, returns the same inner computed instance per
// key across re-runs. The fn closure is updated automatically on each outer re-run.
// Outside a computed the key is ignored and a normal computed is returned.
const matches = computed(() => activeFilter.get() === item.category, item.id)

// .transform() also accepts a key. Same lifecycle as computed(fn, key).
const matchesT = activeFilter.transform(f => f === item.category, item.id)
```

**TypeScript inference for literal initial values.** `signal('light')` infers `Signal<'light'>`, not `Signal<string>`. Subsequent `.set('dark')` then fails to typecheck. Whenever the signal will hold a value the initial form does not exhibit, pass the type parameter explicitly: `signal<'light' | 'dark'>('light')` or `signal<string>('')`. Same applies to `signal(0)` → `Signal<0>` (write `signal<number>(0)`), `signal([])` → `Signal<never[]>` (write `signal<TreeNode[]>([])`), and union arrays. The runtime accepts any value; only the static type is narrow.

**Using JSDoc with `.d.ts` sidecars.** Projects that use JavaScript with `.d.ts` sidecar files (rather than full TypeScript) get `any` for `transform` / `computed` / `mapWithKey` callback parameters under `noImplicitAny`. The fix is an inline JSDoc `@param` annotation on the callback. Annotate the parameter, not the whole function.

```js
// Wrong. parameter `p` is implicit `any`. Fails under strict + checkJs + noImplicitAny.
const connected = presence.transform(p => p.users.length, 'connected-count');

// Right. Inline @param tells tsc the parameter type.
const connected = presence.transform(
  /** @param {PresenceList} p */ p => p.users.length,
  'connected-count',
);

// Same shape for computed.
const visible = computed(
  /** @returns {Sticky[]} */ () => stickies.get().filter(s => !s.archived),
  'visible-stickies',
);

// Same shape for mapWithKey. Annotate the row arg.
const rows = stickyList.mapWithKey(
  s => s.id,
  /** @param {Sticky} s */ s => stickyRow(s),
);
```

The annotation hangs off the parameter, so tsc narrows the function body without inferring through call-graph context. Verbose, but doesn't require switching the whole file to TS. Skip the annotation entirely on full-TypeScript projects. Inference picks up the source signal's element type.

**Reactive collections (arrays, maps, sets).** Store the collection in a `Signal<T[]>` (or `Signal<Map<...>>`, etc.) and always replace it with a NEW value via `.set(newValue)` instead of mutating in place. Reads inside a `computed` then re-run on every replacement. In-place mutation (`arr.push(x)`, `set.add(x)`, `arr.length = 0`) does not notify subscribers because the signal's identity has not changed.

```typescript
const items = signal<string[]>([]);

// Wrong. Mutation in place. No subscribers notified, .length read inside a computed never updates.
items.value.push('new');

// Right. New array. Subscribers notified, .length read inside a computed re-runs.
items.set(curr => [...curr, 'new']);

// Reactive read works because the signal value is replaced.
const count = computed(() => items.get().length);
```

For mutable plain JS arrays/maps used outside a signal (rare; usually a code-smell), shadow the mutable with a `version: Signal<number>` and bump it on every mutation. Reads inside a computed read `version.get()` once to subscribe, then access the plain mutable. This is a workaround. Prefer wrapping the collection in a signal directly.

**Annotating helper-function return types.** When a helper like `function row(item): ??? { return t.tr([...]); }` is called from inside a slot whose content type is branded (most table-shaped slots are. `TheadContent`, `TbodyContent`, `TrContent`, `ColgroupContent`, etc.), the return annotation must be the specific tag class (`TrTag`, `TdTag`, etc.) NOT the generic `ContentTag`. `ContentTag` is the runtime base class; the static slot unions are deliberately strict tag-by-tag (so `<thead>` only accepts `<tr>` children at type level, even though the runtime would accept any `ContentTag`). Annotating `: ContentTag` rejects the helper from a branded slot. Two safe annotations.

- `: TrTag` (or whichever specific tag the helper returns). Always works for branded slots.
- `: Content` (imported from `kensington`). Works for generic helpers that return mixed content shapes and feed into slots that accept the wide `Content` union.

For mostly-typed helpers the cleanest pattern is to drop the return annotation entirely and let inference do the work. Inference produces the exact tag class.

```typescript
import { t, type TrTag, type TdTag, type Content } from 'kensington';

// Right. Specific tag class.
function row(label: string): TrTag {
  return t.tr([t.td(label)]);
}

// Right. Inference.
function cell(value: string) { return t.td(value); }   // inferred as TdTag

// Right. Generic union for slots that accept Content.
function fragment(label: string): Content {
  return [t.span(label), ' '];
}

// Wrong. ContentTag is too wide for the branded slot.
function row(label: string): ContentTag { return t.tr([t.td(label)]); }
// Error: `ContentTag` is not assignable to `TrContent`.
```

`isKensingtonSignal` is exported as a named export for duck-typing signal checks that work across module instances:

```javascript
import { isKensingtonSignal, signal } from 'kensington';

function maybeSignal(value) {
  return isKensingtonSignal(value) ? value : signal(value);
}
```

**Read with `.get()` by default, or `.subscribe()` for trigger-only reads.** Both methods track the active reactive callback; this is the single most common silent-failure boundary in kensington apps.

`.get()` and `.subscribe()` read the current value and — if a reactive callback (`computed`, `transform`, `effect`, `mapWithKey` mapFn) is currently running — subscribe the callback to this signal so it re-runs on future changes. Outside any reactive callback (event handlers, top-level code, `addConnectedCallback` bodies, async callbacks), both simply return the current value. **If you are reaching for `.value`, stop and confirm you actually need to skip subscription.** The number of legitimate reasons is small:

1. Reading a signal you are about to `.set()` later in the same reactive callback, to avoid a self-trigger loop (see [Do not read and write the same signal in the same effect or computed run](pitfalls.md#do-not-read-and-write-the-same-signal-in-the-same-effect-or-computed-run)).
2. Capturing a "frozen" initial value inside a reactive callback when you genuinely want subsequent changes NOT to re-trigger the callback (rare; the [Spreadsheet-style inline-edit cell](dom-properties.md#dom-properties-with-prop) recipe is one example).
3. Sampling current state from inside an async callback that fires long after the surrounding code returned (e.g., a `setTimeout` or `fetch().then(...)` body).

If your call doesn't match one of those, use `.get()`.

**The silent-failure mode.** A `computed(() => list.value.filter(...))` never re-runs when `list` changes, because the computed never subscribed. The DOM bound to that computed shows the initial value forever. There is no warning. The lint plugin cannot catch this. Fix: `list.get().filter(...)`.

**The `.transform` variant of the same trap.** `sigA.transform(a => ... sigB.value ...)` is a computed off `sigA` only. Reading a second signal via `.value` inside the body does not subscribe the transform to that second signal, so it will not re-run on its changes. The shape `sigA.transform(a => sigB.value)` reads as a mistake even when it isn't. If both signals should drive the result, read the second with `.get()` (or use a freestanding `computed` so the dependencies are explicit at the call site).

```javascript
const searchTerm   = signal('');
const previousTerm = signal('');  // shown in the UI, so it must be a signal

effect(() => {
  fetch(`/search?q=${searchTerm.get()}`)
    .then(r => r.json())
    .then(data => {
      results.set(data);
      previousTerm.set(searchTerm.value);  // .value avoids re-triggering this effect
    });
});
```

## As content and option values

```javascript
const count     = signal(0);
const isLoading = signal(false);
const cls       = computed(() => isLoading.get() ? 'btn btn--loading' : 'btn');

t.p(count)                                        // live text content
t.p([count, ' items'])                            // mixed with static text
t.button({ class: cls, disabled: isLoading }, 'Save')  // live attribute + boolean attribute
t.input({ type: 'search', value: query })         // live value attribute
```

An unkeyed `Signal<Tag[]>` passed as content becomes the new content on every change. For stable per-item identity (caching tags across updates, preserving DOM state per row), use `mapWithKey`.

Direct mounting with `rows.toElement()` or `rows.mount(parent)` uses the same reconciliation as `t.div(rows)`. Appending a keyed row leaves existing inputs and their focus in place. A wrapper element is optional. List-owned row computations sleep when the list loses its subscribers, resume on a later read or mount, and stop permanently when `rows.stop()` is called.

A `Signal<Tag | null>` passed as content works the same way the single-tag case does. When the signal flips between a tag and `null`, the previous DOM is removed and the new one is inserted in place. Use this for "show this only when X" patterns where no list is involved. The "Conditional subtrees that contain a keyed list" guidance in [Keyed lists](lists.md#keyed-lists) below covers the case where the conditional subtree contains a `mapWithKey` and the simple `null`-toggle pattern would tear down the keyed cache.

### Whole-object signals on attribute slots

`style`, open namespaces such as `data`, and the `aria` shorthand accept whole-object signals as well as per-property signals. Open namespaces also accept whole-object signals inside nested objects.

```javascript
// Per-property (still works). Only the changed property writes to the DOM.
t.div({ style: { color: colorSignal, fontSize: '1rem' } });

// Whole-style signal. The signal yields a {prop: value} object; each emission
// diffs against the previous, applying changed properties and clearing missing ones.
const position = computed(() => ({ top: `${y.get()}px`, left: `${x.get()}px` }), 'pos');
t.div({ style: position });

// Same shape for namespaced attributes.
const bsState = signal({ toggle: 'collapse', target: '#pane' });
t.div({ data: { bs: bsState } });       // → data-bs-toggle="collapse" data-bs-target="#pane"

// At the top level.
const cursorData = signal({ x: 10, y: 20, color: 'red' });
t.div({ data: cursorData });            // → data-x="10" data-y="20" data-color="red"

// The aria shorthand expands to standard attribute names.
const saveAria = signal({ label: 'Save', pressed: false });
t.button({ aria: saveAria });          // → aria-label="Save" aria-pressed="false"
```

Kensington checks the ARIA names produced by each snapshot when validation is enabled. Register individual names beyond WAI-ARIA 1.2 through `additionalGlobalAttributes`.

`prop` and `on` deliberately do NOT support whole-object signals. Use per-property signals there (`prop: { value: sig, disabled: another }`, `on: { input: handler }`). Removal semantics for those slots are undefined when a property disappears from a new signal emission.

When a signal-yielded object contains *other* signals as values, those inner signals are sampled (via `.value`, no subscription) at outer-emission time. The outer signal owns the subscription. If you want inner signals to drive updates independently, use the per-property form instead.

Pass a boolean signal directly to ARIA states that accept boolean tokens. Kensington writes explicit `"true"` and `"false"` values. A nullish signal value removes the attribute.

```javascript
const liked = signal(false);
t.button({ ariaPressed: liked }, '♥');
```
