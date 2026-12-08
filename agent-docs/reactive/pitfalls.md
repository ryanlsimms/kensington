# Reactive pitfalls

> Use this file when a runtime warning or lint rule fires, or before writing a `.set()` inside an effect, computed, or helper. Each pitfall has a wrong and right pair. The warning code table is in the root `AGENTS.md`.

## Reactive pitfalls

Most of these are caught at lint time by [`kensington-eslint-plugin`](https://www.npmjs.com/package/kensington-eslint-plugin) v0.5.0+ at the `strict` tier, chained with `kensington-check-reactive` for cross-file coverage. See [Recommended packages](../starter.md#recommended-packages) for the canonical install. The condensed form:

```bash
npm install --save-dev 'kensington-eslint-plugin@^0.5.0'
```

```javascript
// eslint.config.js
import kensington from 'kensington-eslint-plugin';

export default [
  kensington.configs.strict,             // mandatory for new projects
];
```

```json
"scripts": { "lint": "eslint . && kensington-check-reactive src --quiet" }
```

### Do not read and write the same signal in the same effect or computed run

Calling `.get()` on a signal creates a subscription. If the same run then calls `.set()` on the same signal, the write re-triggers the run, which writes again, creating an infinite loop. Use `.value` when you need the current value without subscribing.

```javascript
// Wrong. .get() subscribes, then .set() re-triggers the effect
effect(() => {
  if (counter.get() > 10) {
    counter.set(0); // re-triggers this effect every time counter changes
  }
});

// Correct. .value reads without subscribing
effect(() => {
  if (someOtherSignal.get() && counter.value > 10) {
    counter.set(0); // safe. Counter is not a dependency of this effect
  }
});
```

### Do not call `.set()` inside a `computed` body

Computeds must be pure derivations. Any `.set()` call inside a computed is a side effect that corrupts the dependency graph. Move write logic into a separate `effect`.

```javascript
// Wrong
const rows = computed(() => {
  const visible = items.get().filter(isActive);
  if (!visible.length) { selectedId.set(null); } // side effect in a computed
  return visible.map(item => t.li(item.name));
});

// Correct. Pure computed for the UI, separate effect for the side effect
const visibleItems = computed(() => items.get().filter(isActive));

effect(() => {
  if (!visibleItems.get().length) { selectedId.set(null); }
});
```

### Do not use `queueMicrotask` to defer a `.set()` inside an effect or computed

If the surrounding effect or computed reads the signal via `.get()`, it is subscribed. The deferred write triggers another run, which queues another microtask that writes again. The resulting infinite microtask chain can freeze the browser tab. Use `.value` for reads that should not create a dependency, and write directly without the deferral.

The canonical case is auto-selecting the first item when a filtered list changes:

```javascript
// Wrong. .get() subscribes; each queued write synchronously re-triggers this callback
computed(() => {
  const visible = items.get().filter(isActive);
  if (!selectedId.get() || !visible.some(i => i.id === selectedId.get())) {
    queueMicrotask(() => selectedId.set(visible[0]?.id ?? null));
  }
  return visible.map(item => t.li(item.name));
});

// Correct. Dedicated effect, .value avoids subscribing to selectedId
effect(() => {
  const visible = items.get().filter(isActive);
  if (!selectedId.value || !visible.some(i => i.id === selectedId.value)) {
    selectedId.set(visible[0]?.id ?? null);
  }
});
```

### Do not use `setTimeout(() => {}, 0)` to defer `.set()` calls

`setTimeout` is a macrotask. It fires after the browser renders, so the UI shows a frame of incorrect state before correcting itself. It also signals that the dependency graph is not quite right. Restructure with `.value` or a separate `effect` instead.

### Nested computed and transform without a key

Unkeyed derived signals belong to the run that creates them. Read them in that run or use them as tag bindings. Kensington disposes them even when they never acquired a subscriber.

`computed-in-computed` and `transform-in-computed` warn when user code outside the creating run subscribes to an unkeyed derivation. Create shared derivations in the surrounding component or module. A stable key lets a derivation retain its identity across runs of its owner, and the owner still controls its lifetime.

### Do not call `effect()` from inside a function that gets called from a `.map()`, `.transform()`, or `computed()` callback

Each call to `effect()` creates a brand-new subscription. If the call site is a render-time function (e.g. a per-row component) that runs whenever a parent re-renders, every re-render adds another effect, and none of the previous ones are ever stopped. Memory grows, and `set()`s from the latest effect race with the stale ones for the same downstream signal. The kensington runtime catches this and throws `effect() called inside a computed or transform callback`, but the same shape also bites when the wrapping function is run inside a plain `Array.map` whose result feeds a `transform`.

Symptoms. Console error from kensington runtime. `inspect()` showing the effect count growing on every list-affecting `set()`. Subtle bugs where the "latest" value briefly flickers to a stale value before settling.

The two fixes mirror the keyed-computed fixes above.

```javascript
// Wrong. Each setRow call creates a fresh effect on every list re-render.
function setRow(set) {
  const displayWeight = signal(set.weight);
  effect(() => {                          // new subscription per render
    displayWeight.set(toUnits(set.weight, units.get()));
  });
  return t.li(displayWeight);
}

const rows = sets.transform(items => items.map(setRow));
```

```javascript
// Correct (option 1). Use a keyed computed inside mapWithKey so the derivation is
// reused across re-renders. No effect needed at all when the derivation is pure.
const rows = sets.mapWithKey('id', set =>
  t.li(computed(() => toUnits(set.weight, units.get()), `${set.id}-display`))
);

// Correct (option 2). Capture the value at construction time when reactive
// dependence on the outer signal isn't actually required. The display value
// freezes to the unit selected when the row was rendered.
function setRow(set) {
  const captured = units.value;
  const displayWeight = toUnits(set.weight, captured);
  return t.li(displayWeight);
}
```

### Mutating an array or object passed to `.set()` doesn't trigger updates

`signal.set()` skips the notification if `Object.is(prev, next)` is true. Pushing into an array (or assigning into an object) and then calling `.set()` with the same reference passes the identity check and silently does nothing. Subscribers stay on the old value visually because no run is scheduled. Always replace the reference.

```javascript
// Wrong. push mutates in place; the reference is unchanged
items.value.push(newItem);
items.set(items.value);            // Object.is(prev, next) is true. No re-run

// Wrong, same shape with objects
const u = user.value;
u.name = 'Alice';
user.set(u);                        // Object.is is true. No re-run

// Correct. Spread or rebuild to get a fresh reference
items.set(list => [...list, newItem]);
user.set(prev => ({ ...prev, name: 'Alice' }));
```

This applies equally to `Map` and `Set` instances and any other reference type. If you need mutable state semantics, wrap the field you actually mutate in its own signal.
