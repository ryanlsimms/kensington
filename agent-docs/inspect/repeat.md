# Inspect repeat

> Use this file to look for leaks with `inspect.repeat()`, in a page, from Playwright, or in a Node test, including fake timers and its JSON fields. Turning inspect on is in [start.md](start.md). Symptoms without a repeat are in [symptoms.md](symptoms.md).

`inspect.repeat(action, { times, wait, format })` runs an action again and again and reports what it leaves behind. A leak is invisible after one run and obvious after five. Good actions to repeat open and close something, add and remove a row, or navigate away and back, because each should leave the page as it found it. It takes a function, so it is not available through the bridge. Run it in the page, from Playwright, or in a test. It never moves the baseline.

Omit the second argument for defaults, or pass an options object such as `{ times: 3 }`. An invalid argument returns an error before the action runs. The action can return any value. Inspect waits for a returned promise to settle and discards its result.

Use `InspectRepeatOptions` for stored repeat settings. Its fields are `times`, `wait`, and `format`, and each uses its default when set to `undefined`. Use `InspectSummaryOptions` for stored summary settings such as `{ since, format: 'json' }`.

## In a page or Playwright

```js
// In the page, or through Playwright's page.evaluate.
const report = await __kensington_inspect__.repeat(async () => {
  document.querySelector('#open-settings').click();
  await new Promise(resolve => setTimeout(resolve, 0));
  document.querySelector('#close-settings').click();
}, { times: 5, wait: 50 });
console.log(report);
```

## In a Node test

Run the test with `KENSINGTON_INSPECT=1`, as in [testing.md](testing.md).

```js
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { inspect } from 'kensington/inspect';

it('opening and closing the dialog leaves nothing behind', async () => {
  const data = JSON.parse(await inspect.repeat(() => {
    openDialog();
    closeDialog();
  }, { times: 5, format: 'json' }));
  assert.equal(data.error, undefined, data.error);
  assert.equal(data.enough, true);
  assert.deepEqual([...data.grown, ...data.partial, ...data.late], []);
});
```

### Fake timers

A repeat waits on inspect's own timers, so it finishes under fake timers from sinon, jest, vitest, Bun, or node:test `mock.timers`, or Playwright's `page.clock` in a page, whether the clock was installed before or after kensington loaded. It detects a fake clock at start. The report then says the action's timers run on a fake clock and fire only if the action advances it, with `vi.advanceTimersByTime()`, `jest.advanceTimersByTime()`, or `mock.timers.tick()`, or if the repeat runs with real timers. A page under Playwright's `page.clock` runs them after `page.clock.resume()`. What grew while fake timers were still pending is listed with the fake clock named as the likely cause, because what those timers would stop or remove stays alive. An action that awaits a faked timer cannot settle by itself, so advance the clock inside it, or the run ends at its time limit, 5 seconds by default. Under Bun's fake timers, or a paused Playwright `page.clock` with no real timer in reach, every timer is stopped, and an action that awaits a timer is given up on quickly. A vitest spy put on a fake `setTimeout`, as with `vi.spyOn(globalThis, 'setTimeout')` after `vi.useFakeTimers()`, still counts as the fake clock.

Give the test a timeout above 5 seconds, as in `it(name, fn, 15000)`, or the runner stops it before the repeat can report. Vitest and Jest stop a test after 5 seconds by default, the same as the repeat's limit, so the test fails with a timeout instead of the fake clock explanation.

In Vitest, turn inspect on in the config.

```js
// vitest.config.js
export default { test: { env: { KENSINGTON_INSPECT: '1' } } };
```

```js
import { expect, it, vi } from 'vitest';
import { inspect } from 'kensington/inspect';

it('saving a draft leaves nothing behind', async () => {
  vi.useFakeTimers();
  const data = JSON.parse(await inspect.repeat(async () => {
    const saved = saveDraft(); // awaits a 300 ms setTimeout
    vi.advanceTimersByTime(300); // jest.advanceTimersByTime(300) in Jest, mock.timers.tick(300) in node:test
    await saved;
  }, { format: 'json' }));
  vi.useRealTimers();
  expect(data.error).toBeUndefined();
  expect(data.enough).toBe(true);
  expect([...data.grown, ...data.partial, ...data.late]).toEqual([]);
}, 15000);
```

## How it runs

It runs the action once to warm up, then `times` more times (2 to 50, 5 by default), and counts what the action made that is still alive after each run. After each run it waits `wait` milliseconds (0 by default, at most 107374182) and lets pending updates apply before it counts. `wait` gives timers and requests the action starts time to finish. Only one repeat runs at a time. A second call while one runs returns an error instead of running. A run of the action that has not settled after 5 seconds, or 20 times `wait` when that is longer, ends the repeat there, and the report says so. Raising `wait` raises that limit. A repeat that made no progress for longer than its limit is ended by the next one.

