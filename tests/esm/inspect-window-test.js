// Run with KENSINGTON_INSPECT=1 (see the test-inspect script).
//
// The numbers inspect prints must agree with each other. A summary covers a window, and
// every figure in that window's lines covers the same one. Every no-argument inspect() moves
// the baseline that the next window is measured from.
// The baseline describe runs first, since its first step is the first summary in this process.
// A window test about the first summary runs in a fresh process instead.
// Named function expressions give effects and computeds the labels these tests assert on.
/* eslint-disable prefer-arrow-callback */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { applyPendingReactiveUpdates, computed, effect, signal } from 'kensington';
import { inspect } from 'kensington/inspect';

import { inspectState } from '../../esm/lib/inspect/hook.js';
import { runFresh, summaryData } from './helpers/inspect.js';

// One ordered scenario. Every no-argument inspect() moves the baseline, so the steps
// share a single test body instead of depending on test order.
describe('inspect baseline', () => {
  it('measures deltas from the previous summary and leaves the baseline alone on drill-down', () => {
    const source = signal(0);
    const reader = effect(function baselineReader() { source.get(); });

    const first = inspect();
    assert.doesNotMatch(first, /since last summary/);
    assert.doesNotMatch(first, /\nhot since last summary/);

    source.set(1);
    applyPendingReactiveUpdates();
    source.set(2);
    applyPendingReactiveUpdates();

    // Drill-down calls report deltas but do not reset them.
    assert.match(inspect(reader), /since last summary {2}runs=\+2 /);
    assert.match(inspect({ kind: 'effect' }), /runs=3\(\+2\)/);
    assert.match(inspect(reader), /since last summary {2}runs=\+2 /);

    assert.match(inspect({ kind: 'signal' }), /signal#\d+[^\n]*subs=1 sets=2\(\+2\) fanout=2/);

    const second = inspect();
    assert.match(second, /since last summary {2}runs=\+2/);
    assert.match(second, /hot since last summary[\s\S]*effect#\d+ "baselineReader"[^\n]*runs=2 /);

    // The second summary became the new baseline.
    assert.match(inspect(reader), /since last summary {2}runs=\+0 /);
    const third = inspect();
    assert.match(third, /since last summary {2}no changes/);
    assert.doesNotMatch(third, /\nhot since last summary/);

    // Effects created and never stopped show up as growth.
    const leaked = [];
    for (let i = 0; i < 3; i++) {
      leaked.push(effect(() => { source.get(); }));
    }
    const grown = inspect();
    assert.match(grown, /effects=\d+\(\+3\)/);
    assert.match(grown, /leaks \(1\)\n {2}effects grew by 3 since last summary/);

    // Stopping them removes the growth.
    for (const handle of leaked) { handle.stop(); }
    const settled = inspect();
    assert.match(settled, /effects=\d+\(-3\)/);
    assert.doesNotMatch(settled, /\nleaks \(/);

    reader.stop();
  });

  it('reuses a checkpoint across summaries and why without moving the rolling baseline', () => {
    const source = signal(0, 'checkpointSource');
    const reader = effect(function checkpointReader() { source.get(); });
    inspect();
    const since = inspect.checkpoint();
    source.set(1);
    source.set(2);
    source.set(3);
    applyPendingReactiveUpdates();

    const summary = JSON.parse(inspect({ since, format: 'json' }));
    assert.equal(summary.window, 'checkpoint');
    assert.equal(summary.sets.find(entry => entry.label === 'checkpointSource').count, 3);
    assert.ok(summary.repeatedInTick.some(entry => entry.label === 'checkpointSource' && entry.count === 3));
    assert.match(inspect(), /sets since last summary/);
    assert.match(inspect({ since }), /sets since checkpoint/);
    assert.match(inspect.why(reader, { since }), /It ran 1 time since checkpoint/);
    assert.match(inspect({ since, sort: 'time' }), /by time, since checkpoint/);
    assert.deepEqual(JSON.parse(inspect({ since, format: 'json' })).repeatedInTick, summary.repeatedInTick);
    assert.match(inspect({ since: 'missing' }), /unknown or expired checkpoint/);
    const expired = JSON.parse(inspect({ since: 'missing', format: 'json' }));
    assert.match(expired.error, /unknown or expired checkpoint/);
    assert.deepEqual(expired.errors, []);
    assert.deepEqual(expired.leaks, []);
    reader.stop();
  });

  it('returns null from checkpoint() when the checkpoint cannot be created', () => {
    const { checkpoints } = inspectState;
    inspectState.checkpoints = { get size() { throw new Error('no room'); }, set() { throw new Error('no room'); } };
    try {
      assert.equal(inspect.checkpoint(), null);
    } finally {
      inspectState.checkpoints = checkpoints;
    }
    assert.match(inspect.checkpoint(), /^cp-/);
  });
});

describe('inspect windows', () => {
  it('reports activity since load on the first summary, but only above a floor', () => {
    // The baseline tests above take this process's first summary, so this one runs in a fresh one.
    const output = runFresh(`
      import { applyPendingReactiveUpdates, effect, signal } from 'kensington';
      import { inspect } from 'kensington/inspect';
      const source = signal(0, 'windowSource');
      const quiet = effect(function windowQuiet() { source.get(); });
      const busy = effect(function windowBusy() { source.get(); });
      for (let i = 1; i <= 25; i++) {
        source.set(i);
        applyPendingReactiveUpdates();
      }
      quiet.stop();
      process.stdout.write(inspect());
      busy.stop();
    `);
    const first = output.slice(output.indexOf('kensington inspect  tick='));
    assert.doesNotMatch(first, /since last summary/);
    assert.match(first, /hot since load \(top 3 by time\)/);
    assert.match(first, /"windowBusy"[^\n]*runs=26 /);
    // One that ran in the window and then stopped still took that time, so it is listed and marked.
    assert.match(first, /"windowQuiet"[^\n]*runs=26 [^\n]* {2}now stopped/);
  });

  it('lists an entity that ran in the window and then stopped as hot, marked stopped', () => {
    const source = signal(0);
    const gone = effect(function windowGone() { source.get(); });
    const kept = effect(function windowKept() { source.get(); });
    inspect();
    for (let i = 1; i <= 3; i++) {
      source.set(i);
      applyPendingReactiveUpdates();
    }
    gone.stop();
    const text = inspect();
    assert.match(text, /hot since last summary/);
    assert.match(text, /since last summary {2}effects=\d+\(-1\) runs=\+6/);
    assert.match(text, /"windowKept"[^\n]*runs=3 /);
    assert.match(text, /"windowGone"[^\n]*runs=3 [^\n]* {2}now stopped/);
    // The next window does not count it again.
    const next = inspect();
    assert.doesNotMatch(next, /"windowGone"/);
    assert.match(next, /since last summary {2}no changes/);
    kept.stop();
  });

  it('prints lifetime totals with the change in parentheses, and hot lines with window totals', () => {
    const source = signal(0);
    const twice = computed(function windowSame() { return source.get() >= 0; });
    const keep = effect(() => { twice.get(); });
    inspect();
    for (let i = 1; i <= 4; i++) {
      source.set(i);
      applyPendingReactiveUpdates();
    }
    const listing = inspect({ kind: 'computed', limit: 0 });
    // 5 runs in all, 4 of them since the summary. 4 of the 5 produced the value they already had.
    assert.match(listing, /"windowSame"[^\n]*runs=5\(\+4\) time=[\d.]+ms(\(\+[\d.]+ms\))? maxRun=[\d.]+ms wastedReruns=4\/4/);
    // The hot line counts only the window, so runs and wasted share a denominator.
    assert.match(inspect(), /hot since last summary[\s\S]*"windowSame" [^\n]*runs=4 time=[\d.]+ms wastedReruns=4\/4/);
    // The summary became the new baseline, so nothing is hot now.
    assert.doesNotMatch(inspect(), /"windowSame"/);
    keep.stop();
  });

  it('says so when a sorted listing has nothing to rank', () => {
    const source = signal(0);
    const keep = effect(() => { source.get(); });
    inspect();
    assert.match(inspect({ sort: 'time' }), /^entities by time, since last summary\n {2}nothing ran in that window\.$/);
    source.set(1);
    applyPendingReactiveUpdates();
    assert.doesNotMatch(inspect({ sort: 'time' }), /nothing ran/);
    keep.stop();
  });

  it('counts fanout at each write, not from the subscribers there are now', () => {
    inspect();
    const lonely = signal(0, 'fanoutLateSource');
    const left = signal(0, 'fanoutLeftSource');
    const leaving = effect(function fanoutLeaving() { left.get(); });
    const since = inspect.checkpoint();
    lonely.set(1);
    left.set(1);
    applyPendingReactiveUpdates();
    leaving.stop();
    const late = effect(function fanoutLate() { lonely.get(); });
    const text = inspect({ since, kind: 'signal', limit: 0 });
    // The subscriber that came after the write woke nothing, and the one that left still counts.
    assert.match(text, /"fanoutLateSource"[^\n]*subs=1 sets=1\(\+1\)$/m);
    assert.match(text, /"fanoutLeftSource"[^\n]*subs=0 sets=1\(\+1\) fanout=1$/m);
    late.stop();
  });

  it('titles the first sorted listing as since load', () => {
    // Earlier tests have already taken summaries in this process, so the first listing runs in a fresh one.
    const output = runFresh(`
      import { applyPendingReactiveUpdates, effect, signal } from 'kensington';
      import { inspect } from 'kensington/inspect';
      const source = signal(0, 'windowSortedSource');
      const reader = effect(function windowSorted() { source.get(); });
      source.set(1);
      applyPendingReactiveUpdates();
      process.stdout.write(inspect({ sort: 'time' }) + '\\n---\\n');
      inspect();
      process.stdout.write(inspect({ sort: 'time' }));
      reader.stop();
    `);
    const [first, afterSummary] = output.slice(output.indexOf('entities by time')).split('\n---\n');
    assert.match(first, /^entities by time, since load\b/);
    // Once a summary has been taken, the next listing covers the window since it.
    assert.match(afterSummary, /^entities by time, since last summary\n/);
  });

  it('does not report plain signal growth as a leak, only as churn when one line rebuilds unset signals', () => {
    function rows(count) {
      const made = [];
      for (let i = 0; i < count; i++) {
        made.push(signal(i));
      }
      return made;
    }
    const first = rows(3);
    const readers = first.map(row => effect(() => { row.get(); }));
    inspect();
    const added = rows(6);
    assert.equal(added.length, 6);
    // New rows beside the old ones that are still read are growth, not churn.
    const grown = inspect();
    assert.match(grown, /signals=\d+\(\+6\)/);
    assert.doesNotMatch(grown, /signals grew by/);
    assert.doesNotMatch(grown, /none set yet/);
    // Rebuilding replaces them. The old ones lose their readers, and new unset ones appear.
    for (const reader of readers) {
      reader.stop();
    }
    rows(6);
    const text = inspect();
    assert.match(text, /6 signals created at \S+inspect-window-test\.js:\d+:\d+ since last summary, none set yet/);
    // The added rows stay reachable to the end, so the rebuild is measured beside them.
    assert.deepEqual(added.map(row => row.get()), [0, 1, 2, 3, 4, 5]);
  });

  it('names the line that made the effects which grew', () => {
    inspect();
    for (let i = 0; i < 3; i++) {
      effect(() => {});
    }
    assert.match(inspect(), /effects grew by 3 since last summary\. \S+inspect-window-test\.js:\d+:\d+ made all 3 new ones/);
  });

  it('keeps reporting a steady leak of one when each action is looked at twice', () => {
    const source = signal(0, 'windowTwiceSource');
    const leaked = [];
    function open() {
      leaked.push(effect(function windowTwiceLeak() { source.get(); }));
    }
    // Two windows that each grew by one start the steady pattern.
    open();
    inspect();
    open();
    inspect();
    for (let i = 0; i < 3; i++) {
      open();
      assert.match(inspect(), /\nleaks \(1\)\n {2}effects grew by 1 since last summary/, `action ${i}`);
      // Looking again changes nothing, and must not hide the next action's growth.
      assert.doesNotMatch(inspect(), /\nleaks \(/);
    }
    for (const handle of leaked) {
      handle.stop();
    }
    inspect();
    // A window that shrank ends the pattern, so the next growth of one is not a leak.
    open();
    assert.doesNotMatch(inspect(), /\nleaks \(/);
    for (const handle of leaked) {
      handle.stop();
    }
  });
});

describe('inspect unknown options and the baseline', () => {
  it('leaves the baseline alone when an option is unknown', () => {
    const tracked = signal(0, 'windowUnknownOption');
    inspect();
    tracked.set(1);
    assert.match(inspect({ id: 1 }), /^inspect: unknown option "id"\./);
    assert.match(inspect({ nope: true }), /^inspect: unknown option "nope"\./);
    assert.match(JSON.parse(inspect({ nope: true, format: 'json' })).error, /^inspect: unknown option "nope"\./);
    // The summary still covers the set made before those calls.
    const data = summaryData();
    assert.equal(data.window, 'last summary');
    assert.equal(data.sets.find(item => item.label === 'windowUnknownOption')?.count, 1);
  });
});
