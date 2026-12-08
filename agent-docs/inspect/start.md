# Inspect

> Use this file to turn inspect on, read its summary, measure one action with a checkpoint, drill into one entity, and know its limits. Symptom recipes and `inspect.why()` are in [symptoms.md](symptoms.md). Leaks with `inspect.repeat()` are in [repeat.md](repeat.md). Test usage is in [testing.md](testing.md). The terminal bridge for live pages is in [bridge.md](bridge.md). Ticks, the page check, error replacement, and source locations in detail are in [reference.md](reference.md). Every `inspect.why()` verdict is in [reference-why.md](reference-why.md).

`inspect()` returns a plain-text view of the reactive graph. It is read-only. It never subscribes, wakes a sleeping computed, or runs pending effects, so calling it cannot change what it reports. Use it to diagnose a misbehaving page or test, and to check a change for leaks and wasted work.

```javascript
import { inspect } from 'kensington/inspect';

console.log(inspect());
```

Inspect is off by default. While it is off, `inspect()` returns instructions for turning it on, so a first call is never wasted. `inspect.checkpoint()` returns null, which `inspect({ since })` accepts, and `inspect({ format: 'json' })` returns every section as an empty list beside `error`.

Import `kensington/inspect` in the local dev entry point. Keep recording off until a reactive problem needs investigation. See the [local debugging workflow](../inspect.md#local-debugging-workflow).

## Turn it on

| Where | How |
|---|---|
| Node or a test | Set `KENSINGTON_INSPECT=1` before the process starts. For example `KENSINGTON_INSPECT=1 node --test tests/foo-test.js`. It is read once, when kensington is first imported. A test runner alone does not turn it on. `KENSINGTON_INSPECT_PORT=N` names a bridge port other than 4001. Test runners are in [testing.md](testing.md#in-automated-tests). |
| A browser tab | Load the page with `?__kensington_inspect__=1` in the URL. It stays on for that tab across reloads. `?__kensington_inspect__=0` turns it off. Closing the tab also turns it off. The param and the remembered flag are honored only on `localhost`, `127.0.0.1`, `[::1]`, `*.localhost`, and `*.test`. On another host, such as staging, set `globalThis.__kensington_inspect_allow__ = true` before kensington loads. |
| Quiet | `KENSINGTON_INSPECT_QUIET=1` (exactly `1`) in Node, or `globalThis.__kensington_inspect_quiet__ = true` before kensington loads in a page, silences the notice that inspect is on, the warning that the inspect module is not loaded, and the slim-build warning. Runtime warnings, such as `set-in-effect`, still print. |
| Slim build | Never. The slim core records nothing. With inspect turned on, `inspect()` and the `__kensington_inspect__()` global return a message that says to load the full build instead. |

Whenever inspect turns on, it logs one `console.warn` saying it is for development only, unless it is quiet. An ignored URL param on a non-local host warns too.

Only signals, computeds, and effects created after it is on are tracked. Rebuild the client bundle after updating Kensington.

Once activated, the dev entry point exposes `__kensington_inspect__()` to Playwright and the browser console and lets the page or Node process connect to the bridge. A page that uses a dist file loads `dist/kensington-inspect.js` beside it (`kensington/dist/inspect`). When Inspect is on and the entry was never loaded, the page or Node process logs a warning after about a second and a half. If the entry loads later, for example from a lazy chunk, a second note says the warning no longer applies.

Both module paths declare the browser configuration flags as optional booleans in TypeScript. Set them before Kensington loads. When reading the Inspect function in code that can run with Inspect off, use `globalThis.__kensington_inspect__?.()`.

## Read the summary

`inspect()` with no argument returns counts and then only the sections that have something to report, in this order.

```
kensington inspect  tick=812
signals=412 computeds=88 effects=31 bindings=1904 pending=2
since last summary  effects=31(+15) runs=+14 sets=+43

runaway (1)
  signal#3 "query" src/search.js:5:16  set about 4800 per second, 0s ago  setter src/search.js:41:7

errors (1)
  effect#57 "syncCart" src/cart.js:42:3  TypeError: Cannot read properties of undefined (reading 'id')  thrown at src/cart.js:44:20  tick=811
    It did not reach its writes to signal#61 "total", which may be stale.

warnings (1, last 50 kept)
  set-in-effect  effect#57 "syncCart" src/cart.js:42:3  tick=809
    A signal was read with get() and written in the same run, which loops unless a condition stops the write.
    A guarded reset or clamp that settles is fine.

page differs from state (1)
  binding#1201 span.total [(content)] reading computed#90  last wrote "12.00", but it now holds "15.00" and no update is waiting for the flush, so the binding missed a change

pending (2)
  user effect#57 "syncCart" src/cart.js:42:3

leaks (1)
  effects grew by 15 since last summary. 18 new ones active, 3 older ones stopped. src/toast.js:12:3 made all 18 new ones

possible problems (1)
  signal#2 "selectedId" src/people.js:11:20  written 3 times in one task, in tick 810, by src/list.js:16:5.
    Several handlers for one action, such as listeners added again, is a common cause.
    Separate network or I/O callbacks that land in one task can also do this.

sets since last summary (2, newest first)
  signal#2 "selectedId" src/people.js:11:20  set 3 times
    last 3  write 13 "102" by src/list.js:16:5, write 14 "102" by src/list.js:16:5, write 15 101 by src/people.js:17:3
  signal#3 "query" src/search.js:5:16  set 40 times (about 12 per second)
    last 3  write 8 "du" by src/search.js:41:7, write 9 "dun" by src/search.js:41:7, write 10 "dune" by src/search.js:41:7

hot since last summary (top 3 by time)
  effect#12 "renderChart" src/chart.js:30:1  runs=40 time=212ms
  computed#44 "filteredRows" src/table.js:8:1  runs=40 time=31ms wastedReruns=38/40

drill down  inspect.why(3)
```

The counts are live entities. Signals stopped by their maker's rerun are not counted even when app code keeps them, and [`inspect.repeat()`](repeat.md#what-is-counted) lists those.

The `drill down` line suggests `inspect.why()` on a problem the report can explain. Confirmed problems take priority. When an input or another element changes after its binding wrote, the hint can point to that binding under possible problems. It never points at the hot list while something is piling up or a possible problem is listed. The first summary of a process also lists the general query forms.

The full order is runaway, cycles, errors, warnings, noop sets, stopped but back on the page, page differs from state, timers and listeners piling up, set but unread, pending, orphaned, no dependencies, stale, leaks, possible problems, sets, and hot. The sections above possible problems report facts read from the state. Errors, warnings, cycles, page differs from state, orphaned, no dependencies, and stale mark each entry `new` when it arose or ran in the window, and the section title counts them. Possible problems holds guesses, where each line says what was seen and what may cause it.

When another kensington runtime is loaded in the same page or process, such as a CommonJS copy beside the ESM one, a line under the counts says so. That runtime keeps its own registry, so its entities are not in the summary.

`tick` counts actions that changed reactive state. Errors, warnings, and writes carry their tick, so two things with the same tick came from the same action. How ticks follow events, timers, and tasks is in [reference.md](reference.md#ticks).

### The window

Everything in a summary is measured against its window, which runs from the last summary (or the checkpoint passed as `since`) to now. Before the first summary the window starts at load. A problem that happened earlier and has since been fixed by the app, such as an effect that threw once and then ran cleanly, is not reported as current.

Every entity line has an id, a label, and the source location that created it, so you can open the file directly. The label is the `key` argument, else the function name, so name your effects and computeds (`effect(function syncCart() {...})`) to make the output readable. A live signal is labeled with its live name, such as `seat:0:0`. A query matches the labels, source paths, and values as the page sees them. In a bundled app a source path in a query is a bundle position, so query by label or by value. Kensington cannot see variable names, so a signal or computed has a label only when you pass a key, as in `signal([], 'todos')`, and `inspect('todos')` finds nothing without one. Pass keys to the state you want to be able to ask about.

### Sections that report facts

#### runaway

An entity that ran or was set 256 times inside one second, during the window. A signal also names the code that set it. Look here first when a page is busy with no input.

#### cycles

Effects that feed each other. It reads like `effect#4 writes signal#3 "status", read by effect#5 writes signal#2 "doc", read by effect#4`. An effect that writes a signal it reads is the shortest cycle. Cycles that pass through the same effects are collapsed to one entry. Loops through several effects come first, and an effect's one-step cycle is left out when it is also in one of them. A cycle is named only after the writes have happened, so it shows up once the loop has run. A cycle is marked `settled` when some step's last run did not change the signal that carries the loop on. That is normal for an effect that resets or clamps a signal it reads behind a condition, so look elsewhere first. A cycle is marked `new` when one of its effects ran in the window. A settled cycle is listed only in a window where one of its effects wrote.

#### errors

An effect or computed whose latest run threw, with the message, the line that threw after `thrown at`, the tick, and the signals it writes that the failing run did not reach. An error that a later clean run replaced, or whose entity stopped afterwards, is history, shown only in the window it happened in. An effect or binding whose first run threw is stopped, so its error stays current until a later one from the same line replaces it. What counts as a replacement is in [reference.md](reference.md#error-replacement).

#### warnings

The last 50 runtime warnings, such as `set-in-effect`, each with the entity that triggered it, the app line that caused it (`at src/components/card.ts:69:3`), and a short meaning on the lines under it. A warning that repeats stays one entry with a count, as `count=3`, and a tick range. A `set-in-effect` warning is marked settled once the effect's last run changed none of the signals it reads. They also print to the console with a stack, a good first lead without the bridge. Codes that only inspect reports, such as `set-same-reference`, have their meaning and fix in [symptoms.md](symptoms.md#warnings-only-inspect-reports). A warning that every row of a list raises from one line, such as `effect-in-computed`, is kept as one entry. In a browser it also records `uncaught-error` and `unhandled-rejection` for failures outside the reactive graph, with the message and location.

#### noop sets

Signals set since the last summary to the value they already held, from outside any effect, so nothing ran. Each line names the line that set it. A set that looks harmless, such as a tab clicked again, is left out and shows only in the header's noop count and in listings. A number set to the same value twice or more, or outside a listener, gets the updater advice, because a captured `.value` is the usual cause. Use `set(n => n + 1)`. An object changed in place and set again is a bug of its own. Guards that are not listed are in [reference.md](reference.md#smaller-section-rules).

#### stopped but back on the page

A binding or tag effect that stopped when its element left the page, where the same element is in the page again. Moving an element by removing it and inserting it later stops its bindings, so it freezes. Add `persist: true` to the tag, or a parent, so its bindings pause and resume across the move. See `persist: true` under [Cleanup](../reactive/effects.md#cleanup).

#### page differs from state

Browser only. A binding that missed a change. It last wrote one value, what it reads now holds another, and no update is waiting for the flush. When the binding's last run threw, the line says so, because the page then still shows the earlier value. It also lists a `value`, `selectedIndex`, or `checked` prop whose write did not take, such as a select `value` with no matching option yet. Those cases, what the page check leaves out, and other edge cases, are in [reference.md](reference.md#the-page-check). An element that something else changed is not listed here. It is under possible problems.

#### timers and listeners piling up

Intervals, and listeners on `window` or `document`, counted by target and line with their event types, as in `document chat:* ... 2 active (chat:general, chat:random)`, where more than one from that line is still active and there are more than at the last summary. Not shown on the first summary, because everything is new then. One added on every open, render, or effect run, and never cleared or removed, piles up this way. One added under a new event name each time is not removed by a `removeEventListener()` that uses the new name, and the line says so. A `once` listener counts until its event fires, and one removed through an `AbortSignal` is left out. Listeners on other elements and caches are not seen.

#### set but unread

A signal that something read before, that nothing is subscribed to now, and that was set since the last summary while nothing was subscribed. When inspect can tell, the line names the reader whose latest run stopped reading it, which a branch or a value cached outside the callback causes, or else a stopped reader with the tick and line that stopped it. When that reader still reads the condition that flipped, the line calls it a branch. How a string or number condition changes the advice is in [reference.md](reference.md#smaller-section-rules). Otherwise what read it was stopped, paused, or reads it only on another branch. That is normal for data that only a hidden view, such as a closed tab or panel, reads. When the binding that showed it stopped because its element left the page and the signal is still written, the line names the writer and its rate, since a `requestAnimationFrame` or timer loop outlived the view. Not shown on the first summary.

#### pending

Effects queued but not yet run. `applyPendingReactiveUpdates()` empties it.

#### orphaned

An effect that was created inside a computed or a `mapWithKey` row, and was not stopped when that computed or row stopped. A row removed from a list stops, but an effect made inside it does not, so it keeps writing to whatever it wrote to. Create effects outside the row, and derive a value that depends on the whole list in one computed over the list. One that reads no signals is listed here and not under no dependencies, and when it set a value the line says to compute that value in one computed outside the owner.

#### no dependencies

A computed that something reads, or an effect that is running, and that depends on no signal, so it ran once and never will again. When it read a signal with `.value`, the line names that signal and says to use `.get()`, because `.value` does not subscribe. An effect that read nothing and set a value once is described as fine, with the exception in [reference.md](reference.md#smaller-section-rules). One whose latest run threw is under errors instead. When a value never updates, look here first.

#### stale

A computed whose update is queued but has not run, so its stored value may be out of date. A computed that is asleep is normal and is not listed here. `inspect(computed)` says when one is asleep.

#### leaks

Effects or bindings that grew since the last summary, and bindings whose element is not in the document but are still subscribed. Growth is not shown on the first summary. A growth line reads like `effects grew by 15 since last summary. 18 new ones active, 3 older ones stopped`, then the line that made most of the new ones. New ones whose node is on the page, such as a row added to a list, are not growth. When growth of one is listed, when a binding off the page is reported, and other timing rules, are in [reference.md](reference.md#leak-growth). Signal and computed counts are not reported as leaks, because they are freed by garbage collection and not by `stop()`.

### Possible problems

Each line names what inspect saw and what may cause it. Treat them as leads to check, not as verdicts. A healthy page can show one. Each one's exact rules are in [reference.md](reference.md#possible-problem-thresholds).

- **written N times in one task**. A signal written three or more times in one tick, with the lines that wrote it. Several handlers for one action is a common cause, such as listeners added again on every effect run without removing the old ones. Listeners on other elements are invisible to `inspect`, so this is how they show up. Separate network or I/O callbacks that land in one task can also cause it. When several listeners from one line are still active and are for the event that ran that task, the line names those sites. 
- **a slow response or a stale copy**. A write from a callback outside any run, such as after an `await`. Either a slow response landed after a newer one, a value written back into a form control's signal overwrote what the user typed, or a delayed callback copied a value from before another signal's latest write. Each line says when it is expected. The forms are in [symptoms.md](symptoms.md#stale-or-wrong-parts-of-the-page). In JSON it is `asyncRaces`.
- **state a rerun threw away**. A set signal that a computed's rerun threw away, with a fresh unset one from the same line in its place, so what was set is lost. Give it a key, or render rows with `mapWithKey`. A wider form, several new unset signals from one line while as many made there earlier went away, means state made inside a transform, computed, or per-request render is rebuilt with it. In JSON it is `churn`.
- **a key whose item changed**. A `mapWithKey` row whose item changed identity under the same key, naming the row's state signal. That state stays with the key, so it moved to the other item. Key by a stable id. Rows keyed by an id-like field are never reported. In JSON it is `keyMoves`.
- **a missed `.value` read**. A reader that read a signal with `.value` on its last run, while it follows other signals, and that signal changed after that run. It holds a result from the older value until another dependency changes. Read it with `.get()`. In JSON it is `missedValueReads`.
- **hydration replaced text**. Hydration replaced an element's text, so the client render differs from the server's, usually because state or context differs between them. In JSON it is `hydrationChanged`.
- **a property set before define**. A custom element still has an own property, set before `customElements.define`, that hides its class setter, so the class never saw the value. Listed while it still holds. `inspect.why` on the binding it names shows what that stopped. Define the element first, or re-apply own properties in `connectedCallback`. In JSON it is `setBeforeDefine`.
- **an element that something else changed**. Browser only. The element reads back something different now from what it read back right after the binding wrote. The user, the browser, or other code changed it, such as code that sets `textContent`, `innerHTML`, or an attribute directly, or a script outside kensington. A content binding whose marker comments are gone is reported as such, because it can no longer update the page. See [the page check](reference.md#the-page-check).

### Sets and hot

- **sets since last summary**. Every signal set in the window, newest first, with the last three writes on a `last 3` line under it, and the rate per second when the window is at least a second long. Each write shows its number, the value, and the line that made it. A string is quoted and a number is not, so `"102"` and `102` look different. How values print and the `writers since load` line are in [reference.md](reference.md#sets). `inspect(id)` on a signal lists the same writes with their ticks, and a `writers` line.
- **hot**. What ran most since the last summary, ranked by time. `wastedReruns=38/40` means a computed produced the same value it already had on 38 of 40 reruns in that window, so it reads more than it needs. When the printed value changed anyway, the same array or object came back with new contents, which is a bug. See `computed-mutated-value`. An effect or computed that ran in the window and then stopped is still counted in `runs` and in hot, marked `now stopped`. The first summary covers everything since load and only lists entities past a floor (20 runs or 5 ms), so a healthy page stays quiet.

Listing headers name the measurement window, such as `signal, since checkpoint (2)`. Counters show a lifetime total with the change in that window in parentheses, for example `runs=28(+22)`. Hot lines show only the window. An error that a later run replaced shows as `resolvedError=` in a listing, and as `It has run again since` in `inspect(id)`.

## Measure one action

Before the first summary the baseline is the moment Inspect turned on. Each summary saves a rolling baseline, and the next one reports changes since then. To see what a single action costs, call `inspect()`, do the action, and call `inspect()` again. The second summary shows new entities, runs, and the slowest work. Listings and drill-downs leave the baseline alone.

Use a checkpoint when several queries should cover the same action.

```js
const since = inspect.checkpoint();
// Reproduce the issue.
console.log(inspect({ since }));
console.log(inspect.why('#total', { since }));
const data = JSON.parse(inspect({ format: 'json', since }));
```

`inspect({ since: null })`, which is what a checkpoint taken while inspect was off gives, is a plain summary and moves the baseline. Checkpoint reads leave the rolling baseline alone. A token belongs to the tab or process that created it. Each runtime keeps its eight newest checkpoints.

## Drill down

Pass `{ since }` as the second argument to an ID, label query, or handle lookup to keep measuring from a checkpoint. For example, `inspect('cart', { since, limit: 0 })` lists every query match with its checkpoint deltas. For a single entity, `inspect(57, { since })` or `inspect(cart, { since })` gives its detail in the same window.

In TypeScript, `inspect(target, options)` accepts an ID or string query in the same variable when the options only contain `since`. The options can be `undefined`. Use a string target when passing `limit`.

A listing requires at least one of `kind`, `sort`, `group`, or `selector`. For example, `inspect({ limit: 5 })` returns a summary and advances the rolling baseline. When choosing the summary format at runtime, pass a value typed as `InspectFormat | undefined` directly to `inspect({ format })`. An unset format defaults to text. A numeric `limit` requires text output.

ID and handle lookups take `{ since }`. String queries and `inspect.why()` take `{ since, limit }`. Use `InspectArgs` (also available as `Parameters<typeof inspect>`) for a wrapper that forwards calls to `inspect()`.

Allowed settings can be forwarded as `undefined` even with TypeScript's `exactOptionalPropertyTypes` enabled. For example, `inspect('cart', { since, limit })` uses the rolling baseline when `since` is undefined and the default cap when `limit` is undefined.

```ts
import { inspect, type InspectArgs } from 'kensington/inspect';

function logInspect(...args: InspectArgs) {
  console.log(inspect(...args));
}
```

| Call | Returns |
|---|---|
| `inspect(57)` | The entity with that id. A stopped effect or computed shows `stopped in tick N, from file:line` and `read before it stopped  ...`. A tag effect says `internal  owned by its element, and stopped when the element leaves the page`. |
| `inspect('cart')` | The entity labeled exactly `cart`, else every entity whose label or source path contains it, else every signal whose printed value contains it. `inspect('cart', { limit: 0 })` lists every match. |
| `inspect(signalOrEffect)` | That signal, computed, effect handle, or `mapWithKey` handle. A `mapWithKey` handle lists its per-key cache rows. |
| `inspect(element)` or `inspect(tag)` | No summary. A short note that points to `inspect.why(element)`. A tag has no bindings until it renders, so render it with `toElement()` first. |
| `inspect({ kind: 'effect' })` | A listing. `kind` is `signal`, `computed`, `effect`, `binding`, or `unused`. |
| `inspect({ format: 'json' })` | The summary as a JSON string with `version: 1` and `type: 'summary'`. For tests and tooling. See "In automated tests". |
| `inspect({ sort: 'time' })` | Effects, computeds, and bindings ranked by run time since the last summary. Choose one of sorting or grouping. |
| `inspect({ group: 'source' })` | Counts entities by creation site, or by `'label'`. Counts reflect the current graph and take no `since`. Use it first on a large graph to see what the app is made of. |
| `inspect({ selector: '#save' })` | The bindings whose element matches a CSS selector. Browser only. |
| `inspect.why('#total')` | Why something does not update. See below. |
| `inspect({ limit: 0 })` | `limit` defaults to 20 per section. `0` means no limit. Any other value that is not a whole number of 0 or more returns an error. Omit `limit` for JSON summaries. Summaries and listings accept explicit `format: 'text'`. |

## Limits

- Inspect is a separate entry, so production code that never imports `kensington/inspect` never loads it. A page that does load it records nothing off a local host unless it sets `__kensington_inspect_allow__`, and that host check is the only barrier. Anyone who turns it on sees truncated values, subscription shape, and source paths. Leave the import out of production builds.
- The CommonJS build has its own inspect that sees only signals created through `require`. ESM and CommonJS graphs do not see each other. The summary and `inspect.repeat()` say when another runtime is loaded.
- While on, inspect wraps `setInterval`, `clearInterval`, `setTimeout`, `clearTimeout`, `setImmediate`, `queueMicrotask`, `Promise.prototype.then`, `Date.now`, `performance.now`, `CustomElementRegistry.prototype.define`, `addEventListener` and `removeEventListener` on `window` and `document`, and `EventTarget.prototype.removeEventListener`. A mock already in place is left alone. A page that checks those for identity sees the wrappers. [`inspect.repeat()`](repeat.md#how-it-runs) wraps a few more while it runs. Details are in [reference.md](reference.md#what-inspect-wraps).
- Ticks follow tasks only as far as inspect can see them. See [Ticks](reference.md#ticks).
- With jsdom or happy-dom assigned as globals in Node, `window` is not `globalThis`, so only listeners added on `globalThis` and `document` are seen. Listeners added on `window` are not counted under timers and listeners piling up.
- Timings include inspect's own overhead. Compare entities to each other instead of reading them as absolute.
- Source locations come from the creating stack frame. In Node, run with `--enable-source-maps`. Bundling, Safari, and library caveats are in [reference.md](reference.md#source-locations).