While it runs it wraps `queueMicrotask`, `process.nextTick`, `requestAnimationFrame`, `requestIdleCallback`, `scheduler.postTask`, `setTimeout`, `clearTimeout`, and `clearInterval`, and puts them back when it ends, even when the action threw or did not settle. One that a spy or fake clock put over and later restored is taken off by the next repeat, so wrappers never stack. In Node, while the global timers are real, it also points `setTimeout`, `setInterval`, `setImmediate`, `clearTimeout`, and `clearInterval` on the `node:timers` module at those wrappers. Under a fake clock it leaves `node:timers` alone. A `setTimeout` mock that does not expose its implementation is treated as a real clock.

## What counts as the action's

What counts as the action's is decided when something is made, not by when it shows up. Every effect, binding, signal, computed, interval, and listener made during the repeat is marked with the run that made it, or as made by other code. The action's run is followed through these.

- Its synchronous part, and for an async action the microtasks after it until its promise settles, so code after any number of awaits that need no task, such as `await Promise.resolve()`, is the action's.
- Timers, intervals, immediates, `queueMicrotask` and `process.nextTick` callbacks, animation frames, and promise callbacks (`.then`, `.catch`, `.finally`) it starts, and the ones those start in turn. `promisify(setTimeout)` and `promisify(setImmediate)` go through the same timers, so they are followed too. The microtasks right after a followed timer are followed too, so code after `await new Promise(resolve => setTimeout(resolve, 20))` is the action's. `requestIdleCallback` and `scheduler.postTask` are followed as well. Timers called on the `node:timers` module object, as in `timers.setTimeout()` or `require('node:timers').setTimeout()`, are followed. ESM imports of `node:timers`, named or namespace, are not, and neither is a `setTimeout` a library destructured from `node:timers` before the repeat began.
- Effect and binding runs that its writes queue, so what an existing effect renders because the action set a signal is the action's.
- Connected callbacks of elements it makes.

It cannot follow code after an `await` of work the action did not start, such as a `fetch` response or a promise another module resolves. Timers from `node:timers/promises` and `MessageChannel` messages count as work the action did not start, because inspect cannot reach them. An async action that runs more than 10000 microtask turns without waiting for a task loses its mark, and the report says so. Use `promisify(setTimeout)` or `new Promise(resolve => setTimeout(resolve, ms))` instead. What runs there is marked as other code. To count it, start the work in the action and chain the rest with `.then()`, or make what you want counted before the `await`.

## What is counted

What the action made, of these kinds. Effects, bindings, and signals or computeds with subscribers, but only ones that something from before the repeat or an element in the page still holds. Rows the action added to a `mapWithKey` list, intervals, and `window` or `document` listeners. Intervals and listeners added by code with no source file, such as `page.evaluate()`, the DevTools console, `new Function`, or WebKit's frames with no location such as `evaluate@`, are counted at an unknown line. Listeners are counted by target and line, not event type. One added under a new event name each run, as in `` `chat:${room}` ``, is counted under one line named like `document chat:*` that lists the first types, and the report says a `removeEventListener()` that uses the new name does not remove it. A binding is counted by the line that created its tag, the `t.div(...)` call, or else the line that made the signal it shows, and bindings on elements in the page apart from those on elements only the app holds. The item signals of a `mapWithKey` list are named by their list, including rows the list has dropped, as in `row item signals that nothing reads, from rows that mapWithKey computed#11 "todoRow" dropped`. A list whose rows are counted shows them once, as rows, and the advice says the list may grow on purpose. What the warm-up made and is still alive afterwards counts as long-lived, so effects later runs add to a store the warm-up created lazily are counted. A count that rises and falls, or that rose only on the warm-up, is not reported.

Inspect cannot see plain JS references, such as arrays, maps, and closures, so an entity held only that way is not counted. Where `gc()` is exposed, as in Node with `--expose-gc`, the report adds **alive, held by app objects inspect cannot see**. Those are entities the action made from one line, at least 2, that the walk did not reach and that are still alive after garbage collection. That may be a cache on purpose, or a leak. Before it collects garbage, the repeat lets go of every stack inspect keeps, so what survives is held by the app.

That section also lists signals and computeds the action made that nothing reads anymore, including ones stopped because the computed that made them ran again. A cache keyed by an object made fresh each time keeps one per object, and the report says to key it by a stable id. A signal that is still being set is listed under the next section instead, not under this one.

**made by the action, read by nothing, and still being set after it settled** lists signals the action made that nothing reads and that were set at least twice after the run that made them settled. A line needs at least one such signal for each counted run but the last, and gives an approximate rate per signal. A `requestAnimationFrame` loop, an interval, or a timer chain that outlives the view is the usual cause. Stop it where the view goes away, as in `addDisconnectedCallback`.

