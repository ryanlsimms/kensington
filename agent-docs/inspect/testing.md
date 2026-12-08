# Inspect in automated tests

> Use this file to use inspect in Node or Playwright tests, including a DOM for Node tests, JSON keys, a clean-run check, `inspect.repeat()` in a test, and timer mocks, open handles, and network mocks. The summary format is in [start.md](start.md). Everything about `inspect.repeat()` is in [repeat.md](repeat.md).

For a local investigation, scope activation to the test command or a dedicated Playwright context. Use `KENSINGTON_INSPECT=1 node --test tests/foo-test.js` for a Node repro. If a suite asserts on Inspect reports, enable it in that suite's test configuration. See the [local debugging workflow](../inspect.md#local-debugging-workflow).

## A DOM in a Node test

Set the DOM globals, `MutationObserver` among them, before kensington is imported. Without `MutationObserver`, rendering a reactive tag throws `MutationObserver is not defined`. Put the setup in its own module and import it first.

```js
// dom-globals.js
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
const names = ['window', 'document', 'Node', 'Element', 'HTMLElement', 'Comment', 'Text', 'DocumentFragment',
  'MutationObserver', 'Event', 'CustomEvent', 'customElements', 'ShadowRoot'];
for (const name of names) {
  globalThis[name] = name === 'window' ? dom.window : dom.window[name];
}
```

```js
// dom-test.js. Run with KENSINGTON_INSPECT=1 node --test.
import './dom-globals.js'; // first, so the globals exist when kensington loads
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { applyPendingReactiveUpdates, signal, t } from 'kensington';
import { inspect } from 'kensington/inspect';

it('shows the new count', () => {
  const count = signal(0, 'count');
  document.body.append(t.p({ id: 'count' }, count).toElement());
  const since = inspect.checkpoint();
  count.set(1);
  applyPendingReactiveUpdates();
  assert.equal(document.querySelector('#count').textContent, '1');
  const data = JSON.parse(inspect({ since, format: 'json' }));
  assert.equal(data.error, undefined, data.error);
  assert.deepEqual(data.pageMismatches, []);
});
```

## In automated tests

Use `JSON.parse(inspect({ format: 'json' }))` to assert on the summary without matching prose. The `version` field is 1. Sections are always present, as empty arrays when there is nothing to report, so `assert.deepEqual(data.errors, [])` works. Match entities by `label` or `source`, never by `id`, because ids shift as code changes. Each call moves the baseline, like the text summary, so call it once before the scenario and once after. Set `KENSINGTON_INSPECT=1` before the test process starts, or open the page with `?__kensington_inspect__=1`. Omit `limit` for JSON summaries.

The top-level keys are `version`, `type` (`'summary'`), `tick`, `window` (`load` on the first summary, `last summary`, or `checkpoint`), `counts` (entities by kind, plus `pending`, the number of entities waiting for a flush), `runsSince`, `setsSince`, `noopSetsSince`, `countsSince` (`{ kind, before, now }` for each count that changed), and `otherRuntimes`, then the lists below. While inspect is off, and for every JSON summary call that fails, such as an expired `since` checkpoint, a wrong option, or `format: 'json'` combined with an option it does not take, the data has every summary field with `error`, every list empty, and the current tick and counts. Assert `assert.equal(data.error, undefined, data.error)` first, so a run with inspect off fails with the reason.

Every entity in the data is an object `{ ref, id, kind, label, source }`, with `label` and `source` null when it has none, as in `{ ref: 'signal#61', id: 61, kind: 'signal', label: 'total', source: 'src/cart.js:4:14' }`. This page calls that shape an entity. A value that is not known is `null`, never `''`, and a list with nothing in it is `[]`. `by` is always a list of the lines that wrote something, and a line where something was created is always `source`. `new` is true on an `errors`, `warnings`, `cycles`, `orphaned`, `noDependencies`, `stale`, or `pageMismatches` entry that arrived since the previous summary or the checkpoint. Kept string values over 200 characters are cut to 200.

The lists follow the text sections. Each entry below is an entity with the keys listed, unless it says otherwise.

