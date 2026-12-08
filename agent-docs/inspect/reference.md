# Inspect reference

> Use this file for the fine print behind the summary. How ticks follow events and tasks, how a failed first run is replaced and which errors are kept, what the page check compares, when leak growth of one is listed, the thresholds for possible problems, smaller section rules, what inspect wraps, memory and timing, and how source locations are found. Reading the summary is in [start.md](start.md). The fine print behind `inspect.why()` is in [reference-why.md](reference-why.md).

## Ticks

`tick` counts actions that changed reactive state, and the updates each one caused belong to the same tick. Errors, warnings, and writes carry the tick they happened in, so two things with the same tick came from the same action.

- One browser event is one tick. Separate event dispatches are separate ticks, under jsdom too. The tick records its event type, so a repeated write from async listeners names them. That includes every listener it runs, events those listeners dispatch while it is still being dispatched, such as a `click()` call, and an `applyPendingReactiveUpdates()` that a handler calls to measure the page.
- Each timer callback and each `setImmediate` callback starts a new tick.
- An explicit `applyPendingReactiveUpdates()` outside an event ends the tick. So in a test, each simulated click followed by it is its own tick.
- Inspect cannot always tell tasks apart. A tick ends at inspect's next own task, a `setImmediate` in Node and Bun or a zero-delay timer in a browser, and a task that inspect cannot identify joins a tick that is still open. Node I/O callbacks, `MessageChannel` messages, and fetch callbacks are such tasks, so two of them that run before that timer can share a tick. A listener inside a shadow root sees no `event`, so a click handled there right after another task, before the timer runs, can share that task's tick too. That is why several writes in one tick are listed as a possible problem and not as a fact.
- A browser closes ticks with a zero-delay timer even when a `setImmediate` polyfill is present. Inspect's own tick closer never keeps a Node process alive.
- A fake clock installed after kensington loads, such as sinon's, jest's, or vitest's, has its timers wrapped so each callback starts its own tick, so repeated writes in one task are still reported. Under Playwright's `page.clock` installed after load, repeated writes from fetch and other callbacks are reported too. A wrapper over real timers installed after kensington, such as Sentry's, Datadog's, or zone.js's, does not silence repeated writes from I/O. Only a fake clock inspect cannot reach does, such as Node's `mock.timers` enabled after kensington, a jest mock `setTimeout`, or jest's legacy timers.

## Error replacement

An error that a later clean run replaced is shown only in the window it happened in, marked as having run again since. An error from an entity that stopped afterwards is history in the same way, marked as stopped after the error.

An effect or binding whose first run threw is stopped by that error and never ran, so its error stays current, marked `Its first run threw, so the effect never ran and is stopped.`. That lasts until a later entity of the same kind from the same line replaces it and runs cleanly. A tag effect or binding whose first run threw keeps its label, element, and source.

- A replacement has the same owner, and for a binding the same element and target unless the failed one's element left the page.
- It is made by another run of the same parent effect, or after that parent is gone. One made outside any effect counts only when a signal the failed run read changed between the failure and the later one's creation.
- A child whose own throw stopped its parent is not replaced by a clean child of a sibling parent.
- Another instance from the same line, such as a second card or the next row of one loop, does not replace it. The error stays current, and its line notes that a later one from the same line ran cleanly. In JSON that is `laterCleanOnLine`.
- A first-run error from a deleted `mapWithKey` row, or from an element that left the page, is history, shown only in its window.
- A replaced error is history, shown only in its own window. `inspect(id)` says `Its first run threw, but a later effect from the same line has run cleanly, so this is history.`. In JSON that is `replacedByLater`.

An error that one effect threw and another let through, such as an outer effect calling `resume()` or a child run, is listed on both. `inspect(id)` on the second shows `thrown by effect#N "label", which this let through`, and JSON has `thrownBy`, the entity that threw. The drill-down hint and `inspect.why()` point at the effect that threw, and the why verdict reads `threw "<message>" (thrown by effect#N "label", which it let through) on its first run`. Two effects that each throw the same stored error object are both throwers.

An effect whose last run threw and that was then garbage collected is no longer counted. Its error is shown in the window it happened in and then dropped. A listing shows it as `state=collected`.

Once more than 500 stopped effects and bindings are kept, ones without an error are dropped first, so a first-run error survives a large list being cleared.

## The page check

`page differs from state` and the possible problem for an element that something else changed both come from this check. Browser only.

Both reads come from the page, so normal browser normalization is not a difference. A number input that reformats its value, `checked` set from `1`, CRLF line endings turned into LF, and `innerHTML` that the parser rewrote all read back the same each time. It checks content bindings that wrote a string or number, plain attributes, and props with primitive values. It leaves out `class`, `style`, namespaced attributes, props whose value is an object, and props on a focused element while the user may be typing in it, including one inside a shadow root. An attribute that is present with an empty value, as a boolean attribute is, prints as `present`, and a missing one prints as `no attribute`.

