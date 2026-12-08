# Effects, waits, and cleanup

> Use this file for `effect()`, batching and immediate updates, choosing how to wait, cleanup, tag-owned effects, `addConnectedCallback` and `addDisconnectedCallback`, `isBrowser`, and loading state. Signal basics are in [signals.md](signals.md). Debugging is in [../inspect/start.md](../inspect/start.md).

## effect

Runs immediately. Changes to signal dependencies queue a rerun in a microtask, automatically grouping related writes.

```javascript
const e = effect(() => {
  document.title = count.get() === 0 ? 'Home' : `(${count.get()}) Home`;
});

e.pause();   // temporarily unsubscribe; no runs while paused
e.resume();  // restart: re-runs the callback and re-establishes all signal subscriptions
e.stop();    // permanently destroy; resume() becomes a no-op after this
```

The initial callback executes as part of `effect()`. If it throws, Kensington tears down any partial subscriptions and `effect()` rethrows synchronously. Once the effect is registered, errors from dependency-triggered re-runs are isolated and surfaced on a microtask so one failing effect cannot prevent other subscribers from committing. A `try/catch` around `.set()` therefore does not catch a re-run error.

### Automatic batching and immediate updates

Signal and computed values change immediately. Existing effects and DOM bindings update in a microtask after the current code finishes. Several writes are automatically grouped and subscribers see the final values. Creating or resuming an effect still runs its callback immediately.

```javascript
firstName.set('Grace');
lastName.set('Hopper');
console.log(fullName.get()); // Grace Hopper
// An existing effect reading both signals runs once after this code finishes.
```

Use `applyPendingReactiveUpdates()` when application code needs the pending DOM updates or user effects to finish before its next line. It takes no arguments and returns nothing.

```javascript
import { applyPendingReactiveUpdates } from 'kensington';

count.set(1);
applyPendingReactiveUpdates();
console.log(element.textContent); // 1
```

The helper processes the shared pending queue, including updates queued elsewhere and further work queued synchronously by effects. It does not force clean effects to run. Later writes are automatically batched as usual. An already queued microtask does not repeat effects that have finished. A signal changed and restored to its original value still causes a pending effect to run once.

For animation resets, keep transitions disabled while applying updates and calculating layout.

```javascript
const previousTransition = element.style.transition;
element.style.transition = 'none';
try {
  rotation.set(0);
  applyPendingReactiveUpdates();
  element.getBoundingClientRect();
} finally {
  element.style.transition = previousTransition;
}
```

This does not wait for promises, lifecycle observers, deferred computed cleanup, browser painting, animations, or updates scheduled by third party components. An effect can start asynchronous work that remains unfinished when the call returns. Await the application work itself before applying any resulting pending updates.

Call the helper from application code such as an event handler. Calls inside computed or effect callbacks do not start a nested update pass. Calls during `renderForHydration` do nothing so server rendering cannot execute unrelated pending effects. Signal state remains read only during server rendering. The helper also works outside a browser for ordinary server effects.

Errors from effect reruns are isolated and reported on a microtask. Other pending effects continue to run, and signal writes are not rolled back. A try/catch around `applyPendingReactiveUpdates()` does not catch those errors.

Existing code using `await Promise.resolve()` remains compatible with automatic batching. That await yields to the microtask queue. It is not a general guarantee that all later asynchronous work has completed. Prefer the explicit helper when you need pending reactive updates applied without yielding.

### Choosing how to wait

Most signal writes need none of these. Use `.set()` and let automatic batching handle the DOM. Signal and computed values read with `.get()` are already current.

| Choice | Use it when | What it does |
|---|---|---|
| `applyPendingReactiveUpdates()` | Your next line must read, measure or focus the updated DOM, or inspect an effect's result | Runs Kensington's shared pending queue immediately, including further reactive work queued synchronously by effects. It does not yield. |
| `queueMicrotask(callback)` | A callback must run after the current code finishes | Schedules ordinary JavaScript work. It does not apply reactive updates immediately or wait for the callback. |
| `await Promise.resolve()` | An async function needs to let already queued microtasks run before continuing | Suspends that function and queues its continuation. It does not wait for all asynchronous work to finish. |

`Promise.resolve()` by itself just returns a fulfilled promise. It does not pause your code. `Promise.resolve().then(callback)` also schedules a callback. Prefer `queueMicrotask(callback)` for simple deferral. Use a promise chain when you need its result or rejection handling.

#### Focus an input after showing it

The input must be inserted before the event handler can focus it. No asynchronous pause is needed.

```javascript
import { applyPendingReactiveUpdates, signal, t } from 'kensington';

const editor = signal(null);
const host = t.div(editor).toElement();
const button = t.button({
  onclick: () => {
    editor.set(t.input({ prop: { value: 'Draft title' } }));
    applyPendingReactiveUpdates();
    const input = host.querySelector('input');
    input.focus();
    input.select();
  },
}, 'Edit title').toElement();
document.body.append(button, host);
```

