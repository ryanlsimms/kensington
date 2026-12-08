# Kensington

HTML/SVG/MathML library for JavaScript and TypeScript. Tags are method calls on a `Kensington` instance. They return tag objects that serialize to formatted HTML strings with `.toString()` or build live DOM nodes with `.toElement()`.

## How to use these docs

This file holds the rules almost every task needs. Everything else lives in small files under `agent-docs/`. Find the row for your task, symptom, warning code, or API name below and open only the file it links to. Each file opens with a line saying what it covers and where nearby topics live. Two or three files per task is normal. The larger areas also have an index file, [reactive.md](agent-docs/reactive.md), [live-signals.md](agent-docs/live-signals.md), [inspect.md](agent-docs/inspect.md), [examples.md](agent-docs/examples.md), and [recipes.md](agent-docs/recipes.md).

## Find by task

| I want to… | Read |
|---|---|
| See short examples of the most common patterns | [examples/quick.md](agent-docs/examples/quick.md) |
| Bootstrap a new project, or set up the ESLint plugin | [starter.md](agent-docs/starter.md) |
| Wire Express, Hono, Fastify, Elysia, Deno, or Node http | [frameworks.md](agent-docs/frameworks.md) |
| Use full option rules, raw markup, constructor options, or validation | [core.md](agent-docs/core.md) |
| Create and read signals and computeds | [reactive/signals.md](agent-docs/reactive/signals.md) |
| Bind `<input>`, `<textarea>`, or `<select>` to a signal | [reactive/dom-properties.md](agent-docs/reactive/dom-properties.md) |
| Run side effects, apply updates immediately, or choose how to wait | [reactive/effects.md](agent-docs/reactive/effects.md) |
| Focus or measure DOM right after a signal change | [reactive/effects.md](agent-docs/reactive/effects.md#focus-an-input-after-showing-it) |
| Tie a timer, observer, or listener to an element's lifetime | [reactive/effects.md](agent-docs/reactive/effects.md#addconnectedcallback--adddisconnectedcallback) |
| Keep effects alive through drag-and-drop reordering | [reactive/effects.md](agent-docs/reactive/effects.md#cleanup) |
| Show a loading state | [reactive/effects.md](agent-docs/reactive/effects.md#loading-state) |
| Render a reactive keyed list, or drive row state from outside the row | [reactive/lists.md](agent-docs/reactive/lists.md) |
| Keep state alive across reruns of a computed, transform, or row builder | [reactive/lists.md](agent-docs/reactive/lists.md#reactive-primitives-inside-a-computed-need-a-key-to-persist) |
| Render on the server and take over on the client | [hydration.md](agent-docs/hydration.md) |
| Thread transport, identity, or env into a component | [hydration.md](agent-docs/hydration.md#pattern-0-optionscontext-default) |
| Hot-swap components during development | [hmr.md](agent-docs/hmr.md) |
| Share state between connected browsers | [live-signals.md](agent-docs/live-signals.md) |
| Use a web component library or custom elements | [custom-elements.md](agent-docs/custom-elements.md) |
| Copy a helper such as `styled`, `useForm`, `modal`, or `useLocalStorage` | [recipes.md](agent-docs/recipes.md) |
| Find a runnable example, such as a sortable table or a hash router | [examples.md](agent-docs/examples.md) |
| Type components and use the key TypeScript types | [examples/typescript.md](agent-docs/examples/typescript.md) |
| Map React or Svelte habits to Kensington | [react-svelte.md](agent-docs/react-svelte.md) |
| Convert existing HTML into Kensington code | [cli.md](agent-docs/cli.md) |

## Find by symptom

| Symptom | Read |
|---|---|
| A value or element does not update. Start at the [symptom table](agent-docs/inspect/symptoms.md#when-something-does-not-update), or go straight to [sets that do nothing](agent-docs/inspect/symptoms.md#sets-that-do-nothing), [stale parts of the page](agent-docs/inspect/symptoms.md#stale-or-wrong-parts-of-the-page), or [lists and shared state](agent-docs/inspect/symptoms.md#lists-and-shared-state) | [inspect/symptoms.md](agent-docs/inspect/symptoms.md#when-something-does-not-update) |
| Effects rerun too often, or the page is busy, slow, or repeats an action | [inspect/symptoms.md](agent-docs/inspect/symptoms.md#busy-slow-or-growing) |
| Memory grows, or an action leaves something behind each time | [inspect/repeat.md](agent-docs/inspect/repeat.md) |
| The summary lists a section. [noop sets](agent-docs/inspect/start.md#noop-sets) is a set to the value it already held. When the line gives updater advice, use `set(n => n + 1)`. [no dependencies](agent-docs/inspect/start.md#no-dependencies) is usually a `.value` read, so use `.get()`. [errors](agent-docs/inspect/start.md#errors) means an effect threw and skipped its writes. [page differs from state](agent-docs/inspect/start.md#page-differs-from-state) means a binding missed a change, so ask `inspect.why()`. [leaks](agent-docs/inspect/start.md#leaks) are effects or bindings that grew, or bindings off the page that are still subscribed. [cycles](agent-docs/inspect/start.md#cycles) are effects that feed each other | [inspect/start.md](agent-docs/inspect/start.md#sections-that-report-facts) |
| A test should check the reactive graph | [inspect/testing.md](agent-docs/inspect/testing.md) |
| A live page needs checking from a terminal | [inspect/bridge.md](agent-docs/inspect/bridge.md) |
| The client cannot find a hydrated component, or SSR and client output differ | [hydration-tradeoffs.md](agent-docs/hydration-tradeoffs.md) |
| A live signal stops updating after conditional rendering | [live/patterns.md](agent-docs/live/patterns.md#the-auto-unsubscribe-trap-transient-teardown-during-construction) |

Make `kensington/inspect` available in the local dev entry point and leave recording off in normal development. For reactive bugs, use Inspect before adding `console.log`. Open a separate tab with `?__kensington_inspect__=1` or run just the Node repro or test with `KENSINGTON_INSPECT=1` set for that command. Enable it before the app loads.

Take a checkpoint, reproduce the issue, and use the same checkpoint in `inspect({ since })` and `inspect.why(target, { since })`. Verify the fix, then close the diagnostic tab or end the process you started for the repro. Use the normal dev session for performance checks. See the [Inspect workflow](agent-docs/inspect.md#local-debugging-workflow).

## Find by warning code

| Code | Fix | Read |
|---|---|---|
| `async-loop`, `sync-loop` | An effect keeps writing a signal it reads. Read once, derive locally, and guard the write with an equality check. | [pitfalls](agent-docs/reactive/pitfalls.md#reactive-pitfalls) |
| `set-in-effect` | When the line says `settled`, it is a guarded reset or clamp and needs no change. Otherwise read the signal you write with `.value`, which does not subscribe, or move the write out of the effect. | [pitfalls](agent-docs/reactive/pitfalls.md#do-not-read-and-write-the-same-signal-in-the-same-effect-or-computed-run) |
| `set-in-computed` | Computeds derive only. Move the write to an effect or event handler. A write from an effect created inside a computed is reported as `effect-in-computed` instead. | [pitfalls](agent-docs/reactive/pitfalls.md#do-not-call-set-inside-a-computed-body) |
| `set-during-ssr` | SSR is read-only over signals. Push values with `liveServer.set(name, value)` outside any render. | [hydration.md](agent-docs/hydration.md#component-authoring-rules) |
| `signal-in-computed`, `signal-in-effect` | Move shared state to an outer scope, or key state reused within the owning computed. | [lists.md](agent-docs/reactive/lists.md#reactive-primitives-inside-a-computed-need-a-key-to-persist) |
| `computed-in-computed`, `transform-in-computed` | Move it to the shared scope, or key it for reuse within the owning computed. | [pitfalls](agent-docs/reactive/pitfalls.md#nested-computed-and-transform-without-a-key) |
| `computed-in-effect`, `effect-in-computed`, `effect-in-effect` | Hoist the inner call out. Effects act and computeds derive. | [pitfalls](agent-docs/reactive/pitfalls.md#do-not-call-effect-from-inside-a-function-that-gets-called-from-a-map-transform-or-computed-callback) |
| `duplicate-keyed-signal`, `duplicate-keyed-computed`, `keyed-signal-initial-mismatch` | Make each key unique per call site, for example by including the item id. | [lists.md](agent-docs/reactive/lists.md#reactive-primitives-inside-a-computed-need-a-key-to-persist) |
| `out-of-scope-reactive-reference` | Read the keyed primitive inside its own scope, or use the row-handle pattern. | [lists.md](agent-docs/reactive/lists.md#addressing-per-row-state-from-outside-the-row) |
| `mapwithkey-in-reactive`, `mapwithkey-duplicate-key` | Build the list outside the effect, and keep keys unique per item. | [lists.md](agent-docs/reactive/lists.md#keyed-lists) |
| Codes that only `inspect()` reports, such as `dropped-dependency` or `set-same-reference` | Each has a fix in the inspect table. | [inspect/symptoms.md](agent-docs/inspect/symptoms.md#warnings-only-inspect-reports) |

## Find by API name

| API | Read |
|---|---|
| `signal`, `computed`, `.get`, `.subscribe`, `.set`, `.transform`, `.value`, `.stop` | [reactive/signals.md](agent-docs/reactive/signals.md#signal-api) |
| `effect`, `tag.effect`, `applyPendingReactiveUpdates`, `isBrowser` | [reactive/effects.md](agent-docs/reactive/effects.md) |
| `addConnectedCallback`, `addDisconnectedCallback`, `persist` | [reactive/effects.md](agent-docs/reactive/effects.md#addconnectedcallback--adddisconnectedcallback) |
| `mapWithKey` | [reactive/lists.md](agent-docs/reactive/lists.md#keyed-lists) |
| `prop`, `dispatchOnPropChange` | [reactive/dom-properties.md](agent-docs/reactive/dom-properties.md) |
| `literal`, `unsafeLiteral`, `inlineComment`, `htmlWithDocType`, `new Kensington(options)` | [core.md](agent-docs/core.md) |
| `renderForHydration`, `registerComponents` | [hydration.md](agent-docs/hydration.md) |
| `kensington/vite` | [hmr.md](agent-docs/hmr.md) |
| `liveSignal`, `connectLive`, `.set(fn)` | [live/basics.md](agent-docs/live/basics.md) |
| `liveServer`, `canRead`, `canWrite`, `live.get`, `live.set` | [live/server.md](agent-docs/live/server.md) |
| `inspect` | [inspect/start.md](agent-docs/inspect/start.md) |
| `inspect.checkpoint` | [inspect/start.md](agent-docs/inspect/start.md#measure-one-action) |
| `inspect.why` | [inspect/symptoms.md](agent-docs/inspect/symptoms.md#ask-why-one-thing-does-not-update) |
| `inspect.repeat` | [inspect/repeat.md](agent-docs/inspect/repeat.md) |
| `createCustomTag` | [custom-elements.md](agent-docs/custom-elements.md) |
| `npx kensington` | [cli.md](agent-docs/cli.md) |

Full runnable example apps live in the `examples/` directory of the GitHub repo (https://github.com/ryanlsimms/kensington/tree/master/examples). Browsable docs are at https://kensingtonjs.com.

## Component mental model

A component is a plain function. It takes props and returns one `ContentTag`. There is no render loop. The body runs once per mount on the client and once per request on the server, and it does not run again when a signal changes. Signals declared in the body are stable for the tag's lifetime. Bindings woven into the returned tree, meaning signals used as content, attributes, or `prop` values, update the live DOM in place.

```javascript
import { t, signal, computed } from 'kensington';

export function counter({ initial = 0, label = 'clicks' }) {
  const count = signal(initial);
  const display = computed(() => `${count.get()} ${label}`);

  return t.div({ class: 'counter' }, [
    t.button({ onclick: () => count.set(n => n + 1) }, '+'),
    t.span(display),
  ]);
}
```

Every example in these docs has this shape. Children are just another prop, such as `children`, `header`, or `rows`. In TypeScript, type a prop that accepts a plain value or a signal as `Reactive<T>`, which is shorthand for `T | Signal<T> | ReadonlySignal<T>`.

## Decision trees

**`signal()` or plain `let`?** Use `signal()` for any value bound in the DOM. A plain `let` is fine for a value only read inside event handlers. When in doubt, use `signal()`.

**HTML attribute or `prop`?** Form elements with user-mutable state (`<input>`, `<textarea>`, `<select>`, `<details>`, `<dialog>`) bind through `prop: { value }` or `prop: { checked }`. Everything else (`class`, `style`, `id`, `href`, `aria-*`, `data-*`) uses the top-level option key. HTML attributes set defaults, while DOM properties reflect live state.

**`computed()` or an inline signal?** A signal bound directly as content or an attribute value needs no `computed`, as in `t.p([count])` or `t.div({ class: theme })`. Use `computed()` for a derived value shared by several bindings. Inside a callback, such as a content slot function or a `class` array entry, use `computed()` or `.transform()`, because plain values inside callbacks are not reactive.

**`mapWithKey` or `.map()`?** For a signal holding an array, use `signal.mapWithKey('id', fn)`, especially when row identity matters for focus, local state, or animation. For a plain array built once, use `.map()`.

**`effect()`, `tag.effect()`, or `addConnectedCallback`?** Use `addConnectedCallback` and `addDisconnectedCallback` for work tied to an element's mount and unmount, such as a timer, observer, or widget init. Use `tag.effect(fn)` for an effect that should live only while its tag is mounted. Use `effect()` for work that reruns when signals change, and call `.stop()` on its return value when it should not outlive an element.

**Does this primitive need a key?** An unkeyed `signal()`, `computed()`, or `.transform()` created inside a computed, transform, or row builder belongs to that run and is disposed when the run is replaced. Pass a stable key when the same instance must survive reruns, such as `signal(false, \`open-${item.id}\`)`. Put state shared across components in the surrounding component or module scope. A helper used twice in one scope needs an instance key that includes row identity and role, such as `${key}:selected`.

**Apply updates now or run code later?** Signal and computed values are current right after `.set()`. Effects and DOM bindings update in a microtask. To focus, read, or measure updated DOM on the next line, call `applyPendingReactiveUpdates()` and do not await it. To run a callback after the current code, use `queueMicrotask(callback)`. For a request, animation, or third-party component, await that operation itself. Do not replace waits in tests mechanically. See [Choosing how to wait](agent-docs/reactive/effects.md#choosing-how-to-wait).

## Imports

```javascript
// Everyday. The shared `t` instance, the reactive primitives, isBrowser.
import { t, signal, computed, effect, applyPendingReactiveUpdates, isBrowser } from 'kensington';

// Component file types. Most files only need these.
import type { Signal, ReadonlySignal, Reactive, ContentTag } from 'kensington';
```

Use `ReadonlySignal<T>` for values returned by `computed`, `.transform()`, or `mapWithKey`, and `Signal<T>` only when the caller must write with `.set()`. The `Kensington` class, for custom configuration, is the default export and also a named export. Reactive-only code can import the primitives from `kensington/reactive`. Other exports are listed in [examples/typescript.md](agent-docs/examples/typescript.md#key-types) and [core.md](agent-docs/core.md).

## Basics

```javascript
t.div({ class: 'container' }, t.p('Hello'));   // options, then content
t.div(t.p('Hello'));                           // content only
t.input({ type: 'checkbox', checked: true });  // void elements take no content
t.div([t.p('one'), t.p('two')]);              // array of children
```

**Call `.toString()` explicitly** when passing a tag to `res.send()`, `reply.send()`, `c.html()`, or any similar method. Tags only coerce to strings inside template literals, so `res.send(t.div('hello'))` sends `[object Object]`.

**Options.** The first argument is a plain object of attributes, event handlers, and DOM properties.

- camelCase keys become kebab-case, so `{ dataBsToggle: 'collapse' }` renders `data-bs-toggle="collapse"`. Nested objects flatten, so `{ data: { id: '1' } }` renders `data-id="1"`.
- `true` renders a bare boolean attribute and `false` omits it. A bare `data-*` attribute reads back as `''`, which is falsy, so use explicit string values for click delegation.
- `class` takes a string or array. `style` takes an object whose values, or the whole object, can be signals.
- `onclick` and other handler attributes take a function, wired with `addEventListener` in `.toElement()`. The `on` key takes custom event names verbatim, as in `{ on: { bricksSelectorChange: handler } }`.
- `prop` assigns DOM properties in `.toElement()` and is ignored by `.toString()`.
- The full rules, including ARIA, namespaces, and whole-object signals, are in [core.md](agent-docs/core.md#options).

**Content.** `null`, `undefined`, `false`, `true`, and `''` are dropped, so `isAdmin && t.li('admin')` works. Arrays are flattened, so `t.ul(items.map(item => t.li(item.name)))` works. The two-argument form is always `(options, content)`. Write `t.label([t.span('Email'), t.input({ type: 'email' })])`, never `t.label('Email', t.input(...))`, which throws.

**Raw markup.** `t.literal(html)` emits trusted markup and blocks `<script>`. `t.unsafeLiteral(html)` skips that check. Neither is a sanitizer. Both accept a signal. Details are in [core.md](agent-docs/core.md#raw-markup).

## Reactive rules

- Each computed or transform run owns the unkeyed signals, derived signals, and lists it creates, including those made by helpers it calls. Key per-row or component state that must survive a rerun, and keep shared state in the surrounding scope.
- Adding a key only to silence a lint warning can change behavior, because keys retain state across runs.
- `effect()` ignores a returned cleanup function. Use `addDisconnectedCallback`, or store the effect and call `.stop()`.
- Never change a signal's value in place. Set a new array or object, as in `list.set([...list.get(), item])`.
- Two-way binding is two one-way bindings. Pair `prop: { value: sig }` with `oninput: e => sig.set(e.target.value)`.
- For drag-and-drop lists, put `persist: true` on the item tag, not the container, so effects pause and resume across a reorder.
- When more than one module uses a `liveSignal`, declare it once in a shared module and import it. See [live/basics.md](agent-docs/live/basics.md#live-signals-declare-each-name-once).
- Install `kensington-eslint-plugin` with its `strict` config in any project that uses signals. See [starter.md](agent-docs/starter.md#recommended-packages).

## Common mistakes

- Do not use JSX or tagged template literals. Kensington uses method calls only.
- Do not pass content to void elements (`input`, `br`, `img`, `hr`, `meta`, `link`).
- Do not import `t` as a default import. `t` is a named export.
- Do not use `onclick="string"` for DOM usage. String handlers only serialize in `.toString()`.
- Do not early-return from a component to skip rendering. Return one tag and drop items with `null` or `false`, or swap a subtree with a computed.
- Do not read browser globals such as `localStorage` inside a hydrated component. Read them in the client env factory and pass them through `options.context`.
- Do not return `htmlWithDocType` from a hydrated component. Build the full document in the server route.
- Use one shared `t` instance. For custom configuration, create one in a central module. See [core.md](agent-docs/core.md#one-instance-per-project).

## Validation

`validationLevel` is `'off'` by default, which silently skips invalid input. `'warn'` logs through `logger`, and `'error'` throws. Use `'warn'` or `'error'` in development. Details are in [core.md](agent-docs/core.md#validation-and-error-policy).
