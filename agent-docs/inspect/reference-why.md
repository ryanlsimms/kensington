# Inspect why in detail

> Use this file for the fine print behind `inspect.why()`. The order its verdicts are chosen in, the verdicts with no break, the break and note texts, and how far the walk goes. How to call it is in [symptoms.md](symptoms.md#ask-why-one-thing-does-not-update). The rest of the fine print is in [reference.md](reference.md).

## Output

It prints a verdict, then the chain from the target back to the signals it reads, with each step's last change in ticks. For a signal it walks forward to what reads it instead. Each step is printed right under the step that reads it, or for a forward walk the step it reads, so the indent shows the tree. Under each step, a line starting with `!` is a break and a line starting with `-` is a note. The break the verdict names appears in the chain as `! the break named in the verdict`.

The verdict's `also` line counts the other entities with a break marked `!`, not the breaks, so `3 more breaks` means three other entities. It names the first three, then how many more.

A finding is a break only when inspect can check that it is still true now. History, such as an error from an earlier run, a warning that a later write or run replaced, or a primitive set to the value it already had, is a note.

## Verdicts with a break

The verdict names the first of these it finds.

- A stopped binding whose element is back on the page, a stopped step, or a paused effect. A binding or tag effect whose element left the page with `persist: true` is paused, and resumes when the element is put back. A binding stopped because its keyed row was patched in place, with a new binding on the same element in its place, is a note. Bindings a keyed patch replaced are left out of selector and element lookups, but can be asked for by id.
- A step whose latest run threw, or that reads no signal. A computed that threw keeps its previous value, and nothing that reads it is told. A writer created inside a computed that has stopped, and not stopped with it, is a break when it reads no signal, since what it set is never undone. A stopped writer that read no signal, when nothing has set its signal since, is a break for the same reason, and the line says the value was never undone. A healthy writer that reads no signal and set its value once is a note. With another kensington runtime loaded, the reads-no-signal break names it and says a `.get()` on a signal from that runtime is not tracked.
- A fresh signal that a rerun made in place of a set one from the same line, when the drop happened in the window. The line names the dropped signal, how many times the app set it, and its last value, and says `If it should keep that state across reruns, give it a key`, or render rows with `mapWithKey`.
- A custom element with an own data property that hides a class setter. It reads `is on <x-el#id>` or `is in <x-el#id>, which has an own property 'p'`, then one of three causes. `set before customElements.define` when the property was seen on the element before define. `made by a class field or constructor assignment of that name after define` when it was seen only after. Both are named when inspect cannot tell. A binding that sets that property breaks. Another binding on or in the element, in its light DOM or shadow root, breaks only when nothing it reads was set in the window, and is otherwise a note. An own accessor defined on purpose is not counted. Elements from scoped registries are checked too. Define the element before anything sets its properties, declare the field without an initializer, or re-apply own properties in `connectedCallback`. The summary lists the `set before customElements.define` case too, under possible problems.
- Local state set in the same action as a live `set()` the server refused, when nothing has set it since. It is a break only when something reads both it and the live signal, since it still assumes the write went through. Otherwise it is a note that says `If it depends on that write, undo it when set() rejects`, because the same action may set unrelated state, such as closing a menu. The fix is `set(...).catch(() => undo())`, or deriving it from the live signal.
- A `.value` read, on its latest run, of a signal that changed after that run. Reading a signal it writes is not counted, because that is how an effect avoids a loop.
- A binding that missed a change, or whose element something else changed. For a checkbox, a `<details>`, a select, or an input value, the line adds that the user may have changed it and that the app should set the signal from that change.
- A computed that kept its value after the target last ran, only when the computed is itself behind its sources. Otherwise it is a note, since that is how a computed saves work, and a verdict with no other break says it `reran and returned the value it already had, so it had no change to pass on`. The list computed behind `mapWithKey` keeps its value whenever only items change, so it is never the verdict.
- A computed that returned items of a signal's array it does not read, while that signal was set in the window. It `may use a copy captured earlier`, such as `const all = list.value` outside the callback. Read the signal with `.get()` inside it.
- A computed or binding that called `Date.now()` or `performance.now()` on its latest run, when nothing it reads was set in the window, and otherwise a note. Time is not a signal, so it never reruns as time passes. Keep the time in a signal set by a timer. `new Date()` is not seen.
- An object set back after it was changed in place. This stays the verdict after the window moves, as long as a reader has not run since. Once every reader has run since, it is a note, because each already shows the new contents.
- An array or object changed in place, when a reader last ran before the change. The line names the readers it has not reached. Once every reader has run since, it is a note. A `mapWithKey` item whose object was changed in place is the same, because the row is told only when the list holds a different object for its key.
- A warning on a step that explains a missed or wrong change, while it still holds. `superseded-async-write` holds until a later write to the signal, `computed-returned-promise` while the value is still a Promise, `computed-mutated-value` until the computed returns a new value, `mapwithkey-duplicate-key` until the list runs without that duplicate, `live-write-rejected` until the app sets the signal again, `set-type-changed` while the signal holds a different type from before, and `dropped-dependency` while the step still does not read that signal. A computed with a current `computed-mutated-value` gets that warning as the verdict, not the same-value finding. Other warnings count only when raised in the window. In a forward walk, a reader's `dropped-dependency` is a break only when the dropped signal is the one asked about or lies on the path to that reader.
- A `duplicate-keyed-signal` or `keyed-signal-initial-mismatch` warning applies only to signals that the computed which raised it made with that key. It is a break only when that computed's latest run raised it and several readers share the signal. Otherwise it is a note.

## Verdicts with no break

- **Asleep**. The target is a computed that lost its last reader, so it released its sources and updates on its next read. A computed that has never had a reader is not asleep. It still follows its sources, so it gets one of the verdicts below, such as `Nothing it reads was set` when none of them changed.
- **Waiting**. A step has an update queued, so it will change on the next flush. Ask again after an await.
- **It ran**. Changes reach it, so the value is wrong rather than stale. Check the values along the chain.
- **Nothing it reads changed**. See below.

When the chain has no break but a lead touches an entity on it, the verdict reads `No break in the updates, but X has a possible problem.` with that lead's text. More leads follow as `also` lines, and the no-break text follows as an `updates` line. The updates arrived, so the lead is the likely cause. The leads are async races, write-backs, stale copies, cycles, `mapWithKey` state that moved because its key now holds another item, a hydration whose client render changed the server's text on that element, and a refused live write set in the same action as a signal on the chain.

- When a signal on the chain was made in a `mapWithKey` row whose key now holds another item, why says the state moved with the key. It adds `The key looks like a position` only for a whole-number key. Key the rows by a stable id.
- When a binding on the chain was made by a hydration that changed that same element's text from the server's HTML, why names both texts. Another element with the same tag is never matched. Pass the value in state, or build the same context on both sides.

### Nothing it reads changed

It names the quiet signals and why they stayed quiet, as far as inspect saw.

- A handler that set a signal to the value it already had gets its own wording, and so does an effect that ran and set the value it already had, which names that effect and its tick. For `mapWithKey` item signals it says the list did not hold a different object for the key. A no-op set from before the window is still named, with the tick of the latest one, while no reader has run since.
- When an effect has set a quiet signal, why follows it to those writers, stopped ones too, shown as `set by` lines. Then it follows each writer to what it reads, and on to the writers of those signals, within the same 40-step limit. A writer that threw, dropped a read on a branch, or missed a `.value` change, or anything it reads that broke, becomes the verdict. So does a computed writer that is asleep, because a computed runs only while something reads it. Each round follows the reads that lead to more writers first. When it names a writer under `set by`, ask `inspect.why(<writer id>)` next.
- A stopped writer is the verdict only when nothing else sets the signal. Its line says the tick and line that stopped it, and the verdict says to check why it stopped. When a live writer from the same line exists, it most likely took the stopped one's place, so the stopped one is a note. It is also a note when another live writer exists, or when code outside an effect's synchronous run set the signal after the writer's last write. A set from before that, such as a first value set at load, does not take the stopped writer's place.
- A set from a `.then()` callback or a timer that an effect's run started belongs to that effect. When the run set the signal last, the callback set it earlier but not since, and that latest run started async work again from the same line as the callback, a `callback` line reads like `signal X was last set by a run of effect Y in tick N. It also sets it from a callback it started, which last did so in tick M and has not set it since. If that request never settled or failed, nothing sets it back.` It says to set it in a `finally()` callback, or to check why the request did not finish. That is the usual stuck loading flag. A run that cleared the state and started no request is not waiting, so it gets no `callback` line.
- Otherwise the verdict names the writers and whether they ran in the window, and ends with `Either the code that should set them did not run, or it set a different signal`, with `it` for one signal. When code outside an effect's synchronous run, such as an event handler, a timer, or code after an await, has set a quiet signal, the verdict says how many times, the last tick, and the line.
- A live signal that only the server sets gets a verdict saying the server sent no update in the window, with a pointer to the server and the live connection status signal.
- With no writers, it names the signals set elsewhere in the window, or says nothing else was set and names the last ones set before it. Two signals from one line are called copies of one module only when that module was loaded twice, as a hot reload does.
- When a step's latest run stopped reading a signal that changed, as a branch such as `loading.get() ? 'Loading' : user.get()` does, it names that step and the signal that changed before it, says a branch or a value cached outside the callback can cause this, and does not guess at other signals.
- A binding or effect created in the window, as a parent's rerender makes one, rendered from the current values, so the verdict says no break was found, names when and by which run it was made, and does not list signals set before the window.

## Asking about a signal

For a signal, why says whether it was set in the window, whether anything reads it, which readers ran after its last change, and which are waiting for the next flush. The count of readers that ran covers every reader after the change, however deep.

- A signal that nothing has ever read inside an effect, computed, or binding is a break, since a `.get()` outside one does not subscribe.
- A signal nothing reads now names the stopped effects that read it when they stopped, with the tick and line that stopped each.
- A reader that read it only with `.value` is followed and named. A reader's missed `.value` read of a different signal is a note, not a break.
- A `branch` line names readers whose latest run dropped the signal on a branch, even when other readers still get its changes.
- A computed on the walk that nothing reads is a break.
- A forward walk goes on from an effect to the signals it sets and their readers. A signal reached that way that nothing reads is a note. A forward walk from a `mapWithKey` source goes on through the list to each row's item signal. A live signal created before `connectLive()` has a transport copy, and a forward walk passes through it to the signal the app holds.

## Walk limits

The walk describes at most 40 steps. When it stops early it says `checked N of the M` and does not guess about the rest. Ask about a step further down by id to keep going. Steps deeper than 8 are printed at depth 8 with `[depth N]` before them. One call with 20k effects that write takes about 100 ms. A selector that matches 30k `mapWithKey` rows takes about half a second under jsdom, and less in a real browser.

A `partial` line under the verdict means not every step was checked for breaks. A forward walk from a signal checks every direct reader for a break even when the walk is cut. A backward walk says `It stopped before it checked every effect that sets what it reads` only when a step it did not walk could lead to a writer. When the walk stops before it checks every writer of a quiet signal, the `partial` line says so, and the verdict does not guess at other signals.

## Which bindings are explained

- A binding whose element is not on the page gets a note, not a verdict. An element from `toElement()` that is not appended yet is normal. `inspect(id)` on such a binding says `detached` in the same words, and says `leak` under the same rules as the summary's [leaks](start.md#leaks) section.
- An element inside a `mapWithKey` row is walked through that row of the list binding only, so a break in another row does not come first.
- A selector or element includes bindings inside the shadow roots, open or closed, of the matched element and its descendants. When a selector matches nothing in the document, or matches only elements with no bindings, why also searches the shadow roots that hold a bound element.
- When a selector or element matches more than one binding, the matches are ranked. Chains with a break come first, then ones where something they read was set or is queued, or that are waiting for the flush, and bindings on the matched element come before ones inside it. The `limit` option caps how many are explained, chains with the same shape and verdict are printed once, and the rest are counted, with the first ids named.
- An element whose only bindings are inside it, or that has none, also brings in the content binding that rendered it, such as a row a computed builds, and ranking puts a break first.
