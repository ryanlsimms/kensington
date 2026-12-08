// Run with KENSINGTON_INSPECT=1 (see the test-inspect script).
//
// The summary that a plain inspect() prints, section by section. The first describe runs first
// in this process, since it expects one error at most and a drill-down hint with nothing hot,
// failing, or pending yet. inspect-rounds-test.js stays a separate file for the same reason. Its
// errors test expects its effect to be the first one that ever threw.
// Tests here share inspect state, so every signal has its own label and each window starts with
// inspect() or a checkpoint. A finding that is only true on the first summary runs in a fresh process.
// Named function expressions give effects and computeds the labels these tests assert on.
/* eslint-disable prefer-arrow-callback */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { applyPendingReactiveUpdates, computed, effect, signal, t } from 'kensington';
import { inspect } from 'kensington/inspect';
import { _internalEffect } from 'kensington/reactive';

import {
  captureAsyncErrors,
  labels,
  muted,
  nextTask,
  rowWith,
  runFresh,
  stopWatched,
  summaryData,
  watch,
} from './helpers/inspect.js';

function unreadLine(text, label) {
  return rowWith(text, line => line.includes(`"${label}"`) && line.includes('while nothing was subscribed'));
}

function burn(ms) {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    // Busy wait so the run has a measurable duration.
  }
}

function order(text, names) {
  return names.map(name => text.indexOf(`"${name}"`));
}