A `value`, `selectedIndex`, or `checked` prop that reads back something else right after the binding wrote it is listed under `page differs from state`. For a select `value`, that usually means no option with that value existed yet, so add the options before setting the value. An input that cannot hold the value, such as a number input given text, reads back empty and is listed too.

A write did not take only when the element read back something other than what was written, both right after the write and now. An element that reads back exactly what was written took it, whatever kind of element it is. The checks are partial in these ways.

- `checked` and `selectedIndex` are compared by how `<input>`, `<select>`, and `<textarea>` convert a value. A custom element may store what it is given or convert it its own way, so on a custom element those props are only checked for an exact match and never listed.
- A custom element's `value` is listed only when it reads back empty. One whose `value` is a getter of its class, not its own property, is skipped while it reads back empty, since many such elements answer empty until they have rendered once.
- `NaN` or an infinity written to a number or range input is not listed, since the input shows that it holds no number by reading back empty or its default. A binding written from `valueAsNumber` writes `NaN` when the user clears the field.
- An element with focus is skipped, since the user may be typing in it.

## Leak growth

A growth line in `leaks` names the line that made most of the new effects or bindings. When several lines made the same number of the new ones, each is named.

- Growth of one is listed only when the window before grew too and a new one came from a line that grew then, since one more effect or binding is often a view opened once.
- A window that made nothing, as when a summary is asked for twice in a row, carries the window before it over, so looking twice does not hide a steady leak of one. A window that made anything, even an effect it stopped again, does not.
- A binding, or an effect tied to a node, that was on the page at the last summary or checkpoint and is now off it while still subscribed is reported at once. One never on the page, such as an element from `toElement()` not inserted yet, is reported only after two summaries in a row see it detached.
- Only new bindings, and new effects tied to a node, that are off the page count as growth. New tag effects, reactive comments, and reactive literals whose node is on the page do not.
- A binding removed from an observed document is not reported as left in the same task, while the removal observer has yet to stop it. One under a shadow root that is not observed is reported on the first summary that sees it off the page.

## Possible problem thresholds

- **signals created at a line, none set yet** needs three or more new signals from one line, none of them set, while at least three made there earlier, and at least half as many as were created, were collected or lost their readers.
- **written N times in one task** needs three or more writes in one tick. Updates from a live server and the runtime's own copies are not counted. Writes from a settled cycle are marked as its last turns, not a loop.
- **a slow response** needs two or more writes from one line, from callbacks outside any run, after the last write to an input that an effect read and ran for each time. It is skipped when the schedule of every write is known and they landed in order. The line says when it is expected, such as a poll.
- **a write-back** needs a callback scheduled before the latest listener write to the bound signal, with the value it wrote held by then. The line says `unless it restores a value after a failed save`.
- **a stale copy** needs a callback scheduled inside a listener while the source held the copied value, and the source's latest write a listener write after that. Only distinctive values count, not small integers or numeric strings, and never an updater's result. There is one entry per source line. The line says it is expected when the signal records an earlier value on purpose, such as what was last saved.
- **state a rerun threw away** needs the fresh signal from the same maker slot, with the same primitive initial value. It is skipped when the rerun made fewer signals and no more set signals were lost than went away, and when only the maker's own async work set the lost one. The example key uses the real initial value.
- **a key whose item changed** needs a `mapWithKey` key whose item became a different record while state made in its row was set and kept. A flag nobody touched is the same in every row, so it never counts as moved. Rows keyed by an id-like field (`id`, `key`, `uuid`, `_id`) or by a key that is not a whole number are never reported. A record without an id-like field is identified by its other primitive fields when the key is a whole-number field such as `pos`. Only a change in the same identifying field counts. The line says the key looks like a position only for a whole-number key. In JSON it is `keyMoves`.
- **a missed `.value` read** needs a reader that read a signal or computed with `.value` on its last run, while it follows other signals, and that signal changed after that run. It holds a result from the older value until another dependency changes. Read it with `.get()`. In JSON it is `missedValueReads`.
- **hydration replaced text** pairs the server and client trees by structure and stops at the first tag difference. `noscript` and `template` are skipped, and a `tbody`, `thead`, or `tfoot` that the parser inserted is ignored.

## Smaller section rules

