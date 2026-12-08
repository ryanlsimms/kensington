# Inspect by symptom

> Use this file when something does not update, to ask `inspect.why()` about one element or signal, and to look for problems nobody has reported. Leaks with `inspect.repeat()` are in [repeat.md](repeat.md). Turning inspect on and reading the summary are in [start.md](start.md).

## When something does not update

Turn inspect on as in [start.md](start.md#turn-it-on). Take a checkpoint, do the action, then read the summary and ask why with the same checkpoint.

```javascript
const since = inspect.checkpoint();
// do the action
console.log(inspect({ since }));
console.log(inspect.why('#total', { since }));
```

Find the symptom, check what it names, then read its group below for the cause and the fix.

| Symptom | Check | Group |
|---|---|---|
| The value never changes | `no dependencies`, `deps=0` | [Sets](#sets-that-do-nothing) |
| Text says "just now" forever | `inspect.why()` | [Sets](#sets-that-do-nothing) |
| A new item is counted but missing from filtered results | `inspect.why()` | [Sets](#sets-that-do-nothing) |
| A button works once, then does nothing | `noop sets` | [Sets](#sets-that-do-nothing) |
| An action changes nothing | `sets`, `noopSets=` | [Sets](#sets-that-do-nothing) |
| A toggle works only after something else changes | `computed-mutated-value` | [Sets](#sets-that-do-nothing) |
| A set happens, but no comparison matches | `set-type-changed` | [Sets](#sets-that-do-nothing) |
| Part of the page is stale | `page differs from state` | [Stale](#stale-or-wrong-parts-of-the-page) |
| An old value stays after an error | `errors` | [Stale](#stale-or-wrong-parts-of-the-page) |
| One input updates the page and another does not | `dropped-dependency` | [Stale](#stale-or-wrong-parts-of-the-page) |
| An element stops updating after a move | `stopped but back on the page` | [Stale](#stale-or-wrong-parts-of-the-page) |
| Page and state disagree after user input | possible problems | [Stale](#stale-or-wrong-parts-of-the-page) |
| Results for an older input, or a field the user typed in is overwritten | `superseded-async-write`, possible problems | [Stale](#stale-or-wrong-parts-of-the-page) |
| The page shows `[object Promise]` | `computed-returned-promise` | [Stale](#stale-or-wrong-parts-of-the-page) |
| why says `No break in the updates, but ... has a possible problem` | that lead | [Stale](#stale-or-wrong-parts-of-the-page) |
| An item is missing from a list | `mapwithkey-duplicate-key` | [Lists](#lists-and-shared-state) |
| A value derived from rows is wrong after a removal | `orphaned` | [Lists](#lists-and-shared-state) |
| State resets by itself | possible problems | [Lists](#lists-and-shared-state) |
| State resets after a rerender | `inspect.why()` | [Lists](#lists-and-shared-state) |
| A custom element shows a default | `inspect.why()` | [Lists](#lists-and-shared-state) |
| One control changes several things | `keyed-signal-initial-mismatch` | [Lists](#lists-and-shared-state) |
| Updates stop after a hot reload | `inspect.why()` | [Lists](#lists-and-shared-state) |
| A custom element misses updates its sibling gets | `inspect.why()` | [Lists](#lists-and-shared-state) |
| Two tabs disagree about a live value | `live-write-rejected` | [Lists](#lists-and-shared-state) |
| Local state is wrong after a refused live write | `inspect.why()` | [Lists](#lists-and-shared-state) |
| Row state, such as an open panel, moves to another item | possible problems | [Lists](#lists-and-shared-state) |
| Text changes when the page hydrates | possible problems | [Lists](#lists-and-shared-state) |
| The page is busy with no input | `cycles`, `runaway` | [Busy](#busy-slow-or-growing) |
| One action happens several times | `written N times in one task` | [Busy](#busy-slow-or-growing) |
| Something speeds up over time | `timers and listeners piling up` | [Busy](#busy-slow-or-growing) |
| Typing or clicking is slow | `hot` | [Busy](#busy-slow-or-growing) |
| Something that is not a signal grows | `inspect.repeat()` | [Busy](#busy-slow-or-growing) |
| Server memory climbs with each request | `inspect({ group: 'source' })` | [Busy](#busy-slow-or-growing) |
| The summary misses state you know exists | another runtime | [Busy](#busy-slow-or-growing) |

### Sets that do nothing

- **The value never changes.** Look at `no dependencies`, then `inspect({ kind: 'computed' })`. A computed with `deps=0` that should read signals almost always used `.value` instead of `.get()`. An effect that read nothing and set a value once is described as fine.
- **Text says "just now" forever.** Ask `inspect.why()` about the element. It names the `Date.now()` or `performance.now()` call in the computed or binding. Time is not a signal. Keep the time in a signal set by a timer.
- **A new item is counted but missing from filtered results.** Ask `inspect.why()` about the list. It names the computed that returned items from a copy of the array captured earlier, such as `const all = items.value` outside the callback. Read `items.get()` inside it.
- **A button works once, then does nothing.** Look under `noop sets`, or ask `inspect.why()` about the element. A signal given the value it already holds does nothing, for primitives as well as objects. A captured `.value` in a closure is the usual cause. Use `set(n => n + 1)`.
- **An action changes nothing.** Use the checkpoint steps above. A signal whose `sets` did not move, or that shows `noopSets=`, was given the value it already held. For an array or object, see `set-same-reference` in [the table below](#warnings-only-inspect-reports).
- **A toggle does nothing until something else changes, and then the change sticks.** Look under `warnings` for `computed-mutated-value`. A computed sorted, reversed, or spliced a signal's array in place and returned it. The value is the same array, so nothing is notified, and the source signal is changed for good. Return a new array or object on every run, as with `filter()` or `[...list].sort(byPrice)`. Never reuse or mutate one.
- **A click or other action sets a signal, but nothing that compares it matches.** Look under `warnings` for `set-type-changed`, and at `sets since last summary`, where a quoted `"102"` beside numbers is a string. Values from the DOM, such as `dataset`, input values, and URL params, are always strings. Convert them before `set()`, for example `Number(row.dataset.id)`.

### Stale or wrong parts of the page

- **Part of the page is stale.** Look at `page differs from state`, where a binding missed a change, then at possible problems for an element that something else changed. Follow the `inspect.why(id)` hint when it names that binding, or use `inspect.why('#selector')` on the element.
- **The page shows an old value after an error.** Look under `errors`. An effect that threw skipped its writes, so the signals it writes keep their last value. The line names those signals and the app line that threw. A binding whose last run threw shows up under `page differs from state` too.
- **One input updates the page and another does not.** Look under `warnings` for `dropped-dependency`. A computed or effect reran after a signal changed, did not read it this time, and so stopped updating when it changes. A value cached outside the callback, in a module variable or a memo helper, is the usual cause. A `set but unread` line names such a reader too. When that reader still reads the condition that flipped, it is a branch, which is normal for a hidden view. A reader stopped by its own first-run throw points to the error. In listings, a signal that changes often with fewer `subs=` than it should have, next to sibling computeds with fewer `deps=` than they read, is the same thing.
- **An element stops updating after it is moved or reordered.** Look at `stopped but back on the page` and `set but unread`. The element was removed and inserted again, which stopped its bindings. A `set but unread` line names a stopped reader with the tick and line that stopped it. Add `persist: true` to the moved tag or a parent.
- **The page and the state disagree after the user typed, ticked, or opened something.** Look under possible problems for an element that shows one value but showed another right after the binding wrote. The user or the browser changed it and nothing set the signal. Listen for the change and set the signal from it, so the state follows the page.
- **The page shows results for an older input, or a response overwrote a field.** Look under `warnings` for `superseded-async-write`, then under possible problems. The warning fires only when a newer run of an effect started async work from the same line, and names the signal and the effect whose older run set it. Inspect ties a callback passed to `.then()`, `.catch()`, `.finally()`, or `setTimeout()` during a run to that run, but cannot follow an `await`. So a write after an `await` shows under possible problems, `asyncRaces` in JSON, in one of three forms. Results written two or more times after the input's last write mean a slow response landed after a newer one, so check that a response matches the current input before you set it. A value written back into a typed field means a response overwrote what the user typed, so write the response to another signal, or drop it when the field changed. A signal set to a value another signal held before its latest write means a delayed callback copied an old value, so read the current value when the callback runs. Updater writes and listener writes never count. Each form says when it is expected, such as a restore after a failed save, so check that first. The exact rules are in [reference.md](reference.md#possible-problem-thresholds).
- **why says `No break in the updates, but ... has a possible problem`.** The updates arrived. The lead, a race, a write-back, a stale copy, a cycle, a key whose item changed, a hydration that replaced server text, or a refused live write set in the same action, is the likely cause. Read that line under possible problems, cycles, or warnings.
- **The page shows `[object Promise]`.** Look under `warnings` for `computed-returned-promise`. A computed cannot be an async function, and a signal read after an `await` is not tracked. Compute from signals synchronously, and set a signal from the async code.

### Lists and shared state

- **An item is missing from a list.** Look under `warnings` for `mapwithkey-duplicate-key`. It names the key that collided. Two items shared it, and `mapWithKey` skips the second. Key by a unique field such as `id`, never by a formatted date or a name.
- **A value derived from rows is wrong after a row is removed.** Look at `orphaned`. An effect made inside a `mapWithKey` row writes into shared state and nothing removes its contribution when the row goes. When the orphan reads no signal, stopping it does not fix the value. The line says what it set was never undone and to compute that value in one computed outside the owner. See "Do not call `effect()` from inside a function that gets called from a `.map()`, `.transform()`, or `computed()` callback" in [reactive/pitfalls.md](../reactive/pitfalls.md).
- **State resets by itself, such as an open row that closes.** Look under possible problems for a set signal thrown away by a rerun, with a fresh one in its place, or for `signals created at file.js:line since last summary, none set yet`. A transform or computed that maps rows reruns and builds fresh per-row signals, so the user's state lives in a discarded one. Give it a key, or use `mapWithKey` and create the per-row state inside its callback. See [lists.md](../reactive/lists.md#reactive-primitives-inside-a-computed-need-a-key-to-persist).
- **State resets after a rerender.** Use `inspect.why()` on the element. It names the signal from the same line that the rerun dropped, how many times it was set, and its last value. Give it a key or use `mapWithKey`.
- **A custom element shows a default.** Use `inspect.why()` on it. It names an own property that hides the class setter, and says when it was set before `customElements.define`. Define the element first, or re-apply own properties in `connectedCallback`.
- **Row state, such as an open panel, moves to another item.** State can jump to another row after a delete. Look under possible problems for `mapWithKey ... kept key K while its item changed`, or ask why on that row, which names the key that kept its state while its item changed. The key is often a position, so the row's state stays with the key while the item under it changes. Key the rows by a stable id.
- **Text changes when the page hydrates, so server text flips after load.** Look under possible problems for `hydration of "name" replaced`, or ask why on the element, which names the hydration that replaced the server text. The client render differs from the server's, usually because state or context differs between them. Pass the value in state, or build the same context on both sides.
- **One control changes several things at once, such as every line's quantity.** Look under `warnings` for `keyed-signal-initial-mismatch`, and at the `signals=` count. A keyed signal, as in `signal(start, 'quantity')`, is one signal per key in a computed or hydration scope, so every caller with that key shares it, and a later caller's initial value is ignored. The server render has no scope, so its HTML looks right until the page hydrates. Give each caller its own key, such as `` `quantity:${line.id}` ``, or drop the key.
- **Something stops updating after a hot reload.** Use `inspect.why()` on the element. When it says another signal from the same line was set instead, the module was evaluated again and made a second copy of a module-level signal. The other modules still hold the first copy. Keep shared signals in a module that is not hot reloaded, or that every component imports from.
- **Part of the page updates and a sibling does not, with custom elements.** Use `inspect.why()` on the element that does not update, and look at `kind: 'signal'` for several signals from one line with `sets=0`. An element that upgrades before the element it reads from, because its `customElements.define` ran first, can fall back to its own signal, as in `parent?.currency ?? signal('USD')`. Import the provider first, wait with `customElements.whenDefined()`, or look the signal up when it is first needed.
- **Two tabs disagree about a live value, or one tab keeps a change the server refused.** Look under `warnings` for `live-write-rejected`. It names the refused `set()`. The server's `canWrite` refused the write and put its value back. Local state the app changed on the assumption that it would succeed, such as a list of picked items, did not change back. `inspect.why()` on that state names the set in the same action. State set in the same click as a refused live write that nothing reads together with the live signal is a note, and the no-break verdict names it as a lead. Undo it when `set()` rejects, as in `set(...).catch(() => undo())`, or derive it from the live signal. In `sets`, a live signal's write with no setter line and a `remote=` count came from the server. A signal labeled `name (transport copy)` is the live transport's own copy of a signal created before `connectLive()`, and the signal under the plain name is the one the app holds.

### Busy, slow, or growing

- **The page is busy with no input.** Look at `cycles` first, then `runaway`. A cycle names the effects and the signals between them, so you can see which write feeds which read. Two effects that normalize each other's output, ping-pong style, are listed as one two-effect loop.
- **One action happens several times.** Look under possible problems for `written N times in one task`, and at `timers and listeners piling up`. One key press or click that writes the same signal several times may have run several handlers. Each handler usually came from an effect that adds a listener on every run and never removes it. The line names the listener sites still active, only when they are for the event that ran that task. Add the listener once, outside the effect, and read signals inside the handler. Separate network callbacks in one task can produce the same line, so check the lines it names.
- **Something speeds up over time, such as a clock that ticks faster after a panel is reopened.** Look at `timers and listeners piling up` and the setter line in `sets`. A timer started in `addConnectedCallback` or an effect, with no `clearInterval` in `addDisconnectedCallback`, keeps running after the element is gone, and the next one adds to it.
- **Typing or clicking is slow.** Look at `hot`. It ranks by time and gives the source line. `inspect(id)` shows `maxRun=` per run and what the work depends on. A computed that rebuilds an index of data that never changes should build it once outside the computed.
- **Something grows that is not a signal.** Run the action with [`inspect.repeat()`](repeat.md). Look at `timers and listeners piling up` for intervals and `window` or `document` listeners. Caches and listeners on other elements are invisible to `inspect`. A repeated setup call shows up as growing `effects` in `leaks`, with the line they came from.
- **Server memory climbs with each request.** Call `inspect({ group: 'source' })` after a few requests. Every request recreates its component signals, so many sites share the same count. The site to suspect is one whose count matches the request count and whose rows show `idle=`, meaning signals nobody subscribes to and nothing sets. Run `inspect('file.js:line')` to see what they hold, then look for a module-level array, Map, or cache that keeps pushing them.
- **The summary looks empty or misses state you know exists.** Look for the line under the counts that names another kensington runtime. A CommonJS copy, or a second bundled copy, keeps its own registry. `inspect.why()` on a step that reads no signal names that runtime too. Make every module import kensington the same way.

## Ask why one thing does not update

`inspect.why(target, { limit, since })` is the quickest way to ask why one element, computed, or effect does not update. It takes an id, a label, a signal or effect handle, a DOM element, or in a browser a CSS selector. A string is matched as an exact label first, then as a CSS selector, then as part of a label, and the output says when it was read as a selector or as part of a label. `limit` is how many matches to explain, from 1 to 5, and defaults to 5. `since` measures from a checkpoint.

It prints a verdict, then the chain from the target back to the signals it reads, or for a signal forward to what reads it. A line starting with `!` is a break, one starting with `-` is a note, and the `also` line counts the other entities with a break. A finding is a break only when inspect can check that it is still true now.

The verdict names the first break it finds, in this order. A stopped or paused step, a step that threw or reads no signal, state a rerun dropped, a custom-element property that hides its class setter, local state left after a refused live write, a missed `.value` read, a binding that missed a change, a computed that kept its value while behind its sources, a computed that returned items from a copy captured earlier, a read of `Date.now()` or `performance.now()`, an object changed in place, and a warning that still holds. When the chain has no break but the summary lists a possible problem or a cycle on it, the verdict says `No break in the updates, but ... has a possible problem` and names that lead. With no break otherwise it says the target is asleep, waiting for the flush, ran, or that nothing it reads changed. Then it names the writers of the quiet signals, a `callback` line for a flag a request never set back, and what to ask next. Each verdict, break text, and walk limit is in [reference-why.md](reference-why.md).

- The walk describes at most 40 steps. A `partial` line says it stopped early. Ask about a step further down by id to keep going.
- When it names a writer under `set by`, ask `inspect.why(<writer id>)` next.
- A selector includes bindings in shadow roots, and several matches are ranked with breaks first. See [which bindings are explained](reference-why.md#which-bindings-are-explained).

## Find problems nobody has reported

`inspect()` and `inspect.repeat()` can find problems before anyone notices a symptom.

- Exercise the page, then call `inspect()`. Any section above possible problems, such as `errors`, `warnings`, `cycles`, `runaway`, `page differs from state`, or `stopped but back on the page`, is worth a look even if the page looks fine. Lines under possible problems are worth a check. A healthy page shows only `sets` and `hot`. A no-op set that looks harmless, such as a tab clicked again, shows in the header's noop count and in listings, not as a section.
- Run each action several times with `inspect.repeat()`. A leak is invisible after one run and obvious after five. How to run it, what it counts, its report sections, fake timers, and its JSON fields are in [repeat.md](repeat.md).

## Warnings only inspect reports

These codes come from inspect recording, so they appear only while inspect is on.

| Code | When it fires | Fix |
|---|---|---|
| `computed-returned-promise` | A computed returned a Promise because its function is `async` | Compute synchronously from signals. Set a signal from the async code |
| `live-write-rejected` | The server's `canWrite` refused a live write and put its value back | Undo local state changed for that write when `set()` rejects, or derive it from the live signal |
| `superseded-async-write` | A callback passed to `.then()`, `.catch()`, `.finally()`, or `setTimeout()` during an effect run set a signal after a newer run of that effect started async work from the same line, so the value is for an older input | Ignore results from older runs, for example with a run counter or by aborting the old request |
| `computed-mutated-value` | A computed returned the same array or object as last time with different contents, so nothing updated | Return a new array or object on every run, as with `filter()` or `[...list].sort(fn)`. Never reuse or mutate one |
| `dropped-dependency` | A computed or effect reran after a signal changed and did not read it, so it stopped updating | Read the signal inside the callback every run. Do not cache it in a module variable or memo |
| `set-type-changed` | A signal changed type, such as a number id set to a string from `dataset` | Convert DOM strings before `set()`, for example `Number(row.dataset.id)` |
| `set-same-reference` | `set()` was given the object or array the signal already holds, after its contents were changed in place, so nothing was notified. Setting an unchanged object again, such as picking the row already selected, does not warn. In a listing it shows as `sets=0` with a nonzero `noopSets=` | Set a new object or array, as in `list.set([...list.get(), item])`. Never change a signal's value in place. See "Mutating an array or object passed to `.set()` doesn't trigger updates" in [reactive/pitfalls.md](../reactive/pitfalls.md) |
