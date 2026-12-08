# Coming from React or Svelte

> Use this file when you reason by analogy with React or Svelte. It maps the closest equivalents and lists the traps that catch that muscle memory. The component shape itself is in the root `AGENTS.md`.

If you already think in React or Svelte, these tables map the closest equivalents. They are for orientation only. The underlying execution model differs, and a few rows have no direct counterpart in the other direction.

## React → Kensington

| React | Kensington | Note |
|---|---|---|
| `function Component(props) { return <jsx /> }` | `function component(props) { return t.div(...) }` | Same function-as-component shape. No JSX. |
| `useState(0)` returning `[v, setV]` | `const v = signal(0)`, then `v.get()` / `v.set(...)` | One object, not a tuple. |
| `useEffect(() => {...}, [dep])` | `effect(() => { dep.get(); ... })` | Dependencies are tracked automatically via `.get()` reads. |
| `useEffect(() => () => cleanup, [])` (mount/unmount) | `tag.addConnectedCallback(...)` and `tag.addDisconnectedCallback(...)` | Effect cleanup returns are silently ignored. Use the tag callbacks. |
| `useMemo(() => fn(), [dep])` | `computed(() => fn())` | Auto-tracked. No dep array. |
| `useCallback` | Not needed | Functions are not identity-tracked. Declare inline. |
| `useRef(null)` for DOM access | Capture `tag.toElement()`, or `addConnectedCallback(el => { ref = el })` | The tag's element is the ref. |
| `useContext` / `<Context.Provider>` | `options.context` arg on `renderForHydration` and `registerComponents` | One env bag threaded through component args. See [hydration.md](hydration.md#pattern-0-optionscontext-default). |
| `key={id}` on a list item | `items.mapWithKey('id', item => t.li(...))` | Key lives on the source, not the rendered tag. |
| `<Child>{children}</Child>` | `function child({ children }) { return t.div(children) }` | "Children" is just another prop holding `Content`. |
| Controlled `<input value={v} onChange={e => setV(...)} />` | `t.input({ prop: { value: v }, oninput: e => v.set(e.target.value) })` | `prop:` writes the DOM property. HTML `value` only sets default. |
| `{cond && <Foo />}` inside JSX | `cond && t.div(...)` directly in a content array | `false` is silently dropped from content. |
| `{items.map(i => <Li />)}` | `items.map(i => t.li(...))` for static, `signal.mapWithKey(...)` for reactive | Use `mapWithKey` when the source is a signal. |
| `<Fragment>` / `<>` | Plain JS array | Arrays are auto-flattened in content. |
| `React.Suspense` | Not built in. Swap a `view` signal in and out of a spinner. | See [Loading state](reactive/effects.md#loading-state). |
| `React.memo` / prop-identity cutoffs | Not applicable | Reactivity is per-signal. Only bindings that read a changed signal update. |
| `useReducer` | Pattern over `signal` | See [useReducer](recipes/helpers.md#usereducer-action-dispatch-wrapper-around-a-signal). |
| `useId` | Pattern over a module-scope counter | See [useId](recipes/helpers.md#useid-stable-unique-ids-for-pairing-labels-with-inputs). |

## Svelte → Kensington

| Svelte | Kensington | Note |
|---|---|---|
| `<script>let x = 0;</script>` with `{x}` in markup | `const x = signal(0)`, then `[x]` in content | Signals are explicit. Assignment-as-reactivity is not. |
| `$: doubled = x * 2` | `const doubled = computed(() => x.get() * 2)` | |
| `$: { console.log(x) }` | `effect(() => { console.log(x.get()) })` | |
| `{#each items as item (item.id)}` | `items.mapWithKey('id', item => ...)` | |
| `{#if cond} ... {/if}` | `cond && t.div(...)` for static, a transform for reactive `cond` | |
| `onMount(() => {...})` / `onDestroy` | `addConnectedCallback` / `addDisconnectedCallback` | |
| `bind:value` on `<input>` | `prop: { value: sig }` plus `oninput: e => sig.set(e.target.value)` | No two-way binding sugar. |
| `<slot />` | A prop holding `Content` (`children`, `header`, etc.) | |
| `writable` / `derived` stores | `signal` / `computed` | Same role. No `$` prefix. |
| `setContext` / `getContext` | `options.context` arg | See [hydration.md](hydration.md#pattern-0-optionscontext-default). |
| `tick()` | `applyPendingReactiveUpdates()` for immediate updates | Pending effects and DOM bindings normally update in a microtask. The helper processes them synchronously without awaiting browser painting. |

## Traps for React and Svelte habits

- **The component function does not re-run.** Kensington has no render loop. A component runs once at mount, and signals declared in its body are stable for the tag's lifetime. Do not put logic in the function body that you expect to re-execute when state changes. Put it in a `computed`, an `effect`, or an event handler.
- **`effect()` does not support a cleanup return value.** Unlike React's `useEffect`, returning a function from the effect body is silently ignored. Intervals, subscriptions, and other resources allocated inside the callback are not cleaned up. For teardown tied to a component's lifetime, use `addDisconnectedCallback` on the surrounding tag, or store the return handle from `effect()` and call its `.stop()` in a disconnect callback.
- **Do not early-return from a component to conditionally skip rendering.** A component must return one `ContentTag`. For conditional UI, use `null`, `false`, `''`, `undefined`, or `true` items inside a content array (they drop silently), or a `signal` / `computed` / `.transform()` that swaps the subtree in place.
- **Decide whether state should reset.** An unkeyed `signal(0)` inside a `computed`, `transform`, or `mapWithKey` callback allocates a fresh instance each run. For state that should survive, pass a key like `signal(0, 'open')` or create it in the surrounding component.
- **Do not rely on prop-identity comparisons.** There is no `React.memo`, no `===` cutoff on prop changes, no Svelte assignment-tracking. Reactivity is per-signal. Only the bindings that read a changed signal update. Pass signals (not snapshots) when downstream code needs reactivity.
- **DOM access is not a ref object.** There is no ref that fills in after mount. Get the live element by capturing the return of the tag's `toElement()`, or via `addConnectedCallback(el => { ... })` where `el` is the live DOM node passed in. For a stable handle inside a component, declare a `let ref;` outside the tag and assign in the connect callback.
- **Two-way binding is two one-way bindings.** `bind:value` / `v-model` style does not exist. Pair `prop: { value: sig }` with `oninput: e => sig.set(e.target.value)` (or `onchange` for selects and checkboxes).
- **Signal values are immediate and effects are automatically batched.** After `sig.set(value)`, signal and computed reads are current. Effect reruns and DOM bindings wait for a microtask and use the final values of related writes. Call `applyPendingReactiveUpdates()` from application code when you need those pending updates completed immediately. It processes the shared queue, including user effects. It does not wait for promises, lifecycle observers, painting, or animations. Calls inside reactive callbacks and during `renderForHydration` do nothing.
