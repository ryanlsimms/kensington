// Run with KENSINGTON_INSPECT=1 (see the test-inspect script).
//
// inspect({ format: 'json' }) is the same summary as data. Tests and tooling read it, so
// its shape is a contract. The text summary and the JSON summary are built from one object, but
// each section is formatted by hand in both places, so the parity test keeps them from drifting.
/* eslint-disable prefer-arrow-callback */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { applyPendingReactiveUpdates, computed, effect, signal } from 'kensington';
import { inspect } from 'kensington/inspect';

import { captureAsyncErrors } from './helpers/inspect.js';

const SECTIONS = [
  'runaway',
  'cycles',
  'errors',
  'warnings',
  'noopSets',
  'noDependencies',
  'orphaned',
  'stale',
  'pendingEntities',
  'leaks',
  'churn',
  'pageMismatches',
  'pageChanged',
  'possibleProblems',
  'otherRuntimes',
  'hot',
  'countsSince',
];

// Text section title to JSON key.
const TEXT_SECTIONS = {
  runaway: 'runaway',
  cycles: 'cycles',
  errors: 'errors',
  warnings: 'warnings',
  'noop sets': 'noopSets',
  pending: 'pendingEntities',
  'no dependencies': 'noDependencies',
  orphaned: 'orphaned',
  stale: 'stale',
  leaks: 'leaks',
  'stopped but back on the page': 'stoppedOnPage',
  'set but unread': 'unread',
  'sets since load': 'sets',
  'sets since last summary': 'sets',
  'sets since checkpoint': 'sets',
  'possible problems': 'possibleProblems',
  'timers and listeners piling up': 'pilingUp',
  'page differs from state': 'pageMismatches',
};

// Sections that depend on the baseline report different things on a second call, so only
// their presence is compared.
const BASELINE_SECTIONS = new Set([
  'leaks',
  'set but unread',
  'sets since load',
  'sets since last summary',
  'sets since checkpoint',
  'possible problems',
  'timers and listeners piling up',
]);

function textCounts(text) {
  const counts = new Map();
  for (const match of text.matchAll(/\n([a-z][a-z ]*) \((\d+)[,)]/g)) {
    counts.set(match[1], Number(match[2]));
  }
  return counts;
}

// The error an effect throws when it reads the first item of an empty list.
const EMPTY_ITEMS_ERROR = "TypeError: Cannot read properties of undefined (reading 'name')";

function errorLine(err) {
  return `${err.name}: ${err.message}`;
}

async function makeSections() {
  const base = signal(1, 'parityBase');
  const noDeps = computed(function parityNoDeps() { return base.value + 1; });
  effect(function parityReader() { noDeps.get(); });
  const count = signal(2, 'parityCount');
  count.set(3);
  count.set(3);
  const promised = computed(function parityPromise() { return Promise.resolve(base.get()); });
  effect(function parityPromiseReader() { promised.get(); });
  const items = signal([{ name: 'lamp' }]);
  const failing = effect(function parityFailing() { items.get()[0].name; });
  const errors = await captureAsyncErrors(() => {
    items.set([]);
    applyPendingReactiveUpdates();
  });
  assert.deepEqual(errors.map(errorLine), [EMPTY_ITEMS_ERROR]);
  return failing;
}