- A page that loads both a slim and a full core is not reported as slim, and only the full core's entities are seen.
- In `noop sets`, a set that looks harmless, such as a tab clicked again, is counted in the header's `noopSets=+N` and in listings as `noopSets=`, not as a section line. An effect that resets a flag to the value it already has, and an updater that keeps the value, such as a clamp at its limit, are guards and are not listed. JSON `noopSets[].advice` is `mutated`, `bug`, or `harmless`. Only `bug` gets the updater advice.
- In `set but unread`, when the binding that showed the signal stopped because its element left the page and the signal is still written, the line reads `still set about N per second by <line> after binding#N, which showed it, stopped when its element left the page`, folds copies from one line and writer into one line, and says to stop the `requestAnimationFrame` or timer loop in `addDisconnectedCallback`. It counts as a fact for the drill-down lead. In JSON `lostReader.type` is `'leftPage'`, with `writer` and `perSecond`.
- In `set but unread`, a string change of the condition is a branch and gets no caching advice. A number change gets a hedged line, `If it reads this one only on some branches, such as for one step or mode, this is expected. Otherwise...`.
- A `live-write-rejected` warning is settled once every other signal set in that action was set again after the refusal, as when the app undoes its optimistic change.
- A `set-in-effect` warning settles when the effect's last run changed none of the signals it reads. Setting a signal to the value it already holds does not count, so an unconditional clamp settles. The JSON `message` of a settled warning gives the settled meaning.
- A warning that every row of a list raises from one line is kept as one entry, so it cannot push other warnings out of the 50 kept. It names the newest entity still live when the latest has been collected.
- In `page differs from state`, a fractional `selectedIndex` gets a hint of its own, since the select drops the fraction. A value of only spaces or line breaks, which an email or text input reads back empty, took and is not listed.
- In `no dependencies`, an effect that read nothing and set a value once is fine and is not the drill-down lead, unless a stopped sibling from the same line set the same signal and its share was never undone. Then the line names that sibling. One whose latest run threw is under errors, since it may have thrown before it read any signal.
- In `no dependencies`, with another kensington runtime loaded, the line adds that a `.get()` on a signal from that runtime is not tracked, and to import kensington the same way everywhere.
- In `no dependencies`, a keyed computed whose only dependency is the runtime's own hidden plumbing is not listed.
- In `cycles`, loops through several effects come first. A one-step cycle of an effect that is also in such a loop is left out.
- A cycle write of the same value does not count as changing the signal that carries the loop on. An init effect that wrote once does not stay in every summary as a settled cycle.
- In `hot`, a run that woke a sleeping computed is not counted.

## What inspect wraps

- The timer, `queueMicrotask`, and `Promise.prototype.then` wrappers follow timers, ticks, and which run a callback came from. An interval counts until it is cleared. One stopped where no wrapper sees it, through `node:timers`, `using`, or a fake clock's reset or uninstall, stops counting too, and inspect never keeps its handle or callback alive. The `Date.now` and `performance.now` wrappers note a computed or binding that read the clock. A wrapper is skipped when a mock is already in place.
- The `addEventListener` and `removeEventListener` wrappers on `window` and `document` count listeners. Inspect adds one passive capture listener per event type to each target, and takes it off when the last listener of that type it counts is removed. A removal through `EventTarget.prototype.removeEventListener.call(window, ...)` counts too, since inspect also wraps that prototype method, keeping its name, length, and property attributes. It adds them through the `EventTarget` prototype method, so a spy on `document.addEventListener` records only the app's calls. It adds none for `unload` or `beforeunload`, so the back-forward cache is unaffected.
- The `CustomElementRegistry.prototype.define` wrapper notes element properties set before their class was defined. It scans the document only for classes that have accessors on their prototype chain.

## Memory and timing

- Inspect reads the stack of each write and listener once its task is over, and keeps stopped bindings' signals only weakly, so it keeps no app object alive.
- On a large page, the first `inspect()` takes about a second, mostly parsing stacks, and later calls about 250 ms. `inspect.why()` with 20k effects that write takes about 100 ms. A selector that matches 30k rows under jsdom takes about half a second.

## Sets

- Write numbers count every write on the page, so they order writes across signals. Kept writes from before the window are listed after the others, under `Earlier, before last summary`.
- An array shows its first items, such as `["a", "b"]`, and a plain object shows its first keys one level deep, such as `{ orders: Array(0), total: 15 }`.
- When the last three writes hide a writer, the entry adds a `writers since load` line by kind, from listeners, after an await or in a timer, from callbacks a run started, from effects or computeds, or from the server, with their lines and write counts, as `(7 writes)`.

## Source locations

Source locations come from the creating stack frame. A signal created inside a library the app bundles may point at that library.

- Frames in kensington's own files are skipped by file. That covers the package folder, `node_modules/kensington/`, Vite's `.vite/deps/`, the dist files, and kensington's own source when a dev server serves it beside the dist inspect file.
- When the app and kensington share one bundle file, kensington's frames are told apart by function name only. Then an app function named like a runtime function, such as `set` or `effect`, is skipped too, and a minified bundle can report a kensington line.
- Safari drops the frame of a function in strict code, such as a module, that ends in `return f(...)`, so a binding from `function Row() { return t.li(...); }` names the caller of `Row`.
- In Node, run with `--enable-source-maps` so stack frames of transpiled code point at the original files.
- Without the bridge, a browser page shows bundle positions. The bridge maps them back when the dev server serves source maps. See [bridge.md](bridge.md).