#### Run a callback after the current code

Use `queueMicrotask` when finishing the current callback is part of the requirement. For example, a lazy signal registry may need to create entries outside the effect that discovers them. Capture the needed values inside the effect, then schedule the registry work outside it. The [live signal registry example](../live/patterns.md#presence-list--mapwithkey-worked-example) shows this pattern.

Calling `applyPendingReactiveUpdates()` inside an effect or computed does not leave that reactive scope or start another update pass. Deferring a signal write does not make a feedback loop safe. The write still needs a condition that prevents repeated updates.

#### Let a pending removal observer run

Direct DOM removal is different from changing a binding. Kensington's removal observer must run before a reactive tag clears its cached element.

```javascript
import { signal, t } from 'kensington';

const tag = t.p(signal('Ready'));
const first = tag.toElement();
document.body.append(first);
first.remove();
await Promise.resolve(); // Let the removal observer run.
const second = tag.toElement();
document.body.append(second);
console.log(first === second); // false
```

The helper cannot replace this wait because it does not run lifecycle observers. One `await Promise.resolve()` is not a general way to empty the microtask queue. Other microtasks can schedule more work behind your continuation. Do not stack arbitrary numbers of resolved promise waits to guess when a request or component is ready. Await its actual promise or lifecycle event, then apply any resulting pending reactive updates if the next line needs them.

None of these choices waits for browser painting or for an animation to finish.

#### Choosing waits in tests

Use the helper for assertions about updated DOM or effect results. Remove waits entirely for synchronous signal reads, computed reads and initial binding values. Keep real asynchronous waits when testing automatic batching, observer callbacks, deferred computed cleanup, asynchronous errors or transport events. `await new Promise(resolve => queueMicrotask(resolve))` introduces another scheduling step and is not automatically interchangeable with `await Promise.resolve()`.

Common mistakes around `effect` (loops, leaked nested effects, signals created inside) are catalogued in [Reactive pitfalls](pitfalls.md#reactive-pitfalls). For component-shaped effects whose lifetime should match a DOM element's, capture the handle and stop it from [addDisconnectedCallback](#addconnectedcallback--adddisconnectedcallback).

**For page-lifetime effects that intentionally never stop**, the `kensington/no-ignored-effect-return` lint rule still expects an assignment. The idiomatic suppression is to assign to a leading-underscore name: `const _keepAlive = effect(() => { presenceSig.get(); });`. The rule allows leading-underscore identifiers because their intentional-unused semantics match the no-stop case (an underscore-prefixed binding tells the next reader "I will never read this back, but the side effect of calling the function is the point"). Same idiom works for top-of-module pinning of a live signal that should outlive every render.

**Don't `effect()` on your own writes.** If the only writer to a signal is your own event handler (an `oninput`, `onclick`, etc. that calls `.set()` on it), you do not need an `effect()` to react to the change. The handler already runs imperatively on the user action; piggyback the side effect (debounced save, validation, network call) onto the same handler call:

```javascript
// Wrong. The effect subscribes to a signal that only this handler writes to.
// On a keyed signal, this subscriber lives outside the owning computed's scope
// and trips the `out-of-scope-reactive-reference` warning.
const value = signal('', `field-${id}`);
const tag = t.input({
  prop: { value },
  on: { input: e => value.set(e.target.value) },
});
tag.addConnectedCallback(() => {
  saveEffect = effect(() => {
    const v = value.get();
    debouncedSave(v);
  });
});

// Right. The input handler is the only writer; trigger the side effect inline.
// No second subscriber, no out-of-scope warning, simpler control flow.
const value = signal('', `field-${id}`);
const tag = t.input({
  prop: { value },
  on: {
    input: e => {
      value.set(e.target.value);
      debouncedSave(e.target.value);
    },
  },
});
```

`effect()` is for reacting to signal writes you do NOT control: another component setting a shared signal, async data arriving via `.set()` in a fetch callback, a parent mutating a child's state, etc. When the source of writes is the same handler that wants to fire the side effect, skip the effect.

## Cleanup

`computed()` and `transform()` signals auto-dispose: when the last subscriber (a DOM effect or a downstream computed) is removed, the computed unsubscribes from its source signals and freezes its value. When something reads it inside a reactive context again, it revives and re-subscribes. This means computed chains used to build a DOM subtree clean themselves up automatically when that subtree is removed. No manual teardown needed.

`.get()`, `.value`, and `.toJSON()` on a sleeping computed always return a fresh value even outside a reactive context. The computed wakes briefly, re-runs its function, and sleeps again without leaving a subscription behind.

`.toElement()` stops reactive effects automatically when the element is removed from the DOM. For elements that will be moved or temporarily removed and re-inserted, add `persist: true` to the tag options. Effects pause on removal and resume on re-insertion, across any number of cycles. The main use case is items in a drag-and-drop sortable list, where the reconciler reorders nodes via `insertBefore`:

```javascript
// signal effects on this item (class, checked, etc.) survive drag-reorder moves.
const item = t.li({ persist: true }, content);
```

`persist: true` is silently ignored in `.toString()` and has no effect server-side.

`tag.getDomElement()` returns the live element produced by the most recent `.toElement()` call when that element is currently in the document, or `null` otherwise. Two consequences worth knowing.

- During a `persist: true` reconnect cycle, the cached element identity is stable. The same `Element` reference is returned across many removal-and-insertion cycles. During the gap between removal and reinsertion, `getDomElement()` returns `null`.
- After the element has been permanently removed and the tag instance has been discarded (no further `.toElement()` call), `getDomElement()` returns `null` forever. Code that needs to react to mount and unmount events should use `addConnectedCallback` and `addDisconnectedCallback` rather than polling `getDomElement()`.

```javascript
const row = t.li({ persist: true }, content);
const el = row.toElement();
document.body.append(el);
row.getDomElement() === el;          // true. Same element while connected.
el.remove();
row.getDomElement();                 // null. Element is disconnected.
document.body.append(el);
row.getDomElement() === el;          // true. Same element returned again.
```

For standalone `effect()` calls, stop manually:

```javascript
class MyWidget extends HTMLElement {
  #fx = null;

  connectedCallback() {
    const active = signal(false);
    this.#fx = effect(() => { this.classList.toggle('active', active.get()); });
  }

  disconnectedCallback() { this.#fx?.stop(); }
}
```

Inside a Kensington component, use `tag.effect()` to own reactive side effects. It manages their subscriptions across the tag's mount and removal:

```javascript
function searchPanel({ initialQuery }) {
  const query = signal(initialQuery);
  const results = signal([]);
  const root = t.div({ class: 'search-panel', persist: true }, [
    t.input({ type: 'search', prop: { value: query }, oninput: e => query.set(e.target.value) }),
    t.ul(results.mapWithKey('id', r => t.li(r.label))),
  ]);

  root.effect(() => {
    const q = query.get();
    if (!q) { results.set([]); return; }
    fetch(`/api/search?q=${encodeURIComponent(q)}`).then(r => r.json()).then(results.set);
  });
  root.effect(() => {
    history.replaceState(null, '', query.get() ? `?q=${encodeURIComponent(query.get())}` : '/');
  });
  return root;
}
```

For effects on `mapWithKey` rows, call `.effect()` on the row tag. Standalone `effect()` handles still need an explicit `.stop()`, and timers, listeners and in-flight requests need separate teardown through `addDisconnectedCallback`.

## Tag-owned effects

Use `tag.effect(fn)` for a reactive side effect whose lifetime belongs to an element:

```javascript
const root = t.div([
  t.input({ prop: { value: query }, oninput: e => query.set(e.target.value) }),
  resultsList,
]);
root.effect(() => search.trigger(query.get()));
root.addDisconnectedCallback(() => search.stop()); // Cancel timers/requests separately.
return root;
```

Or chain it directly: `return t.div(content).effect(() => updateChart(data.get()));`.

- Register before `.toElement()`. Registration returns the same tag and does not run the callback. It is safe inside component functions, `computed`/`transform` callbacks and `mapWithKey` row builders because execution waits for connection.
- Each run tracks signal dependencies like standalone `effect()`. The live element is passed as both the callback's first argument and `this`. Each tag can own multiple effects.
- Effects first run after insertion is observed, not when `.effect(fn)` is called. Initialize state needed during rendering directly or with `computed()`; an owned effect cannot supply initial SSR values.
- Built-in DOM properties are already applied when the first run starts. Owned effects start/resume before connected callbacks, including callbacks that initialize widgets or populate element references. If an effect depends on that setup, create a standalone effect inside the connected callback and stop its handle in `addDisconnectedCallback` instead.
- Normal removal stops the effect. Direct DOM removal such as `element.remove()` is processed by the mutation observer, so a queued rerun can execute before removal is observed. `applyPendingReactiveUpdates()` does not process lifecycle observers. See [Choosing how to wait](#choosing-how-to-wait) when code must wait for removal teardown.
- With own or inherited `persist: true`, removal pauses the effect and reconnection resumes it with current signal values. Moves within the connected document do not restart it.
- `.toString()`, SSR, never-mounted tags, and tags removed before a live connection is observed do not run owned effects. Rebuilding a normally removed tag through `.toElement()` creates new effects for the new element.
- Errors are reported through normal asynchronous effect error handling without skipping other owned effects. Instance validation applies to initial runs and later updates. An initial run that throws leaves no subscription and is not retried on reconnect; rebuilding the tag creates a new instance.
- Pausing/stopping an effect only manages its reactive subscriptions. It does not cancel timers, listeners or requests already started by the callback. Register their cancellation with `addDisconnectedCallback`; discard late async results or abort requests as appropriate.

The method returns the tag, not an effect handle. Use standalone `effect()` when you need to manually pause, resume or stop it. Ordinary `effect()` lifecycle rules and lint checks remain unchanged.

## addConnectedCallback / addDisconnectedCallback

Tag instances have `addConnectedCallback(fn)` and `addDisconnectedCallback(fn)`. Use them to wire up side effects whose lifetime is tied to the live DOM element (timers, observers, third-party widgets, focus calls, etc).

```javascript
function statsPanel() {
  const count = signal(0);
  const panel = t.div([
    t.h2('Stats'),
    t.p(['Tick ', count, ' times']),
  ]);
  let id;
  panel.addConnectedCallback(() => {
    id = setInterval(() => count.set(n => n + 1), 1000);
  });
  panel.addDisconnectedCallback(() => clearInterval(id));
  return panel;
}
```

- `fn` for `addConnectedCallback` receives the live element. It runs every time the element is inserted into the DOM (initial mount plus every reconnect for `persist: true` parents).
- Callback return values are ignored, including functions and promises. Register teardown explicitly with `addDisconnectedCallback`.
- With `persist: true` (including inherited persistence), both lifecycle callbacks run on each observed connection/removal cycle. Moves within the connected document keep the current resources.
- Lifecycle callbacks use the DOM mutation observer. An element never mounted, or inserted and removed before the observer sees a live connection, does not run connected setup. `.toString()` and server rendering do not run lifecycle callbacks.
- `fn` for `addDisconnectedCallback` runs when the element is removed, after its owned effects and built-in bindings stop or pause. Other callbacks and descendant teardown still run when one callback throws, or when parent teardown removes descendant DOM. Errors are reported asynchronously.
- Tag instances are reusable. Rebuilding a normally removed tag via `.toElement()` creates a new live element and lifecycle. Raw reinsertion of a removed element requires `persist: true` to reactivate it.
- For one-shot setup that doesn't need teardown, use `addConnectedCallback` alone (e.g. focus via `el => el.focus()`).
- The connected callback body runs outside the rendering computation. If a reactive effect requires setup from that callback, capture the handle and stop it explicitly:

  ```javascript
  let watcher;
  panel.addConnectedCallback(() => {
    initializeChart();
    watcher = effect(() => updateChart(data.get()));
  });
  panel.addDisconnectedCallback(() => watcher?.stop());
  ```

  For ordinary reactive work, prefer `panel.effect(fn)`. Both standalone and tag-owned effect bodies ignore return values. Stopping an effect stops reactive reruns; timers, listeners and requests still need explicit cancellation.
- **Window- or document-level listeners** use the same pairing: `panel.addConnectedCallback(() => window.addEventListener('keydown', handler)); panel.addDisconnectedCallback(() => window.removeEventListener('keydown', handler));`.
- **Initial property bindings are already applied when the connected callback runs.** Kensington applies them while building the element, before the connection observer runs. A new signal write made inside the callback still queues a later binding update. If the next line must read that updated property, call `applyPendingReactiveUpdates()` first. If the work should happen after the current callback finishes, use `queueMicrotask`. Neither choice waits for a third party custom element to finish its own asynchronous rendering. Use that element's readiness API when needed.

This is the canonical place for `setInterval`/`setTimeout`, `IntersectionObserver`, `ResizeObserver`, manual focus, `effect()` whose lifetime should match the element's mount, or any imperative DOM API that needs symmetric setup/cleanup tied to element mount/unmount.

## isBrowser

```javascript
// Guard module-level or computed() code that calls browser-only APIs
const stored = isBrowser ? localStorage.getItem('theme') : null;

// Inside effect(). Always safe; effect is a no-op on the server
effect(() => { localStorage.setItem('theme', dark.get() ? 'dark' : 'light'); });
```

`isBrowser` is `false` in any Node-like runtime including Bun and Deno, and stays `false` inside `renderForHydration` calls made from those runtimes. It is `true` only inside an actual browser document.

## Loading state

A signal can hold a tag, a string, an array, or `null`. Switching types is fine:

```javascript
import { t, signal } from 'kensington';

const view = signal(t.p({ class: 'spinner' }, 'Loading...'));

fetch('/api/data')
  .then(r => r.json())
  .then(data => {
    view.set([
      t.h2(data.title),
      t.p(data.body),
    ]);
  })
  .catch(() => {
    view.set(t.p({ class: 'error' }, 'Failed to load.'));
  });

document.body.append(t.div({ class: 'content' }, view).toElement());
```