describe('inspect json format', () => {
  it('returns a versioned object with every section present', () => {
    const data = JSON.parse(inspect({ format: 'json' }));
    assert.equal(data.version, 1);
    assert.equal(data.type, 'summary');
    assert.equal(typeof data.tick, 'number');
    assert.ok(['load', 'last summary'].includes(data.window));
    for (const key of ['signals', 'computeds', 'effects', 'bindings', 'pending']) {
      assert.equal(typeof data.counts[key], 'number', key);
    }
    for (const section of SECTIONS) {
      assert.ok(Array.isArray(data[section]), section);
    }
  });

  it('reports the same things as the text summary', () => {
    const count = signal(2, 'jsonCount');
    // A checkpoint window, so the text read does not move the window the JSON read measures from.
    const since = inspect.checkpoint();
    count.set(3);
    count.set(3);
    const text = inspect({ since });
    const data = JSON.parse(inspect({ format: 'json', since }));
    assert.equal(data.noopSets.length, 1);
    const [noop] = data.noopSets;
    assert.equal(noop.label, 'jsonCount');
    assert.equal(noop.count, 1);
    assert.equal(noop.kind, 'signal');
    assert.match(noop.source, /inspect-json-test\.js:\d+:\d+/);
    assert.equal(noop.by.length, 1);
    // The text row names the same entity, source, count, and writer.
    const row = `\nnoop sets (1)\n  ${noop.ref} "${noop.label}" ${noop.source}  set() ${noop.count} time since checkpoint with the value it already held, so nothing ran, by ${noop.by[0]}.\n`;
    assert.ok(text.includes(row), `the text has the row\n${row}\nin\n${text}`);
    assert.equal(data.setsSince, 1);
    assert.equal(data.noopSetsSince, 1);
    assert.match(text, /\nsince checkpoint {2}sets=\+1 noopSets=\+1\n/);
  });

  it('puts an effect that threw under errors with its line and skipped writes', async () => {
    const items = signal([{ name: 'lamp' }]);
    const summary = signal('', 'jsonSummary');
    const handle = effect(function jsonFailingEffect() {
      summary.set(`first ${items.get()[0].name}`);
    });
    const errors = await captureAsyncErrors(() => {
      items.set([]);
      applyPendingReactiveUpdates();
    });
    assert.deepEqual(errors.map(errorLine), [EMPTY_ITEMS_ERROR]);
    const data = JSON.parse(inspect({ format: 'json' }));
    handle.stop();
    const failed = data.errors.find(entry => entry.label === 'jsonFailingEffect');
    assert.ok(failed, 'the effect is listed');
    assert.match(failed.message, /TypeError/);
    assert.match(failed.at, /inspect-json-test\.js:\d+:\d+/);
    assert.equal(failed.skippedWrites.length, 1);
    assert.equal(failed.skippedWrites[0].ref, `signal#${failed.skippedWrites[0].id}`);
    assert.equal(failed.skippedWrites[0].label, 'jsonSummary');
  });

  it('moves the baseline like the text summary does', () => {
    const tracked = signal(0, 'jsonBaseline');
    inspect({ format: 'json' });
    tracked.set(1);
    const handle = effect(function jsonWatcher() { tracked.get(); });
    const first = JSON.parse(inspect({ format: 'json' }));
    assert.equal(first.window, 'last summary');
    assert.ok(first.countsSince.some(item => item.kind === 'effects' && item.now > item.before));
    const second = JSON.parse(inspect({ format: 'json' }));
    assert.deepEqual(second.countsSince, []);
    handle.stop();
  });

  it('returns JSON for every problem, never prose', () => {
    // Its own signal, so the count below does not depend on what earlier tests made.
    const present = signal(0, 'jsonProblemPresent');
    const keys = Object.keys(JSON.parse(inspect({ format: 'json' }))).sort();
    for (const options of [
      { format: 'json', kind: 'effect' },
      { format: 'json', sort: 'time' },
      { format: 'json', group: 'source' },
      { format: 'json', kind: 'signals' },
      { format: 'json', since: 'cp-unknown-1' },
    ]) {
      const data = JSON.parse(inspect(options));
      assert.equal(data.version, 1);
      assert.equal(data.type, 'summary');
      assert.equal(typeof data.error, 'string');
      // Shaped like a summary, so code that reads one reads this too.
      assert.deepEqual(Object.keys(data).filter(key => key !== 'error').sort(), keys);
      assert.equal(typeof data.tick, 'number');
      assert.ok(data.counts.signals > 0);
      assert.deepEqual(data.errors, []);
    }
    assert.equal(present.get(), 0);
  });

  it('names every entity as an object, every writer list as an array, and nothing unknown as an empty string', () => {
    const tally = signal(1, 'jsonShapeTally');
    const unlabeled = signal(0);
    inspect({ format: 'json' });
    tally.set(1);
    unlabeled.set(1);
    const data = JSON.parse(inspect({ format: 'json' }));
    assert.equal(data.type, 'summary');
    assert.ok(Array.isArray(data.pendingEntities));
    assert.equal(data.pending, undefined);
    assert.equal(typeof data.counts.pending, 'number');
    const noop = data.noopSets.find(entry => entry.label === 'jsonShapeTally');
    assert.deepEqual(Object.keys(noop).slice(0, 5), ['ref', 'id', 'kind', 'label', 'source']);
    assert.equal(noop.by.length, 1);
    assert.match(noop.by[0], /inspect-json-test\.js:\d+:\d+/);
    const text = JSON.stringify(data);
    assert.doesNotMatch(text, /"(label|source|at|writer|by)":""/, 'a value that is not known is null');
    assert.ok(data.sets.some(entry => entry.label === null), 'an unlabeled entity has a null label');
    assert.doesNotMatch(text, /"site"|"rate"|"entityId"/);
  });

  it('names the valid formats when asked for an unknown one', () => {
    assert.match(inspect({ format: 'xml' }), /unknown format "xml". Use one of text, json/);
  });

  it('does not change the default text output', () => {
    assert.match(inspect(), /^kensington inspect {2}tick=/);
    assert.match(inspect({ format: 'text' }), /^kensington inspect {2}tick=/);
  });
});

describe('inspect text and json summaries agree', () => {
  it('report the same sections with the same counts and the same entities', async () => {
    // Both reads measure from one checkpoint, so the text read does not move the window the JSON
    // read measures from.
    const since = inspect.checkpoint();
    const failing = await makeSections();
    const text = inspect({ since });
    const data = JSON.parse(inspect({ format: 'json', since }));
    failing.stop();

    const counts = textCounts(text);
    for (const title of ['errors', 'warnings', 'noop sets', 'no dependencies']) {
      assert.ok((counts.get(title) ?? 0) > 0, `the setup should produce a "${title}" section`);
    }
    for (const [title, count] of counts) {
      assert.ok(title in TEXT_SECTIONS, `the text has a "${title}" section that the JSON does not know`);
      const key = TEXT_SECTIONS[title];
      if (BASELINE_SECTIONS.has(title)) {
        assert.ok(Array.isArray(data[key]), key);
      } else {
        assert.equal(data[key].length, count, `${title} count`);
      }
    }
    for (const [title, key] of Object.entries(TEXT_SECTIONS)) {
      if (!BASELINE_SECTIONS.has(title) && data[key].length > 0) {
        assert.ok(Array.isArray(data[key]), key);
        assert.ok(counts.has(title), `the JSON has ${key} entries that the text does not show`);
      }
    }

    for (const key of ['errors', 'noopSets', 'noDependencies']) {
      for (const entry of data[key]) {
        assert.ok(entry.label !== null, `${key} entries in this setup are labeled`);
        assert.ok(text.includes(`"${entry.label}"`), `${entry.label} appears in the text`);
      }
    }
    for (const warning of data.warnings) {
      assert.ok(text.includes(warning.code), `${warning.code} appears in the text`);
    }
  });
});
