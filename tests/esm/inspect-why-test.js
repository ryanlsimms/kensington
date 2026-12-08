// Run with KENSINGTON_INSPECT=1 (see the test-inspect script).
//
// inspect.why() walks from an entity to its sources, or from a signal to its readers, and
// names the first place a change could have stopped.
// Tests here share inspect state, so every signal has its own label and each window starts with
// inspect() or a checkpoint.
/* eslint-disable prefer-arrow-callback */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { promisify } from 'node:util';

import { applyPendingReactiveUpdates, computed, effect, signal, t } from 'kensington';
import { inspect } from 'kensington/inspect';
import { _clearTransport, liveSignal } from 'kensington/live';

import { _bindingEffect } from '../../esm/lib/reactive/signal.js';
import { encode, MSG_UPDATE } from '../../esm/live/protocol.js';
import { _registerTransport } from '../../esm/live/state.js';
import { captureAsyncErrors, muted, nextTask, reject, withLive } from './helpers/inspect.js';

describe('inspect why', () => {
  it('names a .value read of a signal that changed after the reader ran', async () => {
    const price = signal(10, 'whyPrice');
    const qty = signal(2, 'whyQty');
    const total = computed(function whyTotal() { return price.value * qty.get(); });
    effect(function whyRender() { total.get(); });
    await nextTask();
    inspect();
    price.set(20);
    const text = inspect.why('whyRender');
    assert.match(text, /^why effect#\d+ "whyRender"/);
    assert.match(text, /\n {2}verdict {2}computed#\d+ "whyTotal" .* read signal#\d+ "whyPrice" with \.value on its latest run, which does not subscribe, and that signal changed after the run/);
    assert.match(text, /chain, from it back to the signals it reads/);
    assert.match(text, /\n {8}signal#\d+ "whyQty" .*sets=0/);
  });

  it('names a cycle the summary lists on a chain with no break in the updates', async () => {
    const level = signal(1, 'whyLeadLevel');
    const clamp = effect(function whyLeadClamp() {
      if (level.get() > 10) {
        level.set(10);
      }
    });
    const view = effect(function whyLeadView() { level.get(); });
    await nextTask();
    const since = inspect.checkpoint();
    level.set(20);
    applyPendingReactiveUpdates();
    const text = inspect.why('whyLeadView', { since });
    assert.match(text, /\n {2}verdict {2}No break in the updates, but signal#\d+ "whyLeadLevel" .* has a possible problem\.\n {4}It is in a cycle of effects that feed each other, effect#\d+ "whyLeadClamp" writes signal#\d+ "whyLeadLevel"/);
    assert.match(text, /\n {2}updates {2}No break found\./);
    clamp.stop();
    view.stop();
  });

  it('names the loop of two guarded effects rather than either one writing what it reads', async () => {
    const tag = signal('', 'whyPingTag');
    const lower = effect(function whyPingLower() {
      const value = tag.get();
      if (value.toLowerCase() !== value) {
        tag.set(value.toLowerCase());
      }
    });
    const title = effect(function whyPingTitle() {
      const value = tag.get();
      const titled = value ? value[0].toUpperCase() + value.slice(1) : value;
      if (titled !== value) {
        tag.set(titled);
      }
    });
    const view = effect(function whyPingView() { tag.get(); });
    await nextTask();
    const since = inspect.checkpoint();
    tag.set('Shoes');
    try {
      applyPendingReactiveUpdates();
    } catch {
      // The runtime stops the loop.
    }
    const data = JSON.parse(inspect({ since, format: 'json' }));
    const mine = data.cycles.filter(cycle => cycle.steps.some(step => /whyPing/.test(JSON.stringify(step.effect))));
    assert.equal(mine.length, 1, JSON.stringify(mine));
    assert.equal(new Set(mine[0].steps.map(step => step.effect.id)).size, 2);
    const text = inspect.why('whyPingView', { since });
    assert.match(text, /It is in a cycle of effects that feed each other, effect#\d+ "whyPing\w+" writes signal#\d+ "whyPingTag", read by effect#\d+ "whyPing\w+" writes/);
    lower.stop();
    title.stop();
    view.stop();
  });

  it('names another runtime when a step reads no signal', async () => {
    const badge = computed(function whyTwoCopiesBadge() { return 'no reads'; });
    const view = effect(function whyTwoCopiesView() { badge.get(); });
    await nextTask();
    assert.doesNotMatch(inspect.why('whyTwoCopiesBadge'), /Another kensington runtime/);
    const list = globalThis[Symbol.for('kensington.inspect.runtimes.v1')];
    const fake = { id: -1, format: 'cjs' };
    list.runtimes.push(fake);
    try {
      assert.match(inspect.why('whyTwoCopiesBadge'), /reads no signal, so nothing makes it run again\.\n {4}Another kensington runtime \(cjs\) is loaded here\.\n {4}If it calls \.get\(\) on a signal from that runtime, the read is not tracked\.\n {4}Import kensington the same way everywhere/);
    } finally {
      list.runtimes.splice(list.runtimes.indexOf(fake), 1);
    }
    view.stop();
  });

  it('does not flag a .value read of a signal that has not changed since', async () => {
    const unit = signal('kg', 'whyUnit');
    const weight = signal(3, 'whyWeight');
    effect(function whyLabel() { `${weight.get()} ${unit.value}`; });
    await nextTask();
    inspect();
    weight.set(4);
    assert.match(inspect.why('whyLabel'), /verdict {2}No break found\.\n {4}effect#\d+ has an update queued, so it is waiting for the next flush/);
    applyPendingReactiveUpdates();
    const text = inspect.why('whyLabel');
    assert.doesNotMatch(text, /with \.value/);
    assert.match(text, /verdict {2}No break found\.\n {4}It ran 1 time since last summary/);
  });

  it('says nothing upstream was set when the sources are quiet', async () => {
    const name = signal('Ada', 'whyQuietName');
    effect(function whyQuietGreet() { name.get(); });
    await nextTask();
    inspect();
    const text = inspect.why('whyQuietGreet');
    assert.match(text, /verdict {2}Nothing it reads was set since last summary\.\n {4}signal#\d+ "whyQuietName" .*did not change/);
  });

  it('names a set that kept the same array', async () => {
    const list = signal([1, 2], 'whyList');
    const size = computed(function whySize() { return list.get().length; });
    effect(function whyShowSize() { size.get(); });
    await nextTask();
    inspect();
    const same = list.value;
    same.push(3);
    list.set(same);
    const text = inspect.why('whyShowSize');
    assert.match(text, /verdict {2}signal#\d+ "whyList" .*was set 1 time to the object it already held after changing it in place/);
    // The same-reference warning is folded into that finding, so it is not repeated as a second break.
    assert.doesNotMatch(text, /also {2}.*set-same-reference/);
  });

  it('notes a source a computed sorted in place, then names the set that returned its array to it', async () => {
    const items = signal([3, 1, 2], 'whySortItems');
    const sorted = computed(function whySorted() { return items.get().sort(); });
    effect(function whySortView() { sorted.get(); });
    await nextTask();
    inspect();
    items.set(items.value.slice().reverse());
    applyPendingReactiveUpdates();
    const text = inspect.why('whySortView');
    assert.match(text, /verdict {2}No break found\.\n {4}It ran 1 time since last summary/);
    // The sort changed the array the signal holds, but every reader ran after it, so it is a note.
    assert.match(text, /\n {6}computed#\d+ "whySorted" .*runs=2\(\+1\)[^\n]*\n {8}signal#\d+ "whySortItems" .*\n {10}- holds an array or object whose contents were changed in place since it was last set\.\n {12}Every reader ran after that change, so each shows it\./);
    const flip = sorted.value;
    items.set(flip);
    applyPendingReactiveUpdates();
    assert.match(inspect.why('whySortView'), /verdict {2}signal#\d+ "whySortItems" .*was set 1 time to the object it already held after changing it in place/);
  });

  it('does not blame an earlier same-reference write after the reader updates', () => {
    const items = signal([], 'whyRecoveredItems');
    let observed;
    const reader = effect(() => { observed = items.get().length; });
    const since = inspect.checkpoint();
    items.set(items.value);
    // An unchanged array set back is harmless, so it is a note and not the verdict.
    const first = inspect.why(reader, { since });
    assert.match(first, /verdict {2}Nothing it reads changed since checkpoint\.\n {4}.*\n {4}It was set 1 time since checkpoint to the value it already had/);
    assert.match(first, /\n {8}- was set 1 time since checkpoint to the value it already had/);
    items.set(['new']);
    applyPendingReactiveUpdates();
    assert.equal(observed, 1);
    assert.match(inspect.why(reader, { since }), /verdict {2}No break found\.\n {4}It ran 1 time since checkpoint/);
    reader.stop();
  });

  it('walks forward from a signal and names one nothing reads', async () => {
    const lonely = signal(0, 'whyLonely');
    await nextTask();
    inspect();
    lonely.set(5);
    const text = inspect.why(lonely);
    assert.match(text, /^why signal#\d+ "whyLonely"/);
    assert.match(text, /verdict {2}signal#\d+ "whyLonely" .*has never been read inside an effect, computed, or binding\.\n {4}A \.get\(\) outside one does not subscribe, so setting it updates nothing/);
    assert.match(text, /chain, from the signal forward to what reads it/);
  });

  it('walks forward from a signal to the readers it reached', async () => {
    const count = signal(0, 'whyCount');
    const double = computed(function whyDouble() { return count.get() * 2; });
    effect(function whyShowDouble() { double.get(); });
    await nextTask();
    inspect();
    count.set(1);
    applyPendingReactiveUpdates();
    const text = inspect.why('whyCount');
    assert.match(text, /verdict {2}No break found\.\n {4}Its last change reached 2 readers that ran after it/);
  });

  it('names an effect that threw', async () => {
    const items = signal([{ name: 'a' }], 'whyThrowItems');
    effect(function whyFirstName() { return items.get()[0].name; });
    await nextTask();
    inspect();
    const errors = await captureAsyncErrors(() => {
      items.set([]);
      applyPendingReactiveUpdates();
    });
    assert.equal(errors.length, 1);
    const text = inspect.why('whyFirstName');
    assert.match(text, /verdict {2}effect#\d+ "whyFirstName" .*threw ".*" on its latest run, so that run stopped partway/);
  });

  it('names a stopped effect', async () => {
    const value = signal(1, 'whyStopValue');
    const handle = effect(function whyStopped() { value.get(); });
    handle.stop();
    await nextTask();
    inspect();
    const text = inspect.why(handle);
    assert.match(text, /verdict {2}effect#\d+ "whyStopped" .*stopped, so it never runs again/);
  });

  it('accepts an id and reports nothing found plainly', async () => {
    const value = signal(1, 'whyById');
    effect(function whyByIdReader() { value.get(); });
    await nextTask();
    const id = Number(/effect#(\d+) "whyByIdReader"/.exec(inspect('whyByIdReader'))[1]);
    assert.match(inspect.why(id), /^why effect#\d+ "whyByIdReader"/);
    assert.match(inspect.why('whyNoSuchThing'), /^inspect: why found nothing for "whyNoSuchThing"/);
    assert.match(inspect.why('whyById', { kind: 'signal' }), /unknown option "kind"/);
  });
  it('does not call per-row signals from one line copies of each other', async () => {
    function makeRow() {
      return signal(0);
    }
    const first = makeRow();
    const second = makeRow();
    effect(function whyRowReader() { first.get(); });
    effect(function whyOtherRowReader() { second.get(); });
    await nextTask();
    inspect();
    second.set(5);
    const text = inspect.why('whyRowReader');
    assert.match(text, /verdict {2}Nothing it reads was set since last summary/);
    assert.doesNotMatch(text, /likely {2}/);
    assert.match(text, /\n {2}elsewhere {2}Set since last summary, signal#\d+ /);
  });

  it('names a second copy of a module-level signal when the module was loaded twice', async () => {
    const before = await import('./fixtures/inspect-hot-store.js?load=1');
    const after = await import('./fixtures/inspect-hot-store.js?load=2');
    effect(function whyHeaderCount() { before.tasks.get(); });
    await nextTask();
    inspect();
    after.tasks.set(3);
    const text = inspect.why('whyHeaderCount');
    assert.match(text, /\n {2}likely {2}signal#\d+ .*inspect-hot-store\.js:\d+:\d+ was set instead\.\n {4}It was made on the same line as a signal this reads, by a copy of the module loaded a second time/);
  });

  it('names the signals set most recently when the chain did not change, and collapses repeats', async () => {
    const chosen = signal('USD', 'whyChosenCurrency');
    const fallbacks = [1, 2].map(() => signal('USD', 'whyFallbackCurrency'));
    for (const fallback of fallbacks) {
      effect(function whyPriceTag() { fallback.get(); });
    }
    await nextTask();
    chosen.set('EUR');
    const text = inspect.why('whyPriceTag');
    assert.match(text, /elsewhere {2}Set since last summary, signal#\d+ "whyChosenCurrency" .*value="EUR"/);
    assert.match(text, /same chain and verdict for 1 more, effect#\d+\./);
  });
});

describe('inspect on correct apps, why', () => {
  it('shows an error from an earlier run as a note, not the verdict', async () => {
    const items = signal([{ name: 'a' }], 'quietErrorItems');
    let shown;
    const handle = effect(function quietFirstName() { shown = items.get()[0].name; });
    await captureAsyncErrors(() => {
      items.set([]);
      try {
        applyPendingReactiveUpdates();
      } catch {
        // Some paths rethrow synchronously.
      }
    });
    items.set([{ name: 'b' }]);
    applyPendingReactiveUpdates();
    inspect();
    items.set([{ name: 'c' }]);
    applyPendingReactiveUpdates();
    assert.equal(shown, 'c');
    const text = inspect.why('quietFirstName');
    assert.match(text, /verdict {2}No break found/);
    assert.doesNotMatch(text, /verdict {2}[^\n]*threw/);
    assert.match(text, /\n {6}- threw "[^"]*" in tick \d+, and has run again since/);
    handle.stop();
  });

  it('does not blame a .value read of a log the same effect appends to', async () => {
    const query = signal('a', 'quietLogQuery');
    const log = signal([], 'quietLog');
    const handle = effect(function quietRecordQuery() { log.set([...log.value, query.get()]); });
    await nextTask();
    inspect();
    query.set('ab');
    applyPendingReactiveUpdates();
    log.set([]);
    const text = inspect.why('quietRecordQuery');
    assert.doesNotMatch(text, /with \.value/);
    assert.match(text, /verdict {2}No break found/);
    handle.stop();
  });

  it('does not call per-row signals from one line copies of a module loaded twice', async () => {
    const rows = [1, 2, 3].map(id => ({ id, qty: signal(1) }));
    const handles = rows.map(row => effect(function quietShowQty() { row.qty.get(); }));
    await nextTask();
    inspect();
    rows[1].qty.set(5);
    applyPendingReactiveUpdates();
    const text = inspect.why(handles[0]);
    assert.doesNotMatch(text, /likely {2}|loaded a second time/);
    assert.match(text, /\n {2}elsewhere {2}Set since last summary, signal#\d+ /);
    for (const handle of handles) {
      handle.stop();
    }
  });

  it('says signals set elsewhere were set before the window when nothing was set in it', async () => {
    const theme = signal('light', 'quietOldTheme');
    const name = signal('Ada', 'quietOldName');
    const handle = effect(function quietGreet() { name.get(); });
    theme.set('dark');
    await nextTask();
    inspect();
    const text = inspect.why('quietGreet');
    assert.match(text, /\n {2}elsewhere {2}Nothing else was set since last summary either\.\n {4}Set before that, signal#\d+ /);
    assert.doesNotMatch(text, /set most recently instead/);
    handle.stop();
  });

  it('keeps a primitive set to its own value as a note, not the verdict', async () => {
    const filter = signal('all', 'quietNoopFilter');
    const items = signal(['a'], 'quietNoopItems');
    const visible = computed(function quietNoopVisible() { return items.value; });
    const list = effect(function quietRenderList() {
      filter.get();
      visible.get();
    });
    const count = signal(0, 'quietNoopCount');
    const counter = effect(function quietRenderCount() {
      filter.get();
      count.get();
    });
    await nextTask();
    inspect();
    filter.set('all');
    items.set(['a', 'b']);
    count.set(1);
    applyPendingReactiveUpdates();
    const listText = inspect.why('quietRenderList');
    assert.match(listText, /verdict {2}computed#\d+ "quietNoopVisible" .* read signal#\d+ "quietNoopItems" with \.value/);
    assert.match(listText, /\n {8}- was set 1 time since last summary to the value it already had/);
    const countText = inspect.why('quietRenderCount');
    assert.match(countText, /verdict {2}No break found/);
    list.stop();
    counter.stop();
  });

  it('shows a warning from before the window as a note', async () => {
    const page = signal(1, 'quietOldWarnPage');
    let shown;
    const handle = muted(() => effect(function quietShowPage() { shown = page.get(); }));
    muted(() => {
      page.set('2');
      page.set(2);
    });
    await nextTask();
    const since = inspect.checkpoint();
    page.set(3);
    applyPendingReactiveUpdates();
    assert.equal(shown, 3);
    const text = inspect.why('quietShowPage', { since });
    assert.match(text, /verdict {2}No break found/);
    assert.match(text, /\n {8}- had warning set-type-changed in tick \d+/);
    handle.stop();
  });

  it('does not say a sleeping computed reads no signal', async () => {
    const price = signal(10, 'quietSleepPrice');
    const total = computed(function quietSleepTotal() { return price.get() * 2; });
    const view = effect(function quietSleepView() { total.get(); });
    await nextTask();
    view.stop();
    applyPendingReactiveUpdates();
    inspect();
    price.set(20);
    const text = inspect.why('quietSleepTotal');
    assert.doesNotMatch(text, /reads no signal/);
    assert.match(text, /is asleep because nothing reads it now\.\n {8}It recomputes on its next read/);
    assert.equal(total.get(), 40);
  });

  it('follows a mapWithKey list from its source signal and names its rows plainly', async () => {
    const todos = signal([{ id: 'quietKey1', t: 'a' }, { id: 'quietKey2', t: 'b' }], 'quietWhyTodos');
    const rows = todos.mapWithKey('id', function quietTodoRows(item) { return { text: item.t }; });
    const handle = effect(function quietRenderTodos() { rows.get(); });
    await nextTask();
    inspect();
    todos.set(list => list.map(item => (item.id === 'quietKey2' ? { ...item, t: 'B' } : item)));
    applyPendingReactiveUpdates();
    assert.match(inspect.why('quietRenderTodos'), /verdict {2}No break found/);
    // The walk goes on through each row's item signal, so the row that changed is reached too.
    assert.match(inspect.why('quietWhyTodos'), /verdict {2}No break found\.\n {4}Its last change reached 3 readers that ran after it, computed#\d+, effect#\d+, computed#\d+/);
    const row = inspect.why('row quietKey1');
    assert.match(row, /verdict {2}Nothing it reads was set since last summary\.\n {4}signal#\d+ "item quietKey1" did not change/);
    assert.doesNotMatch(row, /likely {2}/);
    handle.stop();
  });

  it('says a signal was not set instead of crediting readers that ran for another reason', async () => {
    const discount = signal(0, 'quietDiscount');
    const qty = signal(1, 'quietDiscountQty');
    const handle = effect(function quietPrice() {
      discount.get();
      qty.get();
    });
    await nextTask();
    inspect();
    qty.set(2);
    applyPendingReactiveUpdates();
    const text = inspect.why('quietDiscount');
    assert.match(text, /verdict {2}It was not set since last summary, so nothing after it had a change to receive/);
    assert.doesNotMatch(text, /reached/);
    handle.stop();
  });

  it('says a signal whose reader went to sleep has no subscribers now', async () => {
    const tax = signal(5, 'quietTax');
    const withTax = computed(function quietWithTax() { return tax.get() + 1; });
    const view = effect(function quietShowTax() { withTax.get(); });
    view.stop();
    await nextTask();
    inspect();
    tax.set(6);
    const text = inspect.why('quietTax');
    assert.match(text, /has no subscribers now\.\n {4}Whatever read it has stopped, paused, or gone to sleep/);
  });

  it('collapses repeated chains only when their verdicts match', async () => {
    const flags = [1, 2].map(n => signal(n, 'quietFlag'));
    const handles = flags.map(flag => effect(function quietShowFlag() { flag.get(); }));
    await nextTask();
    inspect();
    flags[0].set(5);
    applyPendingReactiveUpdates();
    const text = inspect.why('quietFlag');
    assert.doesNotMatch(text, /same chain and verdict/);
    assert.match(text, /verdict {2}No break found\.\n {4}Its last change reached 1 reader that ran after it/);
    assert.match(text, /verdict {2}It was not set since last summary/);
    for (const handle of handles) {
      handle.stop();
    }
  });

  it('says a walk cut off at the node cap found nothing in the steps it took', async () => {
    const lines = Array.from({ length: 50 }, (_, i) => signal(i, `quietLine${i}`));
    const total = computed(function quietCapTotal() { return lines.reduce((sum, line) => sum + line.get(), 0); });
    let shown;
    const handle = effect(function quietShowTotal() { shown = total.get(); });
    await nextTask();
    inspect();
    lines[45].set(1000);
    applyPendingReactiveUpdates();
    assert.equal(shown, 2180);
    const text = inspect.why('quietShowTotal');
    assert.match(text, /verdict {2}None found so far\.\n {4}It checked 39 of the 51 entities it reads, so the rest may hold a break too/);
    assert.doesNotMatch(text, /Nothing it reads was set/);
    handle.stop();
  });

  it('puts the active entity first when a label matches stopped copies too', async () => {
    const count = signal(0, 'quietCartCount');
    let current;
    for (let i = 0; i < 6; i++) {
      current?.stop();
      current = effect(function quietCartBadge() { count.value; });
    }
    await nextTask();
    inspect();
    count.set(3);
    applyPendingReactiveUpdates();
    const text = inspect.why('quietCartBadge');
    const first = text.split('\n\n')[0];
    assert.match(first, /state=active/);
    assert.match(first, /verdict {2}effect#\d+ "quietCartBadge" .* read signal#\d+ "quietCartCount" with \.value/);
    current.stop();
  });

  it('shows warning details whose values hold parentheses, quotes, and commas', () => {
    muted(() => {
      const rows = signal([{ k: 'size (L)' }, { k: 'size (L)' }], 'quietDupRows');
      const mapped = rows.mapWithKey('k', function quietDupRow(item) { return item.k; });
      const reader = effect(function quietDupShow() { mapped.get(); });
      const qty = signal(1, 'quietParenQty');
      qty.set(1.5);
      qty.set('2) extra');
      computed(() => {
        signal('a, then: b', 'quietMode');
        signal('done).', 'quietMode');
        return 0;
      }, 'quietKeyed').get();
      applyPendingReactiveUpdates();
      reader.stop();
    });
    const text = inspect();
    assert.match(text, /mapwithkey-duplicate-key {2}computed#\d+ "quietDupRow" [^\n]*\n {4}mapWithKey saw two items with the same key, so the second is skipped \(key "size \(L\)"\)/);
    assert.match(text, /set-type-changed {2}signal#\d+ "quietParenQty" [^\n]*\n {4}A signal changed type, .*\(number to string \("2\) extra"\)\)/);
    assert.match(text, /keyed-signal-initial-mismatch {2}computed#\d+ "quietKeyed" [^\n]*\n {4}A keyed signal was created again .*\n {4}Give each its own key, such as one that includes an id \(key "quietMode", first "a, then: b", then "done\)\."\)\./);
  });

  it('shows the full detail of a refused live write whose reason holds parentheses', async () => {
    await withLive(async ({ sockets, handles, connect }) => {
      const transport = connect();
      const cart = liveSignal('y', 'quietCart');
      handles.push(cart);
      const write = cart.set('x');
      write.catch(() => {});
      reject(transport, sockets, 'quietCart', 'validation failed (too long)');
      await assert.rejects(write);
      assert.match(inspect(), /\("quietCart", "x" refused as validation failed \(too long\), put back null, set\(\) at \S+:\d+:\d+\)\.\n {4}Undo it when set\(\) rejects/);
    });
  });

  it('does not say a paused effect reads no signal', async () => {
    const open = signal(false, 'quietPanelOpen');
    const panel = effect(function quietPanel() { open.get(); });
    const binding = _bindingEffect(open, function quietBindOpen() {});
    panel.pause();
    binding.pause();
    await nextTask();
    inspect();
    open.set(true);
    const text = inspect.why('quietPanel');
    assert.match(text, /verdict {2}effect#\d+ "quietPanel" .* paused, so changes wait until resume\(\)/);
    assert.doesNotMatch(text, /reads no signal/);
    assert.match(inspect.why('quietPanelOpen'), /has no subscribers now\.\n {4}Whatever read it has stopped, paused, or gone to sleep/);
    panel.stop();
    binding.stop();
  });

  it('leaves hidden runtime ids out of subscriber lists', async () => {
    const todos = signal([{ id: 'quietSubKey', t: 'a' }], 'quietSubTodos');
    const rows = todos.mapWithKey('id', function quietSubRow(item) { return item.t; });
    const handle = effect(function quietSubRender() { rows.get(); });
    await nextTask();
    const detail = inspect('row quietSubKey');
    assert.match(detail, /\n {2}subscribers \(1\) {2}computed#\d+ "quietSubRow"\n/);
    handle.stop();
  });

  it('says the writer effect ran and kept the value', async () => {
    const spent = signal(5, 'quietSpent');
    const overLimit = signal(false, 'quietOverLimit');
    const writer = effect(function quietSyncOverLimit() { overLimit.set(spent.get() > 100); });
    const banner = effect(function quietBanner() { overLimit.get(); });
    await nextTask();
    inspect();
    spent.set(50);
    applyPendingReactiveUpdates();
    const text = inspect.why('quietBanner');
    assert.match(text, /verdict {2}Nothing it reads changed since last summary\.\n {4}signal#\d+ "quietOverLimit" [^\n]*\n {4}effect#\d+ "quietSyncOverLimit" ran in tick \d+ and set it to the value it already had\.\n {4}Either that effect computed the same value, or the code meant to change it did not run/);
    // The signal that made the writer run is not a signal this should have read.
    assert.doesNotMatch(text, /elsewhere {2}/);
    assert.match(text, /\n {8}- effect#\d+ "quietSyncOverLimit" ran in tick \d+ and set it to the value it already had/);
    assert.doesNotMatch(text, /did not run, or it set a different signal/);
    writer.stop();
    banner.stop();
  });

  it('shows a dropped-dependency from before the window as a note once the signal is read again', async () => {
    const user = signal({ name: 'a' }, 'quietDropUser');
    const tick = signal(0, 'quietDropTick');
    let memo = null;
    let shown;
    const handle = muted(() => effect(function quietHeader() {
      tick.get();
      shown = (memo ?? user.get()).name;
    }));
    memo = { name: 'memo' };
    muted(() => {
      user.set({ name: 'b' });
      applyPendingReactiveUpdates();
    });
    memo = null;
    tick.set(1);
    applyPendingReactiveUpdates();
    await nextTask();
    const since = inspect.checkpoint();
    user.set({ name: 'c' });
    applyPendingReactiveUpdates();
    assert.equal(shown, 'c');
    const text = inspect.why('quietHeader', { since });
    assert.match(text, /verdict {2}No break found/);
    assert.match(text, /\n {6}- had warning dropped-dependency in tick \d+/);
    handle.stop();
  });
  it('does not merge separate setImmediate callbacks into one tick', async () => {
    const status = signal('idle', 'quietImmediateStatus');
    await new Promise(resolve => { setTimeout(resolve, 5); });
    inspect();
    await new Promise(resolve => {
      setImmediate(() => { status.set('a'); });
      setImmediate(() => { status.set('b'); });
      setImmediate(() => { status.set('c'); resolve(); });
    });
    const data = JSON.parse(inspect({ format: 'json' }));
    assert.equal(data.repeatedInTick.some(item => item.label === 'quietImmediateStatus'), false);
  });

  it('keeps util.promisify(setImmediate) working', async () => {
    assert.equal(await promisify(setImmediate)('done'), 'done');
  });
});

describe('inspect why, chains that stop early or wait', () => {
  it('walks a chain deeper than five steps and names the computed that kept its value as expected', async () => {
    const flag = signal(true, 'deepFlag');
    const price = signal(5, 'deepPrice');
    let previous = computed(function deepRounded() { return Math.round(price.get() / 10); });
    for (let i = 0; i < 5; i++) {
      const before = previous;
      previous = computed(function deepStep() { return before.get() + 1; });
    }
    const last = previous;
    const handle = effect(function deepShow() { flag.get(); last.get(); });
    await nextTask();
    inspect();
    price.set(6);
    applyPendingReactiveUpdates();
    const text = inspect.why('deepShow');
    // Rounding 6 the way it rounded 5 is a computed saving work, not a break.
    assert.match(text, /verdict {2}No break found, and it has not run since last summary\.\n {4}computed#\d+ "deepRounded".*reran and returned the value it already had, so it had no change to pass on\./);
    assert.doesNotMatch(text, /Nothing it reads was set/);
    handle.stop();
  });

  it('says a reader whose rerun is queued is waiting for the flush', async () => {
    const source = signal(0, 'pendSource');
    const doubled = computed(function pendDoubled() { return source.get() * 2; });
    const handle = effect(function pendReader() { doubled.get(); });
    await nextTask();
    inspect();
    source.set(1);
    applyPendingReactiveUpdates();
    source.set(2);
    const back = inspect.why('pendReader');
    assert.match(back, /verdict {2}No break found\.\n {4}effect#\d+ has an update queued, so it is waiting for the next flush/);
    assert.match(back, /\n {6}- has an update queued for the next flush/);
    assert.doesNotMatch(back, /so changes reach it/);
    const forward = inspect.why('pendSource');
    assert.match(forward, /will get it on the next flush|waiting for the next flush/);
    applyPendingReactiveUpdates();
    assert.match(inspect.why('pendReader'), /verdict {2}No break found\.\n {4}It ran 2 times since last summary/);
    handle.stop();
  });

  it('does not count a reader that ran earlier in the same tick as reached', async () => {
    const watched = signal(0, 'tickWatched');
    const other = signal(0, 'tickOther');
    const handle = effect(function tickReader() { watched.get(); other.get(); });
    await nextTask();
    inspect();
    other.set(1);
    await Promise.resolve();
    await Promise.resolve();
    watched.set(2);
    const text = inspect.why('tickWatched');
    assert.doesNotMatch(text, /reached 1 reader/);
    assert.match(text, /verdict {2}No break found\. 1 reader has an update queued for its last change and will get it on the next flush, effect#\d+\./);
    applyPendingReactiveUpdates();
    assert.match(inspect.why('tickWatched'), /Its last change reached 1 reader that ran after it/);
    handle.stop();
  });

  it('checks every direct reader of a signal before cutting the forward walk', async () => {
    const theme = signal('light', 'capTheme');
    const handles = [];
    for (let i = 0; i < 50; i++) {
      handles.push(effect(function capThemed() {
        if (theme.get() === 'dark' && i === 44) {
          throw new Error('no dark palette');
        }
      }));
    }
    await nextTask();
    inspect();
    theme.set('dark');
    const errors = await captureAsyncErrors(() => applyPendingReactiveUpdates());
    assert.equal(errors.length, 1);
    const text = inspect.why('capTheme');
    assert.match(text, /verdict {2}effect#\d+ "capThemed" .*threw "Error: no dark palette" on its latest run/);
    assert.doesNotMatch(text, /No break found/);
    for (const handle of handles) {
      handle.stop();
    }
  });

  it('says how many readers a forward walk checked when it stops early', async () => {
    const base = signal(1, 'manyBase');
    const handles = [];
    for (let i = 0; i < 20; i++) {
      const mid = computed(function manyMid() { return base.get() + i; });
      handles.push(effect(function manyLeaf() { mid.get(); }));
    }
    await nextTask();
    inspect();
    base.set(2);
    applyPendingReactiveUpdates();
    const text = inspect.why('manyBase');
    assert.match(text, /\n {2}partial {2}It checked \d+ of the 40 readers, so the rest may hold a break too\./);
    for (const handle of handles) {
      handle.stop();
    }
  });
});

describe('inspect why, values that did not change', () => {
  it('names a set of an array changed in place in a later window too', async () => {
    const todos = signal([], 'laterTodos');
    const handle = effect(function laterRender() { todos.get(); });
    function addTodo(text) {
      const list = todos.value;
      list.push(text);
      todos.set(list);
    }
    await nextTask();
    inspect();
    addTodo('a');
    applyPendingReactiveUpdates();
    assert.match(inspect.why('laterRender'), /verdict {2}signal#\d+ "laterTodos" .*was set 1 time to the object it already held after changing it in place/);
    inspect();
    addTodo('b');
    applyPendingReactiveUpdates();
    const text = inspect.why('laterRender');
    assert.match(text, /verdict {2}signal#\d+ "laterTodos" .*was set 1 time to the object it already held after changing it in place/);
    assert.doesNotMatch(text, /did not run, or it set a different signal/);
    handle.stop();
  });

  it('gives a set of the value a signal already held its own verdict and lists nothing elsewhere', async () => {
    const count = signal(0, 'capturedCount');
    const clock = signal(0, 'capturedClock');
    const handle = effect(function capturedBadge() { count.get(); });
    const captured = count.value;
    function onClick() {
      count.set(captured + 1);
    }
    onClick();
    applyPendingReactiveUpdates();
    await nextTask();
    inspect();
    onClick();
    clock.set(1);
    applyPendingReactiveUpdates();
    const text = inspect.why('capturedBadge');
    assert.match(text, /verdict {2}Nothing it reads changed since last summary\.\n {4}signal#\d+ "capturedCount" .*did not change, so it had nothing to update with\.\n {4}It was set 1 time since last summary to the value it already had, which notifies nothing\.\n {4}If it should have changed, .*captured earlier/);
    assert.doesNotMatch(text, /elsewhere {2}|did not run, or it set a different signal/);
    handle.stop();
  });

  it('names every quiet signal and the writer effect, and does not hide a second module copy', async () => {
    const before = await import('./fixtures/inspect-hot-store.js?load=guard1');
    const after = await import('./fixtures/inspect-hot-store.js?load=guard2');
    const flag = signal(false, 'guardFlag');
    const trigger = signal(0, 'guardTrigger');
    const writer = effect(function guardReset() { trigger.get(); flag.set(false); });
    const handle = effect(function guardBadge() { before.tasks.get(); flag.get(); });
    await nextTask();
    inspect();
    after.tasks.set(3);
    trigger.set(1);
    applyPendingReactiveUpdates();
    const text = inspect.why('guardBadge');
    assert.match(text, /verdict {2}Nothing it reads changed since last summary\.\n {4}signal#\d+ .*inspect-hot-store\.js:\d+:\d+, signal#\d+ "guardFlag" .*did not change/);
    assert.match(text, /effect#\d+ "guardReset" ran in tick \d+ and set signal#\d+ "guardFlag" .*to the value it already had\.\n {4}Either that effect computed the same value, or the code meant to change it did not run\./);
    assert.match(text, /\n {2}likely {2}signal#\d+ .*inspect-hot-store\.js:\d+:\d+ was set instead/);
    writer.stop();
    handle.stop();
  });

  it('names a mapWithKey row whose item was changed in place, and keeps the list out of elsewhere', async () => {
    const todos = signal([{ id: 1, done: false }, { id: 2, done: false }], 'rowTodos');
    const rows = todos.mapWithKey('id', function rowView(item) { return { done: item.done }; });
    const handle = effect(function rowRender() { rows.get(); });
    await nextTask();
    inspect();
    const list = todos.value;
    list[0].done = true;
    todos.set([...list]);
    applyPendingReactiveUpdates();
    const changed = inspect.why('row 1');
    assert.match(changed, /verdict {2}signal#\d+ "item 1" holds an object that was changed in place after mapWithKey last set it\..*\n {4}Replace the item with a new object/);
    const quiet = inspect.why('row 2');
    assert.match(quiet, /verdict {2}Nothing it reads was set since last summary\.\n {4}signal#\d+ "item 2" did not change.*\n {4}It is a mapWithKey item signal/);
    assert.doesNotMatch(quiet, /elsewhere {2}|"rowTodos"/);
    handle.stop();
  });

  it('keeps a transport copy out of elsewhere and counts its hidden mirror as a reader', async () => {
    const seats = liveSignal(0, 'mirrorSeats');
    _registerTransport({ getOrCreateSignal(name, initial) { return signal(initial); } });
    try {
      const handle = effect(function mirrorShow() { seats.get(); });
      await nextTask();
      const captured = seats.value;
      seats.set(captured + 1);
      applyPendingReactiveUpdates();
      await nextTask();
      inspect();
      seats.set(captured + 1);
      applyPendingReactiveUpdates();
      const text = inspect.why('mirrorShow');
      assert.match(text, /verdict {2}Nothing it reads changed since last summary\.\n {4}signal#\d+ "mirrorSeats" .*did not change[^\n]*\n {4}It was set 1 time since last summary to the value it already had/);
      assert.doesNotMatch(text, /transport copy\).*value=|elsewhere {2}/);
      const copy = inspect.why('mirrorSeats (transport copy)');
      // The walk goes on from the copy through its hidden mirror to the placeholder and its reader.
      assert.match(copy, /chain, from the signal forward to what reads it[^\n]*\n {4}signal#\d+ "mirrorSeats \(transport copy\)"[^\n]*\n {6}signal#\d+ "mirrorSeats" [^\n]*\n(?: {8}[^\n]*\n)*? {8}effect#\d+ "mirrorShow"/);
      assert.doesNotMatch(copy, /has no subscribers now|never been read inside/);
      handle.stop();
    } finally {
      _clearTransport();
    }
  });

  it('gives a sleeping computed its own verdict and treats an old dropped dependency as history', async () => {
    const mode = signal('a', 'sleepMode');
    const a = signal(1, 'sleepA');
    let cache = null;
    let useCache = false;
    const view = computed(function sleepView() {
      mode.get();
      if (useCache && cache !== null) {
        return cache;
      }
      cache = a.get();
      return cache;
    });
    const reader = effect(function sleepShow() { view.get(); });
    await nextTask();
    useCache = true;
    a.set(2);
    applyPendingReactiveUpdates();
    useCache = false;
    mode.set('b');
    applyPendingReactiveUpdates();
    reader.stop();
    await nextTask();
    inspect();
    const text = inspect.why('sleepView');
    assert.match(text, /verdict {2}It is asleep because nothing reads it now\.\n {4}A sleeping computed does not follow its sources, so its value may be out of date\.\n {4}It updates on its next read\./);
    assert.match(text, /\n {6}- had warning dropped-dependency in tick \d+, .*\.\n {8}A value cached outside the callback is the usual cause \(dropped signal#\d+\)/);
    assert.doesNotMatch(text, /! has warning dropped-dependency/);
  });

  it('treats a type change that was changed back as history', async () => {
    const selectedId = signal(1, 'typeBackId');
    const handle = effect(function typeBackHighlight() { selectedId.get(); });
    await nextTask();
    inspect();
    selectedId.set('2');
    applyPendingReactiveUpdates();
    selectedId.set(2);
    applyPendingReactiveUpdates();
    const text = inspect.why('typeBackHighlight');
    assert.doesNotMatch(text, /verdict {2}.*set-type-changed/);
    assert.match(text, /- had warning set-type-changed in tick \d+, .*\(number to string \("2"\)\)/);
    handle.stop();
  });

  it('calls an error before a stop history', async () => {
    const user = signal({ name: 'a' }, 'stopUser');
    const handle = effect(function stopGreet() { user.get().name.toUpperCase(); });
    await nextTask();
    inspect();
    user.set(null);
    await captureAsyncErrors(() => applyPendingReactiveUpdates());
    handle.stop();
    const text = inspect.why('stopGreet');
    assert.match(text, /verdict {2}effect#\d+ "stopGreet" .*stopped, so it never runs again\./);
    assert.match(text, /- threw .* in tick \d+, and was stopped after that/);
  });
});

describe('inspect.why input', () => {
  const USAGE = /inspect\.why\(target, \{ limit, since \}\) takes an id, a label, a signal or effect handle/;

  it('names an unknown option and shows the usage', () => {
    const target = signal(0, 'whyInputOption');
    const text = inspect.why(target, { kind: 'signal' });
    assert.match(text, /^inspect: unknown option "kind"\. Use limit, since\.\ninspect\.why\(/);
    assert.match(text, USAGE);
  });

  it('returns the usage for a limit that is 0, above 5, or not a whole number', () => {
    const target = signal(0, 'whyInputMatches');
    for (const limit of [0, 6, 1.5]) {
      const text = inspect.why(target, { limit });
      assert.match(text, /^inspect: limit must be a whole number from 1 to 5\.\ninspect\.why\(target, \{ limit, since \}\)/, String(limit));
    }
  });

  it('rejects matches as an unknown option', () => {
    const target = signal(0, 'whyInputOldLimit');
    assert.match(inspect.why(target, { matches: 1 }), /^inspect: unknown option "matches"\. Use limit, since\.\ninspect\.why\(target, \{ limit, since \}\)/);
  });

  it('returns the usage for a null or undefined target', () => {
    for (const target of [null, undefined]) {
      const text = inspect.why(target);
      assert.match(text, /^inspect: target is required\.\ninspect\.why\(target, \{ limit, since \}\)/, String(target));
      assert.match(text, USAGE);
    }
  });

  it('says a tag has no bindings until it renders', () => {
    // inspect() and inspect.why() answer a tag with the same text.
    const text = inspect.why(t.div());
    assert.match(text, /^inspect: that is a tag\. A tag has no bindings until it renders\./);
    assert.equal(inspect(t.div()), text);
  });

  it('names an unknown checkpoint passed as since', () => {
    const target = signal(0, 'whyInputSince');
    const expired = 'inspect: unknown or expired checkpoint. Start a new one with inspect.checkpoint().';
    assert.equal(inspect.why(target, { since: 'missing' }), expired);
  });
});

function sleep(ms) {
  return new Promise(resolve => { setTimeout(resolve, ms); });
}

describe('inspect why, findings checked against the present', () => {
  it('calls a computed that kept its value a note when the reader ran anyway', async () => {
    const items = signal([1], 'presentItems');
    const name = signal('a', 'presentName');
    const isEmpty = computed(() => items.get().length === 0, 'presentIsEmpty');
    const handle = effect(function presentHeader() { name.get(); isEmpty.get(); });
    await nextTask();
    inspect();
    items.set([1, 2]);
    name.set('b');
    applyPendingReactiveUpdates();
    const text = inspect.why('presentHeader');
    assert.match(text, /verdict {2}No break found\.\n {4}It ran 1 time since last summary/);
    assert.match(text, /\n {8}- reran 1 time since last summary returning the value it already had/);
    assert.doesNotMatch(text, /nothing after it was told/);
    handle.stop();
  });

  it('calls a superseded async write history once a fresh result replaced it', async () => {
    const query = signal('a', 'presentQuery');
    const result = signal(null, 'presentResult');
    const delays = { a: 20, b: 1, c: 1 };
    const load = effect(function presentLoad() {
      const q = query.get();
      setTimeout(() => { result.set(`data for ${q}`); }, delays[q]);
    });
    const view = effect(function presentView() { result.get(); });
    await nextTask();
    inspect();
    query.set('b');
    await sleep(40);
    query.set('c');
    await sleep(20);
    const text = inspect.why('presentView');
    assert.equal(result.value, 'data for c');
    assert.match(text, /verdict {2}No break found/);
    assert.match(text, /- had warning superseded-async-write in tick \d+, .*\.\n {10}Ignore results from older runs .*\.\n {10}A later write has replaced that value since/);
    load.stop();
    view.stop();
  });

  it('still names a superseded async write that is the latest value', async () => {
    const query = signal('a', 'presentStaleQuery');
    const result = signal(null, 'presentStaleResult');
    const delays = { a: 20, b: 1 };
    const load = effect(function presentStaleLoad() {
      const q = query.get();
      setTimeout(() => { result.set(`data for ${q}`); }, delays[q]);
    });
    const view = effect(function presentStaleView() { result.get(); });
    await nextTask();
    inspect();
    query.set('b');
    await sleep(40);
    assert.equal(result.value, 'data for a');
    assert.match(inspect.why('presentStaleView'), /verdict {2}signal#\d+ "presentStaleResult" .*has warning superseded-async-write/);
    load.stop();
    view.stop();
  });

  it('calls a computed that returned a promise once history when it no longer does', async () => {
    const mode = signal('sync', 'presentMode');
    const total = computed(() => (mode.get() === 'async' ? Promise.resolve(1) : 2), 'presentTotal');
    const handle = effect(function presentShow() { total.get(); });
    await nextTask();
    inspect();
    mode.set('async');
    applyPendingReactiveUpdates();
    assert.match(inspect.why('presentShow'), /verdict {2}computed#\d+ "presentTotal" .*has warning computed-returned-promise/);
    mode.set('sync');
    applyPendingReactiveUpdates();
    const text = inspect.why('presentShow');
    assert.match(text, /verdict {2}No break found/);
    assert.match(text, /- had warning computed-returned-promise in tick \d+, .*\.\n {10}An async function cannot be a computed, and reads after an await are not tracked\.\n {10}Its value is no longer a Promise/);
    handle.stop();
  });

  it('calls an in-place change a note once every reader ran after it, and a break before that', async () => {
    const todos = signal(['a'], 'presentTodos');
    const filter = signal('all', 'presentFilter');
    const handle = effect(function presentList() { filter.get(); todos.get().join(','); });
    await nextTask();
    inspect();
    todos.value.push('b');
    const before = inspect.why('presentList');
    assert.match(before, /verdict {2}signal#\d+ "presentTodos" .*changed in place since it was last set.*\n {4}Set a new object or array\.\n {4}It has not reached effect#\d+ "presentList"/);
    filter.set('open');
    applyPendingReactiveUpdates();
    const after = inspect.why('presentList');
    assert.match(after, /verdict {2}No break found/);
    assert.match(after, /- holds an array or object whose contents were changed in place since it was last set\.\n {10}Every reader ran after that change, so each shows it/);
    todos.value.push('c');
    assert.match(inspect.why('presentList'), /verdict {2}signal#\d+ "presentTodos" .*\n {4}Set a new object or array\.\n {4}It has not reached effect#\d+ "presentList"/);
    handle.stop();
  });

  it('names an in-place change made after a set in the same window', () => {
    const list = signal([], 'afterSetList');
    const handle = effect(function afterSetRender() { list.get().length; });
    const since = inspect.checkpoint();
    list.set([1]);
    applyPendingReactiveUpdates();
    list.value.push(2);
    const reader = inspect.why('afterSetRender', { since });
    assert.match(reader, /verdict {2}signal#\d+ "afterSetList" .*changed in place since it was last set.*\n {4}Set a new object or array\.\n {4}It has not reached effect#\d+ "afterSetRender"/);
    assert.match(inspect.why('afterSetList', { since }), /verdict {2}.*\n {4}Set a new object or array\.\n {4}It has not reached effect#\d+ "afterSetRender"/);
    handle.stop();
  });

  it('does not blame a reader for dropping a signal that is not on the path asked about', async () => {
    const name = signal('a', 'presentDropName');
    const other = signal(1, 'presentDropOther');
    let cache;
    const handle = effect(function presentDropView() {
      name.get();
      if (cache === undefined) {
        cache = other.get();
      }
    });
    await nextTask();
    other.set(2);
    applyPendingReactiveUpdates();
    inspect();
    name.set('b');
    applyPendingReactiveUpdates();
    const text = inspect.why('presentDropName');
    assert.match(text, /verdict {2}No break found\.\n {4}Its last change reached 1 reader that ran after it/);
    assert.match(text, /- has warning dropped-dependency for a signal that is not on this path/);
    // Asked about the reader itself, the dropped signal is still a break.
    assert.match(inspect.why('presentDropView'), /verdict {2}effect#\d+ "presentDropView" .*has warning dropped-dependency/);
    handle.stop();
  });

  it('says a signal read with .get() outside any run has never been read inside one', () => {
    const count = signal(0, 'presentClicks');
    function onClick() { count.set(count.get() + 1); }
    onClick();
    const text = inspect.why('presentClicks');
    assert.match(text, /verdict {2}signal#\d+ "presentClicks" .*has never been read inside an effect, computed, or binding\.\n {4}A \.get\(\) outside one does not subscribe/);
    assert.doesNotMatch(text, /never read with \.get\(\)/);
  });

  it('names a type change from before the window while the signal still holds the new type', async () => {
    const price = signal(0, 'presentPrice');
    const handle = effect(function presentPriceShow() { price.get(); });
    await nextTask();
    price.set('5');
    applyPendingReactiveUpdates();
    inspect();
    assert.match(inspect.why('presentPriceShow'), /verdict {2}signal#\d+ "presentPrice" .*has warning set-type-changed/);
    handle.stop();
  });

  it('prints each signal under the computed that reads it', async () => {
    const price = signal(2, 'treePrice');
    const qty = signal(3, 'treeQty');
    const taxRate = signal(0.1, 'treeTaxRate');
    const subtotal = computed(() => price.get() * qty.get(), 'treeSubtotal');
    const tax = computed(() => taxRate.get() * 10, 'treeTax');
    const handle = effect(function treeTotal() { subtotal.get(); tax.get(); });
    await nextTask();
    inspect();
    const lines = inspect.why('treeTotal').split(/\n {2}chain[^\n]*\n/)[1].split('\n').filter(line => /^ {4,}\S/.test(line));
    const names = lines.map(line => line.match(/"(\w+)"/)?.[1]);
    assert.deepEqual(names, ['treeTotal', 'treeSubtotal', 'treePrice', 'treeQty', 'treeTax', 'treeTaxRate']);
    assert.match(lines[2], /^ {8}signal#/);
    assert.match(lines[5], /^ {8}signal#/);
    handle.stop();
  });

  it('calls a duplicate key history once the list has run without it', async () => {
    const list = signal([{ id: 1 }, { id: 1 }], 'presentDupList');
    const rows = muted(() => list.mapWithKey('id', item => item.id));
    const handle = muted(() => effect(function presentDupView() { rows.get(); }));
    await nextTask();
    inspect();
    assert.match(inspect.why('presentDupView'), /verdict {2}.*has warning mapwithkey-duplicate-key/);
    list.set([{ id: 1 }, { id: 2 }]);
    applyPendingReactiveUpdates();
    const text = inspect.why('presentDupView');
    assert.doesNotMatch(text, /verdict {2}.*mapwithkey-duplicate-key/);
    assert.match(text, /- had warning mapwithkey-duplicate-key in tick \d+, .*\.\n {10}The list has run again since without that duplicate/);
    handle.stop();
  });

  it('ranks a target waiting for the flush before quiet ones', async () => {
    const quiet = signal(0, 'rankQuietSource');
    const busy = signal(0, 'rankBusySource');
    const handles = [];
    for (let i = 0; i < 5; i++) {
      handles.push(effect(function rankTarget() { quiet.get(); }));
    }
    handles.push(effect(function rankTarget() { busy.get(); }));
    await nextTask();
    busy.set(1);
    inspect();
    const text = inspect.why('rankTarget', { limit: 1 });
    assert.match(text, /verdict {2}No break found\.\n {4}effect#\d+ has an update queued/);
    applyPendingReactiveUpdates();
    for (const handle of handles) {
      handle.stop();
    }
  });
});

describe('inspect why, after the window moved', () => {
  it('names a set of the same array after an in-place change, after the next summary', async () => {
    const cart = signal([], 'movedCart');
    const count = computed(function movedCount() { return cart.get().length; });
    const handle = effect(function movedShow() { count.get(); });
    await nextTask();
    inspect();
    const list = cart.value;
    list.push('apple');
    muted(() => cart.set(list));
    applyPendingReactiveUpdates();
    inspect();
    for (const text of [inspect.why('movedShow'), inspect.why('movedCart')]) {
      assert.match(text, /verdict {2}signal#\d+ "movedCart" .*was set in tick \d+ to the object it already held after changing it in place, which notifies nothing, so computed#\d+ "movedCount" did not run with its new contents/);
      assert.doesNotMatch(text, /Either the code that should set (it|them) did not run/);
    }
    cart.set(['apple']);
    applyPendingReactiveUpdates();
    assert.doesNotMatch(inspect.why('movedShow'), /object it already held/);
    handle.stop();
  });

  it('names a no-op set from before the summary while no reader has run since', async () => {
    const count = signal(0, 'movedCount2');
    const handle = effect(function movedLabel() { count.get(); });
    await nextTask();
    const captured = count.value;
    count.set(captured + 1);
    applyPendingReactiveUpdates();
    inspect();
    count.set(captured + 1);
    inspect();
    const text = inspect.why('movedLabel');
    assert.match(text, /verdict {2}Nothing it reads changed since last summary\.\n {4}.*\n {4}It was set 1 time since it last changed, the latest in tick \d+, to the value it already had/);
    assert.match(inspect.why('movedCount2'), /verdict {2}It was not set to a new value since last summary\.\n {4}It was set 1 time since it last changed/);
    handle.stop();
  });
});

describe('inspect why, .value reads on a forward walk', () => {
  it('follows a signal read only with .value to the reader that missed it', async () => {
    const price = signal(10, 'fwdPrice');
    const qty = signal(1, 'fwdQty');
    const handle = effect(function fwdRender() { price.value * qty.get(); });
    await nextTask();
    inspect();
    price.set(20);
    applyPendingReactiveUpdates();
    const text = inspect.why('fwdPrice');
    assert.match(text, /verdict {2}effect#\d+ "fwdRender" .* read signal#\d+ "fwdPrice" with \.value on its latest run, which does not subscribe, and that signal changed after the run/);
    assert.doesNotMatch(text, /has never been read inside an effect/);
    handle.stop();
  });

  it('follows a computed read only with .value, and calls it a computed', async () => {
    const price = signal(10, 'fwdAsleepPrice');
    const unit = signal('EUR', 'fwdAsleepUnit');
    const total = computed(function fwdAsleepTotal() { return price.get() * 2; });
    const handle = effect(function fwdAsleepLabel() { `${total.value} ${unit.get()}`; });
    await nextTask();
    const since = inspect.checkpoint();
    price.set(20);
    applyPendingReactiveUpdates();
    const text = inspect.why('fwdAsleepPrice', { since });
    assert.match(text, /verdict {2}effect#\d+ "fwdAsleepLabel" .* read computed#\d+ "fwdAsleepTotal" with \.value on its latest run, which does not subscribe, and that computed changed after the run/);
    assert.doesNotMatch(text, /No break found/);
    handle.stop();
  });
});

describe('inspect why, branches and stopped entities', () => {
  it('names a signal a branch dropped, backward and forward', async () => {
    const loading = signal(false, 'branchLoading');
    const user = signal('Ann', 'branchUser');
    const text = computed(function branchText() { return loading.get() ? 'Loading' : user.get(); });
    const handle = effect(function branchShow() { text.get(); });
    await nextTask();
    loading.set(true);
    applyPendingReactiveUpdates();
    const since = inspect.checkpoint();
    user.set('Bob');
    applyPendingReactiveUpdates();
    const back = inspect.why('branchShow', { since });
    const branch = /computed#\d+ "branchText" .*stopped reading signal#\d+ "branchUser" .*on its latest run, after signal#\d+ "branchLoading" .*changed\.\n {4}A branch, or a value cached outside the callback, can cause this/;
    assert.match(back, branch);
    assert.doesNotMatch(back, /elsewhere {2}/);
    const forward = inspect.why('branchUser', { since });
    assert.match(forward, /verdict {2}signal#\d+ "branchUser" .*has no subscribers now\.\n {4}computed#/);
    assert.match(forward, branch);
    assert.doesNotMatch(forward, /Whatever read it has stopped/);
    handle.stop();
  });

  it('shows no window change for an entity stopped before the window', async () => {
    const source = signal(0, 'stoppedDeltaSource');
    const handle = effect(function stoppedDeltaEffect() { source.get(); });
    for (let i = 1; i <= 3; i++) {
      source.set(i);
      applyPendingReactiveUpdates();
    }
    handle.stop();
    inspect();
    await nextTask();
    const text = inspect.why('stoppedDeltaEffect');
    assert.match(text, /runs=4 /);
    assert.doesNotMatch(text, /runs=4\(\+4\)/);
    assert.match(inspect('stoppedDeltaEffect'), /since last summary {2}runs=\+0/);
  });

  it('says a computed that threw kept its previous value', async () => {
    const input = signal(1, 'threwComputedInput');
    const doubled = computed(function threwComputed() {
      if (input.get() < 0) {
        throw new Error('negative');
      }
      return input.get() * 2;
    });
    const handle = effect(function threwComputedReader() { doubled.get(); });
    await nextTask();
    inspect();
    await captureAsyncErrors(() => {
      input.set(-1);
      applyPendingReactiveUpdates();
    });
    const text = inspect.why('threwComputedReader');
    assert.match(text, /verdict {2}computed#\d+ "threwComputed" .*threw "Error: negative" on its latest run, so it kept its previous value and nothing that reads it was told/);
    assert.doesNotMatch(text, /did not make the writes after the throw/);
    handle.stop();
  });

  it('says the verdict once, and counts the other breaks instead of repeating them', async () => {
    const name = signal('a', 'onceName');
    const greet = computed(function onceGreet() { return `hi ${name.value}`; });
    const handle = effect(function onceShow() { greet.get(); });
    await nextTask();
    inspect();
    name.set('b');
    applyPendingReactiveUpdates();
    const text = inspect.why('onceName');
    // The second break is on the verdict's own entity, marked ! under it, so the also line does not count it.
    assert.doesNotMatch(text, /\n {2}also {2}/);
    assert.match(text, /\n {8}! the break named in the verdict\n {8}! reads no signal/);
    assert.equal(text.match(/with \.value on its latest run/g).length, 1);
    handle.stop();
  });

  it('words an updater that kept its value as a guard', async () => {
    const qty = signal(10, 'guardQty');
    const handle = effect(function guardShow() { qty.get(); });
    await nextTask();
    const since = inspect.checkpoint();
    qty.set(n => Math.min(n + 1, 10));
    applyPendingReactiveUpdates();
    const text = inspect.why('guardShow', { since });
    assert.match(text, /An updater, as in set\(fn\), in tick \d+ returned the value it already had\./);
    assert.doesNotMatch(text, /an effect ran in tick/);
    handle.stop();
  });

  it('follows a quiet signal to the effect that sets it, and names its break', async () => {
    const source = signal(1, 'writerSource');
    const trigger = signal(0, 'writerTrigger');
    const copy = signal(0, 'writerCopy');
    const copier = effect(function writerCopier() { trigger.get(); copy.set(source.value * 2); });
    const reader = effect(function writerReader() { copy.get(); });
    await nextTask();
    const since = inspect.checkpoint();
    source.set(5);
    applyPendingReactiveUpdates();
    const text = inspect.why('writerReader', { since });
    assert.match(text, /verdict {2}effect#\d+ "writerCopier" .*read signal#\d+ "writerSource" .*with \.value on its latest run/);
    assert.match(text, /\n {8}set by effect#\d+ "writerCopier"/);
    assert.doesNotMatch(text, /elsewhere {2}|did not run, or it set a different signal/);
    copier.stop();
    const stopped = inspect.checkpoint();
    source.set(6);
    applyPendingReactiveUpdates();
    assert.match(
      inspect.why('writerReader', { since: stopped }),
      /verdict {2}effect#\d+ "writerCopier" .*stopped in tick \d+, from tests\/esm\/inspect-why-test\.js:\d+:\d+, so it never runs again to set signal#\d+ "writerCopy"/,
    );
    reader.stop();
  });

  it('names the effect that sets a quiet signal when it has no break', async () => {
    const trigger = signal(0, 'quietWriterTrigger');
    const out = signal(0, 'quietWriterOut');
    const other = signal(0, 'quietWriterOther');
    const writer = effect(function quietWriter() { out.set(trigger.get() + 1); });
    const reader = effect(function quietWriterReader() { out.get(); });
    await nextTask();
    const since = inspect.checkpoint();
    other.set(1);
    applyPendingReactiveUpdates();
    const text = inspect.why('quietWriterReader', { since });
    assert.match(text, /effect#\d+ "quietWriter" .*sets signal#\d+, and did not run since checkpoint\.\n {4}Check what should make it run/);
    assert.doesNotMatch(text, /Nothing else was set since/);
    writer.stop();
    reader.stop();
  });

  it('does not take an effect that reads back what it wrote for a .value reader', async () => {
    const level = signal(0, 'readBackLevel');
    const trigger = signal(0, 'readBackTrigger');
    const handle = effect(function readBackWriter() { level.set(trigger.get()); level.value; });
    await nextTask();
    inspect();
    trigger.set(1);
    applyPendingReactiveUpdates();
    const text = inspect.why('readBackLevel');
    // Its writer reading it back with .value is not a reader, so nothing reads it.
    assert.match(text, /verdict {2}signal#\d+ "readBackLevel" .*has never been read inside an effect, computed, or binding\./);
    assert.match(text, /\n {4}signal#\d+ "readBackLevel" .*subs=0 sets=1\(\+1\)/);
    assert.doesNotMatch(text, /"readBackWriter"/);
    handle.stop();
  });

  it('names the branch condition read before the dropped signal, not the first changed one', async () => {
    const theme = signal('light', 'causeTheme');
    const loading = signal(false, 'causeLoading');
    const user = signal('ann', 'causeUser');
    const handle = effect(function causeShow() { `${theme.get()}:${loading.get() ? 'Loading' : user.get()}`; });
    await nextTask();
    theme.set('dark');
    loading.set(true);
    applyPendingReactiveUpdates();
    const since = inspect.checkpoint();
    user.set('bob');
    applyPendingReactiveUpdates();
    const text = inspect.why('causeShow', { since });
    assert.match(text, /stopped reading signal#\d+ "causeUser" .*on its latest run, after signal#\d+ "causeLoading" .*changed/);
    assert.doesNotMatch(text, /after signal#\d+ "causeTheme"/);
    handle.stop();
  });

  it('calls a set of a changed-in-place object a note once every reader has run since', async () => {
    const list = signal([1], 'ranSinceList');
    const other = signal(0, 'ranSinceOther');
    const handle = effect(function ranSinceReader() { list.get().length + other.get(); });
    await nextTask();
    const since = inspect.checkpoint();
    list.value.push(2);
    list.set(list.value);
    applyPendingReactiveUpdates();
    other.set(1);
    applyPendingReactiveUpdates();
    const text = inspect.why('ranSinceList', { since });
    assert.match(text, /- was set 1 time to the object it already held after changing it in place, which notifies nothing\.\n {8}Every reader has run since/);
    assert.doesNotMatch(text, /verdict {2}signal#\d+ "ranSinceList" .*was set 1 time/);
    handle.stop();
  });

  it('names the tick of the in-place set, not of a later plain no-op', async () => {
    const cart = signal([1], 'noopTickCart');
    const other = signal(0, 'noopTickOther');
    const marker = signal(0, 'noopTickMarker');
    const handle = effect(function noopTickReader() { cart.get().length; });
    await nextTask();
    other.set(1);
    applyPendingReactiveUpdates();
    await nextTask();
    cart.value.push(2);
    cart.set(cart.value);
    // A write in the same task shares the in-place set's tick.
    marker.set(1);
    const mutatedTick = /"noopTickMarker" .*last set tick=(\d+)/.exec(inspect.why('noopTickMarker'))[1];
    applyPendingReactiveUpdates();
    await nextTask();
    other.set(2);
    applyPendingReactiveUpdates();
    await nextTask();
    cart.set(cart.value);
    applyPendingReactiveUpdates();
    inspect();
    other.set(3);
    applyPendingReactiveUpdates();
    const text = inspect.why('noopTickCart');
    assert.match(text, new RegExp(`was set in tick ${mutatedTick} to the object it already held after changing it in place`));
    handle.stop();
  });

  it('counts every other entity with a break in the also line and names only the first few', async () => {
    const source = signal(0, 'alsoCountSource');
    const handles = [];
    for (let i = 0; i < 6; i++) {
      handles.push(effect(function alsoCountReader() { source.value; }));
    }
    await nextTask();
    inspect();
    source.set(1);
    applyPendingReactiveUpdates();
    const text = inspect.why('alsoCountSource');
    // Each reader has two breaks, the missed .value read and reading no signal. Each entity counts once,
    // and the verdict's own is not counted again.
    assert.match(text, /\n {2}also {2}5 more breaks in the chain, marked !, at effect#\d+, effect#\d+, effect#\d+, and 2 more\.\n/);
    for (const handle of handles) {
      handle.stop();
    }
  });

  it('calls a forward reader\'s missed .value read of another signal a note', async () => {
    const source = signal(0, 'offPathSource');
    const rate = signal(1, 'offPathRate');
    const handle = effect(function offPathReader() { source.get() * rate.value; });
    await nextTask();
    rate.set(2);
    applyPendingReactiveUpdates();
    const text = inspect.why('offPathSource');
    assert.match(text, /\n {8}- read signal#\d+ "offPathRate" .*with \.value on its latest run/);
    assert.doesNotMatch(text, /! read signal|verdict {2}effect/);
    handle.stop();
  });

  it('names a reader that dropped the signal on a branch while another still reads it', async () => {
    const loading = signal(false, 'partialLoading');
    const user = signal('ann', 'partialUser');
    const header = effect(function partialHeader() { user.get(); });
    const view = effect(function partialView() { loading.get() ? 'Loading' : user.get(); });
    await nextTask();
    loading.set(true);
    applyPendingReactiveUpdates();
    const since = inspect.checkpoint();
    user.set('bob');
    applyPendingReactiveUpdates();
    const text = inspect.why('partialUser', { since });
    assert.match(text, /verdict {2}No break found\.\n {4}Its last change reached 1 reader/);
    assert.match(text, /\n {2}branch {2}effect#\d+ "partialView" .*stopped reading signal#\d+ "partialUser" .*on its latest run, after signal#\d+ "partialLoading"/);
    header.stop();
    view.stop();
  });
});

describe('inspect why, writers', () => {
  it('notes a stopped writer when a live writer from the same line took its place', async () => {
    const count = signal(0, 'writerTwinCount');
    const source = signal(1, 'writerTwinSource');
    function mount() {
      return effect(function writerTwinSync() {
        const value = source.get();
        if (value < 100) {
          count.set(value);
        }
      });
    }
    mount().stop();
    const live = mount();
    const reader = effect(function writerTwinReader() { count.get(); });
    await nextTask();
    const since = inspect.checkpoint();
    source.set(500);
    applyPendingReactiveUpdates();
    await nextTask();
    const text = inspect.why('writerTwinReader', { since });
    assert.match(text, /- stopped, and effect#\d+ "writerTwinSync" .*from the same line still sets signal#\d+ "writerTwinCount", so it likely took its place/);
    assert.match(text, /verdict {2}Nothing it reads was set [^\n]*\n {4}[^\n]*\n {4}effect#\d+ "writerTwinSync" .*ran 1 time since checkpoint without setting it\.\n {4}Check the condition in it/);
    assert.doesNotMatch(text, /verdict {2}effect#\d+ "writerTwinSync" .*stopped/);
    live.stop();
    reader.stop();
  });

  it('follows a writer to what it reads, so a throw before the writer is the verdict', async () => {
    const source = signal(1, 'writerThrowSource');
    const broken = computed(function writerThrowBroken() {
      if (source.get() > 2) {
        throw new Error('writer input broke');
      }
      return source.get();
    });
    const out = signal(0, 'writerThrowOut');
    const writer = effect(function writerThrowCopy() {
      try {
        out.set(broken.get());
      } catch {
        // The test asks why, which is how the app would find the throw.
      }
    });
    const reader = effect(function writerThrowReader() { out.get(); });
    await nextTask();
    const since = inspect.checkpoint();
    await captureAsyncErrors(() => {
      source.set(5);
      applyPendingReactiveUpdates();
    });
    await nextTask();
    const text = inspect.why('writerThrowReader', { since });
    assert.match(text, /verdict {2}computed#\d+ "writerThrowBroken" .*threw "Error: writer input broke"/);
    assert.doesNotMatch(text, /elsewhere {2}/);
    writer.stop();
    reader.stop();
  });

  it('follows a chain of writers to one that stopped', async () => {
    const first = signal(1, 'writerHopFirst');
    const middle = signal(0, 'writerHopMiddle');
    const out = signal(0, 'writerHopOut');
    const upstream = effect(function writerHopUpstream() { middle.set(first.get() * 10); });
    const downstream = effect(function writerHopDownstream() { out.set(middle.get() + 1); });
    const reader = effect(function writerHopReader() { out.get(); });
    await nextTask();
    upstream.stop();
    const since = inspect.checkpoint();
    first.set(5);
    applyPendingReactiveUpdates();
    await nextTask();
    const text = inspect.why('writerHopReader', { since });
    assert.match(text, /verdict {2}effect#\d+ "writerHopUpstream" .*stopped in tick \d+, from [^,]+, so it never runs again to set signal#\d+ "writerHopMiddle"/);
    assert.doesNotMatch(text, /elsewhere {2}/);
    downstream.stop();
    reader.stop();
  });

  it('says a computed that sets a signal does not run while it is asleep', async () => {
    const source = signal(1, 'writerSleepSource');
    const out = signal(0, 'writerSleepOut');
    const side = muted(() => computed(function writerSleepSide() {
      const value = source.get();
      out.set(value * 2);
      return value;
    }));
    const wake = muted(() => effect(function writerSleepWake() { side.get(); }));
    const reader = effect(function writerSleepReader() { out.get(); });
    await nextTask();
    wake.stop();
    await nextTask();
    const since = inspect.checkpoint();
    source.set(7);
    applyPendingReactiveUpdates();
    await nextTask();
    const text = inspect.why('writerSleepReader', { since });
    assert.match(text, /verdict {2}computed#\d+ "writerSleepSide" .*is asleep because nothing reads it now, so it does not run to set signal#\d+ "writerSleepOut"/);
    reader.stop();
  });

  it('says a quiet signal was also set outside any effect, as by a handler', async () => {
    const items = signal(['a', 'b'], 'writerOutsideItems');
    const selected = signal(null, 'writerOutsideSelected');
    const init = effect(function writerOutsideDefault() {
      const list = items.get();
      if (selected.value === null) {
        selected.set(list[0]);
      }
    });
    function onPick(value) {
      selected.set(value);
    }
    onPick('b');
    const reader = effect(function writerOutsideReader() { selected.get(); });
    await nextTask();
    const since = inspect.checkpoint();
    const text = inspect.why('writerOutsideReader', { since });
    assert.match(text, /effect#\d+ "writerOutsideDefault" .*sets signal#\d+, and did not run since checkpoint\./);
    assert.match(text, /It was also set outside an effect's synchronous run 1 time, last in tick \d+, from tests\/esm\/inspect-why-test\.js:\d+:\d+\.\n {4}That is code such as an event handler, a timer, or code after an await/);
    init.stop();
    reader.stop();
  });

  it('notes a stopped writer when the signal is also set outside any effect', async () => {
    const value = signal(0, 'writerOutsideStoppedValue');
    const trigger = signal(0, 'writerOutsideStoppedTrigger');
    effect(function writerOutsideStoppedInit() { value.set(trigger.get()); }).stop();
    value.set(3);
    const reader = effect(function writerOutsideStoppedReader() { value.get(); });
    await nextTask();
    const since = inspect.checkpoint();
    const text = inspect.why('writerOutsideStoppedReader', { since });
    assert.match(text, /- stopped in tick \d+, from [^,]+, but signal#\d+ "writerOutsideStoppedValue" .*was also set after its last write, outside an effect's synchronous run/);
    assert.doesNotMatch(text, /verdict {2}effect#\d+ "writerOutsideStoppedInit"/);
    reader.stop();
  });

  it('walks forward through an effect to the signal it sets and that signal\'s readers', async () => {
    const source = signal(1, 'writerForwardSource');
    const out = signal(0, 'writerForwardOut');
    const copy = effect(function writerForwardCopy() { out.set(source.get() * 2); });
    const broken = computed(function writerForwardBroken() {
      if (out.get() > 4) {
        throw new Error('forward broke');
      }
      return out.get();
    });
    const reader = effect(function writerForwardReader() {
      try {
        broken.get();
      } catch {
        // The test asks why, which is how the app would find the throw.
      }
    });
    await nextTask();
    const since = inspect.checkpoint();
    await captureAsyncErrors(() => {
      source.set(5);
      applyPendingReactiveUpdates();
    });
    await nextTask();
    const text = inspect.why(source, { since });
    assert.match(text, /verdict {2}computed#\d+ "writerForwardBroken" .*threw "Error: forward broke"/);
    assert.match(text, /effect#\d+ "writerForwardCopy"[^\n]*\n\s+signal#\d+ "writerForwardOut"/);
    copy.stop();
    reader.stop();
  });
});

describe('inspect why, writers it finds and readers a signal lost', () => {
  it('finds the writer of a signal past the first twenty it set', async () => {
    const response = signal({}, 'manyResponse');
    const fields = Array.from({ length: 25 }, (_, index) => signal('', `manyField${index}`));
    const sync = effect(function manySync() {
      const value = response.get();
      fields.forEach((field, index) => field.set(value[`k${index}`] ?? '-'));
    });
    const reader = effect(function manyReader() { fields[22].get(); });
    await nextTask();
    sync.stop();
    const since = inspect.checkpoint();
    response.set({ k22: 'x' });
    applyPendingReactiveUpdates();
    const text = inspect.why('manyReader', { since });
    assert.match(text, /verdict {2}effect#\d+ "manySync" .*stopped in tick \d+, from [^,]+, so it never runs again to set signal#\d+ "manyField22"/);
    assert.doesNotMatch(text, /elsewhere {2}/);
    reader.stop();
  });

  it('names an effect that sets a signal from a .then() callback it started', async () => {
    const userId = signal(1, 'thenUserId');
    const profile = signal(null, 'thenProfile');
    let hang = false;
    function load(id) {
      return hang ? new Promise(() => {}) : Promise.resolve({ name: `user${id}` });
    }
    const loader = effect(function thenLoad() {
      const id = userId.get();
      load(id).then(data => {
        profile.set(data);
      });
    });
    const reader = effect(function thenReader() { profile.get(); });
    await nextTask();
    hang = true;
    const since = inspect.checkpoint();
    userId.set(2);
    applyPendingReactiveUpdates();
    await nextTask();
    const text = inspect.why('thenReader', { since });
    assert.match(text, /effect#\d+ "thenLoad" .*sets signal#\d+ from a callback it started, ran in tick \d+, and that callback has not set it since\.\n {4}Check that the callback runs/);
    assert.doesNotMatch(text, /set outside/);
    assert.doesNotMatch(text, /elsewhere {2}/);
    loader.stop();
    reader.stop();
  });

  it('calls a set after an await code outside an effect\'s synchronous run', async () => {
    const value = signal(0, 'awaitValue');
    const loader = effect(async function awaitLoad() {
      await Promise.resolve();
      value.set(1);
    });
    const reader = effect(function awaitReader() { value.get(); });
    await nextTask();
    const since = inspect.checkpoint();
    const text = inspect.why('awaitReader', { since });
    assert.match(text, /set outside an effect's synchronous run 1 time.*\n {4}That is code such as an event handler, a timer, or code after an await/);
    loader.stop();
    reader.stop();
  });

  it('blames a stopped writer over a set made before its last write, and names what it read', async () => {
    const session = signal('a', 'stopOrderSession');
    const name = signal('', 'stopOrderName');
    name.set('guest');
    const sync = effect(function stopOrderSync() { name.set(session.get()); });
    const reader = effect(function stopOrderReader() { name.get(); });
    await nextTask();
    sync.stop();
    const since = inspect.checkpoint();
    session.set('bob');
    applyPendingReactiveUpdates();
    const text = inspect.why('stopOrderReader', { since });
    assert.match(text, /verdict {2}effect#\d+ "stopOrderSync" .*stopped in tick \d+, from [^,]+, so it never runs again to set signal#\d+ "stopOrderName"/);
    assert.match(text, /Otherwise check why it was stopped/);
    assert.doesNotMatch(text, /check what should make it run/i);
    assert.equal(inspect(sync._inspect.id).includes('read before it stopped  signal#'), true);
    reader.stop();
  });

  it('keeps what a stopped writer read when it stopped out of elsewhere', async () => {
    const source = signal('a', 'stopReadsSource');
    const value = signal('', 'stopReadsValue');
    const sync = effect(function stopReadsSync() { value.set(source.get()); });
    const reader = effect(function stopReadsReader() { value.get(); });
    await nextTask();
    sync.stop();
    value.set('typed');
    await nextTask();
    const since = inspect.checkpoint();
    source.set('b');
    applyPendingReactiveUpdates();
    const text = inspect.why('stopReadsReader', { since });
    assert.match(text, /effect#\d+ "stopReadsSync" .*sets signal#\d+, and is stopped in tick \d+, from \S+\.\n {4}If it should still set it, check why it stopped\./);
    assert.doesNotMatch(text, /elsewhere {2}/);
    reader.stop();
  });

  it('finds a stopped writer behind a wide writer, without a partial for quiet signals nothing sets', async () => {
    const submitted = signal(1, 'fanSubmitted');
    const ready = signal(0, 'fanReady');
    const syncReady = effect(function fanSyncReady() { ready.set(submitted.get()); });
    const fields = Array.from({ length: 20 }, (_, index) => signal(index, `fanField${index}`));
    const payload = signal('', 'fanPayload');
    const build = effect(function fanBuild() { payload.set(`${ready.get()}:${fields.map(field => field.get()).join()}`); });
    const extra = Array.from({ length: 20 }, (_, index) => signal(index, `fanExtra${index}`));
    const preview = signal('', 'fanPreview');
    const show = effect(function fanShow() { preview.set(payload.get() + extra.map(item => item.get()).join()); });
    const reader = effect(function fanReader() { preview.get(); });
    await nextTask();
    syncReady.stop();
    const since = inspect.checkpoint();
    submitted.set(2);
    applyPendingReactiveUpdates();
    const text = inspect.why('fanReader', { since });
    assert.match(text, /verdict {2}effect#\d+ "fanSyncReady" .*stopped in tick \d+/);
    // The reads left unwalked are signals no run sets, so no writer was left unchecked.
    assert.doesNotMatch(text, /every effect that sets what it reads/);
    for (const handle of [build, show, reader]) {
      handle.stop();
    }
  });

  it('caps the indent of a long writer chain and names the depth', async () => {
    const signals = [signal(0, 'deepChain0')];
    const handles = [];
    for (let index = 1; index <= 12; index++) {
      const from = signals[index - 1];
      const to = signal(0, `deepChain${index}`);
      signals.push(to);
      handles.push(effect(function deepCopy() { to.set(from.get() + 1); }));
    }
    handles.push(effect(function deepReader() { signals[12].get(); }));
    await nextTask();
    handles[0].stop();
    const since = inspect.checkpoint();
    signals[0].set(5);
    applyPendingReactiveUpdates();
    const text = inspect.why('deepReader', { since });
    assert.match(text, /\n {20}\[depth 9\] /);
    assert.doesNotMatch(text, /\n {23,}\S/);
    for (const handle of handles) {
      handle.stop();
    }
  });

  it('breaks on a .value read of a signal a forward walk reaches through an effect\'s write', async () => {
    const action = signal('init', 'reachAction');
    const slice = signal(0, 'reachSlice');
    const title = signal('t0', 'reachTitle');
    const reducer = effect(function reachReducer() {
      const type = action.get();
      slice.set(slice.value + 1);
      title.set(`t-${type}`);
    });
    const shout = computed(function reachShout() { slice.get(); return title.value.toUpperCase(); });
    const reader = effect(function reachReader() { shout.get(); });
    await nextTask();
    const since = inspect.checkpoint();
    action.set('rename');
    applyPendingReactiveUpdates();
    const text = inspect.why(action, { since });
    assert.match(text, /verdict {2}computed#\d+ "reachShout" .*read signal#\d+ "reachTitle" with \.value/);
    reducer.stop();
    reader.stop();
  });

  it('counts every match it left out, not only the ones it ranked', () => {
    const many = Array.from({ length: 70 }, () => signal(0, 'omittedSame'));
    const text = inspect.why('omittedSame');
    assert.match(text, /\n65 more matched, (signal#\d+, ){19}signal#\d+, and 45 more\. /);
    assert.equal(many.length, 70);
  });

  it('says only the server sets a quiet live signal', async () => {
    await withLive(async ({ handles, connect }) => {
      const transport = connect();
      const seats = liveSignal(0, 'remoteSeats');
      handles.push(seats);
      const reader = effect(function remoteReader() { seats.get(); });
      handles.push(reader);
      transport.handleMessage(encode({ type: MSG_UPDATE, name: 'remoteSeats', value: 5, lamport: 1 }));
      applyPendingReactiveUpdates();
      await nextTask();
      const since = inspect.checkpoint();
      const back = inspect.why('remoteReader', { since });
      assert.match(back, /Only the server sets it, and it sent no update since checkpoint\.\n {4}Check that the server sent one/);
      assert.doesNotMatch(back, /elsewhere {2}|Either the code that should set (it|them)/);
      assert.match(inspect.why(seats, { since }), /verdict {2}It was not set since checkpoint\.\n {4}Only the server sets it/);
    });
  });

  it('names the stopped reader a signal lost, and where it was stopped', async () => {
    const docName = signal('Untitled', 'lostDocName');
    const title = signal('', 'lostTitle');
    const sync = effect(function lostSyncTitle() { title.set(`${docName.get()} - Editor`); });
    await nextTask();
    sync.stop();
    const since = inspect.checkpoint();
    docName.set('Report');
    const text = inspect.why(docName, { since });
    assert.match(text, /has no subscribers now\.\n {4}What read it was stopped, effect#\d+ "lostSyncTitle" in tick \d+, from tests\/esm\/inspect-why-test\.js:\d+:\d+, so setting it updates nothing/);
    assert.match(inspect(sync._inspect.id), /\n {2}stopped in tick \d+, from tests\/esm\/inspect-why-test\.js:\d+:\d+\n {2}read before it stopped {2}signal#\d+ "lostDocName"/);
  });

  it('gives a computed that sorted its input in place the mutation warning as its verdict', async () => {
    const products = signal([{ id: 1, price: 3 }, { id: 2, price: 1 }], 'sortProducts');
    const key = signal('id', 'sortKey');
    const sorted = computed(function sortInPlace() {
      const by = key.get();
      return products.get().sort((a, b) => a[by] - b[by]);
    });
    const reader = effect(function sortReader() { sorted.get(); });
    await nextTask();
    const since = inspect.checkpoint();
    muted(() => {
      key.set('price');
      applyPendingReactiveUpdates();
    });
    const text = inspect.why('sortReader', { since });
    assert.match(text, /verdict {2}computed#\d+ "sortInPlace" .*has warning computed-mutated-value/);
    assert.doesNotMatch(text, /returned the value it already had, so nothing after it was told/);
    reader.stop();
  });

  it('names a keyed-signal warning on a signal that several readers share', async () => {
    const order = signal([{ id: 'a', qty: 1 }, { id: 'b', qty: 3 }], 'sharedKeyOrder');
    let quantities = [];
    const view = computed(function sharedKeyView() {
      quantities = order.get().map(line => signal(line.qty, 'sharedKeyQty'));
      return quantities.length;
    });
    const handles = [];
    muted(() => {
      handles.push(effect(function sharedKeyRun() { view.get(); }));
      handles.push(effect(function sharedKeyA() { quantities[0].get(); }));
      handles.push(effect(function sharedKeyB() { quantities[1].get(); }));
    });
    await nextTask();
    const since = inspect.checkpoint();
    quantities[0].set(n => n + 1);
    applyPendingReactiveUpdates();
    const text = inspect.why('sharedKeyB', { since });
    assert.match(text, /verdict {2}signal#\d+ "sharedKeyQty" .*was made with key "sharedKeyQty", which has warning (duplicate-keyed-signal|keyed-signal-initial-mismatch) from computed#\d+ "sharedKeyView"/);
    for (const handle of handles) {
      handle.stop();
    }
  });
});

describe('inspect why, writers and readers counted per signal', () => {
  it('compares an outside set with the stopped writer\'s last write to that signal, not to any signal', async () => {
    const phase = signal('init', 'perSignalPhase');
    const input = signal('x', 'perSignalInput');
    const title = signal('', 'perSignalTitle');
    const log = signal('', 'perSignalLog');
    const writer = effect(function perSignalSync() {
      const value = input.get();
      if (phase.get() === 'init') {
        title.set(value);
      } else {
        log.set(value);
      }
    });
    const reader = effect(function perSignalReader() { title.get(); });
    await nextTask();
    title.set('from handler');
    await nextTask();
    phase.set('ready');
    applyPendingReactiveUpdates();
    await nextTask();
    writer.stop();
    const since = inspect.checkpoint();
    input.set('y');
    applyPendingReactiveUpdates();
    const text = inspect.why('perSignalReader', { since });
    assert.match(text, /- stopped in tick \d+, from \S+, but signal#\d+ "perSignalTitle" was also set after its last write/);
    assert.doesNotMatch(text, /verdict {2}effect#\d+ "perSignalSync"/);
    reader.stop();
  });

  it('does not call a walk partial when only quiet signals nothing sets were left unwalked', async () => {
    const configs = Array.from({ length: 30 }, (_, index) => signal(index, `wideQuietCfg${index}`));
    const session = signal('a', 'wideQuietSession');
    const user = signal('a', 'wideQuietUser');
    const sync = effect(function wideQuietSync() { user.set(session.get()); });
    const summary = signal('', 'wideQuietSummary');
    const build = effect(function wideQuietBuild() {
      let sum = 0;
      for (const config of configs) {
        sum += config.get();
      }
      summary.set(`${sum + user.get().length}`);
    });
    const reader = effect(function wideQuietReader() { summary.get(); });
    await nextTask();
    const since = inspect.checkpoint();
    const text = inspect.why('wideQuietReader', { since });
    assert.match(text, /verdict {2}Nothing it reads was set since checkpoint\.\n {4}signal#\d+ "wideQuietSummary" .*did not change[^\n]*\n {4}effect#\d+ "wideQuietBuild" .*sets signal#\d+, and did not run since checkpoint\.\n {4}effect#\d+ "wideQuietSync" .*sets signal#\d+, and did not run since checkpoint\./);
    assert.doesNotMatch(text, /None found so far|every effect that sets what it reads/);
    for (const handle of [sync, build, reader]) {
      handle.stop();
    }
  });

  it('counts every reader a change reached, past the few the walk describes', async () => {
    const source = signal(0, 'reachedSource');
    const copy = signal(0, 'reachedCopy');
    const handles = [effect(function reachedCopier() { copy.set(source.get()); })];
    for (let index = 0; index < 60; index++) {
      handles.push(effect(function reachedReader() { copy.get(); }));
    }
    await nextTask();
    const since = inspect.checkpoint();
    source.set(1);
    applyPendingReactiveUpdates();
    assert.match(inspect.why('reachedSource', { since }), /Its last change reached 61 readers that ran after it, /);
    assert.match(inspect.why('reachedCopy', { since }), /Its last change reached 60 readers that ran after it, /);
    for (const handle of handles) {
      handle.stop();
    }
  });

  it('names a flag a run set that the callback it started has not set back', async () => {
    const userId = signal(1, 'stuckUserId');
    const loading = signal(false, 'stuckLoading');
    const hang = new Set();
    const writer = effect(function stuckLoad() {
      const id = userId.get();
      loading.set(true);
      const request = hang.has(id) ? new Promise(() => {}) : Promise.resolve(id);
      request.then(() => { loading.set(false); });
    });
    const reader = effect(function stuckReader() { loading.get(); });
    await nextTask();
    hang.add(2);
    const since = inspect.checkpoint();
    userId.set(2);
    applyPendingReactiveUpdates();
    await nextTask();
    const text = inspect.why('stuckReader', { since });
    assert.match(text, /\n {2}callback {2}signal#\d+ "stuckLoading" .*was last set by a run of effect#\d+ "stuckLoad" in tick \d+\.\n {4}It also sets it from a callback it started, which last did so in tick \d+ and has not set it since\./);
    for (const handle of [writer, reader]) {
      handle.stop();
    }
  });

  it('keeps the never-undone point for a stopped writer that read nothing', async () => {
    const totals = signal({}, 'orphanTotals');
    const rows = [1, 2].map(id => effect(function orphanRowTotal() {
      totals.set(previous => ({ ...previous, [id]: id * 10 }));
    }));
    const total = computed(function orphanTotal() {
      return Object.values(totals.get()).reduce((sum, value) => sum + value, 0);
    });
    const reader = effect(function orphanTotalReader() { total.get(); });
    await nextTask();
    const since = inspect.checkpoint();
    rows[1].stop();
    const text = inspect.why('orphanTotalReader', { since });
    assert.match(text, /verdict {2}effect#\d+ "orphanRowTotal" .*stopped in tick \d+, from \S+\.\n {4}It read no signal, so it ran once to set signal#\d+ "orphanTotals", and stopping it did not undo that write\.\n {4}Nothing has set signal#\d+ "orphanTotals" since, so what it set was never undone\./);
    assert.doesNotMatch(text, /likely took its place/);
    for (const handle of [rows[0], reader]) {
      handle.stop();
    }
  });

  it('blames local state set in the same action as a live write the server refused', async () => {
    await withLive(async ({ sockets, handles, connect }) => {
      const transport = connect();
      const seats = liveSignal({}, 'refusedSeats');
      handles.push(seats);
      const mine = signal([], 'refusedMine');
      // The reader shows both, so the local state is out of step with what it shows.
      const reader = effect(function refusedMineReader() { mine.get(); seats.get(); });
      handles.push(reader);
      await nextTask();
      const since = inspect.checkpoint();
      mine.set(list => [...list, 3]);
      const write = seats.set(value => ({ ...value, 3: 'me' }));
      write.catch(() => {});
      reject(transport, sockets, 'refusedSeats', 'forbidden');
      await assert.rejects(write);
      applyPendingReactiveUpdates();
      const text = inspect.why('refusedMineReader', { since });
      assert.match(text, /was set in tick \d+ in the same action as a set\(\) of live signal signal#\d+ "refusedSeats" that the server refused as forbidden and put back, and nothing has set it since, so it still assumes that write went through\.\n {4}Something reads both/);
      mine.set(list => list.filter(seat => seat !== 3));
      applyPendingReactiveUpdates();
      assert.doesNotMatch(inspect.why('refusedMineReader', { since }), /in the same action as a set\(\) of live signal/);
    });
  });

  it('only notes unrelated state set in the same action as a refused live write', async () => {
    await withLive(async ({ sockets, handles, connect }) => {
      const transport = connect();
      const seats = liveSignal({}, 'refusedMenuSeats');
      handles.push(seats);
      const menuOpen = signal(true, 'refusedMenuOpen');
      handles.push(effect(function refusedMenuView() { menuOpen.get(); }));
      await nextTask();
      const since = inspect.checkpoint();
      menuOpen.set(false);
      const write = seats.set(value => ({ ...value, 3: 'me' }));
      write.catch(() => {});
      reject(transport, sockets, 'refusedMenuSeats', 'forbidden');
      await assert.rejects(write);
      applyPendingReactiveUpdates();
      const text = inspect.why('refusedMenuView', { since });
      // A possible problem named in the verdict, never a break.
      assert.match(text, /verdict {2}No break in the updates, but signal#\d+ "refusedMenuOpen" .*has a possible problem\.\n {4}It was set in tick \d+ in the same action as a set\(\) of live signal/);
      assert.match(text, /\n {2}updates {2}No break found/);
      assert.match(text, /it may still assume that write went through\.\n {4}If it depends on that write, undo it when set\(\) rejects/);
    });
  });

  it('matches a keyed-signal warning only to a signal the warning\'s computed made', async () => {
    const open = signal(false, 'keyedOnlyOpen');
    const reader = effect(function keyedOnlyReader() { open.get(); });
    const panels = signal(['a', 'b'], 'keyedOnlyPanels');
    const view = computed(function keyedOnlyAccordion() {
      return panels.get().map(() => signal(false, 'keyedOnlyOpen'));
    });
    let holder;
    muted(() => {
      holder = effect(function keyedOnlyHolder() { view.get(); });
    });
    await nextTask();
    const since = inspect.checkpoint();
    const text = inspect.why('keyedOnlyReader', { since });
    assert.doesNotMatch(text, /duplicate-keyed-signal/);
    assert.match(text, /Either the code that should set it did not run/);
    for (const handle of [reader, holder]) {
      handle.stop();
    }
  });

  it('names no captured copy for a computed that switched from a list to a scalar', async () => {
    const items = [{ id: 1, name: 'desk' }, { id: 2, name: 'chair' }];
    const open = signal(true, 'scalarSwitchOpen');
    const query = signal('', 'scalarSwitchQuery');
    const view = computed(function scalarSwitchView() { return open.get() ? items : 'closed'; });
    const filtered = computed(function scalarSwitchFiltered() {
      const q = query.get();
      return items.filter(item => item.name.includes(q));
    });
    const reader = effect(function scalarSwitchReader() { view.get(); filtered.get(); });
    await nextTask();
    const since = inspect.checkpoint();
    open.set(false);
    query.set('lamp');
    await nextTask();
    const picked = signal([], 'scalarSwitchPicked');
    picked.set([items[0]]);
    const text = inspect.why('scalarSwitchView', { since });
    assert.match(text, /value="closed"/);
    assert.doesNotMatch(text, /copy captured earlier/);
    // A filter that now returns an empty array still names the copy it filters.
    assert.match(inspect.why('scalarSwitchFiltered', { since }), /returned items from signal#\d+ "scalarSwitchPicked", but does not read it/);
    reader.stop();
  });
});