## Report sections

- **grew on every repeat**. Counts that went up after every run, with the line that created them and about how many per repeat.
- **grew in some runs (N)**. Counts that never went down and went up in at least two runs. Each line says how many runs it grew in.
- **grew after the action returned**. Either of the above, for what a timer or promise callback the action started made after the action had settled. They are still the action's.
- **created during the repeat by code outside the action, or by work the action started that inspect cannot follow (N, not counted as the action's)**. What other code made, or work started through `MessageChannel`, while the repeat ran that is still alive and held, such as a polling timer or an interval from before the repeat. Listed only when there are at least 2, with the three lines that made the most. It is never counted as the action's, however it grew. One that appears exactly once in every run is marked `one made in every run`, because the action probably started it through a timer or channel inspect cannot follow.
- **new during the repeats**. Errors and warnings the repeats raised. A warning raised before the repeat too counts only what the repeats added.
- **timers that had not fired**. `setTimeout` timers the action started, directly or from a callback it started, that were still pending at the last count. A timer chain from before the repeat is not followed. What they do after the last count is not counted, so raise `wait`, or on a fake clock advance it in the action. When the number rose since the warm-up, a `setTimeout` chain may never stop. A timeout cleared with `clearInterval()` or `handle.close()` is not pending. When a test's mock or spy replaces `setTimeout`, `clearTimeout`, or `clearInterval`, the repeat leaves it alone, so it records only the action's calls, and the report says pending timers were not counted.
- **not enough completed runs to compare**. The action threw, or did not settle in time, before the warm-up and two more runs finished, so nothing was checked. The line above it names the run and the reason. When the warm-up run itself failed, the report starts with `repeat, stopped in the warm-up run`.

When nothing grew, the report ends with one line pointing to the docs.

## JSON fields

`format: 'json'` returns a JSON string with `version: 1` and `type: 'repeat'`. When the repeat could not run, as when inspect is off, another repeat is running, or an option is wrong, it holds only `version`, `type: 'error'`, and `error`, with no `grown`, `partial`, `late`, or `enough`. So assert `data.error` is undefined first, as in `assert.equal(data.error, undefined, data.error)`.

The keys are `version`, `type`, `times`, `enough`, `grown`, `partial`, `late`, `background`, `aliveUnseen`, `stillWritten`, `pendingTimers`, `pendingFirst`, `timersMocked`, `ranPastTurns`, `fakeClock`, `otherRuntimes`, `errors`, `warnings`, and `failed`. An entity is an object `{ ref, id, kind, label, source }`, as in the summary, and a value that is not known is `null`.

- `times` is the runs compared after the warm-up, and `enough` is false when too few completed to compare.
- `grown`, `partial`, and `late` match the three grew sections. Each item has `what`, the text the report prints, `kind` (`effect`, `binding`, `signal`, `computed`, `rows`, `rowSignal`, or `held`), `source`, the line that made it or null, `first` and `last` counts, and the other fields it was counted by. A `rows` or `rowSignal` item adds `list`, the mapWithKey entity. `grown` items add `perRepeat`. `partial` and `late` items add `rose` and `runs`.
- `background` is `{ count, items, more }`, with `count` 0 when too few were made to list. Its items have `what`, `source`, `count`, and `everyRun`, true when one was made in every run.
- `aliveUnseen` is null where `gc()` is not exposed, since then it cannot be measured. Its items have `what`, `source`, and `count`.
- `stillWritten` lists the signals still being set after their run settled, with `what`, `source`, `count`, and `perSecond`. It is null when too few runs completed.
- Items for listeners (`kind: 'held'`) add `types`, the event types seen on that line.
- `pendingTimers` is the timers that had not fired at the last count, and `pendingFirst` is the same number after the warm-up. `pendingTimers` above `pendingFirst` is the sign of a `setTimeout` chain that may never stop.
- `errors` holds `{ entity, message }`, and `warnings` holds `{ code, count, entity, entityCount, entityIds }`, both for what the repeats raised. A warning's `entity` is null when its entity is gone.
- `failed` is null unless the action threw or did not settle, with `timedOut` and `limit` for the second. `stopped: true` means a fake clock that stops every timer, as Bun's does, held the action.
- `fakeClock` is null for real timers, `'fake'` for a clock that fires only when advanced, or `'stopped'` under Bun's fake timers, or a paused fake clock in a page where inspect reaches no real timer.
- `timersMocked` is true when a test's mock or spy on `setTimeout`, `clearTimeout`, or `clearInterval` was left alone, so `pendingTimers` was not counted.
- `ranPastTurns` is the microtask turns an async action's mark lasted when it ran past them, or 0.
- `otherRuntimes` lists other kensington runtimes loaded beside this one. Their entities are not counted.