- `runaway` entries add `burst`, `{ kind, perSecond, secondsAgo, source }`.
- `cycles` entries are `{ settled, new, steps }`, where each step is `{ effect, writes }`, two entities.
- `errors` entries add `message`, `tick`, `new`, `at`, `skippedWrites` (the entities the failing run did not write), `resolved`, `stopped`, `stoppedByError`, `replacedByLater`, `laterCleanOnLine`, and `thrownBy`. A resolved, stopped, or replaced error is history. One with `stoppedByError` stopped its effect on the first run and is current. One with `replacedByLater` also threw on its first run, but a later entity from the same line has replaced it and run cleanly. One with `laterCleanOnLine` is still current, and a later entity from the same line that did not replace it, such as a second card, ran cleanly. `thrownBy` is the entity that threw an error this one only let through, or null.
- `warnings` entries are `{ code, message, count, tick, lastTick, new, settled, entity, source, entityCount, entityIds }`. `entity` is the latest entity that raised it, or null. `source` is the line that raised it, or null. `entityCount` is the distinct entities from that line, and `entityIds` the first 20 ids.
- `noopSets` entries add `count`, `by`, and `advice`, which is `mutated`, `bug`, or `harmless`. JSON keeps the `harmless` ones that the text section leaves out.
- `noDependencies` entries add `new`, `readWithValue` (the entities its last run read with `.value`), `wrote` (the entities it set), `wroteOnce`, true when it read nothing and set a value once, and `stoppedSibling`, the stopped writer from the same line whose share was never undone, or null.
- `stoppedOnPage` entries add `element`, `reads` (the entity the binding shows, or null), and `tick`.
- `unread` entries add `sets` and `lostReader`, `{ type, ref, id, kind, label, source, branch, writer, perSecond }` with type `'dropped'`, `'stopped'`, or `'leftPage'`, or null. `branch` is true when the reader still reads the signal whose change dropped it. `leftPage` is a binding stopped when its element left the page while the signal is still written, with `writer`, the line that writes it now, and `perSecond`, its writes per second, each null when not known.
- `pageMismatches` entries add `new`, `element`, `reads`, `behind`, `threw`, `error`, `written`, `current`, `writeRefused`, `shown`, and `shownAfterWrite`. It holds only bindings that missed a change, with `threw` when the last run threw, and bindings whose write did not take, with `writeRefused`, `shown`, and `shownAfterWrite`.
- `pageChanged` entries add `element`, `reads`, `removed`, `written`, `shown`, and `shownAfterWrite`.
- `churn` entries are `{ type, source, count, replaced, kept, lost, owner, fresh, tick, text }`, with type `churn` or `discarded`. `kept` is how many are still in memory, or null. A `discarded` entry names the set signal a rerun threw away in `lost`, an entity with `sets` and `value`, the computed that reran in `owner`, and the signal in its place in `fresh`. Each is null on a `churn` entry, and `replaced` may be null.
- `possibleProblems` lists the possible problems in the text order, each as `{ type, entity }`, `{ type, source }` for `churn`, or `{ type, name }` for `hydrationChanged` and `setBeforeDefine`.
- `pilingUp` entries are `{ kind, what, source, active, previous, types }`. `types` is the event types of a listener line.
- `repeatedInTick` entries add `count`, `tick`, `by`, `cycle` (the first effect of the cycle that wrote it, or null), and `activeListeners`, each `{ what, source, active }`.
- `hydrationChanged` entries are `{ name, element, from, to, tick, text }`.
- `setBeforeDefine` entries are `{ name, props, tick, binding, text }`. `binding` is a binding on or in the element, or null.
- `keyMoves` entries are the row's state signal with `key`, `from`, `to`, `tick`, `owner`, and `text`.
- `missedValueReads` entries are the reader with `read` (the entity it read with `.value`), `write` (the write after its run), and `text`.
- `asyncRaces` entries add `type`, `count`, `by`, `input`, `reader`, `from`, `control`, and `text`. `type` is `race` for writes after a newer input, `writeBack` for an older value written into a form control's signal, or `staleCopy` for a value copied before another signal changed. `input`, `reader`, `from`, and `control` are entities or null. `text` is always set.
- `sets` entries add `count`, `perSecond`, and `recent`, the latest writes, each `{ write, tick, value, by, earlier }` with `earlier: true` when it came before the window. In Node a value that is a Proxy prints as `Proxy`, or `[Proxy]` in a listing, and inspect never runs its traps. A value that throws when read prints as `Unreadable`.
- `orphaned` entries add `new`, `readsNothing`, and `wrote`.
- `stale` entries add `new`.
- `pendingEntities` entries are `{ group, entity }`, the entities waiting for the next flush.
- `leaks` entries are `{ type: 'detached', ref, id, kind, label, source }`, or `{ type: 'growth', kind, grewBy, created, stopped, source, sourceCount, sources }`.
- `hot` entries add `runs`, `timeMs`, `wasted`, and `stopped`.
- `otherRuntimes` lists other kensington runtimes loaded beside this one, such as `[{ format: 'cjs' }]`. Their entities are not in the data.