describe('inspect summary', () => {
  afterEach(stopWatched);

  it('prints counts and a drill-down hint, and omits empty sections', () => {
    const s = signal(0);
    watch(() => { s.get(); });
    const text = inspect();
    assert.match(text, /signals=\d+ computeds=\d+ effects=\d+ bindings=\d+ pending=0/);
    // Nothing is hot, failing, or pending, so no entity id is suggested.
    assert.match(text, /drill down {2}inspect\('label, path, or value'\) {2}inspect\(\{ sort: 'time' \}\)/);
    assert.doesNotMatch(text, /\nerrors \(/);
    assert.doesNotMatch(text, /\npending \(/);
  });

  it('reports an effect that threw, with its source and message', async () => {
    const trigger = signal(0);
    // Made here rather than through watch(), so its source is this file and not the helper.
    const handle = effect(function failsOnTwo() {
      if (trigger.get() === 2) { throw new TypeError('summary boom'); }
    });
    const errors = await captureAsyncErrors(() => {
      trigger.set(2);
      applyPendingReactiveUpdates();
    });
    assert.equal(errors.length, 1);
    const text = inspect();
    assert.match(text, /errors \(1(?:, \d+ new)?\)\n {2}(?:new {2})?effect#\d+ "failsOnTwo" tests\/esm\/inspect-summary-test\.js:\d+:\d+ {2}TypeError: summary boom/);
    assert.match(inspect('failsOnTwo'), /last error {2}TypeError: summary boom {2}tick=\d+/);
    handle.stop();
  });

  it('records runtime warnings with their code and entity', () => {
    const loop = signal(0);
    const originalError = console.error;
    console.error = () => {};
    try {
      watch(function readsAndWrites() { loop.set(loop.get() + 1); }).stop();
    } finally {
      console.error = originalError;
    }
    const text = inspect();
    assert.match(text, /warnings \(\d+(?:, \d+ new)?, last 50 kept\)/);
    assert.match(text, /set-in-effect {2}effect#\d+ "readsAndWrites"/);
  });

  it('lists pending work until it is applied', () => {
    const s = signal(0);
    watch(function pendingReader() { s.get(); });
    s.set(1);
    assert.match(inspect(), /pending \(1\)\n {2}user effect#\d+ "pendingReader"/);
    applyPendingReactiveUpdates();
    assert.doesNotMatch(inspect(), /\npending \(/);
  });

  it('keeps a sleeping computed out of the summary but explains it in the detail view', () => {
    const base = signal(1);
    const sleepy = computed(function sleepyDouble() { return base.get() * 2; });
    const handle = watch(() => { sleepy.get(); });
    handle.stop();
    applyPendingReactiveUpdates();
    base.set(5);
    // Sleeping is normal for a computed that lost its subscribers, so it is not a summary section.
    assert.doesNotMatch(inspect(), /\nstale \(/);
    assert.match(inspect(sleepy), /value {2}2\n {2}stale {2}sleeping, value may be out of date/);
    assert.match(inspect({ kind: 'computed', limit: 0 }), /"sleepyDouble"[^\n]*stale=sleeping/);
  });

  it('truncates long sections and says how many were omitted', () => {
    for (let i = 0; i < 5; i++) {
      watch(() => {});
    }
    const text = inspect({ kind: 'effect', limit: 2 });
    assert.match(text, /\d+ more omitted\. Pass \{ limit: 0 \} for all\./);
    assert.doesNotMatch(inspect({ kind: 'effect', limit: 0 }), /more omitted/);
  });

  it('matches a query by exact label, label substring, and source path', () => {
    signal(0, 'summaryQueryAlpha');
    signal(0, 'summaryQueryAlphaBeta');
    assert.match(inspect('summaryQueryAlpha'), /^signal#\d+ "summaryQueryAlpha" /);
    assert.match(inspect('summaryQueryAlphaB'), /^signal#\d+ "summaryQueryAlphaBeta" /);
    assert.match(inspect('QueryAlpha'), /^matches for "QueryAlpha", since (?:load|last summary) \(2\)/);
    assert.match(inspect('inspect-summary-test'), /^matches for "inspect-summary-test", since (?:load|last summary) \(\d+\)/);
    assert.match(inspect('no-such-thing-anywhere'), /nothing matches "no-such-thing-anywhere"/);
  });

  it('lists as many query matches as a limit allows', () => {
    for (let i = 0; i < 3; i++) {
      signal(0, `summaryQueryLimit${i}`);
    }
    const limited = inspect('summaryQueryLimit', { limit: 1 });
    assert.match(limited, /^matches for "summaryQueryLimit", since (?:load|last summary) \(3\)/);
    assert.match(limited, /2 more omitted\. Pass \{ limit: 0 \} for all\./);
    assert.doesNotMatch(inspect('summaryQueryLimit', { limit: 0 }), /more omitted/);
    assert.equal(inspect('summaryQueryLimit'), inspect('summaryQueryLimit', {}));
  });
});

describe('inspect summary for harder symptoms', () => {
  it('lists the signals set since the last summary with the line that set them, newest first', () => {
    const query = signal('', 'hardQuery');
    const results = signal([], 'hardResults');
    inspect();
    query.set('d');
    query.set('dune');
    results.set(['Dune']);
    results.set(['Dune', 'Gilead']);
    const text = inspect();
    const section = /\nsets since last summary \(2, newest first\)\n(.*\n {4}.*)\n(.*\n {4}.*)(?:\n|$)/.exec(text);
    assert.ok(section !== null, text);
    assert.match(section[1], /^ {2}signal#\d+ "hardResults" .* set 2 times\n {4}last 2 {2}write \d+ \["Dune"\] by .*inspect-summary-test\.js:\d+:\d+, write \d+ \["Dune", "Gilead"\]/);
    assert.match(section[2], /^ {2}signal#\d+ "hardQuery" .* set 2 times\n {4}last 2 {2}write \d+ "d" by .*, write \d+ "dune"/);
    assert.match(inspect('hardQuery'), /recent sets, oldest first\n {4}write \d+ "d" by .*inspect-summary-test\.js:\d+:\d+ {2}tick=\d+/);
  });

  it('warns when a signal changes type, as a number id set from dataset does', () => {
    const selected = signal(null, 'hardSelected');
    selected.set(101);
    selected.set('102');
    assert.match(inspect(), /set-type-changed {2}signal#\d+ "hardSelected" [^\n]*\n {4}A signal changed type, .*\(number to string \("102"\)\)/);
  });

  it('does not warn about a signal that starts as null and becomes a value', () => {
    const picked = signal(null, 'hardPicked');
    picked.set('a');
    picked.set(null);
    picked.set('b');
    assert.doesNotMatch(inspect(), /set-type-changed {2}signal#\d+ "hardPicked"/);
  });

  it('warns when a computed stops reading the signal that triggered it', () => {
    const rates = signal({ EUR: 0.9 }, 'hardRates');
    const currency = signal('EUR', 'hardCurrency');
    let cached = null;
    function rateFor(code) {
      if (cached === null) {
        cached = rates.get();
      }
      return cached[code];
    }
    const price = computed(function hardPrice() { return 10 * rateFor(currency.get()); });
    effect(function hardPriceReader() { price.get(); });
    rates.set({ EUR: 0.95 });
    applyPendingReactiveUpdates();
    assert.match(inspect(), /dropped-dependency {2}computed#\d+ "hardPrice" [^\n]*\n {4}Reran after a signal changed but did not read it, so it stopped updating\.\n {4}A value cached outside the callback is the usual cause \(dropped signal#\d+\)/);
  });

  it('does not warn about a branch that drops a signal while reading one that changed', () => {
    const loading = signal(false, 'hardLoading');
    const items = signal([1, 2], 'hardItems');
    const label = computed(function hardLabel() {
      if (loading.get()) {
        return 'Loading';
      }
      return `${items.get().length} items`;
    });
    effect(function hardLabelReader() { label.get(); });
    loading.set(true);
    items.set([]);
    applyPendingReactiveUpdates();
    assert.doesNotMatch(inspect(), /dropped-dependency {2}computed#\d+ "hardLabel"/);
  });

  it('marks the warnings and errors that arrived since the last summary', async () => {
    const before = signal(null, 'hardOld');
    before.set(1);
    before.set('1');
    inspect();
    const after = signal(null, 'hardNew');
    after.set(2);
    after.set('2');
    const text = inspect();
    assert.match(text, /\nwarnings \(\d+, 1 new, last 50 kept\)\n/);
    assert.match(text, /\n {2}new {2}set-type-changed {2}signal#\d+ "hardNew"/);
    assert.match(text, /\n {2}set-type-changed {2}signal#\d+ "hardOld"/);

    const items = signal([{ name: 'a' }], 'hardItems2');
    const failing = effect(function hardFailing() { items.get()[0].name; });
    const original = globalThis.queueMicrotask;
    globalThis.queueMicrotask = task => original(() => {
      try { task(); } catch { /* the effect error is rethrown on a microtask */ }
    });
    try {
      items.set([]);
      applyPendingReactiveUpdates();
      await Promise.resolve();
    } finally {
      globalThis.queueMicrotask = original;
    }
    const data = JSON.parse(inspect({ format: 'json' }));
    failing.stop();
    assert.deepEqual(data.warnings.filter(warning => warning.new), []);
    assert.deepEqual(data.errors.filter(error => error.new).map(error => error.label), ['hardFailing']);
    assert.ok(data.warnings.some(warning => warning.entity?.label === 'hardNew' && warning.new === false));
  });
});

describe('inspect unused state', () => {
  it('lists set-but-never-subscribed signals and zero-dependency computeds and effects', () => {
    const neverRead = signal(0, 'unusedNeverRead');
    neverRead.set(1);

    const neverSet = signal(0, 'unusedNeverSet');

    const releasedOnce = signal(0, 'unusedReleased');
    const reader = effect(() => { releasedOnce.get(); });
    reader.stop();
    releasedOnce.set(1);

    const constant = computed(function unusedConstant() { return 42; });
    const derived = computed(function unusedDerived() { return releasedOnce.get(); });
    const idle = effect(function unusedIdleEffect() {});
    const busy = effect(function unusedBusyEffect() { releasedOnce.get(); });
    applyPendingReactiveUpdates();

    const text = inspect({ kind: 'unused', limit: 0 });
    assert.match(text, /^unused, since (?:load|last summary) \(\d+\)/);
    assert.match(text, /"unusedNeverRead"/);
    assert.match(text, /"unusedConstant"/);
    assert.match(text, /"unusedIdleEffect"/);
    // Never written, so there is nothing wasted to report.
    assert.doesNotMatch(text, /"unusedNeverSet"/);
    // Subscribed once and later released still counts as used.
    assert.doesNotMatch(text, /"unusedReleased"/);
    assert.doesNotMatch(text, /"unusedDerived"/);
    assert.doesNotMatch(text, /"unusedBusyEffect"/);

    assert.ok(neverSet && constant && derived);
    idle.stop();
    busy.stop();
  });
});

describe('inspect performance views', () => {
  it('ranks by time, counts fanout, and counts same-value recomputes', () => {
    const tick = signal(0);
    const wide = signal(0, 'perfWide');
    const narrow = signal(0, 'perfNarrow');

    const slow = effect(function perfSlow() { tick.get(); burn(8); });
    const fast = effect(function perfFast() { tick.get(); wide.get(); narrow.get(); });
    const extra = effect(function perfExtra() { wide.get(); });
    const parity = computed(function perfParity() { return tick.get() >= 0; });
    const keepAwake = effect(function perfKeepAwake() { parity.get(); wide.get(); });

    inspect();
    for (let i = 1; i <= 4; i++) {
      tick.set(i);
      applyPendingReactiveUpdates();
    }
    for (let i = 1; i <= 6; i++) {
      wide.set(i);
      applyPendingReactiveUpdates();
    }
    narrow.set(1);
    applyPendingReactiveUpdates();

    const byTime = inspect({ sort: 'time' });
    assert.match(byTime, /by time, since last summary/);
    const [slowAt, fastAt] = order(byTime, ['perfSlow', 'perfFast']);
    assert.ok(slowAt !== -1 && slowAt < fastAt, 'the slow effect ranks first by time');
    assert.doesNotMatch(byTime, /signal#/);

    assert.match(byTime, /"perfFast"[^\n]*runs=12\(\+11\)/);

    assert.match(inspect({ kind: 'signal', limit: 0 }), /"perfWide"[^\n]*sets=6\(\+6\)[^\n]*fanout=18/);

    // perfParity returned true on every one of its four reruns.
    assert.match(inspect(parity), /runs=5 [^\n]*wastedReruns=4\/4/);

    const summary = inspect();
    assert.match(summary, /hot since last summary \(top 3 by time\)\n {2}effect#\d+ "perfSlow"/);

    for (const handle of [slow, fast, extra, keepAwake]) { handle.stop(); }
  });
});

describe('inspect scheduler view', () => {
  it('splits pending work into user and internal, before and after applying updates', () => {
    const source = signal(0);
    const user = effect(function schedulerUser() { source.get(); });
    const internal = _internalEffect(function schedulerInternal() { source.get(); });
    applyPendingReactiveUpdates();
    assert.match(inspect(), / pending=0\n/);

    source.set(1);
    const queued = inspect();
    assert.match(queued, / pending=2\n/);
    assert.match(queued, /pending \(2\)/);
    assert.match(queued, /\n {2}user effect#\d+ "schedulerUser"/);
    assert.match(queued, /\n {2}internal effect#\d+ "schedulerInternal"/);

    applyPendingReactiveUpdates();
    const drained = inspect();
    assert.match(drained, / pending=0\n/);
    assert.doesNotMatch(drained, /\npending \(/);

    user.stop();
    internal.stop();
  });
});

describe('inspect runaway detection', () => {
  it('flags a signal and an effect that burst, and names the code that sets the signal', () => {
    const spinning = signal(0, 'runawaySpinning');
    const derived = computed(function runawayDerived() { return spinning.get() * 2; });
    const reader = effect(function runawayReader() { spinning.get(); derived.get(); });
    inspect();
    function driveFromHere(value) { spinning.set(value); }
    for (let i = 1; i <= 700; i++) {
      driveFromHere(i);
      applyPendingReactiveUpdates();
    }

    const text = inspect();
    assert.match(text, /\nrunaway \(\d+\)/);
    assert.match(text, /signal#\d+ "runawaySpinning"[^\n]*set about \d+ per second, \d+s ago {2}setter tests\/esm\/inspect-summary-test\.js:\d+:\d+/);
    assert.match(text, /effect#\d+ "runawayReader"[^\n]*ran about \d+ per second/);
    // A computed is set by the runtime each time it recomputes, so only its run rate is reported.
    assert.doesNotMatch(text, /(computed|transform)#\d+[^\n]*set about/);
    assert.match(text, /warnings \(\d+(?:, \d+ new)?, last 50 kept\)[\s\S]*runaway-signal {2}signal#\d+ "runawaySpinning"/);
    assert.match(text, /runaway-effect {2}effect#\d+ "runawayReader"/);
    // The first thing to explain is the entity that is running away fastest, the first runaway row.
    // Which of the three is fastest depends on timing, so the row decides.
    const leadId = Number(/\nrunaway \(\d+\)\n {2}\w+#(\d+) /.exec(text)?.[1]);
    const ids = ['runawaySpinning', 'runawayDerived', 'runawayReader']
      .map(label => Number(new RegExp(`#(\\d+) "${label}"`).exec(text)?.[1]));
    assert.ok(ids.includes(leadId), `${leadId} is not one of ${ids}`);
    assert.match(text, new RegExp(`\\ndrill down {2}inspect\\.why\\(${leadId}\\)(?: |$)`));

    const detail = inspect(spinning);
    assert.match(detail, /runaway {2}was set in bursts of 256 or more per second/);
    assert.match(detail, /latest setter, captured during the burst\n(?:[^\n]*\n)*? {4}at driveFromHere/);
    reader.stop();
  });

  it('does not flag steady, modest activity', () => {
    const calm = signal(0, 'runawayCalm');
    const reader = effect(function runawayCalmReader() { calm.get(); });
    inspect();
    for (let i = 1; i <= 100; i++) {
      calm.set(i);
      applyPendingReactiveUpdates();
    }
    // The loop in the previous test is still flagged. Only the calm pair must be absent.
    const section = /\nrunaway \(\d+\)\n((?: {2}.*\n?)*)/.exec(inspect())?.[1] ?? '';
    assert.doesNotMatch(section, /runawayCalm/);
    reader.stop();
  });

  it('counts sets that arrive from the live transport separately', () => {
    const live = signal(0, 'runawayRemote');
    live.set(1);
    live._setFromRemote(2);
    live._setFromRemote(3);
    assert.match(inspect(live), /sets=3 remote=2 everSubscribed=false/);
    assert.match(inspect({ kind: 'signal', limit: 0 }), /"runawayRemote"[^\n]*sets=3[^\n]*remote=2/);
  });
});

describe('inspect on correct apps, summary', () => {
  it('counts runs +N for live entities and for stopped ones that were live in the window or made in it', () => {
    const early = signal(0, 'quietEarlyValue');
    const stoppedEarly = effect(function quietStoppedEarly() { early.get(); });
    for (let i = 1; i <= 10; i++) {
      early.set(i);
      applyPendingReactiveUpdates();
    }
    const value = signal(0, 'quietBusyValue');
    const liveAtStart = effect(function quietLiveAtStart() { value.get(); });
    // A checkpoint that saw them live keeps their counters after they stop.
    inspect.checkpoint();
    stoppedEarly.stop();
    inspect();
    const busy = effect(function quietBusy() { value.get(); });
    for (let i = 1; i <= 5; i++) {
      value.set(i);
      applyPendingReactiveUpdates();
    }
    liveAtStart.stop();
    busy.stop();
    // Five runs of the one live when the window began, and the first run plus five of the one made
    // in it. Both are stopped now. The 11 runs of the one stopped before the window are not counted.
    assert.match(inspect().split('\n')[2], /^since last summary {2}[^\n]* runs=\+11 /);
    // Both stopped before this window began, so neither counts in it.
    assert.equal(summaryData().runsSince, 0);
  });

  it('says a set but unread signal may be read only on another branch', () => {
    const open = signal(true, 'quietBranchOpen');
    const query = signal('', 'quietBranchQuery');
    const reader = effect(function quietSearchWhenOpen() {
      if (open.get()) {
        query.get();
      }
    });
    open.set(false);
    applyPendingReactiveUpdates();
    inspect();
    query.set('a');
    query.set('ab');
    applyPendingReactiveUpdates();
    const line = unreadLine(inspect(), 'quietBranchQuery');
    assert.ok(line);
    // The reader it lost is named. It still reads the condition that flipped, so it took another
    // branch, which is normal for a hidden view, and no fix is advised.
    assert.match(line, /effect#\d+ "quietSearchWhenOpen" stopped reading it on its latest run, after signal#\d+ "quietBranchOpen" changed, and still reads that signal, so it took another branch\.\n {4}That is normal for data that only a hidden view/);
    assert.doesNotMatch(line, /rather than caching it/);
    reader.stop();
  });

  it('names a stopped reader and where it was stopped for a set but unread signal', () => {
    const name = signal('Untitled', 'quietStoppedName');
    const reader = effect(function quietStoppedTitle() { name.get(); });
    reader.stop();
    inspect();
    const since = inspect.checkpoint();
    name.set('Report');
    const line = unreadLine(inspect(), 'quietStoppedName');
    assert.match(line, /effect#\d+ "quietStoppedTitle", which read it, was stopped in tick \d+, from .*inspect-summary-test\.js:\d+:\d+/);
    const data = summaryData({ since });
    const unread = data.unread.map(({ label, sets, lostReader }) => {
      const { type, branch, writer } = lostReader ?? {};
      return { label, sets, lostReader: { type, label: lostReader?.label, branch, writer } };
    });
    assert.deepEqual(unread, [{
      label: 'quietStoppedName',
      sets: 1,
      lostReader: { type: 'stopped', label: 'quietStoppedTitle', branch: false, writer: null },
    }]);
  });

  it('says a set but unread signal with no known reader may be read only on another branch', () => {
    const query = signal('', 'quietNoReaderQuery');
    const reader = effect(function quietNoReader() { query.get(); });
    applyPendingReactiveUpdates();
    // Collected readers leave nothing to name, as a paused one that reads it again would.
    reader.pause();
    inspect();
    query.set('a');
    const line = unreadLine(inspect(), 'quietNoReaderQuery');
    assert.ok(line);
    assert.match(line, /What read it was stopped, paused, or reads it only on another branch/);
    reader.stop();
  });

  it('counts noop sets per window', () => {
    const open = signal(false, 'quietDialogOpen');
    const reader = effect(function quietRenderDialog() { open.get(); });
    function onEscape() { open.set(false); }
    onEscape();
    assert.ok(labels(summaryData().noopSets).includes('quietDialogOpen'));
    assert.ok(!labels(summaryData().noopSets).includes('quietDialogOpen'));
    reader.stop();
  });

  it('does not count writes from before the baseline toward several sets in one tick', () => {
    const count = signal(0, 'quietTickCount');
    count.set(1);
    count.set(2);
    count.set(3);
    inspect();
    count.set(4);
    const data = summaryData();
    assert.equal(data.sets.find(item => item.label === 'quietTickCount')?.count, 1);
    assert.ok(!labels(data.repeatedInTick).includes('quietTickCount'));
    count.set(5);
    count.set(6);
    const since = inspect.checkpoint();
    count.set(7);
    assert.ok(!labels(summaryData({ since }).repeatedInTick).includes('quietTickCount'));
  });

  it('does not list a write made before the throw as skipped', async () => {
    const input = signal(0, 'quietSkipInput');
    const out = signal(0, 'quietSkipOut');
    const handle = effect(function quietSkipSync() {
      const v = input.get();
      out.set(v * 2);
      if (v === 2) {
        throw new Error('quiet boom');
      }
    });
    const errors = await captureAsyncErrors(() => {
      input.set(2);
      try {
        applyPendingReactiveUpdates();
      } catch {
        // Some paths rethrow synchronously.
      }
    });
    assert.ok(errors.length <= 1);
    assert.equal(out.value, 4);
    const error = summaryData().errors.find(item => item.label === 'quietSkipSync');
    assert.ok(error);
    assert.deepEqual(error.skippedWrites, []);
    handle.stop();
  });

  it('drops an error from the summary once the effect has run cleanly in an earlier window', async () => {
    const input = signal(0, 'quietRecoverInput');
    const out = signal(0, 'quietRecoverOut');
    const handle = effect(function quietRecover() {
      const v = input.get();
      if (v === 2) {
        throw new Error('quiet recover boom');
      }
      out.set(v * 2);
    });
    await captureAsyncErrors(() => {
      input.set(2);
      try {
        applyPendingReactiveUpdates();
      } catch {
        // Some paths rethrow synchronously.
      }
    });
    inspect();
    input.set(3);
    applyPendingReactiveUpdates();
    assert.equal(out.value, 6);
    const data = summaryData();
    assert.ok(!labels(data.errors).includes('quietRecover'));
    assert.doesNotMatch(inspect(), /quiet recover boom/);
    handle.stop();
  });

  it('shows a runaway burst only in the window it happened in', () => {
    const progress = signal(0, 'quietProgress');
    for (let i = 0; i < 600; i++) {
      progress.set(i + 1);
    }
    assert.ok(labels(summaryData().runaway).includes('quietProgress'));
    const since = inspect.checkpoint();
    const other = signal(0, 'quietRunawayOther');
    const reader = effect(function quietRunawayReader() { other.get(); });
    other.set(1);
    applyPendingReactiveUpdates();
    const checkpointData = summaryData({ since });
    assert.ok(!labels(checkpointData.runaway).includes('quietProgress'));
    assert.doesNotMatch(inspect({ since }), /\nrunaway \(/);
    assert.ok(!labels(summaryData().runaway).includes('quietProgress'));
    reader.stop();
  });

  it('measures a rate over the time the signal existed', () => {
    const output = runFresh(`
      let now = 1000;
      performance.now = () => now;
      const { signal } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      inspect();
      now += 5000;
      const clock = signal(0, 'quietRateClock');
      for (let i = 0; i < 25; i++) {
        now += 200;
        clock.set(clock.value + 1);
      }
      inspect();
      for (let i = 0; i < 50; i++) {
        now += 200;
        clock.set(clock.value + 1);
      }
      process.stdout.write(inspect({ format: 'json' }));
    `);
    const data = JSON.parse(output.slice(output.indexOf('{')));
    assert.equal(data.sets.find(item => item.label === 'quietRateClock')?.perSecond, 5);
  });

  it('does not call per-row signals churn when no earlier signal from that line went away', () => {
    const todos = signal([], 'quietChurnTodos');
    function addTodo(text) {
      const done = signal(false);
      todos.set([...todos.value, { text, done }]);
    }
    const reader = effect(function quietChurnRender() {
      for (const todo of todos.get()) {
        todo.done.get();
      }
    });
    addTodo('a');
    applyPendingReactiveUpdates();
    inspect();
    addTodo('b');
    addTodo('c');
    addTodo('d');
    applyPendingReactiveUpdates();
    const churn = summaryData().leaks.filter(item => item.type === 'churn');
    assert.deepEqual(churn, []);
    reader.stop();
  });

  it('does not report timers piling up on the first summary', () => {
    const output = runFresh(`
      import { signal } from 'kensington';
      import { inspect } from 'kensington/inspect';
      function poller(name) {
        const s = signal(0, name);
        return setInterval(() => { s.set(s.value + 1); }, 60000);
      }
      const ids = [poller('quietStock'), poller('quietWeather')];
      const first = JSON.parse(inspect({ format: 'json' }));
      const second = JSON.parse(inspect({ format: 'json' }));
      for (const id of ids) {
        clearInterval(id);
      }
      process.stdout.write(JSON.stringify([first.pilingUp.length, second.pilingUp.length]));
    `);
    assert.deepEqual(JSON.parse(output.slice(output.indexOf('['))), [0, 0]);
  });

  it('does not call a signal read through a lazy computed set but unread', () => {
    const price = signal(1, 'quietLazyPrice');
    const total = computed(function quietLazyTotal() { return price.get() * 2; });
    assert.equal(total.get(), 2);
    inspect();
    price.set(5);
    assert.equal(total.get(), 10);
    assert.ok(!labels(summaryData().unread).includes('quietLazyPrice'));
  });

  it('marks a guarded clamp as a settled cycle', () => {
    const page = signal(1, 'quietPage');
    const rows = signal([], 'quietPageRows');
    const handle = muted(() => effect(function quietPaginate() {
      const p = page.get();
      if (p > 3) {
        page.set(3);
        return;
      }
      rows.set([`row ${p}`]);
    }));
    muted(() => {
      page.set(9);
      applyPendingReactiveUpdates();
      page.set(2);
      applyPendingReactiveUpdates();
    });
    const cycle = summaryData().cycles.find(item => item.steps.some(step => step.effect.label === 'quietPaginate'));
    assert.ok(cycle);
    assert.equal(cycle.settled, true);
    handle.stop();
  });

  it('says a paused reader may be why a signal is set but unread', () => {
    inspect();
    const later = signal(0, 'quietPausedRead');
    const reader = effect(function quietPausedReader() { later.get(); });
    reader.pause();
    later.set(1);
    const line = unreadLine(inspect(), 'quietPausedRead');
    assert.ok(line);
    assert.match(line, /stopped, paused, or reads it only on another branch/);
    reader.resume();
    applyPendingReactiveUpdates();
    reader.stop();
  });

  it('does not report set but unread on the first summary', () => {
    const output = runFresh(`
      import { applyPendingReactiveUpdates, effect, signal } from 'kensington';
      import { inspect } from 'kensington/inspect';
      const seen = signal(0, 'quietSeen');
      const reader = effect(function quietSeenReader() { seen.get(); });
      seen.set(1);
      applyPendingReactiveUpdates();
      seen.set(2);
      applyPendingReactiveUpdates();
      reader.stop();
      process.stdout.write(JSON.stringify(JSON.parse(inspect({ format: 'json' })).unread));
    `);
    assert.deepEqual(JSON.parse(output.slice(output.indexOf('['))), []);
  });

  it('starts a new tick at each explicit applyPendingReactiveUpdates()', () => {
    const count = signal(0, 'quietClickCount');
    const reader = effect(function quietClickRender() { count.get(); });
    function click() { count.set(count.value + 1); }
    inspect();
    for (let i = 0; i < 3; i++) {
      click();
      applyPendingReactiveUpdates();
    }
    const data = summaryData();
    assert.equal(data.sets.find(item => item.label === 'quietClickCount')?.count, 3);
    assert.ok(!labels(data.repeatedInTick).includes('quietClickCount'));
    reader.stop();
  });

  it('does not list an effect that has not run yet under no dependencies', () => {
    const value = signal(0, 'quietChildValue');
    const outer = signal(0, 'quietOuter');
    let inner;
    const parent = muted(() => effect(function quietParent() {
      if (outer.get() === 1 && inner === undefined) {
        inner = effect(function quietChild() { value.get(); });
      }
    }));
    muted(() => { outer.set(1); });
    assert.ok(!labels(summaryData().noDependencies).includes('quietChild'));
    muted(() => { applyPendingReactiveUpdates(); });
    assert.ok(!labels(summaryData().noDependencies).includes('quietChild'));
    inner?.stop();
    parent.stop();
  });
});

describe('inspect summary on correct apps, round two', () => {
  it('does not call a signal reset while its reader still existed set but unread', () => {
    const draft = signal('', 'quietResetDraft');
    const reader = effect(function quietResetField() { draft.get(); });
    draft.set('hello');
    applyPendingReactiveUpdates();
    inspect();
    // Closing the dialog resets the draft, which the field still reads, and then unmounts the field.
    draft.set('');
    applyPendingReactiveUpdates();
    reader.stop();
    assert.ok(!labels(summaryData().unread).includes('quietResetDraft'));
    // A new value set after the reader stopped is still listed.
    draft.set('again');
    assert.ok(labels(summaryData().unread).includes('quietResetDraft'));
  });

  it('does not call rows that a correct app adds and deletes churn, and says how effects grew', () => {
    const todos = [];
    function addTodo() {
      const done = signal(false);
      todos.push({ done, view: effect(function quietRowView() { done.get(); }) });
    }
    addTodo();
    addTodo();
    inspect();
    addTodo();
    addTodo();
    addTodo();
    todos.shift().view.stop();
    const text = inspect();
    assert.doesNotMatch(text, /none set yet/);
    assert.doesNotMatch(text, /possible problems/);
    assert.match(text, /effects grew by 2 since last summary\. 3 new ones active, 1 older one stopped\. \S+inspect-summary-test\.js:\d+:\d+ made all 3 new ones/);
    for (const todo of todos) {
      todo.view.stop();
    }
  });

  it('calls a cycle settled when one step stopped writing, and a set-in-effect warning settled the same way', () => {
    const quantity = signal(1, 'quietCycleQuantity');
    const total = signal(0, 'quietCycleTotal');
    const page = signal(1, 'quietClampPage');
    const rows = signal([], 'quietClampRows');
    const handles = muted(() => [
      effect(function quietComputeTotal() { total.set(quantity.get() * 2); }),
      effect(function quietClampQuantity() {
        if (total.get() > 10) {
          quantity.set(5);
        }
      }),
      effect(function quietPaginate() {
        const current = page.get();
        if (current > 3) {
          page.set(3);
          return;
        }
        rows.set([`row ${current}`]);
      }),
    ]);
    muted(() => {
      quantity.set(50);
      page.set(9);
      applyPendingReactiveUpdates();
    });
    quantity.set(2);
    page.set(2);
    applyPendingReactiveUpdates();
    const data = summaryData();
    const cycle = data.cycles.find(item => item.steps.some(step => step.effect.label === 'quietComputeTotal'));
    assert.equal(cycle?.settled, true);
    const warning = data.warnings.find(item => item.code === 'set-in-effect' && item.entity?.label === 'quietPaginate');
    assert.equal(warning?.settled, true);
    assert.match(inspect(), /set-in-effect {2}effect#\d+ "quietPaginate" [^\n]*\n {4}A signal was read .*\n {4}A guarded reset or clamp that settles is fine \(settled, its last run changed none of the signals it reads\)/);
    for (const handle of handles) {
      handle.stop();
    }
  });

  it('treats the error of an effect that stopped as history and does not point at it', async () => {
    const user = signal({ name: 'a' }, 'quietStoppedUser');
    const widget = effect(function quietStoppedWidget() { user.get().name.toUpperCase(); });
    inspect();
    const since = inspect.checkpoint();
    await captureAsyncErrors(() => {
      user.set(null);
      try {
        applyPendingReactiveUpdates();
      } catch {
        // The effect's error is reported by the summary.
      }
    });
    widget.stop();
    const data = summaryData({ since });
    const failed = data.errors.find(item => item.label === 'quietStoppedWidget');
    assert.equal(failed?.stopped, true);
    assert.deepEqual(failed.skippedWrites, []);
    const text = inspect();
    assert.match(text, /"quietStoppedWidget" .*TypeError[^\n]*\n {4}It stopped after this error, so it is history and not the current state/);
    // It is still listed as hot in its window, but as stopped, so no drill-down form names it.
    assert.match(text, new RegExp(`\\n {2}effect#${failed.id} "quietStoppedWidget" [^\\n]*runs=1 [^\\n]* now stopped`));
    assert.doesNotMatch(text, new RegExp(`\\ndrill down [^\\n]*inspect(?:\\.why)?\\(${failed.id}\\)`));
    assert.doesNotMatch(inspect(), /"quietStoppedWidget"/);
  });

  it('does not list a keyed computed under no dependencies when only its hidden version counter reruns it', () => {
    const rows = signal([{ id: 1, price: 2 }], 'quietKeyedRows');
    const totals = computed(function quietRowTotals() {
      return rows.get().map(row => computed(function quietLineTotal() { return row.price * 3; }, row.id).get());
    });
    let seen = [];
    const reader = effect(function quietShowTotals() { seen = totals.get(); });
    inspect();
    rows.set([{ id: 1, price: 5 }]);
    applyPendingReactiveUpdates();
    assert.deepEqual(seen, [15]);
    const data = summaryData();
    assert.ok(!data.noDependencies.some(item => item.label === '1' || item.label === 'quietLineTotal'));
    assert.doesNotMatch(inspect({ kind: 'unused' }), /computed#\d+ "1"/);
    reader.stop();
  });

  it('marks writes from before the window as earlier in the sets list', () => {
    const quantity = signal(1, 'quietEarlierQuantity');
    quantity.set(2);
    quantity.set(3);
    inspect();
    quantity.set(4);
    const text = inspect();
    assert.match(text, /"quietEarlierQuantity" .* set 1 time\n {4}last 1 {2}write \d+ 4 by \S+\n {4}earlier, before last summary {2}write \d+ 2 by \S+, write \d+ 3 by /);
  });

  it('never blames a mapWithKey item signal for writes that mirror the list', () => {
    const todos = signal([{ id: 1, done: false }, { id: 2, done: false }], 'quietMirrorTodos');
    const rows = todos.mapWithKey('id', function quietMirrorRow(item) { return item.done; });
    const reader = effect(function quietMirrorReader() { rows.get(); });
    applyPendingReactiveUpdates();
    inspect();
    for (let i = 0; i < 4; i++) {
      todos.set([{ id: 1, done: i % 2 === 0 }, { id: 2, done: false }]);
    }
    applyPendingReactiveUpdates();
    const data = summaryData();
    assert.ok(labels(data.repeatedInTick).includes('quietMirrorTodos'));
    for (const key of ['repeatedInTick', 'noopSets', 'unread']) {
      assert.ok(!data[key].some(item => item.label.startsWith('item ')), key);
    }
    reader.stop();
  });

  it('says when another kensington runtime is loaded', () => {
    const list = globalThis[Symbol.for('kensington.inspect.runtimes.v1')];
    assert.ok(list !== undefined, 'the hook registers its runtime');
    assert.doesNotMatch(inspect(), /Another kensington runtime/);
    const fake = { id: -1, format: 'cjs' };
    list.runtimes.push(fake);
    try {
      assert.match(inspect(), /\nAnother kensington runtime \(cjs\) is loaded here with its own registry\.\nIts entities are not visible in this summary\./);
      assert.deepEqual(summaryData().otherRuntimes, [{ format: 'cjs' }]);
    } finally {
      list.runtimes.splice(list.runtimes.indexOf(fake), 1);
    }
  });
});

describe('inspect repeated writes keep their lines', () => {
  it('names the lines of the peak tick after later writes push them out of the recent list', async () => {
    const status = signal('idle', 'peakStatus');
    await new Promise(resolve => { setTimeout(resolve, 5); });
    inspect();
    function burst() {
      status.set('a');
      status.set('b');
      status.set('c');
    }
    burst();
    await new Promise(resolve => { setTimeout(resolve, 5); });
    status.set('later 1');
    await new Promise(resolve => { setTimeout(resolve, 5); });
    status.set('later 2');
    await new Promise(resolve => { setTimeout(resolve, 5); });
    status.set('later 3');
    const data = JSON.parse(inspect({ format: 'json' }));
    const repeated = data.repeatedInTick.find(item => item.label === 'peakStatus');
    assert.ok(repeated !== undefined, 'the burst is listed');
    assert.equal(repeated.count, 3);
    assert.ok(repeated.by.length > 0, 'the peak names its lines');
    assert.ok(repeated.by.every(source => /inspect-summary-test\.js:\d+:\d+$/.test(source)));
  });
});

// The line number of the first line in this file that holds `marker`.
function lineOf(marker) {
  const lines = readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n');
  return lines.findIndex(line => line.includes(marker)) + 1;
}

describe('inspect peak tick across a summary', () => {
  it('leaves out writes from before a summary taken partway through the peak tick', () => {
    const status = signal('idle', 'midTickStatus');
    status.set('midTickEarly1');
    status.set('midTickEarly2');
    status.set('midTickEarly3');
    inspect();
    status.set('midTickLate1');
    status.set('midTickLate2');
    status.set('midTickLate3');
    const repeated = summaryData().repeatedInTick.find(item => item.label === 'midTickStatus');
    assert.ok(repeated !== undefined, 'the late burst is listed');
    assert.equal(repeated.count, 3);
    const late = ['midTickLate1', 'midTickLate2', 'midTickLate3'].map(lineOf);
    assert.ok(repeated.by.length > 0, 'the peak names its lines');
    for (const source of repeated.by) {
      const line = Number(/inspect-summary-test\.js:(\d+):\d+$/.exec(source)?.[1]);
      assert.ok(late.includes(line), `${source} is a write after the summary`);
    }
  });
});

describe('inspect errors that stopped what threw', () => {
  it('treats a first-run error as history once a later effect from the same line ran cleanly', () => {
    const ready = signal(false, 'retryReady');
    function start() {
      try {
        return effect(function retryStart() {
          if (!ready.get()) {
            throw new Error('retryNotReady');
          }
        });
      } catch {
        return undefined;
      }
    }
    inspect();
    assert.equal(start(), undefined);
    ready.set(true);
    const handle = start();
    const text = inspect();
    const line = rowWith(text, entry => entry.includes('"retryStart"') && entry.includes('retryNotReady'));
    assert.match(line, /new {2}effect#\d+ "retryStart" .*\n {4}Its first run threw, but a later effect from the same line has run cleanly, so this is history/);
    assert.doesNotMatch(line, /never ran and is stopped/);
    // After its own window it is not listed, since the app recovered.
    const data = summaryData();
    assert.ok(!data.errors.some(item => item.label === 'retryStart'), JSON.stringify(data.errors));
    handle.stop();
  });

  it('marks a replaced first-run error in JSON within its own window', () => {
    const ready = signal(false, 'retryJsonReady');
    function start() {
      try {
        return effect(function retryJsonStart() {
          if (!ready.get()) {
            throw new Error('retryJsonNotReady');
          }
        });
      } catch {
        return undefined;
      }
    }
    inspect();
    start();
    ready.set(true);
    const handle = start();
    const error = summaryData().errors.find(item => item.label === 'retryJsonStart');
    assert.equal(error.replacedByLater, true);
    assert.equal(error.stoppedByError, false);
    assert.deepEqual(error.skippedWrites, []);
    handle.stop();
  });

  it('keeps one bad row current when the next rows from the same loop ran cleanly', () => {
    const price = signal(1, 'rowPrice');
    const items = [{ id: 1, qty: 1 }, { id: 2 }, { id: 3, qty: 2 }];
    const handles = [];
    inspect();
    for (const item of items) {
      try {
        handles.push(effect(function rowTotal() {
          if (item.qty === undefined) {
            throw new Error(`rowNoQty ${item.id}`);
          }
          return price.get() * item.qty;
        }));
      } catch {
        // The bad row stays stopped.
      }
    }
    const first = summaryData().errors.find(item => item.label === 'rowTotal');
    assert.equal(first.stoppedByError, true);
    assert.equal(first.replacedByLater, false);
    const later = summaryData().errors.find(item => item.label === 'rowTotal');
    assert.ok(later !== undefined, 'the bad row is still listed in the next window');
    assert.equal(later.stoppedByError, true);
    assert.match(inspect.why('rowTotal', { limit: 1 }), /threw "Error: rowNoQty 2" on its first run, so it never ran and is stopped/);
    for (const handle of handles) {
      handle.stop();
    }
  });

  it('treats a first-run error as history once a retry after an await ran cleanly', async () => {
    const ready = signal(false, 'awaitRetryReady');
    function mount() {
      return effect(function awaitRetryWidget() {
        if (!ready.get()) {
          throw new Error('awaitRetryNotReady');
        }
      });
    }
    inspect();
    assert.throws(() => mount());
    await nextTask();
    ready.set(true);
    const handle = mount();
    const error = summaryData().errors.find(item => item.label === 'awaitRetryWidget');
    assert.equal(error.replacedByLater, true);
    assert.ok(!summaryData().errors.some(item => item.label === 'awaitRetryWidget'));
    handle.stop();
  });

  it('keeps a first-run error current when a second instance from the line mounts cleanly after an await', async () => {
    function mountCard(user) {
      const title = signal('', 'secondCardTitle');
      try {
        effect(function secondCardSync() { title.set(user.profile.name.toUpperCase()); });
      } catch {
        // The card stays mounted without a title.
      }
      return title;
    }
    inspect();
    await nextTask();
    mountCard({ profile: undefined });
    await nextTask();
    mountCard({ profile: { name: 'bob' } });
    const text = inspect();
    const line = rowWith(text, entry => entry.includes('"secondCardSync"') && entry.includes('TypeError'));
    assert.match(line, /Its first run threw, so the effect never ran and is stopped\.\n {4}A later effect from the same line has run cleanly, but nothing shows it took this one's place/);
    const error = summaryData().errors.find(item => item.label === 'secondCardSync');
    assert.equal(error.stoppedByError, true);
    assert.equal(error.replacedByLater, false);
    assert.equal(error.laterCleanOnLine, true);
  });

  it('keeps a first-run error current when a signal it read changes only after a second instance was made', () => {
    const user = signal({ id: 1 }, 'lateReadUser');
    const loading = signal(true, 'lateReadLoading');
    function mountCard(item) {
      return effect(function lateReadCard() {
        user.get();
        return item.name;
      });
    }
    inspect();
    assert.throws(() => mountCard(null));
    loading.set(false);
    const handle = mountCard({ name: 'ok' });
    user.set({ id: 2 });
    applyPendingReactiveUpdates();
    const error = summaryData().errors.find(item => item.label === 'lateReadCard');
    assert.equal(error.stoppedByError, true);
    assert.equal(error.replacedByLater, false);
    handle.stop();
  });

  it('keeps a bad row current when the loop that makes the rows also writes a signal', () => {
    const mounted = signal(0, 'loopWriteMounted');
    const total = signal(0, 'loopWriteTotal');
    const rows = [{ id: 1, price: 5 }, { id: 2, price: null }, { id: 3, price: 7 }];
    const handles = [];
    inspect();
    for (const row of rows) {
      try {
        handles.push(effect(function loopWriteRow() {
          if (row.price === null) {
            throw new Error(`loopWrite row ${row.id} has no price`);
          }
          total.set(value => value + row.price);
        }));
      } catch {
        // Row 2 throws on its first run.
      }
      mounted.set(count => count + 1);
    }
    const error = summaryData().errors.find(item => item.label === 'loopWriteRow');
    assert.equal(error.stoppedByError, true);
    assert.equal(error.replacedByLater, false);
    for (const handle of handles) {
      handle.stop();
    }
  });

  it('treats a child error as history once its parent reran for a value a normalizer fixed in the same flush', () => {
    const raw = signal('', 'normalizeRaw');
    const data = signal('ok', 'normalizeData');
    const handles = muted(() => [
      effect(function normalizeParent() {
        const value = data.get();
        try {
          effect(function normalizeChild() {
            if (value === 'bad') {
              throw new Error('normalizeChild cannot render');
            }
          });
        } catch {
          // The parent tries again on its next run.
        }
      }),
      effect(function normalizeMirror() {
        const value = raw.get();
        if (value !== '') {
          data.set(value);
        }
      }),
      effect(function normalizeFix() {
        if (data.get() === 'bad') {
          data.set('fixed');
        }
      }),
    ]);
    inspect();
    raw.set('bad');
    muted(() => applyPendingReactiveUpdates());
    const error = summaryData().errors.find(item => item.label === 'normalizeChild');
    assert.equal(error.replacedByLater, true);
    assert.ok(!summaryData().errors.some(item => item.label === 'normalizeChild'));
    for (const handle of handles) {
      handle.stop();
    }
  });

  it('treats a child effect error as history once its parent reran and made a clean one', () => {
    const ready = signal(false, 'parentRerunReady');
    inspect();
    const parent = muted(() => effect(function parentRerunOuter() {
      const isReady = ready.get();
      try {
        effect(function parentRerunChild() {
          if (!isReady) {
            throw new Error('parentRerunNotReady');
          }
        });
      } catch {
        // The parent tries again on its next run.
      }
    }));
    ready.set(true);
    muted(() => applyPendingReactiveUpdates());
    const error = summaryData().errors.find(item => item.label === 'parentRerunChild');
    assert.equal(error.replacedByLater, true);
    parent.stop();
  });

  it('says a replaced child error is history in its own detail too', () => {
    const ready = signal(false, 'detailRerunReady');
    inspect();
    const parent = muted(() => effect(function detailRerunOuter() {
      const isReady = ready.get();
      try {
        effect(function detailRerunChild() {
          if (!isReady) {
            throw new Error('detailRerunNotReady');
          }
        });
      } catch {
        // The parent tries again on its next run.
      }
    }));
    ready.set(true);
    muted(() => applyPendingReactiveUpdates());
    const error = summaryData().errors.find(item => item.label === 'detailRerunChild');
    assert.match(inspect(error.id), /last error {2}[^\n]* {2}tick=\d+\n {4}Its first run threw, but a later effect from the same line has run cleanly, so this is history\./);
    parent.stop();
  });

  it('keeps a child error current when its own throw stopped the card that made it', () => {
    const data = [signal(null, 'stoppedCardFirst'), signal({ name: 'ok' }, 'stoppedCardSecond')];
    const handles = [];
    inspect();
    for (const item of data) {
      try {
        handles.push(muted(() => effect(function stoppedCard() {
          effect(function stoppedCardChild() { return item.get().name; });
        })));
      } catch {
        // The first card's child throws through it.
      }
    }
    const child = summaryData().errors.find(item => item.label === 'stoppedCardChild');
    assert.equal(child.stoppedByError, true);
    assert.equal(child.replacedByLater, false);
    assert.match(inspect(child.id), /Its first run threw, so it never ran and is stopped/);
    for (const handle of handles) {
      handle.stop();
    }
  });

  it('keeps an error that stopped an effect on its first run as the current state', () => {
    const user = signal(null, 'firstRunUser');
    assert.throws(() => effect(function firstRunShowName() {
      const current = user.get();
      return current.name;
    }));
    const line = rowWith(inspect(), text => text.includes('"firstRunShowName"'));
    assert.match(line, /Its first run threw, so the effect never ran and is stopped/);
    assert.doesNotMatch(line, /history/);
    // It is still current in a later window, since nothing ran after it.
    const data = summaryData();
    const error = data.errors.find(item => item.label === 'firstRunShowName');
    assert.ok(error !== undefined, 'the error is still listed');
    assert.equal(error.stoppedByError, true);
    assert.equal(error.stopped, false);
    assert.match(inspect('firstRunShowName'), /Its first run threw, so it never ran and is stopped/);
  });

  it('calls an error before a later stop history', async () => {
    const count = signal(0, 'stopLaterCount');
    const handle = effect(function stopLaterReader() {
      if (count.get() === 1) {
        throw new Error('stopLaterBoom');
      }
    });
    const errors = await captureAsyncErrors(() => {
      count.set(1);
      applyPendingReactiveUpdates();
    });
    assert.equal(errors.length, 1);
    handle.stop();
    const line = rowWith(inspect(), text => text.includes('"stopLaterReader"'));
    assert.match(line, /stopped after this error, so it is history/);
  });

  it('does not list a computed whose last run threw under no dependencies', async () => {
    const user = signal(null, 'threwFirstUser');
    let reader;
    await captureAsyncErrors(() => {
      const initials = computed(function threwFirstInitials() {
        JSON.parse('{bad');
        return user.get();
      });
      reader = effect(function threwFirstReader() {
        try {
          initials.get();
        } catch {
          // The computed's error is reported by inspect.
        }
      });
    });
    const data = summaryData();
    assert.ok(labels(data.errors).includes('threwFirstInitials'));
    assert.ok(!labels(data.noDependencies).includes('threwFirstInitials'));
    reader.stop();
  });
});

describe('inspect leaks need more than one new effect', () => {
  it('lists growth of one only when the window before grew too, and growth of two at once', () => {
    const source = signal(0, 'oneOffSource');
    const made = [];
    function open() {
      made.push(effect(function oneOffPanel() { source.get(); }));
    }
    inspect();
    inspect();
    open();
    assert.deepEqual(summaryData().leaks.filter(item => item.type === 'growth'), []);
    open();
    assert.match(inspect(), /\nleaks \(1\)\n {2}effects grew by 1 since last summary/);
    for (const handle of made.splice(0)) {
      handle.stop();
    }
    inspect();
    inspect();
    open();
    open();
    assert.match(inspect(), /\nleaks \(1\)\n {2}effects grew by 2 since last summary/);
    for (const handle of made) {
      handle.stop();
    }
  });

  it('still lists a steady leak of one from one line when the summary is asked for twice', () => {
    const source = signal(0, 'steadySource');
    const made = [];
    function open() {
      made.push(effect(function steadyPanel() { source.get(); }));
    }
    inspect();
    open();
    inspect();
    inspect();
    open();
    const growth = summaryData().leaks.filter(item => item.type === 'growth');
    assert.equal(growth.length, 1, JSON.stringify(growth));
    assert.equal(growth[0].grewBy, 1);
    for (const handle of made) {
      handle.stop();
    }
  });

  it('does not blame one new effect on an earlier one from another line', () => {
    const source = signal(0, 'otherLineSource');
    inspect();
    const first = effect(function otherLinePanel() { source.get(); });
    inspect();
    const second = effect(function otherLineTooltip() { source.get(); });
    assert.deepEqual(summaryData().leaks.filter(item => item.type === 'growth'), []);
    first.stop();
    second.stop();
  });

  it('does not carry growth over a window that opened and closed an effect', () => {
    const source = signal(0, 'churnCarrySource');
    const made = [];
    function open() {
      made.push(effect(function churnCarryPanel() { source.get(); }));
    }
    inspect();
    open();
    inspect();
    effect(function churnCarryDialog() { source.get(); }).stop();
    inspect();
    open();
    assert.deepEqual(summaryData().leaks.filter(item => item.type === 'growth'), []);
    for (const handle of made) {
      handle.stop();
    }
  });

  it('does not call a retry after a failed first run and one unrelated effect a leak', async () => {
    const ready = signal(false, 'retryLeakReady');
    let attempt = 0;
    function mount() {
      attempt++;
      return effect(function retryLeakWidget() {
        if (!ready.get() && attempt === 1) {
          throw new Error('retryLeakNotReady');
        }
      });
    }
    inspect();
    assert.throws(() => mount());
    await nextTask();
    inspect();
    const widget = mount();
    inspect();
    inspect();
    const tooltip = effect(function retryLeakTooltip() { ready.get(); });
    assert.deepEqual(summaryData().leaks.filter(item => item.type === 'growth'), []);
    widget.stop();
    tooltip.stop();
  });
});

describe('inspect summary, history and windows', () => {
  it('keeps a first-run error and a stopped effect\'s work after garbage collection', () => {
    const output = runFresh(`
      const { signal, effect, applyPendingReactiveUpdates } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      const { inspectState } = await import('../../esm/lib/inspect/hook.js');
      const cart = signal([], 'gcCart');
      const n = signal(0, 'gcN');
      inspect();
      await new Promise(resolve => { setTimeout(resolve, 0); });
      try {
        effect(function gcBadge() { return cart.get()[0].price; });
      } catch {
        // The app logs it and moves on, without a handle.
      }
      (function open() {
        const panel = effect(function gcPanel() { n.get(); });
        for (let i = 1; i <= 3; i++) {
          n.set(i);
          applyPendingReactiveUpdates();
        }
        panel.stop();
      })();
      await new Promise(resolve => { setTimeout(resolve, 0); });
      globalThis.gc();
      await new Promise(resolve => { setTimeout(resolve, 0); });
      globalThis.gc();
      const alive = [...inspectState.registry].some(ref => ref.deref()?._inspect?.label === 'gcBadge');
      const data = JSON.parse(inspect({ format: 'json' }));
      process.stdout.write(JSON.stringify({
        alive,
        errors: data.errors.map(item => [item.label, item.stoppedByError]),
        hot: data.hot.map(item => [item.label, item.runs, item.stopped]),
        later: inspect(),
        lookup: inspect('gcBadge'),
      }));
    `, ['--expose-gc']);
    const result = JSON.parse(output.slice(output.indexOf('{')));
    assert.equal(result.alive, false);
    assert.deepEqual(result.errors, [['gcBadge', true]]);
    assert.ok(result.hot.some(([label, runs, stopped]) => label === 'gcPanel' && runs === 4 && stopped));
    // The error stays the current state until something replaces it. The stopped panel's work
    // belonged to the window it ran in.
    assert.match(result.later, /\nerrors \(1\)\n {2}effect#\d+ "gcBadge"/);
    assert.doesNotMatch(result.later, /"gcPanel"/);
    assert.match(result.lookup, /^effect#\d+ "gcBadge"[\s\S]*Its first run threw/);
  });

  it('keeps a first-run error after hundreds of stopped bindings are collected', () => {
    const output = runFresh(`
      const { signal, effect } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      const user = signal(null, 'manyStopsUser');
      try {
        effect(function manyStopsShowUser() { return user.get().name; });
      } catch {
        // Logged by the app.
      }
      (function rows() {
        const label = signal('x', 'manyStopsLabel');
        for (let i = 0; i < 600; i++) {
          effect(function manyStopsRow() { label.get(); }).stop();
        }
      })();
      await new Promise(resolve => { setTimeout(resolve, 0); });
      globalThis.gc();
      await new Promise(resolve => { setTimeout(resolve, 0); });
      globalThis.gc();
      process.stdout.write(JSON.stringify({ summary: inspect() }));
    `, ['--expose-gc']);
    const result = JSON.parse(output.slice(output.indexOf('{')));
    assert.match(result.summary, /\nerrors \(1\)\n {2}effect#\d+ "manyStopsShowUser"/);
  });

  it('keeps a bad sibling row\'s first-run error current when the other rows write a signal it did not read', () => {
    // Unlike the loop-write case above, the bad row read a signal before it threw. Only a change to
    // that signal would make a later row a retry, and the rows write another one.
    const currency = signal('USD', 'siblingWriteCurrency');
    const seen = signal(0, 'siblingWriteSeen');
    const rows = [{ id: 1, price: null }, { id: 2, price: 5 }, { id: 3, price: 7 }];
    const handles = [];
    inspect();
    for (const row of rows) {
      try {
        handles.push(effect(function siblingWriteRow() {
          currency.get();
          if (row.price === null) {
            throw new Error(`row ${row.id} has no price`);
          }
          seen.set(n => n + 1);
        }));
      } catch {
        // Row 1 throws on its first run.
      }
    }
    const failed = summaryData().errors.find(item => item.label === 'siblingWriteRow');
    assert.equal(failed?.stoppedByError, true);
    assert.equal(failed.replacedByLater, false);
    for (const handle of handles) {
      handle.stop();
    }
  });

  it('still calls a first-run error history once a retry after a write runs cleanly', () => {
    const ready = signal(false, 'retryAfterWriteReady');
    function mount() {
      return effect(function retryAfterWrite() {
        if (!ready.get()) {
          throw new Error('retryAfterWrite not ready');
        }
      });
    }
    inspect();
    assert.throws(() => mount());
    ready.set(true);
    const widget = mount();
    const failed = summaryData().errors.find(item => item.label === 'retryAfterWrite');
    assert.equal(failed?.replacedByLater, true);
    widget.stop();
  });

  it('records an error thrown by a run that resume() starts', () => {
    const mode = signal('ok', 'resumeMode');
    const out = signal(0, 'resumeOut');
    const handle = effect(function resumeThrows() {
      if (mode.get() === 'bad') {
        throw new Error('resume blew up');
      }
      out.set(1);
    });
    inspect();
    handle.pause();
    mode.set('bad');
    assert.throws(() => handle.resume(), /resume blew up/);
    const failed = summaryData().errors.find(item => item.label === 'resumeThrows');
    assert.equal(failed?.message, 'Error: resume blew up');
    assert.equal(failed.new, true);
    assert.deepEqual(failed.skippedWrites.map(item => item.id), [out._inspectMeta().id]);
    handle.stop();
  });

  it('gives an error raised before an action\'s first write that action\'s tick', async () => {
    const query = signal('', 'errorTickQuery');
    const cart = signal([], 'errorTickCart');
    inspect();
    await new Promise(resolve => { setTimeout(() => { query.set('shoes'); resolve(); }, 0); });
    await nextTask();
    await new Promise(resolve => {
      setTimeout(() => {
        try {
          effect(function errorTickBadge() { return cart.get()[0].price; });
        } catch {
          // The first run threw.
        }
        cart.set([{ price: 1 }]);
        resolve();
      }, 0);
    });
    const data = summaryData();
    const failed = data.errors.find(item => item.label === 'errorTickBadge');
    const write = data.sets.find(item => item.label === 'errorTickCart').recent.at(-1);
    const earlier = data.sets.find(item => item.label === 'errorTickQuery').recent.at(-1);
    assert.equal(failed.tick, write.tick);
    assert.ok(failed.tick > earlier.tick);
  });

  it('names the writes a second failure in a row did not reach', async () => {
    const id = signal(1, 'secondFailId');
    const name = signal('', 'secondFailName');
    const handle = effect(function secondFail() {
      const value = id.get();
      if (value < 0) {
        throw new Error(`bad id ${value}`);
      }
      name.set(`n${value}`);
    });
    for (const bad of [-1, -2]) {
      await captureAsyncErrors(() => {
        id.set(bad);
        applyPendingReactiveUpdates();
      });
      const failed = summaryData().errors.find(item => item.label === 'secondFail');
      assert.deepEqual(failed?.skippedWrites.map(item => item.id), [name._inspectMeta().id], `after ${bad}`);
    }
    handle.stop();
  });

  it('does not count a sleeping computed\'s wake-up as a wasted run', async () => {
    const rows = signal([3, 1, 2], 'wakeRows');
    const sorted = computed(function wakeSorted() { return [...rows.get()].sort().join(','); });
    inspect();
    for (let i = 0; i < 3; i++) {
      await nextTask();
      const panel = effect(function wakePanel() { sorted.get(); });
      await nextTask();
      panel.stop();
    }
    const hot = summaryData().hot.find(item => item.label === 'wakeSorted');
    assert.equal(hot?.wasted, 0, JSON.stringify(hot));
  });

  it('does not list an updater that clamps at its limit as a noop set', () => {
    const qty = signal(9, 'clampQty');
    const keep = effect(function clampShow() { qty.get(); });
    inspect();
    for (let i = 0; i < 3; i++) {
      qty.set(n => Math.min(n + 1, 10));
      applyPendingReactiveUpdates();
    }
    const data = summaryData();
    assert.ok(!labels(data.noopSets).includes('clampQty'));
    assert.equal(data.noopSetsSince, 0);
    keep.stop();
  });

  it('names every line tied for the most new effects in a leak', () => {
    const made = [];
    inspect();
    for (let i = 0; i < 3; i++) {
      made.push(effect(function tiedLeft() {}));
      made.push(effect(function tiedRight() {}));
    }
    const growth = summaryData().leaks.find(item => item.type === 'growth' && item.kind === 'effects');
    assert.equal(growth?.sources.length, 2);
    for (const handle of made) {
      handle.stop();
    }
  });

  it('does not call a write from an effect made inside a computed set-in-computed', () => {
    const k = signal(0, 'nestedWriteK');
    const side = signal(0, 'nestedWriteSide');
    const since = inspect.checkpoint();
    const made = computed(function nestedWriteMaker() {
      const v = k.get();
      muted(() => effect(function nestedWriteInner() { side.set(v); }));
      return v;
    });
    const reader = effect(function nestedWriteReader() { made.get(); });
    const codes = summaryData({ since }).warnings.filter(item => item.new).map(item => item.code);
    assert.ok(codes.includes('effect-in-computed'), codes.join());
    assert.ok(!codes.includes('set-in-computed'), codes.join());
    reader.stop();
  });

  it('lists an orphaned effect that reads nothing once, under orphaned', () => {
    const total = signal(0, 'orphanOnceTotal');
    const todos = signal([{ id: 1 }, { id: 2 }], 'orphanOnceTodos');
    let view;
    muted(() => {
      const rows = todos.mapWithKey('id', function orphanOnceRow(item) {
        effect(function orphanOnceEffect() { total.set(n => n + 1); });
        return item.id;
      });
      view = effect(function orphanOnceView() { rows.get(); });
    });
    applyPendingReactiveUpdates();
    const since = inspect.checkpoint();
    todos.set(list => list.filter(item => item.id !== 1));
    applyPendingReactiveUpdates();
    const data = summaryData({ since });
    const orphans = data.orphaned.filter(item => item.label === 'orphanOnceEffect');
    assert.equal(orphans.length, 1);
    assert.equal(orphans[0].new, true);
    assert.equal(orphans[0].readsNothing, true);
    assert.ok(!data.noDependencies.some(item => item.id === orphans[0].id));
    assert.deepEqual(orphans[0].wrote.map(item => item.label), ['orphanOnceTotal']);
    // Stopping it would change nothing, so the line says what it set stays set and how to derive it.
    assert.match(inspect({ since }), new RegExp(`\\n {2}new {2}effect#${orphans[0].id} "orphanOnceEffect"[^\\n]*which has `
      + 'stopped, and was not stopped with it\\.\\n {4}It reads no signal, so it never runs again, and what it set in '
      + 'signal#\\d+ "orphanOnceTotal" was never undone\\.\\n {4}Compute signal#\\d+ "orphanOnceTotal" '
      + 'in one computed'));
    view.stop();
  });

  it('marks cycles new only in the window their effects ran in, and drops an old settled one', () => {
    const spin = signal(0, 'oldCycleSpin');
    const handle = muted(() => effect(function oldCycleSpinner() { spin.set(spin.get() + 1); }));
    applyPendingReactiveUpdates();
    // The spinner's one-step loop, as the effect, the signal it writes, and the flags.
    function spinnerCycles(data) {
      return data.cycles
        .filter(cycle => cycle.steps.some(step => step.effect.label === 'oldCycleSpinner'))
        .map(cycle => ({
          steps: cycle.steps.map(step => [step.effect.label, step.writes.label]),
          new: cycle.new,
          settled: cycle.settled,
        }));
    }
    const steps = [['oldCycleSpinner', 'oldCycleSpin']];
    assert.deepEqual(spinnerCycles(summaryData()), [{ steps, new: true, settled: false }]);
    // The guard halted it in the window before, so in this one it is still listed but not new.
    assert.deepEqual(spinnerCycles(summaryData()), [{ steps, new: false, settled: false }]);
    handle.stop();

    const items = signal([], 'oldCycleItems');
    const init = muted(() => effect(function oldCycleInit() {
      if (items.get().length === 0) {
        items.set([1, 2, 3]);
      }
    }));
    applyPendingReactiveUpdates();
    assert.match(inspect(), /"oldCycleInit"[^\n]* writes signal#\d+ "oldCycleItems"[^\n]* {2}settled\n/);
    items.set([1]);
    applyPendingReactiveUpdates();
    assert.doesNotMatch(inspect(), /"oldCycleInit"[^\n]* writes signal#\d+ "oldCycleItems"/);
    init.stop();
  });

  it('finds a new cycle behind five old settled ones', () => {
    function initLoop(name) {
      const items = signal([], `${name}Items`);
      return muted(() => effect({ [name]() {
        if (items.get().length === 0) {
          items.set([1]);
        }
      } }[name]));
    }
    const old = [1, 2, 3, 4, 5].map(index => initLoop(`settledLoop${index}`));
    applyPendingReactiveUpdates();
    const since = inspect.checkpoint();
    const fresh = initLoop('settledLoopFresh');
    applyPendingReactiveUpdates();
    const found = summaryData({ since }).cycles.map(cycle => cycle.steps[0].effect.label);
    assert.ok(found.includes('settledLoopFresh'), found.join(', '));
    assert.ok(!found.some(label => /^settledLoop\d$/.test(label)), found.join(', '));
    old.forEach(handle => handle.stop());
    fresh.stop();
  });

  it('finds a new cycle behind a dense group of old settled ones', () => {
    const shared = signal(0, 'denseSettledShared');
    const old = [];
    for (let index = 0; index < 12; index++) {
      let wrote = false;
      old.push(muted(() => effect(function denseSettledWriter() {
        shared.get();
        if (!wrote) {
          wrote = true;
          shared.set(shared.value + 1);
        }
      })));
    }
    muted(() => applyPendingReactiveUpdates());
    const since = inspect.checkpoint();
    const items = signal([], 'denseSettledFreshItems');
    const fresh = muted(() => effect(function denseSettledFresh() {
      if (items.get().length === 0) {
        items.set([1]);
      }
    }));
    applyPendingReactiveUpdates();
    const found = summaryData({ since }).cycles.map(cycle => cycle.steps[0].effect.label);
    assert.ok(found.includes('denseSettledFresh'), found.join(', '));
    old.forEach(handle => handle.stop());
    fresh.stop();
  });

  it('names the cycle behind many writes in one task instead of duplicate handlers', () => {
    const a = signal(0, 'loopWritesA');
    const b = signal(0, 'loopWritesB');
    const since = inspect.checkpoint();
    const ping = muted(() => effect(function loopWritesPing() { b.set(a.get() + 1); }));
    const pong = muted(() => effect(function loopWritesPong() { a.set(b.get() + 1); }));
    muted(() => applyPendingReactiveUpdates());
    const data = summaryData({ since });
    const repeated = data.repeatedInTick.filter(item => item.label === 'loopWritesA' || item.label === 'loopWritesB');
    assert.ok(repeated.length > 0);
    assert.ok(repeated.every(item => item.cycle !== null));
    const text = inspect({ since });
    assert.match(text, /"loopWritesA"[^\n]*written \d+ times in one task, in tick \d+, by the effects of the cycle through effect#\d+, listed under cycles/);
    assert.doesNotMatch(text, /"loopWritesA"[^\n]*listeners added again/);
    ping.stop();
    pong.stop();
  });

  it('finds cycles among many effects that write one shared signal without enumerating every path', () => {
    const shared = signal(0, 'manyWritersShared');
    const since = inspect.checkpoint();
    const handles = [];
    for (let i = 0; i < 14; i++) {
      let wrote = false;
      handles.push(muted(() => effect(function manyWritersOnce() {
        const value = shared.get();
        if (!wrote) {
          wrote = true;
          shared.set(value + 1);
        }
      })));
    }
    muted(() => applyPendingReactiveUpdates());
    // Every path of up to six steps among these effects is a loop, so a search that walked them all
    // would take minutes. The budget is generous so a slow runner does not fail it.
    const started = performance.now();
    const data = summaryData({ since });
    assert.ok(performance.now() - started < 500);
    const found = data.cycles.filter(cycle => cycle.steps.every(step => step.effect.label === 'manyWritersOnce'));
    assert.ok(found.length > 0);
    assert.ok(found.every(cycle => cycle.steps.every(step => step.writes.label === 'manyWritersShared')));
    for (const handle of handles) {
      handle.stop();
    }
  });

  it('suggests inspect.why for the first problem, and drops the general hints after the first summary', () => {
    const output = runFresh(`
      const { signal, computed, effect } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      const count = signal(0, 'hintWhyCount');
      const label = computed(function hintWhyLabel() { return 'n ' + count.value; });
      effect(function hintWhyReader() { label.get(); });
      const first = inspect();
      count.set(1);
      process.stdout.write(JSON.stringify({ first, second: inspect(), id: label._inspectMeta().id }));
    `);
    const result = JSON.parse(output.slice(output.indexOf('{')));
    assert.match(result.first, /inspect\('label, path, or value'\)/);
    assert.match(result.second, new RegExp(`\\ndrill down  inspect\\.why\\(${result.id}\\)$`));
    assert.doesNotMatch(result.second, /inspect\('label, path, or value'\)/);
  });

  it('gives a settled set-in-effect its settled meaning in JSON', () => {
    const page = signal(5, 'settledJsonPage');
    const since = inspect.checkpoint();
    const keep = muted(() => effect(function settledJsonClamp() {
      if (page.get() > 3) {
        page.set(3);
      }
    }));
    applyPendingReactiveUpdates();
    const warning = summaryData({ since }).warnings.find(item => item.entity?.label === 'settledJsonClamp');
    assert.equal(warning?.settled, true);
    // The runtime text describes the loop it did not become, so JSON gives the settled meaning instead.
    assert.doesNotMatch(warning.message, /re-triggers the run/);
    assert.equal(warning.message, 'a signal was read with get() and written in the same run, which loops unless a '
      + 'condition stops the write. A guarded reset or clamp that settles is fine '
      + '(settled, its last run changed nothing)');
    keep.stop();
  });

  it('does not call bindings of a list that grows on purpose a leak, and still lists a detached one', () => {
    const output = runFresh(`
      import { JSDOM } from 'jsdom';
      const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
      for (const key of ['window', 'document', 'Node', 'Element', 'HTMLElement', 'MutationObserver', 'Text', 'Comment']) {
        globalThis[key] ??= dom.window[key];
      }
      const { signal, computed, applyPendingReactiveUpdates, default: Kensington } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      const t = new Kensington();
      const name = signal('a', 'growListName');
      const items = signal([1, 2, 3], 'growListItems');
      const list = computed(function growList() { return items.get().map(i => t.li({ title: name }, String(i))); });
      document.body.append(t.ul(list).toElement());
      applyPendingReactiveUpdates();
      inspect();
      const leaks = [];
      for (let round = 0; round < 3; round++) {
        await new Promise(resolve => { setTimeout(resolve, 0); });
        items.set([...items.value, items.value.length + 1]);
        applyPendingReactiveUpdates();
        leaks.push(JSON.parse(inspect({ format: 'json' })).leaks);
      }
      const title = signal('Hello', 'growListModal');
      t.dialog(title).toElement();
      inspect();
      leaks.push(JSON.parse(inspect({ format: 'json' })).leaks);
      process.stdout.write(JSON.stringify(leaks));
    `);
    const leaks = JSON.parse(output.slice(output.indexOf('[')));
    for (const round of leaks.slice(0, 3)) {
      assert.deepEqual(round, []);
    }
    assert.deepEqual(leaks[3].map(item => item.type), ['detached']);
  });

  it('prunes the registry of collected entities while the app keeps making them', () => {
    const output = runFresh(`
      const { signal } = await import('kensington');
      const { inspectState } = await import('../../esm/lib/inspect/hook.js');
      for (let batch = 0; batch < 40; batch++) {
        for (let i = 0; i < 500; i++) {
          signal(i).set(i + 1);
        }
        await new Promise(resolve => { setTimeout(resolve, 0); });
        globalThis.gc();
      }
      process.stdout.write(String(inspectState.registry.size));
    `, ['--expose-gc']);
    // 20000 entities were made, and nearly all of them were collected along the way.
    assert.ok(Number(output.trim().split('\n').at(-1)) < 5000, output);
  });

  it('keeps one warning entry for a line that every list row warns from', () => {
    const todos = signal(Array.from({ length: 60 }, (_, i) => ({ id: i })), 'perRowTodos');
    const since = inspect.checkpoint();
    let view;
    muted(() => {
      const rows = todos.mapWithKey('id', function perRowMap(item) {
        effect(function perRowEffect() {});
        return item.id;
      });
      view = effect(function perRowView() { rows.get(); });
    });
    applyPendingReactiveUpdates();
    const entries = summaryData({ since }).warnings.filter(item => item.new && item.code === 'effect-in-computed');
    assert.equal(entries.length, 1);
    assert.equal(entries[0].count, 60);
    assert.match(inspect({ since, limit: 0 }), /effect-in-computed [^\n]*count=60 {2}from 60 entities made at one line, latest shown/);
    view.stop();
  });
});

describe('inspect summary, writes that change nothing, collected effects, and rows', () => {
  it('names the effect that threw an error another effect let through', async () => {
    const mode = signal('ok', 'throughMode');
    const gate = signal(0, 'throughGate');
    const inner = effect(function throughInner() {
      if (mode.get() === 'bad') {
        throw new Error('throughInner failed');
      }
    });
    inner.pause();
    const outer = effect(function throughOuter() {
      if (gate.get() > 0) {
        inner.resume();
      }
    });
    inspect();
    mode.set('bad');
    gate.set(1);
    await captureAsyncErrors(() => muted(() => applyPendingReactiveUpdates()));
    const text = inspect();
    const line = rowWith(text, entry => entry.includes('"throughOuter"') && entry.includes('throughInner failed'));
    assert.match(line, /\n {4}Thrown by effect#\d+ "throughInner", which this let through\./);
    const errors = summaryData().errors;
    const innerError = errors.find(item => item.label === 'throughInner');
    assert.equal(innerError.thrownBy, null);
    assert.equal(errors.find(item => item.label === 'throughOuter').thrownBy.id, innerError.id);
    inner.stop();
    outer.stop();
  });

  it('points the drill-down hint at the child that threw, not the card that let it through', () => {
    // The hint names the first current error, so this runs where no earlier test left one.
    const output = runFresh(`
      const { signal, effect } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      const data = signal(null, 'hintThrowerData');
      try {
        effect(function hintThrowerCard() {
          effect(function hintThrowerChild() { return data.get().name; });
        });
      } catch {
        // The card stays broken.
      }
      const errors = JSON.parse(inspect({ format: 'json' })).errors;
      const card = errors.find(item => item.label === 'hintThrowerCard');
      const child = errors.find(item => item.label === 'hintThrowerChild');
      process.stdout.write(JSON.stringify({ card, child, text: inspect(), detail: inspect(card.id), why: inspect.why(card.id) }));
    `);
    const { card, child, text, detail, why } = JSON.parse(output.slice(output.indexOf('{')));
    assert.equal(card.thrownBy.id, child.id);
    assert.equal(card.thrownBy.ref, `effect#${child.id}`);
    assert.match(text, new RegExp(`drill down  inspect\\.why\\(${child.id}\\)`));
    assert.match(detail, new RegExp(`thrown by effect#${child.id} "hintThrowerChild", which this let through`));
    assert.match(why, new RegExp(`\\(thrown by effect#${child.id} "hintThrowerChild", which it let through\\) on its first run`));
  });

  it('does not say one reader let through a stored error that another reader also threw', async () => {
    const data = signal(null, 'storedErrorData');
    const resource = { error: undefined };
    function read() {
      const value = data.get();
      if (resource.error !== undefined) {
        throw resource.error;
      }
      return value;
    }
    const header = effect(function storedErrorHeader() { read(); });
    const sidebar = effect(function storedErrorSidebar() { read(); });
    inspect();
    resource.error = new Error('storedError load failed');
    data.set({});
    await captureAsyncErrors(() => muted(() => applyPendingReactiveUpdates()));
    const errors = summaryData().errors.filter(item => item.label?.startsWith('storedError'));
    assert.equal(errors.length, 2);
    assert.deepEqual(errors.map(item => item.thrownBy), [null, null]);
    header.stop();
    sidebar.stop();
  });

  it('does not call an unconditional clamp that writes the value back a live cycle', async () => {
    const volume = signal(5, 'clampBackVolume');
    const clamp = muted(() => effect(function clampBack() {
      const value = volume.get();
      volume.set(Math.max(0, Math.min(10, value)));
    }));
    inspect();
    await nextTask();
    volume.set(12);
    muted(() => applyPendingReactiveUpdates());
    const corrected = summaryData();
    assert.ok(corrected.cycles.every(cycle => cycle.settled), JSON.stringify(corrected.cycles));
    const warning = corrected.warnings
      .find(item => item.code === 'set-in-effect' && item.entity?.label === 'clampBack');
    assert.equal(warning.settled, true);
    await nextTask();
    volume.set(3);
    muted(() => applyPendingReactiveUpdates());
    const data = summaryData();
    const clampCycle = data.cycles.find(cycle => cycle.steps.some(step => step.effect.label === 'clampBack'));
    assert.equal(clampCycle, undefined, JSON.stringify(data.cycles));
    clamp.stop();
  });

  it('counts each row once when rows past the first few warn from one line again', () => {
    const version = signal(0, 'siteCountVersion');
    const todos = signal(Array.from({ length: 30 }, (_, i) => ({ id: i })), 'siteCountTodos');
    const rows = todos.mapWithKey('id', function siteCountRow(item) {
      version.get();
      effect(function siteCountRowEffect() {});
      return item.id;
    });
    const since = inspect.checkpoint();
    const view = muted(() => effect(function siteCountView() { rows.get(); }));
    for (let round = 1; round <= 2; round++) {
      version.set(round);
      muted(() => applyPendingReactiveUpdates());
    }
    const entry = summaryData({ since }).warnings.find(item => item.code === 'effect-in-computed' && item.new);
    assert.equal(entry.entityCount, 30);
    assert.equal(entry.entityIds.length, 20);
    view.stop();
  });

  it('names the newest live row of a line warning once its latest row was collected', () => {
    const output = runFresh(`
      const { signal, effect, applyPendingReactiveUpdates } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      console.error = () => {};
      console.warn = () => {};
      const todos = signal(Array.from({ length: 5 }, (_, i) => ({ id: i })), 'siteGoneTodos');
      const rows = todos.mapWithKey('id', function siteGoneRow(item) {
        effect(function siteGoneEffect() {});
        return item.id;
      });
      effect(function siteGoneView() { rows.get(); });
      applyPendingReactiveUpdates();
      inspect();
      const before = JSON.parse(inspect({ format: 'json' })).warnings[0];
      await new Promise(resolve => { setTimeout(resolve, 0); });
      todos.set(todos.value.slice(0, 2));
      applyPendingReactiveUpdates();
      for (let i = 0; i < 3; i++) {
        await new Promise(resolve => { setTimeout(resolve, 0); });
        globalThis.gc();
      }
      const after = JSON.parse(inspect({ format: 'json' })).warnings[0];
      const text = inspect().split('\\n').find(line => line.includes('effect-in-computed'));
      process.stdout.write(JSON.stringify({ before, after, text }));
    `, ['--expose-gc']);
    const { before, after, text } = JSON.parse(output.slice(output.indexOf('{')));
    assert.equal(before.entityCount, 5);
    assert.equal(before.entityIds.length, 5);
    assert.equal(before.entity.label, 'row 4');
    assert.ok(after.entity !== null, 'a live row is named');
    assert.ok(before.entityIds.includes(after.entity.id));
    assert.notEqual(after.entity.id, before.entity.id);
    assert.match(text, /from 5 entities made at one line, newest still live shown/);
  });

  it('does not count a collected effect whose last run threw, and lets its error go once reported', () => {
    const output = runFresh(`
      const { signal, effect, applyPendingReactiveUpdates } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      const { inspectState } = await import('../../esm/lib/inspect/hook.js');
      // The flush rethrows the run's error in a later task.
      process.on('uncaughtException', () => {});
      inspect();
      await new Promise(resolve => { setTimeout(resolve, 0); });
      (function mountWidget() {
        const local = signal(0, 'collectedWidgetState');
        effect(function collectedWidget() {
          if (local.get() === 1) {
            throw new Error('collectedWidget failed');
          }
        });
        local.set(1);
        try {
          applyPendingReactiveUpdates();
        } catch {
          // The flush reports it.
        }
      })();
      const reported = JSON.parse(inspect({ format: 'json' })).errors.map(item => item.label);
      for (let i = 0; i < 4; i++) {
        await new Promise(resolve => { setTimeout(resolve, 0); });
        globalThis.gc();
      }
      const data = JSON.parse(inspect({ format: 'json' }));
      const later = JSON.parse(inspect({ format: 'json' }));
      process.stdout.write(JSON.stringify({
        reported,
        effects: data.counts.effects,
        errors: later.errors.map(item => item.label),
        listing: inspect({ kind: 'effect' }),
        retired: [...(inspectState.retired?.values() ?? [])].map(meta => meta.label),
      }));
    `, ['--expose-gc']);
    const result = JSON.parse(output.slice(output.indexOf('{')));
    assert.deepEqual(result.reported, ['collectedWidget']);
    assert.equal(result.effects, 0);
    assert.deepEqual(result.errors, []);
    assert.doesNotMatch(result.listing, /collectedWidget/);
    assert.ok(!result.retired.includes('collectedWidget'), JSON.stringify(result.retired));
  });

  it('does not call a growing list of rows with reactive comments and literals a leak', () => {
    const output = runFresh(`
      import { JSDOM } from 'jsdom';
      const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
      for (const key of ['window', 'document', 'Node', 'Element', 'HTMLElement', 'MutationObserver', 'Text', 'Comment', 'DocumentFragment']) {
        globalThis[key] ??= dom.window[key];
      }
      const { signal, applyPendingReactiveUpdates, default: Kensington } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      const t = new Kensington();
      const note = signal('row', 'anchorRowNote');
      const markup = signal('<b>x</b>', 'anchorRowMarkup');
      const items = signal([1], 'anchorRowItems');
      const ul = t.ul(items.mapWithKey(i => i, function anchorRow(i) {
        return t.li([t.inlineComment(note), t.literal(markup), String(i)]);
      })).toElement();
      document.body.append(ul);
      applyPendingReactiveUpdates();
      inspect();
      const leaks = [];
      let hot = '';
      for (let round = 0; round < 2; round++) {
        await new Promise(resolve => { setTimeout(resolve, 0); });
        items.set([...items.value, items.value.length + 1, items.value.length + 2]);
        applyPendingReactiveUpdates();
        const data = JSON.parse(inspect({ format: 'json' }));
        leaks.push(data.leaks);
        hot = inspect({ kind: 'effect', limit: 0 });
      }
      process.stdout.write(JSON.stringify({ leaks, hot }));
    `);
    const { leaks, hot } = JSON.parse(output.slice(output.indexOf('{')));
    for (const round of leaks) {
      assert.deepEqual(round, []);
    }
    assert.match(hot, /effect#\d+ "inlineComment" #comment \[\(comment\)\]/);
    assert.match(hot, /effect#\d+ "literal" #comment \[\(literal\)\]/);
  });

  it('reports bindings left subscribed by a shadow root rebuilt with replaceChildren in the first window', () => {
    const output = runFresh(`
      import { JSDOM } from 'jsdom';
      const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
      for (const key of ['window', 'document', 'Node', 'Element', 'HTMLElement', 'MutationObserver', 'Text', 'Comment', 'DocumentFragment']) {
        globalThis[key] ??= dom.window[key];
      }
      const { signal, effect, applyPendingReactiveUpdates, default: Kensington } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      const t = new Kensington();
      const name = signal('a', 'shadowLeakName');
      const items = signal([1, 2, 3], 'shadowLeakItems');
      const host = document.createElement('div');
      document.body.append(host);
      const root = host.attachShadow({ mode: 'open' });
      effect(function shadowLeakRender() {
        const list = items.get();
        root.replaceChildren();
        for (const i of list) {
          root.append(t.li({ title: name }, [name, String(i)]).toElement());
        }
      });
      applyPendingReactiveUpdates();
      const since = inspect.checkpoint();
      inspect();
      await new Promise(resolve => { setTimeout(resolve, 0); });
      items.set([1, 2, 3, 4]);
      applyPendingReactiveUpdates();
      await new Promise(resolve => { setTimeout(resolve, 0); });
      const fromCheckpoint = JSON.parse(inspect({ format: 'json', since })).leaks;
      const rolling = JSON.parse(inspect({ format: 'json' })).leaks;
      // A node from toElement() that is not inserted yet was never on the page.
      const pending = t.dialog(name).toElement();
      const notInserted = JSON.parse(inspect({ format: 'json' })).leaks;
      process.stdout.write(JSON.stringify({ fromCheckpoint, rolling, notInserted, kept: pending !== null }));
    `);
    const { fromCheckpoint, rolling, notInserted } = JSON.parse(output.slice(output.indexOf('{')));
    for (const leaks of [fromCheckpoint, rolling]) {
      const detached = leaks.filter(item => item.type === 'detached');
      assert.equal(detached.length, 6, JSON.stringify(leaks));
    }
    // The six old ones were reported, and the new dialog is not one yet.
    assert.equal(notInserted.filter(item => item.type === 'detached').length, 6, JSON.stringify(notInserted));
  });

  it('does not report bindings removed in the same task before the removal observer has run', () => {
    const output = runFresh(`
      import { JSDOM } from 'jsdom';
      const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
      for (const key of ['window', 'document', 'Node', 'Element', 'HTMLElement', 'MutationObserver', 'Text', 'Comment', 'DocumentFragment']) {
        globalThis[key] ??= dom.window[key];
      }
      const { signal, default: Kensington } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      const t = new Kensington();
      const name = signal('a', 'sameTaskRemoveName');
      const el = t.div({ title: name }, [name]).toElement();
      document.body.append(el);
      await new Promise(resolve => { setTimeout(resolve, 0); });
      inspect();
      await new Promise(resolve => { setTimeout(resolve, 0); });
      el.remove();
      const sameTask = JSON.parse(inspect({ format: 'json' })).leaks;
      await new Promise(resolve => { setTimeout(resolve, 0); });
      const later = JSON.parse(inspect({ format: 'json' }));
      process.stdout.write(JSON.stringify({ sameTask, later: later.leaks, bindings: later.counts.bindings }));
    `);
    const { sameTask, later, bindings } = JSON.parse(output.slice(output.indexOf('{')));
    assert.deepEqual(sameTask, []);
    assert.deepEqual(later, []);
    assert.equal(bindings, 0);
  });
});

describe('inspect summary, round nine', () => {
  it('names the element of a tag effect whose first run threw, and keeps template bindings off the leak list', () => {
    const output = runFresh(`
      import { JSDOM } from 'jsdom';
      const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
      for (const key of ['window', 'document', 'Node', 'Element', 'HTMLElement', 'MutationObserver', 'Text', 'Comment',
        'DocumentFragment', 'HTMLSelectElement', 'Event']) {
        globalThis[key] ??= dom.window[key];
      }
      const { signal, applyPendingReactiveUpdates, t } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      const tick = () => new Promise(resolve => { setTimeout(resolve, 0); });
      process.on('uncaughtException', () => {});
      const user = signal(null, 'nineUser');
      const card = t.div({ class: 'card' }, ['x']).effect(function nineFitTitle(el) { el.title = user.get().name; });
      document.body.append(card.toElement());
      const label = signal('Save', 'nineTemplateLabel');
      document.body.append(t.template([t.button({ title: label }, [label])]).toElement());
      const items = signal([{ id: 1, name: 'a' }, { id: 2, name: null }], 'nineRows');
      const rows = items.mapWithKey('id', function nineRow(item) {
        return t.li(item.id).effect(function nineMeasure(el) { el.title = item.name.toUpperCase(); });
      });
      document.body.append(t.ul([rows]).toElement());
      const country = signal('fr', 'nineCountry');
      const countries = signal([], 'nineCountries');
      document.body.append(t.select({ prop: { value: country } },
        countries.mapWithKey('code', c => t.option({ value: c.code }, c.name))).toElement());
      await tick();
      applyPendingReactiveUpdates();
      await tick();
      inspect();
      await tick();
      const first = JSON.parse(inspect({ format: 'json' }));
      const text = inspect.why(document.querySelector('.card'));
      label.set('Store');
      items.set(list => list.filter(item => item.id !== 2));
      countries.set([{ code: 'de', name: 'Germany' }, { code: 'fr', name: 'France' }]);
      applyPendingReactiveUpdates();
      await tick();
      inspect();
      const later = JSON.parse(inspect({ format: 'json' }));
      const mismatch = inspect().split('\\n').find(line => line.includes('nineCountry') || line.includes('select'));
      process.stdout.write(JSON.stringify({ first, later, text, mismatch, pageText: inspect({ kind: 'binding' }) }));
    `);
    const { first, later, text, mismatch } = JSON.parse(output.slice(output.indexOf('{')));
    const error = first.errors.find(item => item.label === 'nineFitTitle');
    assert.ok(error, JSON.stringify(first.errors));
    // The .effect() call on the nineFitTitle line of the script above, line 13 of the eval.
    assert.equal(error.source, '[eval1]:13:52');
    assert.match(text, /verdict {2}effect#\d+ "nineFitTitle" div\.card/);
    assert.doesNotMatch(text, /stopped, but its element is on the page/);
    assert.deepEqual(first.stoppedOnPage, []);
    // Bindings in the content of a template on the page still update, so they are not leaks.
    assert.deepEqual(first.leaks, []);
    assert.deepEqual(later.leaks, []);
    // The deleted row took its first-run error with it.
    assert.ok(!later.errors.some(item => item.label === 'nineMeasure'), JSON.stringify(later.errors));
    // A page mismatch line names the binding's line.
    assert.match(mismatch ?? '', /binding#\d+ select \[prop:value\] \S+:\d+:\d+ /);
  });

  it('treats a first-run error from a mapWithKey row as history once the row is deleted', () => {
    const output = runFresh(`
      const { applyPendingReactiveUpdates, effect, signal } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      process.on('uncaughtException', () => {});
      console.error = () => {};
      const items = signal([{ id: 1, name: 'a' }, { id: 2, name: null }], 'nineEffectRows');
      const rows = items.mapWithKey('id', function nineEffectRow(item) {
        effect(function nineLogRow() { item.name.toUpperCase(); });
        return item.id;
      });
      effect(function nineEffectRowsView() { rows.get(); });
      try { applyPendingReactiveUpdates(); } catch {}
      await new Promise(resolve => { setTimeout(resolve, 0); });
      const before = JSON.parse(inspect({ format: 'json' })).errors.map(item => item.label);
      items.set(list => list.filter(item => item.id !== 2));
      applyPendingReactiveUpdates();
      inspect();
      const after = JSON.parse(inspect({ format: 'json' })).errors.map(item => item.label);
      process.stdout.write(JSON.stringify({ before, after }));
    `);
    const { before, after } = JSON.parse(output.slice(output.indexOf('{')));
    assert.ok(before.includes('nineLogRow'), JSON.stringify(before));
    assert.ok(!after.includes('nineLogRow'), JSON.stringify(after));
  });

  it('does not walk large attribute values when it records where a tag was created', () => {
    const big = Array.from({ length: 200000 }, (_, i) => i);
    const buffer = new Float64Array(1e6);
    const start = performance.now();
    for (let i = 0; i < 50; i++) {
      t.div({ prop: { data: big, buffer } });
    }
    assert.ok(performance.now() - start < 200, `took ${performance.now() - start}ms`);
  });

  it('names the listener sites behind a repeated write even when the window holds only the key press', () => {
    const output = runFresh(`
      import { JSDOM } from 'jsdom';
      const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
      for (const key of ['window', 'document', 'Node', 'Element', 'HTMLElement', 'MutationObserver', 'Event']) {
        globalThis[key] ??= dom.window[key];
      }
      const { signal } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      const slide = signal(0, 'nineSlide');
      function onKey() {
        slide.set(n => n + 1);
      }
      for (let i = 0; i < 3; i++) {
        document.addEventListener('keydown', () => onKey());
      }
      const since = inspect.checkpoint();
      document.dispatchEvent(new dom.window.Event('keydown'));
      process.stdout.write(JSON.stringify({ text: inspect({ since }), data: JSON.parse(inspect({ since, format: 'json' })) }));
    `);
    const { text, data } = JSON.parse(output.slice(output.indexOf('{')));
    assert.match(text, /"nineSlide"[^\n]*written 3 times in one task[^\n]*\n {4}Several listeners from one line are still active, document keydown by \S+ \(3 active\)/);
    const item = data.repeatedInTick.find(entry => entry.label === 'nineSlide');
    assert.equal(item.activeListeners[0].active, 3);
    assert.match(text, new RegExp(`drill down  inspect\\.why\\(${item.id}\\)`));
  });

  it('flags results written twice after the input changed, from callbacks no known run started', async () => {
    const query = signal('', 'nineQuery');
    const results = signal([], 'nineResults');
    async function load(q) {
      const list = await new Promise(resolve => {
        setTimeout(() => resolve([`${q}-1`]), q.length === 1 ? 30 : 5);
      });
      results.set(list);
    }
    const handle = effect(function nineLoadResults() {
      const q = query.get();
      if (q) {
        load(q);
      }
    });
    const since = inspect.checkpoint();
    query.set('d');
    applyPendingReactiveUpdates();
    query.set('du');
    applyPendingReactiveUpdates();
    await new Promise(resolve => { setTimeout(resolve, 60); });
    const text = inspect({ since });
    assert.match(text, /"nineResults"[^\n]*written 2 times by [^\n]* after the last write to signal#\d+ "nineQuery"/);
    assert.match(text, /write \d+ \["du-1"\]/);
    assert.ok(summaryData({ since }).asyncRaces.some(item => item.label === 'nineResults'));
    handle.stop();
  });

  it('calls a no-dependency effect that set a value once fine, and does not lead with it', () => {
    const totals = signal({}, 'nineTotals');
    const handle = effect(function nineSetOnce() { totals.set(prev => ({ ...prev, a: 1 })); });
    const since = inspect.checkpoint();
    const text = inspect({ since, limit: 0 });
    assert.match(text, /"nineSetOnce"[^\n]*read no signals, so it ran once to set signal#\d+ "nineTotals" and never reruns\.\n {4}That is fine/);
    const entry = summaryData({ since }).noDependencies.find(item => item.label === 'nineSetOnce');
    assert.equal(entry.wroteOnce, true);
    assert.doesNotMatch(text, new RegExp(`drill down  inspect\\.why\\(${entry.id}\\)`));
    handle.stop();
  });
});

// The globals a jsdom page needs before kensington loads, for runFresh scripts.
const JSDOM_PAGE = `
  import { JSDOM } from 'jsdom';
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
  for (const key of ['window', 'document', 'Node', 'Element', 'HTMLElement', 'MutationObserver', 'Text', 'Comment',
    'DocumentFragment', 'HTMLInputElement', 'Event', 'ShadowRoot']) {
    globalThis[key] ??= dom.window[key];
  }
`;

describe('inspect summary, round ten', () => {
  it('finds template owners once per task, in shadow roots too, so many templates stay fast and are not leaks', () => {
    const output = runFresh(`${JSDOM_PAGE}
      const { signal, applyPendingReactiveUpdates, t } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      for (let i = 0; i < 300; i++) {
        const template = document.createElement('template');
        template.innerHTML = '<div><template><b></b></template></div>';
        document.body.append(template);
      }
      const label = signal('x', 'tenTemplateLabel');
      const fragment = document.createDocumentFragment();
      for (let i = 0; i < 2000; i++) {
        fragment.append(t.li({ title: label }).toElement());
      }
      const host = document.createElement('div');
      document.body.append(host);
      host.attachShadow({ mode: 'open' }).append(t.template([t.button({ title: label }, [label])]).toElement());
      applyPendingReactiveUpdates();
      const start = performance.now();
      inspect();
      const elapsed = performance.now() - start;
      await new Promise(resolve => { setTimeout(resolve, 0); });
      label.set('y');
      applyPendingReactiveUpdates();
      const text = inspect({ kind: 'binding', limit: 0 });
      process.stdout.write(JSON.stringify({ elapsed, button: text.split('\\n').filter(line => line.includes(' button')) }));
    `);
    const { elapsed, button } = JSON.parse(output.slice(output.indexOf('{')));
    assert.ok(elapsed < 2000, `took ${elapsed}ms`);
    assert.ok(button.length > 0);
    assert.ok(button.every(line => !line.includes('(detached)')), button.join('\n'));
  });

  it('does not call appended pages, a chat stream, or a poll beside a one-time input a race', async () => {
    const sleep = ms => new Promise(resolve => { setTimeout(resolve, ms); });
    // Infinite scroll appends each page with an updater.
    const page = signal(0, 'tenPage');
    const items = signal([], 'tenItems');
    const loader = effect(function tenLoader() {
      const p = page.get();
      if (p > 0) {
        sleep(2).then(() => items.set(prev => [...prev, p]));
      }
    });
    const list = effect(function tenList() { items.get(); });
    // A poll writes after the one input change, while a header effect reads that input and a clock.
    const userId = signal(1, 'tenUserId');
    const now = signal(0, 'tenNow');
    const notes = signal([], 'tenNotes');
    const header = effect(function tenHeader() { `${userId.get()} ${now.get()}`; });
    const badge = effect(function tenBadge() { notes.get(); });
    const since = inspect.checkpoint();
    for (let i = 1; i <= 3; i++) {
      page.set(i);
      applyPendingReactiveUpdates();
    }
    await sleep(20);
    applyPendingReactiveUpdates();
    const pages = summaryData({ since }).asyncRaces;
    const later = inspect.checkpoint();
    userId.set(2);
    applyPendingReactiveUpdates();
    for (let i = 0; i < 3; i++) {
      now.set(i + 1);
      applyPendingReactiveUpdates();
      await sleep(1);
      notes.set([i]);
      applyPendingReactiveUpdates();
    }
    const races = [...pages, ...summaryData({ since: later }).asyncRaces];
    assert.deepEqual(races.filter(item => ['tenItems', 'tenNotes'].includes(item.label)), [], JSON.stringify(races));
    for (const handle of [loader, list, header, badge]) {
      handle.stop();
    }
  });

  it('names listeners only for the event behind repeated writes, and counts dispatched writes as events', () => {
    const output = runFresh(`${JSDOM_PAGE}
      const { signal, effect, applyPendingReactiveUpdates } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      const total = signal(0, 'tenTotal');
      effect(function tenShowTotal() { total.get(); });
      for (let i = 0; i < 3; i++) {
        document.addEventListener('visibilitychange', () => {});
      }
      const since = inspect.checkpoint();
      for (const n of [1, 2, 3]) {
        total.set(total.value + n);
      }
      applyPendingReactiveUpdates();
      const loop = JSON.parse(inspect({ since, format: 'json' }));
      const theme = signal('light', 'tenTheme');
      const slide = signal(0, 'tenSlide');
      effect(function tenApplyTheme() { theme.get(); });
      document.addEventListener('keydown', () => { slide.set(slide.value + 1); });
      const later = inspect.checkpoint();
      for (const value of ['dark', 'light']) {
        theme.set(value);
        applyPendingReactiveUpdates();
        document.dispatchEvent(new dom.window.Event('keydown'));
        document.dispatchEvent(new dom.window.Event('keydown'));
        applyPendingReactiveUpdates();
      }
      const keys = JSON.parse(inspect({ since: later, format: 'json' }));
      process.stdout.write(JSON.stringify({ loop, keys }));
    `);
    const { loop, keys } = JSON.parse(output.slice(output.indexOf('{')));
    const item = loop.repeatedInTick.find(entry => entry.label === 'tenTotal');
    assert.ok(item, JSON.stringify(loop.repeatedInTick));
    assert.deepEqual(item.activeListeners, []);
    assert.deepEqual(keys.asyncRaces, []);
  });

  it('does not call a proxied array a type change, and copies no large store on every set', () => {
    const rows = signal([], 'tenProxyRows');
    const since = inspect.checkpoint();
    rows.set(new Proxy([1, 2], {}));
    rows.set([1, 2, 3]);
    const warnings = summaryData({ since }).warnings.filter(item => item.code === 'set-type-changed'
      && item.label === 'tenProxyRows');
    assert.deepEqual(warnings, []);
    const byId = {};
    for (let i = 0; i < 100000; i++) {
      byId[`u${i}`] = { id: i };
    }
    const store = signal({ byId, selected: null }, 'tenStore');
    const start = performance.now();
    for (let i = 0; i < 50; i++) {
      store.set({ ...store.value, selected: i });
    }
    assert.ok(performance.now() - start < 150, `took ${performance.now() - start}ms`);
  });

  it('does not call a guarded load superseded when a later run starts other async work', async () => {
    const theme = signal('light', 'tenGuardTheme');
    const profile = signal(null, 'tenGuardProfile');
    let loaded = false;
    const panel = effect(function tenProfilePanel() {
      theme.get();
      if (!loaded) {
        loaded = true;
        new Promise(resolve => { setTimeout(resolve, 5); }).then(() => profile.set({ name: 'Ann' }));
      }
      Promise.resolve().then(() => {});
    });
    const since = inspect.checkpoint();
    theme.set('dark');
    applyPendingReactiveUpdates();
    await new Promise(resolve => { setTimeout(resolve, 20); });
    const warnings = summaryData({ since }).warnings.filter(item => item.code === 'superseded-async-write'
      && item.label === 'tenGuardProfile');
    assert.deepEqual(warnings, []);
    panel.stop();
  });

  it('says a reader stopped by its own first-run throw is listed under errors, with no stop site', () => {
    const output = runFresh(`
      const { signal, effect, applyPendingReactiveUpdates } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      console.error = () => {};
      const config = signal(null, 'tenConfig');
      try {
        effect(function tenApplyTheme() { config.get().theme; });
      } catch {}
      inspect();
      config.set({ theme: 'dark' });
      applyPendingReactiveUpdates();
      process.stdout.write(JSON.stringify({ text: inspect() }));
    `);
    const { text } = JSON.parse(output.slice(output.indexOf('{')));
    assert.match(text, /"tenConfig"[^\n]*\n {4}effect#\d+ "tenApplyTheme", which read it, was stopped when its first run threw\.\n {4}That error is listed under errors/);
    assert.doesNotMatch(text, /was stopped in tick/);
  });

  it('keeps the caching advice when a reader dropped a signal after a count changed', () => {
    const qty = signal(1, 'tenQty');
    const rate = signal(1, 'tenRate');
    let cached;
    const price = computed(function tenPriceText() {
      cached ??= rate.get();
      return qty.get() * cached;
    });
    const view = effect(function tenShowPrice() { price.get(); });
    qty.set(2);
    applyPendingReactiveUpdates();
    inspect();
    rate.set(0.9);
    applyPendingReactiveUpdates();
    const line = unreadLine(inspect(), 'tenRate');
    assert.match(line, /Read the signal with \.get\(\) on every run rather than caching it/);
    view.stop();
  });

  it('names a set signal a rerun threw away for a fresh one from its line, and not a keyed one', () => {
    function rowsFor(keyed) {
      const faqs = signal([1, 2], `tenFaqs${keyed ? 'Keyed' : ''}`);
      const rows = computed(function tenFaqRows() {
        return faqs.get().map(id => (keyed ? signal(false, `tenOpen${id}`) : signal(false)));
      });
      const view = effect(function tenFaqView() {
        for (const open of rows.get()) {
          open.get();
        }
      });
      rows.value[0].set(true);
      applyPendingReactiveUpdates();
      const since = inspect.checkpoint();
      faqs.set(list => [...list, 3]);
      applyPendingReactiveUpdates();
      const data = summaryData({ since });
      const text = inspect({ since });
      view.stop();
      return { data, text };
    }
    const unkeyed = muted(() => rowsFor(false));
    const item = unkeyed.data.churn.find(entry => entry.type === 'discarded');
    assert.ok(item, JSON.stringify(unkeyed.data.churn));
    assert.equal(item.lost.sets, 1);
    assert.equal(item.lost.value, 'true');
    assert.equal(item.lost.ref, `signal#${item.lost.id}`);
    assert.equal(item.owner.label, 'tenFaqRows');
    assert.equal(item.fresh.kind, 'signal');
    assert.match(unkeyed.text, /set 1 time, last true, was thrown away when computed#\d+ "tenFaqRows" reran in tick \d+, and a fresh unset one from the same line/);
    assert.match(unkeyed.text, /reactive\/lists\.md#reactive-primitives-inside-a-computed-need-a-key-to-persist/);
    // The lead is a why, never the hot list.
    assert.match(unkeyed.text, /drill down {2}inspect\.why\(\d+\)$/);
    const keyed = muted(() => rowsFor(true));
    assert.deepEqual(keyed.data.churn, []);
  });

  it('flags an older value written back into a typed field, lists every writer line, and not an echo elsewhere', () => {
    function run(fix) {
      return runFresh(`${JSDOM_PAGE}
        const { signal, t, applyPendingReactiveUpdates } = await import('kensington');
        const { inspect } = await import('kensington/inspect');
        const name = signal('', 'tenName');
        const saved = signal('', 'tenSavedName');
        function onNameInput(e) {
          const v = e.target.value;
          name.set(v);
          new Promise(resolve => { setTimeout(() => resolve(v.trim()), 15); }).then(clean => {
            (${fix} ? saved : name).set(clean);
          });
        }
        document.body.append(t.form([t.input({ id: 'name', prop: { value: name }, oninput: onNameInput })]).toElement());
        applyPendingReactiveUpdates();
        const input = document.querySelector('#name');
        const since = inspect.checkpoint();
        for (const ch of ['A', 'n', 'n', ' ', 'L', 'e', 'e']) {
          input.value += ch;
          input.dispatchEvent(new dom.window.Event('input'));
          await new Promise(resolve => { setTimeout(resolve, 6); });
        }
        await new Promise(resolve => { setTimeout(resolve, 40); });
        applyPendingReactiveUpdates();
        const data = JSON.parse(inspect({ since, format: 'json' }));
        process.stdout.write(JSON.stringify({ text: inspect({ since }), data, detail: inspect(name) }));
      `);
    }
    const first = run(false);
    const broken = JSON.parse(first.slice(first.indexOf('{')));
    const item = broken.data.asyncRaces.find(entry => entry.type === 'writeBack');
    assert.ok(item, JSON.stringify(broken.data.asyncRaces));
    assert.equal(item.label, 'tenName');
    assert.match(broken.text, /"tenName"[^\n]*bound to input#name's value, was written from an async callback \(\S+\) with "[^"]*", a value it held before the listener at \S+ last wrote/);
    assert.match(broken.text, /\n {4}writers since load {2}\S+ from listeners \(7 writes\), \S+ after an await or in a timer \(\d+ writes\)/);
    assert.match(broken.detail, /writers {2}\S+ from listeners \(7 writes\), \S+ after an await or in a timer/);
    const output = run(true);
    const fixed = JSON.parse(output.slice(output.indexOf('{')));
    assert.deepEqual(fixed.data.asyncRaces, []);
  });

  it('flags a value copied before the latest change in a delayed callback, and not the current value', () => {
    function run(fix) {
      const output = runFresh(`${JSDOM_PAGE}
        const { signal, t, applyPendingReactiveUpdates } = await import('kensington');
        const { inspect } = await import('kensington/inspect');
        const draft = signal('', 'tenDraft');
        const saved = signal('', 'tenSaved');
        let timer;
        const save = text => {
          clearTimeout(timer);
          timer = setTimeout(() => saved.set(text), 10);
        };
        function onInput(e) {
          if (${fix}) {
            draft.set(e.target.value);
            save(draft.value);
          } else {
            save(draft.value);
            draft.set(e.target.value);
          }
        }
        document.body.append(t.textarea({ id: 'note', oninput: onInput }).toElement());
        applyPendingReactiveUpdates();
        const note = document.querySelector('#note');
        const since = inspect.checkpoint();
        for (const text of ['h', 'hi', 'hi!']) {
          note.value = text;
          note.dispatchEvent(new dom.window.Event('input'));
          await new Promise(resolve => { setTimeout(resolve, 2); });
        }
        await new Promise(resolve => { setTimeout(resolve, 30); });
        process.stdout.write(JSON.stringify({ data: JSON.parse(inspect({ since, format: 'json' })), text: inspect({ since }) }));
      `);
      return JSON.parse(output.slice(output.indexOf('{')));
    }
    const broken = run(false);
    const item = broken.data.asyncRaces.find(entry => entry.type === 'staleCopy');
    assert.ok(item, JSON.stringify(broken.data.asyncRaces));
    assert.match(broken.text, /"tenSaved"[^\n]*was set to "hi" by \S+, in a callback a listener scheduled while signal#\d+ "tenDraft" held that value\.\n {4}A listener wrote signal#\d+ "tenDraft" again before it ran, write \d+ "hi!"/);
    // A guess, worded as one, that never leads the drill-down while nothing else is listed.
    assert.match(broken.text, /If signal#\d+ "tenSaved" records an earlier value on purpose, such as what was last saved or the previous value, this is expected/);
    const fixed = run(true);
    assert.deepEqual(fixed.data.asyncRaces.filter(entry => entry.type === 'staleCopy'), []);
  });
});

// Scenarios from the round eleven review. Each runs in a fresh process with a JSDOM page, and each
// checks its own labels, since the scenarios share one inspect state.
const ROUND_ELEVEN_PAGE = `${JSDOM_PAGE}
  const { signal, effect, computed, t, applyPendingReactiveUpdates: flush } = await import('kensington');
  const { inspect } = await import('kensington/inspect');
  const tick = ms => new Promise(resolve => { setTimeout(resolve, ms ?? 0); });
  const fire = (el, type, props = {}) => {
    const event = new dom.window.Event(type, { bubbles: true });
    Object.assign(event, props);
    el.dispatchEvent(event);
  };
  const results = {};
  const record = (name, since) => {
    results[name] = { data: JSON.parse(inspect({ since, format: 'json' })), text: inspect({ since }) };
  };
`;

function roundEleven(body) {
  const output = runFresh(`${ROUND_ELEVEN_PAGE}${body}
    process.stdout.write(JSON.stringify(results));`);
  return JSON.parse(output.slice(output.indexOf('{')));
}

function racesFor(result, label) {
  return result.data.asyncRaces.filter(item => item.label === label);
}

// A listener schedules a timer, the user types on, a fake clock runs the timer inside the test,
// and the test then trims the value itself. That write is the test's, not the timer's.
function fakeClockTrim(installBeforeLoad) {
  const install = "mock.timers.enable({ apis: ['setTimeout'] });";
  const output = runFresh(`${JSDOM_PAGE}
    import { mock } from 'node:test';
    ${installBeforeLoad ? install : ''}
    const { signal, t, applyPendingReactiveUpdates: flush } = await import('kensington');
    const { inspect } = await import('kensington/inspect');
    ${installBeforeLoad ? '' : install}
    const fire = el => el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    const name = signal('', 'fakeClockName');
    let first = true;
    const input = t.input({ value: name, oninput: e => {
      name.set(e.target.value);
      if (first) {
        first = false;
        setTimeout(() => {}, 10);
      }
    } }).toElement();
    document.body.append(input);
    flush();
    const since = inspect.checkpoint();
    input.value = 'abc'; fire(input); flush();
    input.value = 'abc '; fire(input); flush();
    mock.timers.tick(20);
    name.set('abc');
    flush();
    process.stdout.write(inspect({ since, format: 'json' }));
  `);
  return JSON.parse(output.slice(output.indexOf('{')));
}

describe('inspect summary under a fake clock', () => {
  it('does not tie a write the test makes after a synchronous tick to the timer the tick ran', () => {
    for (const beforeLoad of [true, false]) {
      const data = fakeClockTrim(beforeLoad);
      assert.deepEqual(data.asyncRaces, [], `installed ${beforeLoad ? 'before' : 'after'} load`);
    }
  });
});

describe('inspect summary, round eleven', () => {
  it('flags a write-back only for a callback scheduled before the latest keystroke', () => {
    const results = roundEleven(`
      {
        // A debounced trim after typing stops acts on what the user typed last.
        const name = signal('', 'elevenTrim');
        let timer;
        const input = t.input({ id: 'trim', value: name, oninput: e => {
          name.set(e.target.value);
          clearTimeout(timer);
          timer = setTimeout(() => name.set(name.value.trim()), 5);
        } }).toElement();
        document.body.append(input);
        flush();
        const since = inspect.checkpoint();
        for (const v of ['ab', 'abc', 'abc ']) { input.value = v; fire(input, 'input'); flush(); }
        await tick(20); flush();
        record('trim', since);
      }
      {
        // An optimistic rename rolls back to the last saved value when the save fails.
        const title = signal('Draft', 'elevenTitle');
        let saved = 'Draft';
        let fail = false;
        const save = v => (fail ? Promise.reject(new Error('offline')) : Promise.resolve())
          .then(() => { saved = v; }, () => title.set(saved));
        const input = t.input({ id: 'title', value: title, onchange: e => { title.set(e.target.value); save(e.target.value); } }).toElement();
        document.body.append(input);
        flush();
        input.value = 'Report'; fire(input, 'change'); flush(); await tick(5);
        const since = inspect.checkpoint();
        fail = true;
        input.value = 'Report v2'; fire(input, 'change'); flush();
        await tick(5); flush();
        record('rollback', since);
      }
      {
        // An undo queued from a shortcut puts back the text from before the latest keystroke.
        const text = signal('', 'elevenUndo');
        const history = [];
        const area = t.textarea({ id: 'undo', value: text, oninput: e => { history.push(text.value); text.set(e.target.value); } }).toElement();
        document.body.append(area);
        area.addEventListener('keydown', () => { queueMicrotask(() => text.set(history.pop())); });
        flush();
        const since = inspect.checkpoint();
        for (const v of ['he', 'hel', 'hell']) { area.value = v; fire(area, 'input'); flush(); }
        fire(area, 'keydown'); await tick(); flush();
        record('undo', since);
      }
      {
        // A slow response copied into the draft by an effect overwrites what the user typed.
        const draft = signal('', 'elevenDraft');
        const profile = signal({ name: '' }, 'elevenProfile');
        effect(function copyProfile() { draft.set(profile.get().name); });
        const input = t.input({ id: 'draft', value: draft, oninput: e => {
          draft.set(e.target.value);
          const v = e.target.value;
          setTimeout(() => profile.set({ name: v }), v.length === 2 ? 30 : 1);
        } }).toElement();
        document.body.append(input);
        flush();
        const since = inspect.checkpoint();
        for (const v of ['ab', 'abc']) { input.value = v; fire(input, 'input'); flush(); }
        await tick(50); flush();
        record('effectEcho', since);
      }
      {
        // A listener that awaits a slow save and then writes what it saved.
        const name = signal('', 'elevenAwait');
        const delays = { ab: 30, abc: 1 };
        const input = t.input({ id: 'await', value: name, oninput: async e => {
          const v = e.target.value;
          name.set(v);
          await new Promise(resolve => { setTimeout(resolve, delays[v] ?? 1); });
          name.set(v);
        } }).toElement();
        document.body.append(input);
        flush();
        const since = inspect.checkpoint();
        for (const v of ['ab', 'abc']) { input.value = v; fire(input, 'input'); flush(); }
        await tick(50); flush();
        record('awaitEcho', since);
      }
    `);
    assert.deepEqual(racesFor(results.trim, 'elevenTrim'), [], results.trim.text);
    assert.deepEqual(racesFor(results.rollback, 'elevenTitle'), [], results.rollback.text);
    assert.deepEqual(racesFor(results.undo, 'elevenUndo'), [], results.undo.text);
    const echo = racesFor(results.effectEcho, 'elevenDraft');
    assert.equal(echo.length, 1, results.effectEcho.text);
    assert.equal(echo[0].type, 'writeBack');
    assert.match(echo[0].text, /was written by an effect that copied what an async callback \(\S+\) set with "ab", a value it held before the listener at \S+ last wrote "abc"/);
    assert.match(echo[0].text, /unless it restores a value after a failed save/);
    // The control is an object like the other entities.
    assert.match(echo[0].control.ref, /^binding#\d+$/);
    const awaited = racesFor(results.awaitEcho, 'elevenAwait');
    assert.equal(awaited.length, 1, results.awaitEcho.text);
    assert.equal(awaited[0].type, 'writeBack');
  });

  it('keeps value copies and response races to the cases that look like bugs', () => {
    const results = roundEleven(`
      {
        // Autosave records what the server saved, which trails the draft while the user types.
        const draft = signal('', 'elevenAutoDraft');
        const lastSaved = signal('', 'elevenLastSaved');
        const api = v => new Promise(resolve => { setTimeout(() => resolve(v), 20); });
        const area = t.textarea({ id: 'auto', value: draft, oninput: e => draft.set(e.target.value) }).toElement();
        document.body.append(area);
        setTimeout(async () => { const v = draft.value; lastSaved.set(await api(v)); }, 10);
        flush();
        const since = inspect.checkpoint();
        area.value = 'hello'; fire(area, 'input'); flush();
        await tick(15);
        area.value = 'hello!'; fire(area, 'input'); flush();
        await tick(40); flush();
        record('autosave', since);
      }
      {
        // A throttle that keeps the value from the first keystroke of its window.
        const draft = signal('', 'elevenThrottleDraft');
        const saved = signal('', 'elevenThrottleSaved');
        let timer = null;
        const input = t.input({ id: 'throttle', value: draft, oninput: e => {
          const v = e.target.value;
          draft.set(v);
          if (timer === null) {
            timer = setTimeout(() => { saved.set(v); timer = null; }, 10);
          }
        } }).toElement();
        document.body.append(input);
        flush();
        const since = inspect.checkpoint();
        for (const v of ['he', 'hel', 'hell', 'hello']) { input.value = v; fire(input, 'input'); flush(); }
        await tick(20); flush();
        record('throttle', since);
      }
      {
        // Unrelated small numbers that match, one from an interval's updater.
        const count = signal(0, 'elevenCount');
        const page = signal(1, 'elevenPage');
        const tenths = signal(0, 'elevenTenths');
        const button = t.button({ id: 'inc', onclick: () => count.set(count.value + 1) }, '+').toElement();
        document.body.append(button);
        const since = inspect.checkpoint();
        const every = setInterval(() => tenths.set(n => n + 1), 3);
        for (let i = 0; i < 3; i++) { button.click(); await tick(5); }
        setTimeout(() => page.set(2), 5);
        await tick(20); flush();
        clearInterval(every);
        record('numbers', since);
      }
      {
        // A poll unrelated to the input of an effect that loads the rate.
        const currency = signal('USD', 'elevenCurrency');
        const rate = signal(1, 'elevenRate');
        const price = signal(100, 'elevenPrice');
        const getRate = c => new Promise(resolve => { setTimeout(() => resolve({ USD: 1, EUR: 0.9, GBP: 0.8, JPY: 150 }[c]), 1); });
        effect(function loadRate() { const c = currency.get(); getRate(c).then(r => { if (c === currency.value) { rate.set(r); } }); });
        document.body.append(t.p(() => (price.get() * rate.get()).toFixed(2)).toElement());
        flush(); await tick(5);
        const since = inspect.checkpoint();
        for (const c of ['EUR', 'GBP', 'JPY']) { currency.set(c); flush(); await tick(5); }
        let p = 100;
        for (let i = 0; i < 3; i++) { setTimeout(() => price.set(++p), 1); await tick(5); }
        flush();
        record('poll', since);
      }
      {
        // Search results where a slow response for an older query lands last.
        const query = signal('', 'elevenQuery');
        const found = signal([], 'elevenResults');
        const fetchResults = q => new Promise(resolve => { setTimeout(() => resolve([q + '-1']), q.length === 1 ? 40 : 5); });
        async function load(q) { const list = await fetchResults(q); found.set(list); }
        effect(function loadResults() { const q = query.get(); if (q) { load(q); } });
        flush();
        const since = inspect.checkpoint();
        query.set('d'); flush(); await tick(2);
        query.set('du'); flush(); await tick(2);
        query.set('dua'); flush();
        await tick(60); flush();
        record('race', since);
      }
      {
        // Infinite scroll that appends each page to the current list when it lands.
        const page = signal(1, 'elevenScrollPage');
        const items = signal([], 'elevenScrollItems');
        const api = n => new Promise(resolve => { setTimeout(() => resolve(['p' + n]), 10); });
        effect(function loadPage() { const n = page.get(); api(n).then(rows => items.set([...items.value, ...rows])); });
        await tick(20); flush();
        const since = inspect.checkpoint();
        page.set(2); flush(); await tick(2); page.set(3); flush();
        await tick(30); flush();
        record('scroll', since);
      }
    `);
    assert.deepEqual(racesFor(results.autosave, 'elevenLastSaved'), [], results.autosave.text);
    const throttle = racesFor(results.throttle, 'elevenThrottleSaved');
    assert.equal(throttle.length, 1, results.throttle.text);
    assert.equal(throttle[0].type, 'staleCopy');
    assert.match(throttle[0].text, /was set to "he" by \S+, in a callback a listener scheduled while signal#\d+ "elevenThrottleDraft" held that value/);
    assert.deepEqual(results.numbers.data.asyncRaces, [], results.numbers.text);
    assert.deepEqual(racesFor(results.poll, 'elevenPrice'), [], results.poll.text);
    const race = racesFor(results.race, 'elevenResults');
    assert.equal(race.length, 1, results.race.text);
    assert.equal(race[0].type, 'race');
    // A race has text in JSON too.
    assert.match(race[0].text, /If these writes do not answer requests that effect started, such as a poll, this is expected/);
    assert.equal(results.scroll.data.warnings.filter(item => item.code === 'superseded-async-write').length, 0,
      results.scroll.text);
  });

  it('gives no-op, unread, and rerun advice only where it fits, and never leads with it', () => {
    const results = roundEleven(`
      {
        const tab = signal('home', 'elevenTab');
        const button = t.button({ onclick: () => tab.set('home') }, 'home').toElement();
        document.body.append(button, t.p(tab).toElement());
        flush();
        const since = inspect.checkpoint();
        button.click(); flush();
        record('tab', since);
      }
      {
        const likes = signal(1, 'elevenLikes');
        const before = likes.value;
        document.body.append(t.p(likes).toElement());
        flush();
        likes.set(2); flush();
        const since = inspect.checkpoint();
        await tick(1);
        likes.set(before + 1); likes.set(before + 1); flush();
        record('counter', since);
      }
      {
        const tab = signal('settings', 'elevenPanel');
        const draft = signal('x1', 'elevenPanelDraft');
        effect(function panel() { if (tab.get() === 'settings') { draft.get(); } });
        flush();
        const since = inspect.checkpoint();
        tab.set('profile'); flush();
        draft.set('x2'); flush();
        record('enum', since);
      }
      {
        const users = [{ id: 1, name: 'Alice' }, { id: 2, name: 'Bob' }];
        const selected = signal(1, 'elevenUser');
        const form = computed(function userForm() { return { draft: signal(users.find(u => u.id === selected.get()).name) }; });
        const view = computed(function userView() { const f = form.get(); return t.input({ id: 'user', value: f.draft, oninput: e => f.draft.set(e.target.value) }); });
        document.body.append(t.div(view).toElement());
        flush();
        const since = inspect.checkpoint();
        const input = document.querySelector('#user');
        input.value = 'Alicia'; fire(input, 'input'); flush();
        selected.set(2); flush(); await tick();
        record('reset', since);
      }
      {
        const pageNumber = signal(1, 'elevenPageNumber');
        const view = computed(function pageView() {
          const p = pageNumber.get();
          const loaded = signal(false);
          setTimeout(() => loaded.set(true), 1);
          return t.div({ 'data-loaded': loaded }, 'page ' + p);
        });
        document.body.append(t.div(view).toElement());
        flush(); await tick(5);
        const since = inspect.checkpoint();
        pageNumber.set(2); flush();
        record('page', since);
        await tick(5); flush();
      }
      {
        const names = signal(['a', 'b', 'c'], 'elevenNames');
        const rows = names.transform(list => list.map(name => {
          const armed = signal(false);
          return t.li({ 'data-name': name, 'data-armed': armed }, [t.button({ class: 'del', onclick: () => {
            if (armed.value) { names.set(names.value.filter(x => x !== name)); } else { armed.set(true); }
          } }, 'x')]);
        }), 'elevenRows');
        document.body.append(t.ul(rows).toElement());
        flush();
        const since = inspect.checkpoint();
        const button = () => document.querySelector('li[data-name="b"] .del');
        fire(button(), 'click'); flush();
        fire(button(), 'click'); flush(); await tick();
        record('delete', since);
      }
    `);
    const tab = results.tab.data.noopSets.find(item => item.label === 'elevenTab');
    assert.equal(tab?.advice, 'harmless', results.tab.text);
    // A harmless no-op set is in the data and the counts, but not a section of its own.
    assert.doesNotMatch(results.tab.text, /\nnoop sets \(/);
    assert.match(results.tab.text, /noopSets=\+\d/);
    assert.doesNotMatch(results.tab.text, /drill down {2}inspect\.why/);
    const counter = results.counter.data.noopSets.find(item => item.label === 'elevenLikes');
    assert.equal(counter?.advice, 'bug', results.counter.text);
    assert.match(results.counter.text, /"elevenLikes"[^\n]*\n {4}If it was meant to change, it may be a value captured before an await or in a closure/);
    // A string that names a tab or mode picked another branch, so there is no caching advice.
    assert.match(results.enum.text, /"elevenPanelDraft"[^\n]*\n {4}[^\n]*still reads that signal, so it took another branch/);
    assert.doesNotMatch(results.enum.text, /drill down {2}inspect\.why/);
    for (const name of ['reset', 'page', 'delete']) {
      assert.deepEqual(results[name].data.churn.filter(item => item.type === 'discarded'), [], results[name].text);
    }
  });

  it('groups listeners by line, counts writes per dispatch, and names listeners an async handler ran', () => {
    const results = roundEleven(`
      {
        const room = signal('general', 'elevenRoom');
        const messages = signal([], 'elevenMessages');
        let current = null;
        function onMessage(e) { messages.set(list => [...list, e.detail]); }
        effect(function joinRoom() {
          const name = room.get();
          current = name;
          document.removeEventListener('chat:' + current, onMessage);
          document.addEventListener('chat:' + name, onMessage);
        });
        flush();
        const since = inspect.checkpoint();
        room.set('random'); flush();
        record('rooms', since);
      }
      {
        const saves = signal(0, 'elevenSaves');
        for (let i = 0; i < 3; i++) {
          document.addEventListener('keyup', async () => { await Promise.resolve(); saves.set(saves.value + 1); });
        }
        flush();
        const since = inspect.checkpoint();
        fire(document, 'keyup'); await tick(); flush();
        record('async', since);
      }
      {
        const count = signal(0, 'elevenClicks');
        const button = t.button({ onclick: () => count.set(n => n + 1) }, '+').toElement();
        document.body.append(button);
        flush();
        const since = inspect.checkpoint();
        for (let i = 0; i < 3; i++) { button.click(); }
        flush();
        record('clicks', since);
      }
      {
        const n = signal(1, 'elevenSum');
        const total = computed(function sum() {
          const acc = signal(0);
          for (let i = 0; i < n.get(); i++) { acc.set(acc.value + i); }
          return acc.get();
        });
        document.body.append(t.p(total).toElement());
        flush();
        const since = inspect.checkpoint();
        n.set(5); flush();
        record('temporary', since);
      }
    `);
    const piled = results.rooms.data.pilingUp.find(item => item.what.startsWith('document chat:'));
    assert.ok(piled, results.rooms.text);
    assert.equal(piled.what, 'document chat:*');
    assert.deepEqual(piled.types, ['chat:general', 'chat:random']);
    assert.match(results.rooms.text, /document chat:\* by \S+ {2}2 active \(chat:general, chat:random\), up from 1 at checkpoint\.\n {4}Each was added under another event name/);
    const repeated = results.async.data.repeatedInTick.find(item => item.label === 'elevenSaves');
    assert.ok(repeated, results.async.text);
    assert.match(results.async.text, /"elevenSaves"[^\n]*\n {4}Several listeners from one line are still active, document keyup by \S+ \(3 active\)/);
    const clicks = results.clicks.data.repeatedInTick.filter(item => item.label === 'elevenClicks');
    assert.deepEqual(clicks, [], results.clicks.text);
    assert.deepEqual(results.temporary.data.repeatedInTick, [], results.temporary.text);
  });

  it('flags a key that moved to another item, a hydration that changed text, and collapses one loop', () => {
    const results = roundEleven(`
      const { renderForHydration, registerComponents } = await import('kensington');
      {
        const items = signal([{ id: 'a' }, { id: 'b' }, { id: 'c' }], 'elevenItems');
        const rows = items.transform(list => list.map((item, i) => ({ ...item, pos: i })), 'elevenPositions');
        function row(item) {
          const starred = signal(false, 'elevenStarred');
          return t.li({ class: 'row' }, [
            t.button({ class: 'star', onclick: () => starred.set(s => !s) }, starred.transform(s => (s ? 'on' : 'off'))),
            t.button({ class: 'del', onclick: () => items.set(list => list.filter(x => x.id !== item.id)) }, 'x'),
          ]);
        }
        document.body.append(t.ul({ id: 'keyed' }, rows.mapWithKey('pos', row)).toElement());
        flush();
        document.querySelectorAll('#keyed .star')[1].click(); flush();
        const since = inspect.checkpoint();
        document.querySelectorAll('#keyed .del')[0].click(); flush();
        record('position', since);
      }
      {
        const items = signal([{ id: 'a' }, { id: 'b' }, { id: 'c' }], 'elevenSlots');
        const rows = items.transform(list => list.map((item, i) => ({ ...item, pos: i })), 'elevenSlotPositions');
        function slot(item) {
          const hovered = signal(false, 'elevenHovered');
          return t.li({ onmouseenter: () => hovered.set(true) }, item.id);
        }
        document.body.append(t.ul(rows.mapWithKey('pos', slot)).toElement());
        flush();
        const since = inspect.checkpoint();
        items.set(list => list.slice(1)); flush();
        record('unset', since);
      }
      {
        const SYMBOLS = { USD: '$', EUR: '€' };
        function elevenPrice(state, env) {
          const qty = signal(state.qty, 'elevenQty');
          return t.div({ id: 'price-box' }, [t.p({ id: 'price' }, qty.transform(n => SYMBOLS[env.currency] + (n * 10).toFixed(2)))]);
        }
        const host = document.createElement('div');
        host.innerHTML = renderForHydration(elevenPrice, { qty: 1 }, 'elevenPrice', { context: { currency: 'EUR' } }).toString();
        document.body.append(host);
        const since = inspect.checkpoint();
        registerComponents({ elevenPrice }, { context: { currency: 'USD' } });
        await tick(20); flush();
        record('hydration', since);
      }
      {
        const tag = signal('a', 'elevenTag');
        effect(function lower() { const v = tag.get(); if (tag.value.length < 40) { tag.set(v.toLowerCase() + 'x'); } });
        effect(function upper() { const v = tag.get(); if (tag.value.length < 40) { tag.set(v.toUpperCase() + 'y'); } });
        flush();
        record('loop');
      }
    `);
    const moved = results.position.data.keyMoves[0];
    assert.ok(moved, results.position.text);
    assert.equal(moved.label, 'elevenStarred');
    // Key 0 moved too, but its star was never set, so the set star of key 1 is the state that moved.
    assert.equal(moved.from, 'id "b"');
    assert.equal(moved.to, 'id "c"');
    assert.match(results.position.text, /mapWithKey at \S+ kept key 1 while its item changed from id "b" to id "c" in tick \d+\.\n {4}State made in the row, signal#\d+ "elevenStarred", stays with the key/);
    assert.deepEqual(results.unset.data.keyMoves, [], results.unset.text);
    const hydration = results.hydration.data.hydrationChanged[0];
    assert.ok(hydration, results.hydration.text);
    const { name, element, from, to } = hydration;
    assert.deepEqual([name, element, from, to], ['elevenPrice', 'p#price', '"€10.00"', '"$10.00"']);
    // A two-effect loop is listed once for its set of effects, not once per turn. Each step writes
    // the tag the other one reads.
    const cycles = results.loop.data.cycles.map(cycle => cycle.steps.map(step => step.effect.label));
    assert.deepEqual(cycles, [['lower', 'upper']], results.loop.text);
    const written = results.loop.data.cycles[0].steps.map(step => step.writes.label);
    assert.deepEqual(written, ['elevenTag', 'elevenTag']);
  });

  it('names a stopped sibling, state kept by a cache, the initial value to key, and keeps long strings short', () => {
    const results = roundEleven(`
      {
        const lines = signal([{ id: 1, price: 2 }, { id: 2, price: 10 }], 'elevenLines');
        const totals = signal({}, 'elevenTotals');
        const rowEffects = new Map();
        function line(item) {
          rowEffects.set(item.id, effect(function trackLine() { totals.set(prev => ({ ...prev, [item.id]: item.price })); }));
          return t.li({ class: 'line' }, [t.button({ class: 'remove', onclick: () => {
            rowEffects.get(item.id).stop();
            lines.set(list => list.filter(l => l.id !== item.id));
          } }, 'x')]);
        }
        document.body.append(t.ul({ id: 'lines' }, lines.mapWithKey('id', line)).toElement());
        flush();
        const since = inspect.checkpoint();
        document.querySelectorAll('#lines .remove')[1].click(); flush();
        record('sibling', since);
      }
      {
        const inbox = signal([], 'elevenInbox');
        const cache = new Map();
        const selectedFor = message => {
          let selected = cache.get(message);
          if (selected === undefined) {
            selected = signal(false);
            cache.set(message, selected);
          }
          return selected;
        };
        const count = computed(function selectedCount() { return inbox.get().filter(m => selectedFor(m).get()).length; });
        document.body.append(t.p(count).toElement());
        const poll = () => { inbox.set([1, 2, 3, 4, 5].map(id => ({ id }))); flush(); };
        poll();
        inspect();
        for (let i = 0; i < 4; i++) { poll(); }
        record('cache');
      }
      {
        const faqs = signal([{ id: 1 }, { id: 2 }], 'elevenFaqs');
        const rows = faqs.transform(list => list.map(item => {
          const open = signal('closed');
          return t.li([t.button({ class: 'q', onclick: () => open.set('open') }, 'q' + item.id), t.span(open)]);
        }), 'elevenFaqRows');
        document.body.append(t.ul(rows).toElement());
        flush();
        document.querySelector('.q').click(); flush();
        const since = inspect.checkpoint();
        faqs.set(list => [...list, { id: 3 }]); flush();
        record('discarded', since);
      }
      {
        const doc = signal('', 'elevenDoc');
        const since = inspect.checkpoint();
        doc.set('x'.repeat(1000000));
        record('long', since);
      }
    `);
    const sibling = results.sibling.data.noDependencies.find(item => item.wroteOnce && item.stoppedSibling !== null);
    assert.ok(sibling, results.sibling.text);
    assert.match(results.sibling.text, /from the same line, was stopped, and what it set in signal#\d+ "elevenTotals" was never undone/);
    assert.doesNotMatch(results.sibling.text, /That is fine for a value set once/);
    // The rolling baseline moved with the JSON call, so the text is read from the data.
    const churn = results.cache.data.churn.find(item => item.type === 'churn');
    assert.ok(churn?.kept > 0, JSON.stringify(results.cache.data.churn));
    assert.match(churn.text, /still in memory\. Garbage not yet collected looks the same, but so does a cache keyed by an object made fresh each time/);
    const discarded = results.discarded.data.churn.find(item => item.type === 'discarded');
    assert.ok(discarded, results.discarded.text);
    assert.match(discarded.text, /Give it a key, as signal\("closed", 'name'\)/);
    assert.match(discarded.text, /If the rerun is meant to start fresh state, as for another record or page, this is expected/);
    const long = results.long.data.sets.find(item => item.label === 'elevenDoc');
    assert.ok(long.recent[0].value.length < 300, String(long.recent[0].value.length));
  });
});

describe('inspect summary, round twelve', () => {
  it('names a loop still writing after its element left the page, and a .value read that missed a change', () => {
    const results = roundEleven(`
      {
        const handles = [];
        function spinner() {
          const angle = signal(0, 'twelveAngle');
          let handle;
          function frame() {
            angle.set(a => (a + 6) % 360);
          }
          const el = t.div({ class: 'spinner' }, angle.transform(a => a + 'deg'));
          el.addConnectedCallback(() => { handle = setInterval(frame, 2); handles.push(handle); });
          el.addDisconnectedCallback(() => { if (globalThis.twelveFix) { clearInterval(handle); } });
          return el;
        }
        const slot = t.div().toElement();
        document.body.append(slot);
        for (const fix of [false, true]) {
          globalThis.twelveFix = fix;
          const since = inspect.checkpoint();
          for (let i = 0; i < 2; i++) {
            slot.replaceChildren(spinner().toElement());
            await tick(10);
            slot.replaceChildren();
            await tick(10);
          }
          await tick(20);
          record(fix ? 'stopped' : 'loop', since);
          handles.forEach(id => clearInterval(id));
        }
      }
      {
        const qty = signal(1, 'twelveQty');
        const rate = signal(0.5, 'twelveRate');
        const subtotal = computed(function twelveSubtotal() { return qty.get() * 10; });
        const total = computed(function twelveTotal() { return subtotal.value * (1 + rate.get()); });
        document.body.append(t.p([subtotal, ' ', total]).toElement());
        flush();
        const since = inspect.checkpoint();
        qty.set(2); flush();
        record('peek', since);
      }
    `);
    const unread = results.loop.data.unread.filter(item => item.label === 'twelveAngle');
    assert.ok(unread.length >= 2, results.loop.text);
    assert.ok(unread.every(item => item.lostReader?.type === 'leftPage'), results.loop.text);
    assert.match(results.loop.text, /"twelveAngle" \S+ {2}still set by \S+ after binding#\d+, which showed it, stopped when its element left the page \(2 copies from one line\)\.\n {4}A requestAnimationFrame or timer loop keeps running\.\n {4}Stop it in addDisconnectedCallback, with cancelAnimationFrame or clearInterval\./);
    // Cleared in addDisconnectedCallback, the loop stops, so nothing is written after the stop.
    assert.ok(!results.stopped.data.unread.some(item => item.lostReader?.type === 'leftPage'), results.stopped.text);
    const missed = results.peek.data.missedValueReads[0];
    assert.ok(missed, results.peek.text);
    assert.equal(missed.label, 'twelveTotal');
    assert.equal(missed.read.label, 'twelveSubtotal');
    assert.match(results.peek.text, /possible problems \(1\)\n {2}computed#\d+ "twelveTotal" \S+ {2}read computed#\d+ "twelveSubtotal" with \.value on its last run, which does not subscribe, and computed#\d+ "twelveSubtotal" changed after that run \(write \d+\)\./);
  });

  it('says a read of another runtime\'s signal is not tracked when one is loaded', () => {
    const output = runFresh(`
      import { createRequire } from 'node:module';
      const require = createRequire(import.meta.url);
      const other = require('kensington');
      const { computed, effect } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      const store = other.signal(1, 'twelveOtherStore');
      const badge = computed(function twelveBadge() { return store.get() + ' items'; });
      effect(function twelveShow() { badge.get(); });
      process.stdout.write(JSON.stringify(inspect()));
      process.exit(0);
    `);
    const text = JSON.parse(output.slice(output.indexOf('"')));
    assert.match(text, /"twelveBadge" \S+ {2}read no signals, so it never reruns\.\n {4}If it calls \.get\(\) on a signal from the other kensington runtime \(here cjs\), the read is not tracked\.\n {4}Import kensington the same way everywhere/);
  });
});

describe('inspect summary, keys that JSON cannot hold', () => {
  afterEach(stopWatched);

  // Two records share one key, so the key holds a different record after the first is removed and
  // the star its row set moves with it. The key comes from the app and is never serialized raw.
  function keyMoveWindow(key, name) {
    const items = signal([{ id: 'a' }, { id: 'b' }], `${name}Items`);
    const stars = [];
    const list = items.mapWithKey(() => key, function keyRow() {
      const star = signal(false, `${name}Star`);
      stars.push(star);
      return star;
    });
    watch(function keyList() { list.get(); });
    muted(() => applyPendingReactiveUpdates());
    stars[0].set(true);
    applyPendingReactiveUpdates();
    const since = inspect.checkpoint();
    items.set([{ id: 'c' }]);
    muted(() => applyPendingReactiveUpdates());
    return { text: inspect({ since }), data: summaryData({ since }) };
  }

  it('reports a key move whose key is a cyclic object, in text and JSON', () => {
    const key = { name: 'cyclicKey' };
    key.self = key;
    const { text, data } = keyMoveWindow(key, 'cyclicKey');
    assert.doesNotMatch(text, /failed to build/);
    assert.match(text, /kept key \{ name: "cyclicKey", self: \[Cycle\] \} while its item changed from id "a" to id "c"/);
    // The sections around it are still there.
    assert.match(text, /\nwarnings \(\d+, last \d+ kept\)\n/);
    assert.match(text, /\nsets since checkpoint \(\d+, newest first\)\n[\s\S]*"cyclicKeyItems"/);
    assert.equal(data.error, undefined);
    const moved = data.keyMoves.find(item => item.label === 'cyclicKeyStar');
    assert.ok(moved, JSON.stringify(data.keyMoves));
    assert.equal(moved.key, '{ name: "cyclicKey", self: [Cycle] }');
    assert.ok(data.warnings.length > 0);
    assert.ok(labels(data.sets).includes('cyclicKeyItems'));
  });

  it('reports a key move whose key is a BigInt, in text and JSON', () => {
    const { text, data } = keyMoveWindow(7n, 'bigKey');
    assert.doesNotMatch(text, /failed to build/);
    assert.match(text, /kept key 7n while its item changed from id "a" to id "c"/);
    // The sections around it are still there.
    assert.match(text, /\nwarnings \(\d+, last \d+ kept\)\n/);
    assert.match(text, /\nsets since checkpoint \(\d+, newest first\)\n[\s\S]*"bigKeyItems"/);
    assert.equal(data.error, undefined);
    const moved = data.keyMoves.find(item => item.label === 'bigKeyStar');
    assert.ok(moved, JSON.stringify(data.keyMoves));
    assert.equal(moved.key, '7n');
    assert.ok(data.warnings.length > 0);
    assert.ok(labels(data.sets).includes('bigKeyItems'));
  });

  it('never runs a key\'s toJSON or getters when it reports the key move', () => {
    const key = {
      toJSON() {
        throw new Error('toJSON ran');
      },
      get loud() {
        throw new Error('getter ran');
      },
    };
    const { text, data } = keyMoveWindow(key, 'loudKey');
    assert.doesNotMatch(text, /failed to build|toJSON ran|getter ran/);
    assert.match(text, /kept key \{ toJSON: \[Function toJSON\], \.\.\.1 more \} while/);
    const moved = data.keyMoves.find(item => item.label === 'loudKeyStar');
    assert.equal(moved?.key, '{ toJSON: [Function toJSON], ...1 more }');
  });
});
