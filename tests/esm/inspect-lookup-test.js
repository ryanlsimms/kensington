// Run with KENSINGTON_INSPECT=1 (see the test-inspect script). Inspect reads the variable
// once, when kensington is first imported.
//
// Looking entities up by handle, id, label, path, or value, and the listings, groups, and
// detail views that come back.
// The mapWithKey describe runs after the grouping tests, which count its runtime entities, and
// before the tests that leave effects running, since it counts every active effect.
// Named function expressions give effects and computeds the labels these tests assert on.
/* eslint-disable prefer-arrow-callback */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { applyPendingReactiveUpdates, computed, effect, signal, t } from 'kensington';
import { inspect } from 'kensington/inspect';
import { liveSignal } from 'kensington/live/client';

import { captureAsyncErrors, muted, runFresh, stopWatched, watch } from './helpers/inspect.js';

describe('inspect snapshots', () => {
  afterEach(stopWatched);

  it('is active under KENSINGTON_INSPECT=1', () => {
    assert.match(inspect(), /^kensington inspect {2}tick=\d+/);
  });

  it('describes a plain signal with its value, sets, and subscribers', () => {
    const count = signal(1);
    const handle = watch(() => { count.get(); });
    count.set(2);
    const text = inspect(count);
    assert.match(text, /^signal#\d+ /);
    assert.match(text, /value {2}2/);
    assert.match(text, /sets=1 everSubscribed=true/);
    assert.match(text, new RegExp(`subscribers \\(1\\) {2}effect#${handle._inspect.id}`));
  });

  it('points source at the line that created the entity', () => {
    const here = signal(0);
    const text = inspect(here);
    assert.match(text, /tests\/esm\/inspect-lookup-test\.js:\d+:\d+/);
    const line = Number(/inspect-lookup-test\.js:(\d+):/.exec(text)[1]);
    const expected = Number(/inspect-lookup-test\.js:(\d+):/.exec(new Error('here').stack)[1]) - 4;
    assert.equal(line, expected);
  });

  it('labels computeds and effects from function names', () => {
    const base = signal(2);
    const doubled = computed(function doubleIt() { return base.get() * 2; });
    const handle = watch(function logDoubled() { doubled.get(); });
    assert.match(inspect(doubled), /^computed#\d+ "doubleIt" /);
    assert.match(inspect(handle), /^effect#\d+ "logDoubled" /);
    assert.match(inspect('doubleIt'), /^computed#\d+ "doubleIt" /);
  });

  it('labels a signal from its key argument', () => {
    const named = signal('a', 'snapshotNamedSignal');
    assert.match(inspect(named), /^signal#\d+ "snapshotNamedSignal" /);
  });

  it('reports transform as its own kind', () => {
    const base = signal(1);
    const next = base.transform(v => v + 1);
    assert.match(inspect(next), /^transform#\d+ /);
  });

  it('describes an effect with state, deps, and run stats', () => {
    const a = signal(0);
    const b = signal(0);
    const handle = watch(() => { a.get(); b.get(); });
    const text = inspect(handle);
    assert.match(text, /state {2}active/);
    assert.match(text, /deps \(2\) {2}signal#\d+, signal#\d+/);
    assert.match(text, /runs=1 time=[\d.]+ms maxRun=[\d.]+ms/);
    handle.pause();
    assert.match(inspect(handle), /state {2}paused/);
    assert.match(inspect(handle), /deps \(0\) {2}none/);
    handle.stop();
    assert.match(inspect(handle), /state {2}stopped/);
  });

  it('looks entities up by id', () => {
    const target = signal('by-id');
    const { id } = target._inspectMeta();
    assert.match(inspect(id), new RegExp(`^signal#${id} `));
    assert.match(inspect(99999999), /no entity with id 99999999/);
  });

  it('truncates values and never invokes getters', () => {
    let getterCalls = 0;
    const cyclic = { name: 'loop' };
    cyclic.self = cyclic;
    const value = {
      deep: { a: { b: { c: { d: { e: 1 } } } } },
      cyclic,
      bytes: new Uint8Array(4),
      get danger() { getterCalls++; return 1; },
    };
    const holder = signal(value);
    const text = inspect(holder);
    assert.match(text, /\[Cycle\]/);
    assert.match(text, /\[Uint8Array\(4\)\]/);
    assert.match(text, /\{\.\.\.\}/);
    assert.doesNotMatch(text, /danger: 1/);
    assert.equal(getterCalls, 0);
  });

  it('lists by kind and rejects unknown options without throwing', () => {
    const s = signal(0);
    watch(() => { s.get(); });
    assert.match(inspect({ kind: 'effect' }), /^effect, since (?:load|last summary) \(\d+\)\n {2}effect#\d+/);
    assert.match(inspect({ kind: 'nope' }), /unknown kind "nope"/);
    assert.equal(inspect({ sort: 'nope' }), 'inspect: unknown sort "nope". Use time.');
    assert.match(inspect(true), /unrecognized argument/);
  });

  it('points an id or query passed as an option at the direct forms', () => {
    const hint = /\.\nPass an id or a query directly, as in inspect\(57\) or inspect\('cart'\)\.$/;
    assert.match(inspect({ id: 1 }), /^inspect: unknown option "id"\. Use kind, sort, group, selector, limit, format, since\./);
    assert.match(inspect({ id: 1 }), hint);
    assert.match(inspect({ query: 'x' }), /^inspect: unknown option "query"\. Use kind, sort, group, selector, limit, format, since\./);
    assert.match(inspect({ query: 'x' }), hint);
  });

  it('accepts explicit text for listings and rejects incompatible view options', () => {
    assert.equal(inspect({ kind: 'effect', format: 'text' }), inspect({ kind: 'effect' }));
    assert.equal(inspect({ group: 'source', sort: 'time' }), 'inspect: group and sort cannot be combined.');
    assert.equal(
      inspect({ kind: 'signal', sort: 'time' }),
      "inspect: sort 'time' cannot be combined with kind 'signal'.",
    );
    assert.equal(
      JSON.parse(inspect({ format: 'json', limit: 0 })).error,
      "inspect: limit only applies to text output. Omit it with format 'json'.",
    );
  });

  it('returns an error for a limit that is not a whole number of 0 or more', () => {
    const problem = 'inspect: limit must be a whole number. 0 means no limit.';
    for (const limit of [-1, 1.5, '5', null, Number.NaN, Infinity]) {
      assert.equal(inspect({ limit }), problem, String(limit));
      assert.equal(inspect({ kind: 'effect', limit }), problem, String(limit));
      assert.equal(inspect({ group: 'source', limit }), problem, String(limit));
      assert.equal(inspect('cart', { limit }), problem, String(limit));
      const data = JSON.parse(inspect({ format: 'json', limit }));
      assert.equal(data.error, problem, String(limit));
      assert.deepEqual(data.errors, []);
    }
  });

  it('validates the options of each lookup form', () => {
    const usage = 'inspect: Pass a second argument with an entity ID, query string, or handle.';
    assert.equal(inspect(57, { limit: 0 }), 'inspect: unknown option "limit". Use since.');
    assert.equal(inspect(undefined, { limit: 0 }), usage);
    assert.equal(inspect({ kind: 'effect' }, { limit: 0 }), usage);
    assert.equal(inspect('cart', null), usage);
    assert.equal(inspect('cart', 5), usage);
    assert.equal(inspect('cart', { kind: 'effect' }), 'inspect: unknown option "kind". Use limit, since.');
    assert.equal(JSON.parse(inspect({ format: 'json' }, { limit: 0 })).error, usage);
  });

  it('carries a checkpoint into lookups without advancing the rolling baseline', () => {
    const first = signal(0, 'checkpointLookupFirst');
    const second = signal(0, 'checkpointLookupSecond');
    const id = first._inspectMeta().id;
    const since = inspect.checkpoint();
    first.set(1);
    second.set(1);
    inspect();
    for (const target of [id, 'checkpointLookupFirst', first]) {
      assert.match(inspect(target, { since }), /since checkpoint {2}sets=\+1/);
      assert.match(inspect(target), /since last summary {2}sets=\+0/);
      assert.match(inspect(target, { since: 'expired' }), /^inspect: unknown or expired checkpoint/);
    }
    const matches = inspect('checkpointLookup', { since, limit: 0 });
    assert.match(matches, /^matches for "checkpointLookup", since checkpoint \(2\)\n/);
    assert.match(matches, /"checkpointLookupFirst"[^\n]+sets=1\(\+1\)/);
    assert.match(inspect('checkpointLookup'), /^matches for "checkpointLookup", since last summary \(2\)\n/);
    const listing = inspect({ kind: 'signal', since, limit: 0 });
    assert.match(listing, /^signal, since checkpoint \(\d+\)\n/);
    assert.match(listing, /"checkpointLookupSecond"[^\n]+sets=1\(\+1\)/);
    assert.equal(inspect({ group: 'source', since }), 'inspect: group and since cannot be combined.');
  });
});

describe('inspect grouping', () => {
  it('counts entities by creation site and by label', () => {
    const made = [];
    function makeCounter() { return signal(0); }
    for (let i = 0; i < 4; i++) { made.push(makeCounter()); }
    const named = [signal(0, 'groupedName'), signal(1, 'groupedName')];

    const bySource = inspect({ group: 'source', limit: 0 });
    assert.match(bySource, /^entities by source \(\d+\)/);
    assert.match(bySource, /\n +4 {2}signal( idle=\d+)? {2}tests\/esm\/inspect-lookup-test\.js:\d+:\d+/);

    const byLabel = inspect({ group: 'label', limit: 0 });
    assert.match(byLabel, /\n +2 {2}signal( idle=\d+)? {2}groupedName/);

    const effects = inspect({ kind: 'effect', group: 'source' });
    assert.match(effects, /^effect by source \(\d+\)/);
    assert.ok(made.length === 4 && named.length === 2);
  });

  it('counts entities made inside the library under (runtime), even when a source map names the file', () => {
    // After the bridge maps a bundle, library positions look like these.
    const inLibrary = [signal(0), signal(0)];
    inLibrary[0]._inspectMeta().source = 'node_modules/kensington/esm/lib/reactive/lifecycle.js:61:19';
    inLibrary[1]._inspectMeta().source = 'esm/lib/render/attributes.js:5:5';
    const text = inspect({ group: 'source', limit: 0 });
    assert.match(text, /\n +\d+ {2}signal( idle=\d+)? {2}\(runtime\)/);
    assert.doesNotMatch(text, /lifecycle\.js|attributes\.js/);
  });

  it('rejects an unknown group', () => {
    assert.match(inspect({ group: 'nope' }), /unknown group "nope"\. Use one of source, label\./);
  });
});

describe('inspect mapWithKey', () => {
  it('reports per-key cache rows and excludes the internal item signal from inner deps', () => {
    const items = signal([{ id: 'a', label: 'one' }, { id: 'b', label: 'two' }]);
    const shout = signal(false, 'mapShout');
    const list = items.mapWithKey('id', function renderRow(item) {
      // Only row "a" reads extra reactive state.
      return item.id === 'a' && shout.get() ? item.label.toUpperCase() : item.label;
    });
    const keep = effect(() => { list.get(); });
    applyPendingReactiveUpdates();

    let text = inspect(list);
    // The list's own reads of its item signals are library plumbing, not the author's .value reads.
    assert.doesNotMatch(text, /untracked/);
    assert.match(text, /^computed#\d+ "renderRow" /);
    assert.match(text, /mapWithKey rows \(2\)/);
    assert.doesNotMatch(text, /internal {2}created by the kensington runtime/);
    // The effects that keep each row awake are runtime plumbing and stay hidden.
    assert.match(inspect({ kind: 'effect', limit: 0 }), /^effect, since (?:load|last summary) \(1\)/);
    assert.match(text, /key="a" mapFnRunCount=1 lastRunTick=\d+ innerDeps=\[signal#\d+ "mapShout"\]/);
    // Row "b" only reads its own item, so it reports no dependencies of its own.
    assert.match(text, /key="b" mapFnRunCount=1 lastRunTick=\d+ innerDeps=\[\]/);

    // Changing one item re-runs only that row.
    items.set([{ id: 'a', label: 'one' }, { id: 'b', label: 'TWO' }]);
    applyPendingReactiveUpdates();
    text = inspect(list);
    assert.match(text, /key="a" mapFnRunCount=1 /);
    assert.match(text, /key="b" mapFnRunCount=2 /);

    // Removing a key drops its row.
    items.set([{ id: 'b', label: 'TWO' }]);
    applyPendingReactiveUpdates();
    text = inspect(list);
    assert.match(text, /mapWithKey rows \(1\)/);
    assert.doesNotMatch(text, /key="a"/);

    keep.stop();
  });
});

describe('inspect search', () => {
  it('finds a signal by its printed value when no label or path matches', () => {
    signal({ title: 'Set up CI', owner: 'valuehuntercorp' });
    const text = inspect('valuehuntercorp');
    assert.match(text, /^signal#\d+ /);
    assert.match(text, /value {2}\{ title: "Set up CI", owner: "valuehuntercorp" \}/);
    assert.match(inspect('SET UP CI'), /^signal#\d+ /);
  });

  it('lists several value matches under a title that says so', () => {
    signal('valuetwin one');
    signal('valuetwin two');
    assert.match(inspect('valuetwin'), /^matches for "valuetwin" in values, since (?:load|last summary) \(2\)/);
  });

  it('prefers a label or path match over a value match', () => {
    signal('searchorder', 'searchorderLabel');
    signal('searchorderLabel');
    assert.match(inspect('searchorderLabel'), /^signal#\d+ "searchorderLabel" /);
  });

  it('says what a query matches when nothing does', () => {
    const text = inspect('zzzz-nothing-here-zzzz');
    assert.match(text, /else the printed value of a signal\./);
    assert.match(text, /only when you pass a key, as in signal\(\[\], 'todos'\)/);
  });
});

describe('inspect dependencies', () => {
  it('lists a computed that reads signals with .value under no dependencies, and says why', () => {
    const qty = signal(2, 'depsQty');
    const total = computed(function depsTotal() { return qty.value * 10; });
    const keep = effect(() => { total.get(); });
    const text = inspect();
    assert.match(text, /\nno dependencies \(1(?:, 1 new)?\)\n {2}(?:new {2})?computed#\d+ "depsTotal"[^\n]*read signal#\d+ "depsQty" with \.value, which does not subscribe, so it never reruns\.\n {4}Use \.get\(\) to subscribe/);
    assert.match(inspect(total), /untrackedReads=1 /);
    assert.match(inspect({ kind: 'computed', limit: 0 }), /"depsTotal"[^\n]*deps=0[^\n]*untrackedReads=1/);
    keep.stop();
  });

  it('says a computed read no signals at all when it used neither', () => {
    const constant = computed(function depsConstant() { return 42; });
    const keep = effect(() => { constant.get(); });
    assert.match(inspect(), /"depsConstant"[^\n]*read no signals, so it never reruns/);
    keep.stop();
  });

  it('does not list a computed that nothing reads, or one that reads a signal with get()', () => {
    const base = signal(1);
    computed(function depsUnread() { return 1; });
    const live = computed(function depsLive() { return base.get(); });
    const keep = effect(() => { live.get(); });
    // A read computed that reads with .value is listed, so the section is there to look in.
    const listed = computed(function depsListed() { return base.value; });
    const keepListed = effect(() => { listed.get(); });
    const found = /\nno dependencies \(\d+(?:, \d+ new)?\)\n((?: {2}.*\n?)*)/.exec(inspect());
    assert.ok(found, 'the no dependencies section is listed');
    const section = found[1];
    assert.match(section, /"depsListed"/);
    assert.doesNotMatch(section, /depsUnread/);
    assert.doesNotMatch(section, /depsLive/);
    keep.stop();
    keepListed.stop();
  });

  it('explains the unused listing in a line under its title', () => {
    assert.match(inspect({ kind: 'unused' }), /^unused, since (?:load|last summary) \(\d+\)\n {2}signals that were set but never read, and computeds and effects that read no signals/);
  });
});

describe('inspect cycles', () => {
  it('names two effects that write each other\'s signals', () => {
    const left = signal(0, 'cycleLeft');
    const right = signal(0, 'cycleRight');
    const keepA = effect(function cycleA() {
      const v = left.get();
      if (v < 2) { right.set(v + 1); }
    });
    const keepB = effect(function cycleB() {
      const w = right.get();
      if (w < 2) { left.set(w + 1); }
    });
    applyPendingReactiveUpdates();
    const text = inspect();
    assert.match(text, /\ncycles \(1, 1 new\)\n {2}new {2}effect#\d+ "cycleA"[^\n]* writes signal#\d+ "cycleRight", read by effect#\d+ "cycleB"[^\n]* writes signal#\d+ "cycleLeft", read by effect#\d+/);
    assert.match(inspect(keepA), /\n {2}writes {2}signal#\d+ "cycleRight"/);
    keepA.stop();
    keepB.stop();
  });

  it('reports an effect that writes the signal it reads as a cycle of one, with a warning that names it', () => {
    const spin = signal(0, 'cycleSpin');
    const handle = muted(() => effect(function cycleSpinner() { spin.set(spin.get() + 1); }));
    applyPendingReactiveUpdates();
    const text = inspect();
    assert.match(text, /\ncycles \(\d+[^)]*\)[\s\S]*effect#\d+ "cycleSpinner"[^\n]* writes signal#\d+ "cycleSpin", read by effect#\d+/);
    assert.match(text, /\n {2}(?:new {2})?set-in-effect {2}effect#\d+ "cycleSpinner"[^\n]*\n {4}A signal was read with get\(\) and written in the same run/);
    assert.match(text, /\n {2}(?:new {2})?sync-loop {2}effect#\d+ "cycleSpinner"[^\n]*\n {4}An effect was re-queued over 100 times in one flush/);
    handle.stop();
  });
});

describe('inspect effects that outlive their owner', () => {
  it('reports an effect created inside a mapWithKey row after that row is removed', () => {
    const shared = signal(0, 'orphanShared');
    const rows = signal([{ id: 'a' }, { id: 'b' }]);
    const originalError = console.error;
    console.error = () => {};
    let list;
    try {
      list = rows.mapWithKey('id', row => {
        effect(function orphanProbe() { shared.get(); });
        return row.id;
      });
      const keep = effect(() => { list.get(); });
      applyPendingReactiveUpdates();
      assert.doesNotMatch(inspect(), /\norphaned \(/);
      rows.set([{ id: 'b' }]);
      applyPendingReactiveUpdates();
      const text = inspect();
      assert.match(text, /\norphaned \(1, 1 new\)\n {2}new {2}effect#\d+ "orphanProbe"[^\n]*created inside computed#\d+ "row a", which has stopped, and is still active, so it reruns when what it reads changes/);
      keep.stop();
    } finally {
      console.error = originalError;
    }
  });

  it('shows the owner in the detail view of an effect made inside a computed', () => {
    const originalError = console.error;
    console.error = () => {};
    let inner;
    try {
      const outer = computed(function ownerComputed() {
        inner = effect(function ownedEffect() {});
        return 1;
      });
      const keep = effect(() => { outer.get(); });
      assert.match(inspect(inner), /\n {2}created inside computed#\d+ "ownerComputed"$/);
      keep.stop();
    } finally {
      console.error = originalError;
    }
  });
});

describe('inspect warnings', () => {
  it('names the app line that triggered a runtime warning', () => {
    const originalError = console.error;
    console.error = () => {};
    try {
      const outer = computed(function warnsAboutEffect() {
        effect(function warnedEffect() {});
        return 1;
      });
      const keep = effect(() => { outer.get(); });
      const text = inspect();
      assert.match(text, /\n {2}(?:new {2})?effect-in-computed {2}computed#\d+ "warnsAboutEffect"[^\n]* at tests\/esm\/inspect-lookup-test\.js:\d+:\d+/);
      keep.stop();
    } finally {
      console.error = originalError;
    }
  });

  it('does not report set-same-reference for a computed that recomputes to the same object', () => {
    const base = signal(1);
    const shared = {};
    const same = computed(function returnsSameObject() { base.get(); return shared; });
    const keep = effect(() => { same.get(); });
    inspect();
    base.set(2);
    applyPendingReactiveUpdates();
    assert.doesNotMatch(inspect(), /set-same-reference {2}computed/);
    assert.doesNotMatch(inspect(same), /noopSets=/);
    keep.stop();
  });
});

describe('inspect collections', () => {
  it('shows the members of a Set and the entries of a Map', () => {
    const ids = signal(new Set(['alpha', 'beta']), 'collectionSet');
    const pairs = signal(new Map([['k', 1], ['j', { n: 2 }]]), 'collectionMap');
    assert.match(inspect(ids), /value {2}Set\(2\) \{ "alpha", "beta" \}/);
    assert.match(inspect(pairs), /value {2}Map\(2\) \{ "k" => 1, "j" => \{ n: 2 \} \}/);
    const big = signal(new Set(Array.from({ length: 30 }, (_, i) => i)));
    assert.match(inspect(big), /Set\(30\) \{ 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, \.\.\.20 more \}/);
  });
});

describe('inspect no-op sets', () => {
  it('counts a set of the same object and warns once that it was probably changed in place', () => {
    const list = signal([1, 2], 'noopList');
    const keep = effect(() => { list.get(); });
    const array = list.get();
    array.push(3);
    list.set(array);
    list.set(array);
    assert.match(inspect(list), /sets=0 everSubscribed=true\n {2}noopSets=2 /);
    assert.match(inspect({ kind: 'signal', limit: 0 }), /"noopList"[^\n]*sets=0 noopSets=2/);
    const summary = inspect();
    assert.match(summary, /\n {2}(?:new {2})?set-same-reference {2}signal#\d+ "noopList"[^\n]*\n {4}set\(\) was given the object it already holds, so nothing was notified\.\n {4}If it was changed in place/);
    // A new array notifies, and the counters show the difference.
    list.set([...array]);
    assert.match(inspect(list), /sets=1 /);
    keep.stop();
  });

  it('counts a repeated primitive without warning, because that is normal', () => {
    const flag = signal(false, 'noopFlag');
    flag.set(false);
    flag.set(false);
    assert.match(inspect(flag), /noopSets=2/);
    assert.doesNotMatch(inspect(), /set-same-reference {2}signal#\d+ "noopFlag"/);
  });
});

describe('inspect labels and hints', () => {
  it('labels the signals and computeds that mapWithKey makes for each row', () => {
    const rows = signal([{ id: 'a' }, { id: 'b' }]);
    const list = rows.mapWithKey('id', function renderRow(row) { return row.id; });
    const keep = effect(() => { list.get(); });
    applyPendingReactiveUpdates();
    const text = inspect({ kind: 'signal', limit: 0 });
    assert.match(text, /"item a"/);
    assert.match(text, /"item b"/);
    assert.match(inspect({ kind: 'computed', limit: 0 }), /"row a"/);
    keep.stop();
  });

  it('suggests the entity that is failing when one is', async () => {
    const trigger = signal(0);
    const original = globalThis.queueMicrotask;
    globalThis.queueMicrotask = task => original(() => {
      try { task(); } catch { /* the error is recorded on the effect */ }
    });
    let handle;
    try {
      handle = effect(function hintFails() { if (trigger.get() === 1) { throw new Error('hint boom'); } });
      trigger.set(1);
      applyPendingReactiveUpdates();
      await Promise.resolve();
    } finally {
      globalThis.queueMicrotask = original;
    }
    const id = handle._inspect.id;
    // A failing entity is a problem, so the first hint explains it.
    assert.match(inspect(), new RegExp(`drill down  inspect\\.why\\(${id}\\)`));
    handle.stop();
  });

  it('refuses a selector in Node, where there are no elements', () => {
    assert.match(inspect({ selector: '#save' }), /selector needs a browser page/);
  });

  it('labels a top-level computed, transform, and live signal by the name the author gave it', () => {
    const base = signal(1);
    computed(() => base.get() + 1, 'keyedTopLevel');
    base.transform(v => v * 2, 'keyedTransform');
    liveSignal(0, 'live:label:test');
    assert.match(inspect('keyedTopLevel'), /^computed#\d+ "keyedTopLevel" /);
    assert.match(inspect('keyedTransform'), /^transform#\d+ "keyedTransform" /);
    assert.match(inspect('live:label:test'), /^signal#\d+ "live:label:test" /);
  });

  it('prefers a key over the function name', () => {
    computed(function namedFunction() { return 1; }, 'keyWins');
    assert.match(inspect('keyWins'), /^computed#\d+ "keyWins" /);
    assert.match(inspect('namedFunction'), /nothing matches/);
  });

  it('caps a long subscriber list and says how many it left out', () => {
    const shared = signal(0, 'crowdedSignal');
    const handles = Array.from({ length: 30 }, () => effect(() => { shared.get(); }));
    const detail = inspect(shared);
    assert.match(detail, /subscribers \(30\) {2}(effect#\d+, ){19}effect#\d+, and 10 more\n/);
    assert.ok(detail.length < 1500);
    for (const handle of handles) { handle.stop(); }
  });

  it('computed is also searchable by label', () => {
    const base = signal(1);
    computed(function findableTotal() { return base.get() + 1; });
    assert.match(inspect('findableTotal'), /^computed#\d+ "findableTotal" /);
  });
});

describe('inspect lookups that point elsewhere', () => {
  it('points a tag at inspect.why instead of reading it as options, and leaves the baseline alone', () => {
    inspect();
    const moved = signal(0, 'pointerMoved');
    moved.set(1);
    const text = inspect(t.span('x'));
    assert.match(text, /^inspect: that is a tag\. A tag has no bindings until it renders\..*inspect\.why\(element\)/);
    assert.doesNotMatch(text, /unknown option/);
    // The summary still sees the set, so the tag lookup did not move the baseline.
    assert.match(inspect(), /"pointerMoved"/);
  });

  it('marks an error from an earlier run as resolved in the detail view and in listings', async () => {
    const user = signal({ name: 'a' }, 'resolvedUser');
    const handle = effect(function resolvedGreet() { user.get().name.toUpperCase(); });
    user.set(null);
    await captureAsyncErrors(() => applyPendingReactiveUpdates());
    user.set({ name: 'b' });
    applyPendingReactiveUpdates();
    assert.match(inspect('resolvedGreet'), /\n {2}last error {2}TypeError[^\n]* {2}tick=\d+\n {4}It has run again since, so this is not the current state\./);
    const listing = inspect({ kind: 'effect', limit: 0 });
    assert.match(listing, /effect#\d+ "resolvedGreet" .* resolvedError="TypeError/);
    assert.doesNotMatch(listing, /"resolvedGreet" .* error="/);
    handle.stop();
  });

  it('does not let an empty label match every unlabeled entity', () => {
    signal(1);
    signal(2);
    assert.match(inspect.why(''), /^inspect: target is required\.\ninspect\.why\(target, \{ limit, since \}\)/);
    const required = 'inspect: query is required. '
      + "Use a label, part of a source path, or text from a value, as in inspect('cart').";
    assert.equal(inspect(''), required);
    assert.equal(inspect('', { limit: 0 }), inspect(''));
  });

  it('says when a why label matched only in part', () => {
    const subtotal = computed(function partialSubtotal() { return 1; });
    const handle = effect(function partialShow() { subtotal.get(); });
    const text = inspect.why('partialSubt');
    assert.match(text, /^why found no entity labeled exactly "partialSubt", so it explains the ones whose label contains it\.\n\nwhy computed#\d+ "partialSubtotal"/);
    assert.doesNotMatch(inspect.why('partialSubtotal'), /labeled exactly/);
    handle.stop();
  });

  it('names a function it cannot find without printing undefined', () => {
    const text = inspect.why(() => {});
    assert.match(text, /^inspect: why found nothing for that function\./);
    assert.doesNotMatch(text, /undefined/);
  });

  it('defines the global under the slim build so it can say why it is empty', () => {
    const output = runFresh(`
      Object.defineProperty(globalThis, Symbol.for('kensington.reactive.shared-state.2.v1'), {
        value: new Map([['inspect:slim-core', true]]),
        configurable: true,
      });
      console.warn = () => {};
      await import('kensington/inspect');
      const global = globalThis.__kensington_inspect__;
      process.stdout.write(JSON.stringify({ type: typeof global, text: global() }));
    `);
    const result = JSON.parse(output.slice(output.indexOf('{')));
    assert.equal(result.type, 'function');
    assert.match(result.text, /^inspect: slim build detected/);
  });
});