Errors and warnings are kept for the life of the process, so a summary also lists ones that earlier tests caused. Each entry in `errors` and `warnings` has `new: true` when it arrived since the previous summary or the checkpoint passed as `since`. Filter on it to check one scenario. The text summary shows the same thing as `warnings (7, 2 new, ...)` and a `new` marker at the start of each new line. Every entry is new in the first summary.

A clean-run check after a scenario.

```js
import { inspect } from 'kensington/inspect';

function inspectData() {
  return JSON.parse(inspect({ format: 'json' }));
}

it('mounting and unmounting the dialog leaves nothing behind', async () => {
  assert.equal(inspectData().error, undefined); // baseline, and inspect is on
  for (let i = 0; i < 5; i++) {
    mountDialog();
    unmountDialog();
  }
  await Promise.resolve(); // let the removal observer process the unmounts
  const data = inspectData();
  assert.deepEqual(data.errors.filter(entry => entry.new && !entry.resolved && !entry.stopped), []);
  assert.deepEqual(data.warnings.filter(entry => entry.new && !entry.settled), []);
  assert.deepEqual(data.cycles.filter(cycle => cycle.new && !cycle.settled), []);
  assert.deepEqual(data.pageMismatches, []);
  assert.deepEqual(data.leaks, []);
  // A binding never on the page counts as a leak on the second summary that sees it detached.
  const confirmation = inspectData();
  assert.deepEqual(confirmation.leaks.filter(entry => entry.type === 'detached'), []);
});
```

- Take the baseline inside each test, as above, not in `before()` or `beforeAll()`. Test runners start synchronous tests one after another in the same task, so a baseline that spans several tests reports their writes as `repeatedInTick`.
- Drop `!entry.resolved && !entry.stopped` to fail on any error the scenario raised, even one the app recovered from.
- Do not assert that `possibleProblems` is empty. Its entries are leads, and a busy test can raise one without a bug. Log it instead, or assert on one type you expect to stay empty, such as `repeatedInTick` for a scenario with one write per action.
- Warnings such as `dropped-dependency` and `set-type-changed` appear only while inspect is on, so the check above is where they fail a test.
- `leaks` reports effect and binding growth between two summaries, so a component that starts effects on mount and never stops them fails the last assertion. Growth of one is listed only when the window before grew too, from the same line, so mount it twice or check the second window to catch a single leaked effect. Signals are freed by garbage collection, so their counts are not checked.
- With jsdom or happy-dom assigned as globals in Node, `window` is not `globalThis`, so only listeners added on `globalThis` and `document` are seen.
- Bindings inside a `<template>` on the page are not leaks.
- A first-run error from a deleted row or removed element is shown only in its window.
- When `otherRuntimes` is not empty, part of the app runs in another copy of kensington, such as a CommonJS one, and the data does not cover it.
- The warning that the inspect module is not loaded is skipped under node --test, jest, vitest, and bun test. A process a test spawns, such as a dev server, still gets it, even though it inherits the runner's environment variables.
- In CI, add `KENSINGTON_INSPECT_QUIET=1` to silence the notice that inspect is on and the module and slim warnings. Runtime warnings still print.
- `node --test` passes the environment to every test file, so `KENSINGTON_INSPECT=1 node --test` is enough. Other runners must set the variable before kensington is imported. Set it in the shell that starts the runner. In Vitest, `test.env` in the config also works. In Jest, a file listed in `setupFiles` also works, because it runs before each test file. Setting it inside a test file is too late, because imports run first.

## Repeat an action in a test

`inspect.repeat()` runs an action again and again and reports what it leaves behind. Assert on its JSON.

