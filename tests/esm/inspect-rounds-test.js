// Run with KENSINGTON_INSPECT=1 (see the test-inspect script).
//
// Summary lines that came out of the agent bug-hunt rounds. Each one answers a symptom
// that took a drill-down before.
/* eslint-disable prefer-arrow-callback */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { applyPendingReactiveUpdates, computed, effect, signal } from 'kensington';
import { inspect } from 'kensington/inspect';

import { captureAsyncErrors } from './helpers/inspect.js';

describe('inspect summary for common symptoms', () => {
  it('lists a signal that was set to the value it already held', () => {
    const count = signal(2, 'roundCount');
    inspect();
    count.set(3);
    count.set(3);
    const text = inspect();
    assert.match(text, /\nnoop sets \(1\)\n +signal#\d+ "roundCount".*set\(\) 1 time since \w+( \w+)? with the value it already held, so nothing ran, by \S+inspect-rounds-test\.js:\d+:\d+\.\n {4}If it was meant to change, it may be a value captured before an await or in a closure\.\n {4}Use an updater, as in set\(n => n \+ 1\)/);
    // The header counts the sets, so it never says no changes above a sets section.
    assert.match(text, /\nsince last summary {2}sets=\+1 noopSets=\+1\n/);
  });

  it('warns when a computed returns a Promise', () => {
    const city = signal('a');
    const temperature = computed(function roundTemperature() {
      return Promise.resolve(`${city.get()} C`);
    });
    effect(function roundReader() { temperature.get(); });
    applyPendingReactiveUpdates();
    assert.match(inspect(), /\nwarnings \(1, 1 new, last 50 kept\)\n {2}new {2}computed-returned-promise {2}computed#\d+ "roundTemperature" \S*inspect-rounds-test\.js:\d+:\d+ {2}tick=\d+\n {4}A computed returned a Promise, so its value is the Promise\.\n {4}An async function cannot be a computed, and reads after an await are not tracked\.\n/);
  });

  it('names the key that collided in mapWithKey', () => {
    const originalError = console.error;
    console.error = () => {};
    try {
      const rows = signal([{ id: 1, day: 'Mon' }, { id: 2, day: 'Mon' }]);
      const handle = rows.mapWithKey(row => row.day, () => ({ toString: () => 'row' }));
      handle.get();
    } finally {
      console.error = originalError;
    }
    assert.match(inspect(), /mapwithkey-duplicate-key {2}[^\n]*\n {4}mapWithKey saw two items with the same key, so the second is skipped \(key "Mon"\)\./);
  });

  it('puts the app line and the skipped writes in the errors section', async () => {
    const items = signal([{ name: 'lamp' }]);
    const summary = signal('', 'roundSummary');
    const handle = effect(function roundSummaryEffect() {
      summary.set(`first ${items.get()[0].name}`);
    });
    const errors = await captureAsyncErrors(() => {
      items.set([]);
      applyPendingReactiveUpdates();
    });
    assert.deepEqual(errors.map(err => `${err.name}: ${err.message}`), ["TypeError: Cannot read properties of undefined (reading 'name')"]);
    const text = inspect();
    handle.stop();
    assert.match(text, /\nerrors \(1, 1 new\)\n {2}new {2}effect#\d+ "roundSummaryEffect" \S*inspect-rounds-test\.js:\d+:\d+ {2}TypeError: Cannot read properties of undefined \(reading 'name'\) {2}thrown at \S*inspect-rounds-test\.js:\d+:\d+ {2}tick=\d+\n {4}It did not reach its writes to signal#\d+ "roundSummary", which may be stale\.\n/);
  });
});