```js
it('adding and removing a row leaks nothing', async () => {
  const data = JSON.parse(await inspect.repeat(() => {
    addRow();
    removeLastRow();
  }, { format: 'json' }));
  assert.equal(data.error, undefined, data.error);
  assert.equal(data.enough, true);
  assert.deepEqual([...data.grown, ...data.partial, ...data.late], []);
});
```

Under fake timers, an action that awaits a faked timer must advance the clock itself, as in `mock.timers.tick(ms)`, or the run ends at its time limit, 5 seconds by default. Give the test a timeout above 5 seconds, as in `it(name, fn, 15000)`, or the runner stops it before the repeat can report. See [repeat.md](repeat.md#fake-timers).

- A fake clock installed before kensington loads that also replaces `node:timers`, such as sinon's `FakeTimers.install()` or Node's `mock.timers.enable()`, does not hold inspect's own timers. Ticks close and `inspect.repeat()` finishes.
- Jest's `fakeTimers` config keeps the fake clock's marker on `setTimeout`, so `waitFor` from Testing Library still sees jest's fake timers.
- A jest, vitest, node:test, sinon, jasmine, or testdouble.js mock, spy, or stub on `setTimeout`, `clearTimeout`, or `clearInterval` is left alone during `inspect.repeat()`, so it records only the action's own calls. The report then says that pending timers were not counted, and the JSON has `timersMocked: true`.
- A fake clock installed after kensington loads, including Playwright's `page.clock.install()`, still has its intervals counted.
- Kensington's own timers, such as the live client's reconnect and the custom element `prop` retry, run on a fake clock installed after kensington loads, with inspect on as with it off, and on the restored timers once it is removed.
- An interval a fake clock drops without clearing, as `mock.timers.reset()`, `clock.reset()`, `clock.uninstall()`, or `jest.useRealTimers()` do, stops counting as active, and inspect keeps none of its callbacks alive.
- When a fake clock installed before kensington loaded is removed, as with `clock.uninstall()` or `jest.useRealTimers()`, including under `jest-environment-jsdom`, inspect follows the restored timers again, and kensington's own timers use the restored global.
- A synchronous fake tick, as in `clock.tick(300)`, runs timer callbacks inside the test. A write the test makes after the tick returns counts as the test's own, not as the timer's, so it is not reported as a slow response or a stale copy.

## Timer mocks, open handles, and network mocks

- A jest, vitest, sinon, jasmine, or testdouble.js mock, spy, or stub on a global timer set before kensington loads, such as jest's legacy fake timers with `enableGlobally` or `jest.spyOn(global, 'setTimeout')` in a setup file, is left as it is, so the test still sees its own callbacks. Inspect does not follow those callbacks, so writes inside them are not split into ticks.
- With `@sinonjs/fake-timers` installed before kensington loads, a Node process waits while the fake clock replaces `node:timers`, and connects to kensington-inspect within about a second of it being removed.
- `@sinonjs/fake-timers`' default `install()` also fakes `process.nextTick`, which stalls Node's http and so the bridge's answer. Pass `toFake` without `nextTick`, or a list of timer names.
- A Playwright `page.clock` installed before the page loads does not hold up inspect, which uses the real timers Playwright keeps.
- `jest --detectOpenHandles` lists the bridge connection, an `HTTPCLIENTREQUEST` from `bridge-client.js`, while kensington-inspect runs. It never keeps the process alive. Stop the bridge or run without `KENSINGTON_INSPECT` when looking for open handles.
- MSW or nock set to fail on unhandled requests can report the bridge client's requests to `127.0.0.1` on the inspect port. A browser page under MSW sees only its reply POSTs there, since the WebSocket is not a fetch. Allow that host and port, or stop the bridge.
- With the bridge running, a page still reaches Playwright's `networkidle`, because Playwright does not count the WebSocket as network activity.

## Labels and listings

Rows that `mapWithKey` makes are labeled `item <key>` for the per-row signal and `row <key>` for the per-row computed. Reactive `t.literal(signal)` and `t.inlineComment(signal)` effects show in lookups and in hot as `effect#N "literal" #comment [(literal)] <line>` and `effect#N "inlineComment" #comment [(comment)] <line>`.

`kind: 'unused'` lists signals that were set but never subscribed to, plus computeds and effects with no dependencies. Treat it as a list of questions. Some of that state is intentional.

A binding's line ends with `reads=computed#8(deps=0, app.js:19:20)`, which names the signal or computed the element shows and how many things that one depends on.
