// Run with KENSINGTON_INSPECT=1 (see the test-inspect script).
//
// What inspect records as an app runs. Sets and their setter lines, ticks, writers that inspect
// cannot see directly such as leaked listeners and timers, values changed in place, and live
// signals. The server side of a live signal is played by hand through a fake socket, so each
// reply arrives exactly when the test sends it.
// Tests here share inspect state, so every signal has its own label and each window starts with
// inspect() or a checkpoint. A finding that is only true on the first summary runs in a fresh process.
/* eslint-disable prefer-arrow-callback */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { describe, it, mock } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { applyPendingReactiveUpdates, computed, effect, signal, t } from 'kensington';
import { inspect } from 'kensington/inspect';
import { _clearTransport, connectLive, liveSignal } from 'kensington/live';

import { tagOriginOf } from '../../esm/lib/inspect/hook.js';
import { parseSource } from '../../esm/lib/inspect/source.js';
import { encode, MSG_SET, MSG_SET_FAIL, MSG_UPDATE } from '../../esm/live/protocol.js';
import {
  captureAsyncErrors,
  installFakeWebSocket,
  labels,
  nextTask,
  reject,
  runFresh,
  summaryData,
  withLive,
} from './helpers/inspect.js';

const testsDir = fileURLToPath(new URL('.', import.meta.url));

function wait(ms) {
  return new Promise(resolve => { setTimeout(resolve, ms); });
}

function warningsFor(data, label, code) {
  return data.warnings.filter(warning => warning.entity?.label === label && warning.code === code);
}

// The live test runs first, since it checks that no effect is active.
describe('inspect and live signals', () => {
  it('warns when the server refuses a live write, with the value it put back', async () => {
    const original = globalThis.WebSocket;
    const sockets = installFakeWebSocket();
    const seat = liveSignal(null, 'inspectSeat');
    const transport = connectLive({ url: 'ws://127.0.0.1:0/__kensington/live' });
    try {
      sockets[0].readyState = 1;
      sockets[0].emit('open');
      inspect();
      const write = seat.set('Ana');
      write.catch(() => {});
      const sent = sockets[0].sent.find(message => message.type === MSG_SET && message.name === 'inspectSeat');
      assert.ok(sent, 'the write was sent');
      transport.handleMessage(encode({
        type: MSG_SET_FAIL,
        opId: sent.opId,
        name: 'inspectSeat',
        reason: 'forbidden',
        value: null,
        hasValue: true,
        lamport: 2,
      }));
      await assert.rejects(write);
      assert.equal(seat.value, null);
      const text = inspect();
      assert.match(text, /live-write-rejected {2}[^\n]*\n {4}The server refused a live write and put its value back\.\n {4}Local state .* \("inspectSeat", "Ana" refused as forbidden, put back null, set\(\) at \S*inspect-recording-test\.js:\d+:\d+\)\.\n {4}Undo it when set\(\) rejects, or derive it from the live signal/);
      assert.match(inspect({ kind: 'signal' }), /"inspectSeat \(transport copy\)"/);
      assert.doesNotMatch(inspect({ kind: 'effect' }), /effect#/);
    } finally {
      seat.stop();
      transport.close();
      _clearTransport();
      globalThis.WebSocket = original;
    }
  });

  it('marks a refused live write settled once the app undid the state it set with it', async () => {
    const original = globalThis.WebSocket;
    const sockets = installFakeWebSocket();
    const seats = liveSignal({}, 'settledSeats');
    const mine = signal([], 'settledMine');
    const transport = connectLive({ url: 'ws://127.0.0.1:0/__kensington/live' });
    try {
      sockets[0].readyState = 1;
      sockets[0].emit('open');
      async function pick(undo) {
        // Each pick is its own task, as a click is.
        await wait(1);
        const since = inspect.checkpoint();
        mine.set(list => [...list, 3]);
        const write = seats.set(current => ({ ...current, 3: 'me' }));
        const undone = write.catch(() => {
          if (undo) {
            mine.set(list => list.filter(seat => seat !== 3));
          }
        });
        const sent = sockets[0].sent.findLast(message => message.type === MSG_SET && message.name === 'settledSeats');
        transport.handleMessage(encode({
          type: MSG_SET_FAIL,
          opId: sent.opId,
          name: 'settledSeats',
          reason: 'forbidden',
          value: {},
          hasValue: true,
          lamport: undo ? 4 : 3,
        }));
        await undone;
        return { data: summaryData({ since }), text: inspect({ since }) };
      }
      const kept = await pick(false);
      assert.equal(warningsFor(kept.data, 'settledSeats', 'live-write-rejected')[0]?.settled, false, kept.text);
      assert.match(kept.text, /is now out of step/);
      mine.set([]);
      const undone = await pick(true);
      const warning = warningsFor(undone.data, 'settledSeats', 'live-write-rejected')[0];
      assert.equal(warning?.settled, true, undone.text);
      assert.match(undone.text, /live-write-rejected {2}signal#\d+ "settledSeats" [^\n]*\n {4}The server refused a live write and put its value back \(settled, the other state that action set was set again after the refusal\)/);
    } finally {
      seats.stop();
      transport.close();
      _clearTransport();
      globalThis.WebSocket = original;
    }
  });
});

describe('inspect on correct apps, recording', () => {
  it('seeds set-type-changed from the initial value, so the wrong write is the one blamed', () => {
    const selected = signal(1, 'quietSelectedId');
    function fromDataset() { selected.set('2'); }
    function fromCode() { selected.set(3); }
    fromDataset();
    fromCode();
    const text = inspect();
    const lines = text.split('\n').filter(line => /set-type-changed {2}signal#\d+ "quietSelectedId"/.test(line));
    const meaning = text.match(/set-type-changed {2}signal#\d+ "quietSelectedId"[^\n]*\n {4}([^\n]*)/)?.[1] ?? '';
    assert.equal(lines.length, 1, text);
    assert.match(meaning, /\(number to string \("2"\)\)/);
  });

  it('records a local write on a live placeholder as local, with its setter line', async () => {
    await withLive(async ({ sockets, handles, connect }) => {
      const seat = liveSignal(null, 'quietSeat');
      handles.push(seat);
      const transport = connect();
      inspect();
      function pickSeat() { return seat.set('A1'); }
      const write = pickSeat();
      write.catch(() => {});
      const detail = inspect(seat);
      assert.match(detail, /^signal#\d+ "quietSeat" /);
      assert.match(detail, /write \d+ "A1" by \S*inspect-recording-test\.js:\d+:\d+/);
      assert.doesNotMatch(detail, /remote/);
      reject(transport, sockets, 'quietSeat', 'forbidden');
      await assert.rejects(write);
      // The warning lands on the placeholder the app holds, not on the transport copy.
      const text = inspect();
      assert.match(text, /live-write-rejected {2}signal#\d+ "quietSeat" /);
      assert.doesNotMatch(text, /live-write-rejected {2}signal#\d+ "quietSeat \(transport copy\)"/);
    });
  });

  it('starts a new tick at each timer callback', async () => {
    const clock = signal(0, 'quietTimerClock');
    inspect();
    for (let i = 1; i <= 3; i++) {
      setTimeout(() => { clock.set(i); }, 0);
    }
    await nextTask();
    const data = summaryData();
    assert.equal(data.sets.find(item => item.label === 'quietTimerClock')?.count, 3);
    assert.ok(!labels(data.repeatedInTick).includes('quietTimerClock'));
  });

  it('does not call the latest request superseded when its own result reruns the effect', async () => {
    const selectedId = signal(1, 'quietLoadId');
    const cache = signal({}, 'quietLoadCache');
    const loading = signal(false, 'quietLoading');
    let requests = 0;
    function fetchUser(id) {
      requests++;
      return new Promise(resolve => { setTimeout(() => { resolve({ id }); }, 5); });
    }
    const handle = effect(function quietLoadUser() {
      const id = selectedId.get();
      if (cache.get()[id] !== undefined) {
        return;
      }
      loading.set(true);
      fetchUser(id)
        .then(user => cache.set(current => ({ ...current, [id]: user })))
        .finally(() => loading.set(false));
    });
    await wait(30);
    handle.stop();
    assert.equal(requests, 1);
    assert.equal(loading.value, false);
    assert.deepEqual(warningsFor(summaryData(), 'quietLoading', 'superseded-async-write'), []);
  });

  it('does not tie a self-rescheduling timer to the run that first started it', async () => {
    const now = signal(0, 'quietClockNow');
    const theme = signal('light', 'quietClockTheme');
    let started = false;
    let running = true;
    let timer;
    function tick() {
      now.set(n => n + 1);
      if (running) {
        timer = setTimeout(tick, 2);
      }
    }
    function startClock() {
      if (started) {
        return;
      }
      started = true;
      tick();
    }
    const handle = effect(function quietApplyTheme() {
      theme.get();
      startClock();
    });
    try {
      await wait(10);
      theme.set('dark');
      await wait(10);
    } finally {
      running = false;
      clearTimeout(timer);
      handle.stop();
    }
    assert.ok(now.value > 2);
    assert.deepEqual(warningsFor(summaryData(), 'quietClockNow', 'superseded-async-write'), []);
  });

  it('treats setting the same unchanged object as a noop, not a break', () => {
    const rows = [{ id: 1, name: 'Ana' }, { id: 2, name: 'Bo' }];
    const selected = signal(null, 'quietSelectedRow');
    const title = computed(() => selected.get()?.name ?? 'none', 'quietSelectedTitle');
    const reader = effect(function quietShowTitle() { title.get(); });
    function onRowClick(index) { selected.set(rows[index]); }
    onRowClick(0);
    applyPendingReactiveUpdates();
    const since = inspect.checkpoint();
    onRowClick(0);
    const data = summaryData({ since });
    assert.ok(labels(data.noopSets).includes('quietSelectedRow'));
    assert.deepEqual(warningsFor(data, 'quietSelectedRow', 'set-same-reference'), []);
    const text = inspect.why(reader, { since });
    assert.doesNotMatch(text, /changing it in place|set a new object/);
    assert.match(text, /- was set 1 time since checkpoint to the value it already had/);
    reader.stop();
  });

  it('does not blame a .value read of a signal the same run writes', async () => {
    inspect();
    const query = signal('', 'quietHistoryQuery');
    const history = signal([], 'quietHistory');
    const fx = effect(function quietRecordHistory() {
      const q = query.get();
      if (q !== '') {
        history.set([...history.value, q]);
      }
    });
    query.set('a');
    await Promise.resolve();
    function clearHistory() { history.set([]); }
    clearHistory();
    const text = inspect.why(fx);
    assert.doesNotMatch(text, /with \.value/);
    assert.match(text, /verdict {2}No break found/);
    fx.stop();
  });

  it('records a mapWithKey item update as a local write', () => {
    const todos = signal([{ id: 'quietRowA', done: false }], 'quietTodos');
    const list = todos.mapWithKey('id', function quietRenderRow(item) { return item.done ? 'x' : 'o'; });
    const reader = effect(function quietShowRows() { list.get(); });
    applyPendingReactiveUpdates();
    inspect();
    function toggle() { todos.set([{ id: 'quietRowA', done: true }]); }
    toggle();
    applyPendingReactiveUpdates();
    const item = summaryData().sets.find(entry => entry.label === 'item quietRowA');
    assert.ok(item, 'the item signal was set');
    assert.equal(item.recent[0].by.length, 1);
    assert.match(item.recent[0].by[0], /inspect-recording-test\.js:\d+:\d+/);
    assert.doesNotMatch(inspect('item quietRowA'), /remote/);
    reader.stop();
  });

  it('does not blame a computed that passes through a source changed in place', async () => {
    const items = signal(['a'], 'quietPassItems');
    const filter = signal('all', 'quietPassFilter');
    const visible = computed(function quietPassVisible() {
      filter.get();
      return items.get();
    });
    const reader = effect(() => { visible.get(); });
    function addItem() {
      const list = items.value;
      list.push('b');
      items.set(list);
    }
    addItem();
    filter.set('open');
    await Promise.resolve();
    applyPendingReactiveUpdates();
    const data = summaryData();
    assert.equal(warningsFor(data, 'quietPassItems', 'set-same-reference').length, 1);
    assert.deepEqual(warningsFor(data, 'quietPassVisible', 'computed-mutated-value'), []);
    reader.stop();
  });

  it('releases an interval cleared by its number or by close()', () => {
    inspect();
    for (let i = 0; i < 4; i++) {
      const handle = setInterval(() => {}, 1000);
      if (i % 2 === 0) {
        clearInterval(Number(handle));
      } else {
        handle.close();
      }
    }
    const data = summaryData();
    assert.deepEqual(data.pilingUp.filter(item => item.source.includes('inspect-recording-test')), []);
  });

  it('releases a window listener removed with a bare removeEventListener() call', () => {
    const output = runFresh(`
      const target = new EventTarget();
      globalThis.addEventListener = function addEventListener(...args) { return target.addEventListener(...args); };
      globalThis.removeEventListener = function removeEventListener(...args) { return target.removeEventListener(...args); };
      globalThis.document = new EventTarget();
      const { inspect } = await import('kensington/inspect');
      inspect();
      inspect();
      for (let i = 0; i < 3; i++) {
        const onResize = () => {};
        globalThis.addEventListener('resize', onResize);
        removeEventListener('resize', onResize);
        globalThis.addEventListener('scroll', () => {});
      }
      process.stdout.write(JSON.stringify(JSON.parse(inspect({ format: 'json' })).pilingUp.map(item => item.what)));
    `);
    const piling = JSON.parse(output.slice(output.indexOf('[')));
    assert.ok(piling.includes('window scroll'), output);
    assert.ok(!piling.includes('window resize'), output);
  });

  it('adds its own listeners past a spy put on document before load, and none for unload or beforeunload', () => {
    const output = runFresh(`
      import { JSDOM } from 'jsdom';
      const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
      globalThis.window = dom.window;
      globalThis.document = dom.window.document;
      const proto = dom.window.EventTarget.prototype;
      const inherited = proto.addEventListener;
      const fromInspect = [];
      proto.addEventListener = function addEventListener(type, listener, options) {
        if (typeof options === 'object' && options?.passive === true && options.capture === true) {
          fromInspect.push(type);
        }
        return inherited.call(this, type, listener, options);
      };
      const spied = [];
      const real = document.addEventListener;
      document.addEventListener = function addEventListener(...args) {
        spied.push(args);
        return real.apply(this, args);
      };
      const { signal } = await import('kensington');
      const open = signal(true, 'spyOpen');
      function onKey(event) {
        if (event.key === 'Escape') {
          open.set(false);
        }
      }
      document.addEventListener('keydown', onKey);
      document.addEventListener('beforeunload', () => {});
      document.addEventListener('click', () => {}, { once: true });
      spied[0][1]({ key: 'Escape' });
      process.stdout.write(JSON.stringify({ calls: spied.length, first: spied[0][1] === onKey, open: open.value, fromInspect }));
      process.exit(0);
    `);
    assert.deepEqual(JSON.parse(output), { calls: 3, first: true, open: false, fromInspect: ['keydown', 'click'] });
  });

  it('reads listener options once, so a getter answers the platform as it would without inspect', () => {
    const output = runFresh(`
      import { JSDOM } from 'jsdom';
      const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
      globalThis.window = dom.window;
      globalThis.document = dom.window.document;
      await import('kensington');
      const reads = [];
      let onceReads = 0;
      const options = {
        get capture() { reads.push('capture'); return false; },
        get once() { reads.push('once'); onceReads += 1; return onceReads === 1; },
        get passive() { reads.push('passive'); return undefined; },
        get signal() { reads.push('signal'); return undefined; },
      };
      let calls = 0;
      document.addEventListener('ping', () => { calls += 1; }, options);
      document.dispatchEvent(new dom.window.Event('ping'));
      document.dispatchEvent(new dom.window.Event('ping'));
      const removeReads = [];
      const onPong = () => {};
      document.addEventListener('pong', onPong);
      document.removeEventListener('pong', onPong, { get capture() { removeReads.push('capture'); return false; } });
      let thrown = '';
      try {
        document.addEventListener('boom', () => {}, { get once() { throw new Error('getter failed'); } });
      } catch (err) {
        thrown = err.message;
      }
      process.stdout.write(JSON.stringify({ calls, reads, removeReads, thrown }));
      process.exit(0);
    `);
    assert.deepEqual(JSON.parse(output), {
      calls: 1,
      reads: ['capture', 'once', 'passive', 'signal'],
      removeReads: ['capture'],
      thrown: 'getter failed',
    });
  });

  it('adds a listener with an AbortSignal whose methods an app shadowed, without throwing', () => {
    const output = runFresh(`
      import { JSDOM } from 'jsdom';
      const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
      globalThis.window = dom.window;
      globalThis.document = dom.window.document;
      const { inspect } = await import('kensington/inspect');
      inspect();
      inspect();
      // One signal shadows only its methods, and one also its aborted getter.
      const controllers = [new dom.window.AbortController(), new dom.window.AbortController()];
      controllers.forEach(({ signal }, index) => {
        signal.addEventListener = () => { throw new Error('shadowed add'); };
        signal.removeEventListener = () => { throw new Error('shadowed remove'); };
        if (index === 1) {
          Object.defineProperty(signal, 'aborted', { get() { throw new Error('shadowed aborted'); } });
        }
      });
      let calls = 0;
      let thrown = '';
      for (const { signal } of controllers) {
        for (let i = 0; i < 3; i++) {
          try {
            document.addEventListener('ping', () => { calls += 1; }, { signal });
          } catch (err) {
            thrown = err.message;
          }
        }
      }
      document.dispatchEvent(new dom.window.Event('ping'));
      controllers.forEach(controller => { controller.abort(); });
      document.dispatchEvent(new dom.window.Event('ping'));
      process.stdout.write(JSON.stringify({ calls, thrown }));
      process.exit(0);
    `);
    // The listeners fire once each before the abort and never after, as without inspect.
    assert.deepEqual(JSON.parse(output), { calls: 6, thrown: '' });
  });

  it('converts an event type once, so a type object answers the platform as it would without inspect', () => {
    const output = runFresh(`
      import { JSDOM } from 'jsdom';
      const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
      globalThis.window = dom.window;
      globalThis.document = dom.window.document;
      await import('kensington');
      let conversions = 0;
      const type = { toString() { conversions += 1; return conversions === 1 ? 'first' : 'second'; } };
      const heard = [];
      document.addEventListener(type, event => { heard.push(event.type); });
      document.dispatchEvent(new dom.window.Event('first'));
      document.dispatchEvent(new dom.window.Event('second'));
      let symbolError = '';
      try {
        document.addEventListener(Symbol('nope'), () => {});
      } catch (err) {
        symbolError = err.constructor.name;
      }
      process.stdout.write(JSON.stringify({ heard, conversions, symbolError }));
      process.exit(0);
    `);
    assert.deepEqual(JSON.parse(output), { heard: ['first'], conversions: 1, symbolError: 'TypeError' });
  });

  it('does not count server broadcasts as several sets in one tick', async () => {
    await withLive(({ handles, connect }) => {
      const transport = connect();
      const score = liveSignal(0, 'quietScore');
      handles.push(score);
      inspect();
      for (let i = 1; i <= 3; i++) {
        transport.handleMessage(encode({ type: MSG_UPDATE, name: 'quietScore', value: i, lamport: i }));
      }
      const data = summaryData();
      assert.equal(score.value, 3);
      // All three are recorded, in one tick, as writes from the server.
      const quiet = data.sets.find(item => item.label === 'quietScore');
      assert.equal(quiet?.count, 3);
      assert.deepEqual(quiet.recent.map(entry => entry.value), ['1', '2', '3']);
      assert.equal(new Set(quiet.recent.map(entry => entry.tick)).size, 1);
      assert.deepEqual(score._inspectMeta().recentSets.map(entry => entry.kind), ['remote', 'remote', 'remote']);
      assert.ok(!labels(data.repeatedInTick).some(label => label.startsWith('quietScore')));
    });
  });

  it('keeps util.promisify(setTimeout) working', async () => {
    const sleep = promisify(setTimeout);
    assert.equal(await sleep(1, 'done'), 'done');
  });
});

describe('inspect writers and in-place changes', () => {
  it('flags a signal set several times in one tick, with the line that set it', async () => {
    const items = signal([1, 2, 3, 4], 'writersItems');
    await nextTask();
    inspect();
    const listeners = [1, 2, 3].map(() => () => { items.set(list => list.slice(1)); });
    for (const listener of listeners) {
      listener();
    }
    const text = inspect();
    assert.match(text, /\npossible problems \(1\)\n {2}signal#\d+ "writersItems" .* written 3 times in one task, in tick \d+, by .*inspect-recording-test\.js:\d+:\d+\.\n {4}Several handlers for one action/);
    await nextTask();
    inspect();
    items.set([9]);
    assert.doesNotMatch(inspect(), /times in one task/);
  });

  it('gives the rate of a signal set over a window of a second or more', async () => {
    const elapsed = signal(0, 'writersElapsed');
    inspect();
    const start = Date.now();
    while (Date.now() - start < 1100) {
      elapsed.set(n => n + 1);
      await nextTask();
    }
    const text = inspect();
    assert.match(text, /"writersElapsed" .* set \d+ times \(about \d+ per second\)/);
  });

  it('warns when a computed returns the same array with different contents', () => {
    const stock = signal([{ price: 3 }, { price: 1 }, { price: 2 }], 'writersStock');
    const sortByPrice = signal(false, 'writersSort');
    const rows = computed(function writersRows() {
      const list = stock.get();
      return sortByPrice.get() ? list.sort((a, b) => a.price - b.price) : list;
    });
    effect(function writersRowsReader() { rows.get(); });
    sortByPrice.set(true);
    applyPendingReactiveUpdates();
    assert.match(inspect(), /computed-mutated-value {2}computed#\d+ "writersRows" [^\n]*\n {4}A computed returned the same array or object as last time with different contents, so nothing updated\.\n {4}Return a new array or object on every run/);
  });

  it('does not warn when a computed returns an unchanged array again', () => {
    const list = signal([1, 2, 3], 'writersSame');
    const flag = signal(false, 'writersFlag');
    const view = computed(function writersSameView() {
      flag.get();
      return list.get();
    });
    effect(function writersSameReader() { view.get(); });
    flag.set(true);
    applyPendingReactiveUpdates();
    assert.doesNotMatch(inspect(), /computed-mutated-value {2}computed#\d+ "writersSameView"/);
  });

  it('shows one level of an object in the write history', () => {
    const result = signal({ orders: [1, 2], total: 15 }, 'writersResult');
    result.set({ orders: [], total: 15 });
    assert.match(inspect('writersResult'), /write \d+ \{ orders: Array\(0\), total: 15 \}/);
  });

  it('marks a self-cycle whose last run wrote nothing as settled', () => {
    const since = inspect.checkpoint();
    const originalError = console.error;
    console.error = () => {};
    try {
      const page = signal(5, 'writersPage');
      effect(function writersClamp() {
        if (page.get() > 3) {
          page.set(3);
        }
      });
      applyPendingReactiveUpdates();
    } finally {
      console.error = originalError;
    }
    const text = inspect();
    assert.match(text, /effect#\d+ "writersClamp" .* writes signal#\d+ "writersPage", read by effect#\d+ {2}settled\n {4}A step's last run/);
    assert.match(text, /set-in-effect {2}effect#\d+ "writersClamp" [^\n]*\n {4}A signal was read .*\n {4}A guarded reset or clamp that settles is fine \(settled, its last run changed nothing\)/);
    const data = JSON.parse(inspect({ format: 'json', since }));
    assert.ok(data.cycles.some(cycle => cycle.settled && cycle.new && cycle.steps[0].effect.label === 'writersClamp'));
    // A settled cycle whose effects wrote nothing since is an old loop that stopped, so it is left out.
    assert.doesNotMatch(inspect(), /"writersClamp" .* writes signal#\d+ "writersPage"/);
  });
  it('does not ask to fix a settled two-step cycle that wrote one value several times', () => {
    const originalWarn = console.warn;
    console.warn = () => {};
    const handles = [];
    try {
      const a = signal(1, 'settledPairA');
      const b = signal(0, 'settledPairB');
      inspect();
      handles.push(effect(function settledPairAb() { b.set(a.get() + 1); }));
      handles.push(effect(function settledPairBa() {
        b.get();
        a.set(1);
      }));
      a.set(2);
      applyPendingReactiveUpdates();
    } finally {
      console.warn = originalWarn;
    }
    const text = inspect();
    assert.match(text, /"settledPairBa" .* {2}settled\n {4}A step's last run did not change the signal that carries the loop on/);
    assert.match(text, /"settledPairB" .*written \d+ times in one task[^\n]*\n {4}That cycle has settled, so these writes were its last turns/);
    assert.doesNotMatch(text, /fix the cycle/);
    for (const handle of handles) {
      handle.stop();
    }
  });
  it('flags intervals from one line that pile up, and drops them once cleared', async () => {
    await nextTask();
    inspect();
    const handles = [];
    function openPanel() {
      handles.push(setInterval(() => {}, 1000));
    }
    openPanel();
    openPanel();
    openPanel();
    const text = inspect();
    assert.match(text, /\ntimers and listeners piling up \(1\)\n {2}setInterval by .*inspect-recording-test\.js:\d+:\d+ {2}3 active, up from 0 at last summary\.\n {4}Each one is still running/);
    const data = JSON.parse(inspect({ format: 'json' }));
    assert.deepEqual(data.pilingUp, []);
    openPanel();
    const grown = JSON.parse(inspect({ format: 'json' }));
    assert.equal(grown.pilingUp.length, 1);
    assert.equal(grown.pilingUp[0].active, 4);
    assert.equal(grown.pilingUp[0].previous, 3);
    for (const handle of handles) {
      clearTimeout(handle);
    }
    assert.doesNotMatch(inspect(), /piling up/);
    handles.length = 0;
    openPanel();
    assert.doesNotMatch(inspect(), /piling up/);
    clearInterval(handles[0]);
  });
  it('flags a write from a callback whose effect has run again since, and not a guarded one', async () => {
    const query = signal('', 'originQuery');
    const results = signal([], 'originResults');
    const guarded = signal([], 'originGuarded');
    function search(text) {
      return new Promise(resolve => { setTimeout(() => { resolve([text]); }, text.length === 1 ? 40 : 5); });
    }
    effect(function originSearch() {
      const text = query.get();
      search(text).then(found => { results.set(found); });
    });
    let latest = 0;
    effect(function originGuardedSearch() {
      const text = query.get();
      const id = ++latest;
      search(text).then(found => {
        if (id === latest) {
          guarded.set(found);
        }
      });
    });
    await new Promise(resolve => { setTimeout(resolve, 60); });
    inspect();
    query.set('a');
    applyPendingReactiveUpdates();
    query.set('ab');
    applyPendingReactiveUpdates();
    await new Promise(resolve => { setTimeout(resolve, 80); });
    assert.deepEqual(results.value, ['a']);
    assert.deepEqual(guarded.value, ['ab']);
    const data = JSON.parse(inspect({ format: 'json' }));
    const superseded = data.warnings.filter(warning => warning.code === 'superseded-async-write');
    assert.equal(superseded.length, 1);
    assert.equal(superseded[0].entity.label, 'originResults');
    assert.match(superseded[0].message, /effect#\d+ "originSearch" started in an earlier run/);
    assert.match(inspect.why('originResults'), /(?:has|had) warning superseded-async-write/);
  });

  it('keeps contents only for the in-place changed signals an effect still reads', () => {
    inspect();
    const lists = [];
    for (let i = 0; i < 40; i++) {
      const list = signal([i], `rotateList${i}`);
      list.value.push('changed');
      lists.push(list);
    }
    const which = signal(0, 'rotateWhich');
    const rotator = effect(function rotateReader() { lists[which.get()].get(); });
    for (let i = 1; i < 40; i++) {
      which.set(i);
      applyPendingReactiveUpdates();
    }
    const kept = rotator._inspect.readContents;
    assert.ok(kept.size <= 2, `${kept.size} snapshots kept`);
    assert.ok(kept.has(lists[39]._inspectMeta().id));
    rotator.stop();
  });
});

describe('inspect ticks', () => {
  it('advances the tick once per task, and again after an explicit flush', async () => {
    const a = signal(0);
    effect(function hardTickReader() { a.get(); });
    await new Promise(resolve => { setTimeout(resolve, 5); });
    const before = Number(/tick=(\d+)/.exec(inspect())[1]);
    a.set(1);
    a.set(2);
    applyPendingReactiveUpdates();
    a.set(3);
    await Promise.resolve();
    const during = Number(/tick=(\d+)/.exec(inspect())[1]);
    await new Promise(resolve => { setTimeout(resolve, 5); });
    a.set(4);
    const after = Number(/tick=(\d+)/.exec(inspect())[1]);
    // applyPendingReactiveUpdates() marks the end of one action in a test, so a.set(3) starts another.
    assert.equal(during, before + 2);
    assert.equal(after, before + 3);
  });
});

// A page for the tick tests. jsdom sets window.event during dispatch, as a browser does, and
// inspect reads it through the global `event`, so the test exposes it there.
async function withPage(fn) {
  const { JSDOM } = await import('jsdom');
  const html = '<!doctype html><body><div id=host></div><button id=b></button></body>';
  const dom = new JSDOM(html, { url: 'http://localhost/' });
  Object.defineProperty(globalThis, 'event', { get: () => dom.window.event, configurable: true });
  try {
    await fn(dom.window);
  } finally {
    delete globalThis.event;
    dom.window.close();
  }
}

function metaOf(sig) {
  return sig._inspectMeta();
}

describe('inspect recording, plumbing is not app activity', () => {
  it('does not flag mapWithKey item signals as superseded or as written several times', async () => {
    function rowsFor(prefix, count) {
      return Array.from({ length: count }, (_, id) => ({ id, name: `${prefix}${id}` }));
    }
    const earlier = signal(1, 'plumbEarlierId');
    earlier.set('2');
    const query = signal('a', 'plumbQuery');
    const results = signal(rowsFor('-', 60), 'plumbResults');
    const rows = results.mapWithKey('id', function plumbRow(item) { return item.name; });
    const reader = effect(function plumbShowRows() { rows.get(); });
    const delays = { a: 30, ab: 5 };
    const search = effect(function plumbSearch() {
      const text = query.get();
      wait(delays[text]).then(() => results.set(rowsFor(text, 60)));
    });
    applyPendingReactiveUpdates();
    query.set('ab');
    applyPendingReactiveUpdates();
    await wait(60);
    const data = summaryData();
    const superseded = data.warnings.filter(warning => warning.code === 'superseded-async-write');
    assert.equal(superseded.filter(warning => warning.entity?.label === 'plumbResults').length, 1);
    assert.ok(!superseded.some(warning => warning.entity?.label?.startsWith('item ')));
    assert.equal(warningsFor(data, 'plumbEarlierId', 'set-type-changed').length, 1);
    assert.ok(!labels(data.repeatedInTick).some(label => label.startsWith('item ')));
    const item = rows._inspectMeta().rows.get(0).itemSignal;
    assert.equal(metaOf(item).derived, true);
    reader.stop();
    search.stop();
  });

  it('does not flag a merge with set(fn) from an older run as superseded', async () => {
    const visible = signal([1], 'plumbVisibleIds');
    const details = signal({}, 'plumbDetails');
    const requested = new Set();
    const loader = effect(function plumbLoadDetails() {
      for (const id of visible.get()) {
        if (!requested.has(id)) {
          requested.add(id);
          wait(id === 1 ? 30 : 5).then(() => details.set(current => ({ ...current, [id]: { id } })));
        }
      }
    });
    applyPendingReactiveUpdates();
    inspect();
    visible.set([1, 2]);
    applyPendingReactiveUpdates();
    await wait(60);
    assert.deepEqual(Object.keys(details.value), ['1', '2']);
    assert.deepEqual(warningsFor(summaryData(), 'plumbDetails', 'superseded-async-write'), []);
    loader.stop();
  });

  it('does not count inspect\'s own tick timer as async work of the run that wrote', async () => {
    const results = signal([], 'plumbOnceResults');
    const ready = signal(false, 'plumbReady');
    let first = true;
    const handle = effect(function plumbLoadOnce() {
      if (first) {
        first = false;
        wait(30).then(() => results.set(['row']));
        return;
      }
      ready.set(true);
    });
    await wait(5);
    inspect();
    handle.pause();
    handle.resume();
    await wait(50);
    assert.deepEqual(warningsFor(summaryData(), 'plumbOnceResults', 'superseded-async-write'), []);
    handle.stop();
  });

  it('does not count the live transport\'s own catch() as async work of the run that wrote', async () => {
    await withLive(async ({ handles, connect }) => {
      connect();
      const presence = liveSignal('idle', 'plumbPresence');
      handles.push(presence);
      const query = signal('', 'plumbLiveQuery');
      const results = signal([], 'plumbLiveResults');
      const fx = effect(function plumbLiveSearch() {
        if (query.get() === 'shoes') {
          wait(20).then(() => results.set(['shoe']));
          return;
        }
        presence.set('browsing');
      });
      handles.push(fx);
      applyPendingReactiveUpdates();
      inspect();
      query.set('shoes');
      applyPendingReactiveUpdates();
      query.set('shoes!');
      applyPendingReactiveUpdates();
      await wait(40);
      assert.deepEqual(warningsFor(summaryData(), 'plumbLiveResults', 'superseded-async-write'), []);
    });
  });

  it('credits a write through a live placeholder inside an effect to the placeholder', async () => {
    await withLive(({ handles, connect }) => {
      const visits = liveSignal(0, 'plumbVisits');
      handles.push(visits);
      const transport = connect();
      const page = signal('/', 'plumbPage');
      const counter = effect(function plumbCountVisit() {
        page.get();
        visits.set(visits.value + 1);
      });
      handles.push(counter);
      applyPendingReactiveUpdates();
      const placeholderId = metaOf(visits).id;
      assert.deepEqual([...counter._inspect.writes], [placeholderId]);
      inspect();
      transport.handleMessage(encode({ type: MSG_UPDATE, name: 'plumbVisits', value: 5, lamport: 9 }));
      applyPendingReactiveUpdates();
      assert.doesNotMatch(inspect.why(counter), /with \.value/);
      assert.equal(counter._inspect.untrackedFrom?.has(placeholderId) ?? false, false);
    });
  });
});

describe('inspect recording, ticks', () => {
  it('keeps one click in one tick when a listener dispatches another event', async () => {
    await withPage(async window => {
      const count = signal(0, 'tickNestedCount');
      const button = window.document.getElementById('b');
      window.document.body.addEventListener('tickCounted', () => {});
      for (let i = 0; i < 3; i++) {
        button.addEventListener('click', () => {
          count.set(count.value + 1);
          button.dispatchEvent(new window.CustomEvent('tickCounted', { bubbles: true }));
        });
      }
      inspect();
      button.click();
      await nextTask();
      assert.ok(labels(summaryData().repeatedInTick).includes('tickNestedCount'));
    });
  });

  it('keeps one click in one tick when a handler flushes to measure the page', async () => {
    await withPage(async window => {
      const expanded = signal(0, 'tickFlushCount');
      const button = window.document.getElementById('b');
      for (let i = 0; i < 3; i++) {
        button.addEventListener('click', () => {
          expanded.set(expanded.value + 1);
          applyPendingReactiveUpdates();
        });
      }
      inspect();
      button.click();
      await nextTask();
      assert.ok(labels(summaryData().repeatedInTick).includes('tickFlushCount'));
    });
  });

  it('keeps a click handled in a shadow root and then on the page in one tick', async () => {
    await withPage(async window => {
      const host = window.document.getElementById('host');
      const root = host.attachShadow({ mode: 'open' });
      const button = window.document.createElement('button');
      root.append(button);
      const count = signal(0, 'tickShadowCount');
      button.addEventListener('click', () => count.set(count.value + 1));
      for (let i = 0; i < 2; i++) {
        host.addEventListener('click', () => count.set(count.value + 1));
      }
      inspect();
      button.dispatchEvent(new window.MouseEvent('click', { bubbles: true, composed: true }));
      await nextTask();
      const ticks = new Set(metaOf(count).recentSets.map(entry => entry.tick));
      assert.equal(ticks.size, 1);
      assert.ok(labels(summaryData().repeatedInTick).includes('tickShadowCount'));
    });
  });

  it('starts a new tick for each separate click in one task', async () => {
    await withPage(async window => {
      const picked = signal(0, 'tickSeparateClicks');
      const button = window.document.getElementById('b');
      button.addEventListener('click', () => picked.set(picked.value + 1));
      inspect();
      for (let i = 0; i < 3; i++) {
        button.click();
      }
      await nextTask();
      assert.equal(picked.value, 3);
      const ticks = new Set(metaOf(picked).recentSets.map(entry => entry.tick));
      assert.equal(ticks.size, 3, 'each click wrote in a tick of its own');
      assert.ok(!labels(summaryData().repeatedInTick).includes('tickSeparateClicks'));
    });
  });

  it('marks writes repeated in a tick with no event or timer as coming from an unknown source', async () => {
    const status = signal('idle', 'tickChannelStatus');
    inspect();
    const { port1, port2 } = new MessageChannel();
    let seen = 0;
    const done = new Promise(resolve => {
      port1.onmessage = message => {
        status.set(message.data);
        if (++seen === 3) {
          port1.close();
          resolve();
        }
      };
    });
    for (const value of ['a', 'b', 'c']) {
      port2.postMessage(value);
    }
    await done;
    const { inspectState } = await import('../../esm/lib/inspect/hook.js');
    const repeated = inspectState.baseline.repeated.get(metaOf(status).id);
    // Node delivers the messages posted in one task together, so the writes share a tick. With no
    // event or timer around them, inspect says they may come from callbacks it cannot tell apart.
    assert.notEqual(repeated, undefined, 'the three writes shared a tick');
    assert.equal(repeated.source, 'other');
  });
});

describe('inspect recording, sets and errors', () => {
  it('lists only writes the run before reached and this one did not as skipped', () => {
    const query = signal('x', 'errQuery');
    const loading = signal(false, 'errLoading');
    const data = signal(null, 'errData');
    const mode = signal('old', 'errMode');
    const legacy = signal(0, 'errLegacy');
    const fetcher = effect(function errFetchData() {
      const text = query.get();
      loading.set(true);
      if (text === 'boom') {
        throw new Error('bad query');
      }
      data.set(text);
    });
    const branchy = effect(function errBranchy() {
      const current = mode.get();
      if (current === 'old') {
        legacy.set(legacy.value + 1);
      }
      data.set(`${current}!`);
      if (current === 'broken') {
        throw new Error('after data');
      }
    });
    mode.set('new');
    applyPendingReactiveUpdates();
    return captureAsyncErrors(() => {
      query.set('boom');
      mode.set('broken');
      applyPendingReactiveUpdates();
    }).then(() => {
      assert.deepEqual(fetcher._inspect.lastError.skipped, [metaOf(data).id]);
      assert.deepEqual(branchy._inspect.lastError.skipped, []);
      fetcher.stop();
      branchy.stop();
      assert.equal(fetcher._inspect.lastError.stoppedAfter, true);
    });
  });

  it('warns about a Set, a Map, and a nested object changed in place and set again', () => {
    const picked = signal(new Set(), 'sameRefPicked');
    const byId = signal(new Map(), 'sameRefById');
    const form = signal({ user: { name: 'Ann' } }, 'sameRefForm');
    inspect();
    function togglePick(id) {
      const set = picked.value;
      set.add(id);
      picked.set(set);
    }
    togglePick(1);
    togglePick(2);
    byId.value.set('a', 1);
    byId.set(byId.value);
    form.value.user.name = 'Bo';
    form.set(form.value);
    const data = summaryData();
    for (const label of ['sameRefPicked', 'sameRefById', 'sameRefForm']) {
      assert.equal(warningsFor(data, label, 'set-same-reference').length, 1, label);
    }
    assert.equal(metaOf(picked).mutatedNoops, 2);
    // Setting it again unchanged is harmless and not counted.
    picked.set(picked.value);
    assert.equal(metaOf(picked).mutatedNoops, 2);
  });

  it('counts an effect that sets the same unchanged object again as a guard, not a lost write', () => {
    const rowA = { id: 1, name: 'a' };
    const items = signal([rowA, { id: 2, name: 'b' }], 'guardItems');
    const selectedId = signal(1, 'guardSelectedId');
    const current = signal(null, 'guardCurrent');
    const sync = effect(function guardSyncCurrent() {
      current.set(items.get().find(row => row.id === selectedId.get()) ?? null);
    });
    applyPendingReactiveUpdates();
    inspect();
    items.set([rowA, { id: 2, name: 'B' }]);
    applyPendingReactiveUpdates();
    const data = summaryData();
    assert.ok(!labels(data.noopSets).includes('guardCurrent'));
    assert.equal(metaOf(current).guardNoops, 1);
    sync.stop();
  });

  it('counts sets that changed a signal nothing reads', () => {
    const unread = signal(0, 'unreadCounter');
    unread.set(1);
    unread.set(2);
    unread.set(2);
    assert.equal(metaOf(unread).unreadSets, 2);
    const reader = effect(() => { unread.get(); });
    unread.set(3);
    assert.equal(metaOf(unread).unreadSets, 2);
    reader.stop();
  });

  it('does not blame a computed that passes through another pass-through computed', () => {
    const items = signal(['a'], 'chainItems');
    const filter = signal('all', 'chainFilter');
    const all = computed(function chainAll() { return items.get(); });
    const visible = computed(function chainVisible() {
      filter.get();
      return all.get();
    });
    const reader = effect(() => { visible.get(); });
    applyPendingReactiveUpdates();
    inspect();
    const list = items.value;
    list.push('b');
    items.set(list);
    filter.set('open');
    applyPendingReactiveUpdates();
    const data = summaryData();
    assert.equal(warningsFor(data, 'chainItems', 'set-same-reference').length, 1);
    assert.deepEqual(warningsFor(data, 'chainVisible', 'computed-mutated-value'), []);
    assert.deepEqual(warningsFor(data, 'chainAll', 'computed-mutated-value'), []);
    reader.stop();
  });

  it('does not record an apply that wrote nothing as applied', async () => {
    const { _bindingEffect } = await import('../../esm/lib/reactive/signal.js');
    const source = signal('a', 'appliedSource');
    const binding = _bindingEffect(source, () => false);
    assert.notEqual(binding._inspect.applied, true);
    binding.stop();
  });
});

describe('inspect recording, pages and runtimes', () => {
  it('does not list a keyed row patched in place as stopped, and reads bindings back', () => {
    const output = runFresh(`
      import { JSDOM } from 'jsdom';
      const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
      for (const key of ['window', 'document', 'Node', 'Element', 'HTMLElement', 'MutationObserver']) {
        globalThis[key] ??= dom.window[key];
      }
      const { signal, applyPendingReactiveUpdates, default: Kensington } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      const { inspectState } = await import('../../esm/lib/inspect/hook.js');
      const t = new Kensington();
      const tone = signal('calm', 'keyedTone');
      const label = signal('hello', 'keyedLabel');
      const rows = signal([{ id: 1, n: 'a' }], 'keyedRows');
      const list = rows.mapWithKey('id', item => t.li({ title: tone }, item.n));
      const root = t.ul(list).toElement();
      const para = t.p(label).toElement();
      document.body.append(root, para);
      applyPendingReactiveUpdates();
      await new Promise(resolve => { setTimeout(resolve, 5); });
      inspect();
      const before = root.querySelector('li');
      rows.set([{ id: 1, n: 'b' }]);
      applyPendingReactiveUpdates();
      await new Promise(resolve => { setTimeout(resolve, 5); });
      const metas = [...inspectState.registry].map(ref => ref.deref()?._inspect).filter(Boolean);
      const read = (element, target) => metas.find(meta => (
        meta.target === target && meta.state === 'active' && meta.elementRef?.deref() === element
      ))?.readBack;
      process.stdout.write(JSON.stringify({
        patched: before === root.querySelector('li'),
        stopped: inspectState.stoppedWithElement.map(entry => entry.meta.target),
        title: read(root.querySelector('li'), 'title'),
        content: read(para, '(content)'),
        list: read(root, '(content)'),
      }));
    `);
    const result = JSON.parse(output.slice(output.indexOf('{')));
    assert.equal(result.patched, true, output);
    assert.deepEqual(result.stopped, []);
    assert.deepEqual(result.title, { value: 'calm' });
    assert.deepEqual(result.content, { value: 'hello' });
    assert.deepEqual(result.list, { value: 'b' });
  });

  it('warns in Node when inspect is on but the inspect module was never imported', () => {
    const env = { ...process.env, KENSINGTON_INSPECT: '1' };
    delete env.NODE_TEST_CONTEXT;
    function run(script) {
      const options = { cwd: testsDir, env, encoding: 'utf8' };
      return spawnSync(process.execPath, ['--input-type=module', '-e', script], options);
    }
    const result = run("import { signal } from 'kensington'; signal(1); setTimeout(() => {}, 1700);");
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /inspect is on for this process, but the inspect module is not loaded/);
    // The inspect module loads after the check, so a short note says the warning no longer applies.
    const late = run("import 'kensington'; setTimeout(() => import('kensington/inspect'), 1700); "
      + 'setTimeout(() => {}, 2900);');
    assert.match(late.stderr, /not loaded[\s\S]*has loaded now, so the earlier warning about it no longer applies/);
    const quick = run("import 'kensington';");
    assert.doesNotMatch(quick.stderr, /not loaded/);
  });

  it('reports slim only while no full core has recorded anything', () => {
    const output = runFresh(`
      Object.defineProperty(globalThis, Symbol.for('kensington.reactive.shared-state.2.v1'), {
        value: new Map([['inspect:slim-core', true]]),
        configurable: true,
      });
      const warnings = [];
      console.warn = message => { warnings.push(String(message)); };
      const { inspectStatus } = await import('../../esm/lib/inspect/hook.js');
      const before = inspectStatus();
      const { signal } = await import('kensington');
      signal(1);
      process.stdout.write(JSON.stringify({ before, after: inspectStatus(), on: warnings.some(text => text.includes('inspect is ON')) }));
    `);
    const result = JSON.parse(output.slice(output.indexOf('{')));
    assert.deepEqual(result, { before: 'slim', after: 'active', on: false });
  });

  it('names a CommonJS runtime loaded beside the ESM one', () => {
    const output = runFresh(`
      import { createRequire } from 'node:module';
      const { otherRuntimes } = await import('../../esm/lib/inspect/hook.js');
      const before = otherRuntimes();
      createRequire(import.meta.url)('kensington');
      process.stdout.write(JSON.stringify({ before, after: otherRuntimes() }));
    `);
    const result = JSON.parse(output.slice(output.indexOf('{')));
    assert.deepEqual(result, { before: [], after: [{ format: 'cjs' }] });
  });
});

describe('inspect recording, creation sites and marks', () => {
  it('records where a tag with a signal-bound attribute or content was created, and only then', () => {
    const label = signal('x', 'originLabel');
    const nested = t.div({ data: { info: { value: label } } });
    const content = t.span([label]);
    const plain = t.p({ class: 'plain' }, 'text');
    assert.match(parseSource(tagOriginOf(nested)?.stack), /inspect-recording-test\.js:\d+:\d+$/);
    assert.match(parseSource(tagOriginOf(content)?.stack), /inspect-recording-test\.js:\d+:\d+$/);
    assert.equal(tagOriginOf(plain), undefined);
  });

  it('marks nothing outside a repeat, and leaves no mark behind after one', async () => {
    const source = signal(0, 'markIdleSource');
    await inspect.repeat(() => { setTimeout(() => {}, 0); }, { times: 2 });
    const handle = effect(function markIdle() { source.get(); });
    source.set(1);
    applyPendingReactiveUpdates();
    const meta = handle._inspect;
    assert.deepEqual([meta.repeatMark, meta.scheduledMark, meta.outerMark], [undefined, undefined, undefined]);
    handle.stop();
  });
});

describe('inspect recording, fake clocks', () => {
  it('still reports repeated writes from I/O under a real-timer wrapper installed after kensington', async () => {
    // What an error monitor such as Sentry or zone.js does at startup. Real timers, not a fake clock.
    const before = { setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval };
    for (const name of ['setTimeout', 'setInterval']) {
      const original = globalThis[name];
      globalThis[name] = function monitored(callback, ...rest) {
        return original.call(this, callback, ...rest);
      };
    }
    const cart = signal([], 'monitoredCart');
    const handle = effect(() => { cart.get(); });
    inspect();
    try {
      const { readFile } = await import('node:fs');
      await new Promise(resolve => {
        readFile(fileURLToPath(import.meta.url), () => {
          cart.set(items => [...items, 1]);
          cart.set(items => [...items]);
          cart.set(items => [...items]);
          resolve();
        });
      });
      assert.ok(labels(summaryData().repeatedInTick).includes('monitoredCart'));
    } finally {
      Object.assign(globalThis, before);
      handle.stop();
    }
  });

  it('does not call writes from a fake clock installed over inspect one action', () => {
    const count = signal(0, 'fakeClockCount');
    const handle = effect(() => { count.get(); });
    inspect();
    mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    try {
      const timer = setInterval(() => { count.set(count.value + 1); }, 100);
      mock.timers.tick(500);
      clearInterval(timer);
    } finally {
      mock.timers.reset();
    }
    assert.equal(count.value, 5);
    assert.ok(!labels(summaryData().repeatedInTick).includes('fakeClockCount'));
    handle.stop();
  });

  // A small clock shaped like @sinonjs/fake-timers, which jest and vitest use. Its timers are kept
  // in clock.timers and all run inside the one task that calls tick().
  function installSinonShapedClock() {
    const real = { setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval };
    const clock = { now: 0, timers: new Map(), nextId: 1 };
    function schedule(func, delay, interval) {
      const id = clock.nextId++;
      clock.timers.set(id, { func, callAt: clock.now + delay, interval });
      return id;
    }
    clock.tick = function tick(ms) {
      const end = clock.now + ms;
      for (;;) {
        const due = [...clock.timers.entries()]
          .filter(([, timer]) => timer.callAt <= end)
          .sort((a, b) => a[1].callAt - b[1].callAt)[0];
        if (due === undefined) {
          break;
        }
        const [id, timer] = due;
        clock.now = timer.callAt;
        if (timer.interval === undefined) {
          clock.timers.delete(id);
        } else {
          timer.callAt += timer.interval;
        }
        timer.func();
      }
      clock.now = end;
    };
    function setTimeout(func, delay = 0) {
      return schedule(func, delay);
    }
    function setInterval(func, delay) {
      return schedule(func, delay, delay);
    }
    setTimeout.clock = clock;
    setInterval.clock = clock;
    Object.assign(globalThis, { setTimeout, setInterval });
    clock.uninstall = () => { Object.assign(globalThis, real); };
    return clock;
  }

  it('gives each callback of a sinon-shaped fake clock its own tick, and still reports repeated writes', () => {
    const count = signal(0, 'sinonClockCount');
    const cart = signal([], 'sinonClockCart');
    const handle = effect(() => { count.get(); cart.get(); });
    // A timer scheduled before inspect saw the clock is wrapped in place.
    const clock = installSinonShapedClock();
    try {
      const timer = globalThis.setInterval(() => { count.set(count.value + 1); }, 100);
      inspect();
      clock.tick(500);
      assert.equal(globalThis.setTimeout.clock, clock);
      // One action that writes the cart three times is still one action writing three times.
      cart.set(items => [...items, 'a']);
      cart.set(items => [...items]);
      cart.set(items => [...items]);
      clock.timers.delete(timer);
    } finally {
      clock.uninstall();
    }
    assert.equal(count.value, 5);
    const repeated = labels(summaryData().repeatedInTick);
    assert.ok(!repeated.includes('sinonClockCount'), repeated.join(', '));
    assert.ok(repeated.includes('sinonClockCart'), repeated.join(', '));
    handle.stop();
  });

  it('closes ticks when a fake clock was installed before kensington loaded', () => {
    const output = runFresh(`
      const real = { setTimeout, queueMicrotask };
      // A fake clock that never runs anything, as one a test framework installs before the app loads.
      globalThis.setTimeout = () => 0;
      globalThis.queueMicrotask = () => {};
      const { effect, signal } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      Object.assign(globalThis, real);
      const clicks = signal(0, 'earlyFakeClicks');
      effect(() => { clicks.get(); });
      inspect();
      for (let i = 0; i < 5; i++) {
        await new Promise(resolve => { setTimeout(resolve, 5); });
        clicks.set(i + 1);
      }
      await new Promise(resolve => { setTimeout(resolve, 5); });
      const data = JSON.parse(inspect({ format: 'json' }));
      process.stdout.write(JSON.stringify({ tick: data.tick, repeated: data.repeatedInTick.length }));
      process.exit(0);
    `);
    const { tick, repeated } = JSON.parse(output);
    assert.equal(repeated, 0);
    assert.ok(tick >= 5, `tick ${tick}`);
  });
});

// What inspect keeps must not keep the app's objects alive, nor grow with every entity a page ever
// made. Each case runs in a fresh process with --expose-gc and counts what the collector left.
const COLLECT = `
  async function collect() {
    for (let i = 0; i < 4; i++) {
      await new Promise(resolve => { setImmediate(resolve); });
      globalThis.gc();
    }
  }
`;

describe('inspect memory', () => {
  it('does not keep the earlier runs of a computed that makes a signal each run', () => {
    const output = runFresh(`
      ${COLLECT}
      const { applyPendingReactiveUpdates, computed, effect, signal } = await import('kensington');
      const refs = [];
      // Unlabeled, since a label reads the origin's stack at once and so hides the chain.
      const source = signal(0);
      const model = computed(() => {
        const payload = { rows: [source.get()] };
        refs.push(new WeakRef(payload));
        const draft = signal(payload);
        draft.get();
        return draft;
      });
      effect(() => { model.get(); });
      for (let i = 0; i < 40; i++) {
        source.set(i + 1);
        applyPendingReactiveUpdates();
        await new Promise(resolve => { setImmediate(resolve); });
      }
      await collect();
      process.stdout.write(JSON.stringify({ alive: refs.filter(ref => ref.deref() !== undefined).length }));
    `, ['--expose-gc']);
    const { alive } = JSON.parse(output);
    assert.ok(alive <= 2, `${alive} of 41 payloads alive`);
  });

  it('does not keep the object whose method made a tag alive while the tag lives', () => {
    const output = runFresh(`
      ${COLLECT}
      const { signal, t } = await import('kensington');
      let collected = 0;
      const registry = new FinalizationRegistry(() => { collected++; });
      class Page {
        makeTag(value) {
          return t.div(value);
        }
      }
      const store = [];
      for (let i = 0; i < 4; i++) {
        const page = new Page();
        registry.register(page, i);
        store.push(page.makeTag(signal(i, 'memoryTagValue')));
      }
      await collect();
      process.stdout.write(JSON.stringify({ alive: 4 - collected, tags: store.length }));
    `, ['--expose-gc']);
    const { alive } = JSON.parse(output);
    assert.ok(alive <= 1, `${alive} of 4 pages alive`);
  });

  it('drops the in-task peaks of collected signals and keeps those of live ones', () => {
    const output = runFresh(`
      ${COLLECT}
      const { signal } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      const { inspectState } = await import('../../esm/lib/inspect/hook.js');
      inspect();
      const kept = signal(0, 'memoryPeakKept');
      // Held where the collector can see it, since nothing below reads it again.
      globalThis.kept = kept;
      for (let k = 0; k < 4; k++) {
        kept.set(k + 1);
      }
      for (let round = 0; round < 4; round++) {
        for (let i = 0; i < 1500; i++) {
          const temp = signal(0, 'memoryPeakTemp');
          for (let k = 0; k < 3; k++) {
            temp.set(k + 1);
          }
        }
        await collect();
      }
      const peaks = inspectState.baseline.repeated.size;
      const data = JSON.parse(inspect({ format: 'json' }));
      const repeated = data.repeatedInTick.filter(item => item.label === 'memoryPeakKept').map(item => item.count);
      process.stdout.write(JSON.stringify({ peaks, repeated }));
    `, ['--expose-gc']);
    const { peaks, repeated } = JSON.parse(output);
    assert.ok(peaks < 3000, `${peaks} peaks kept`);
    assert.deepEqual(repeated, [4]);
  });

  it('lets go of every writer after a burst of more than a thousand writes in one task', () => {
    const output = runFresh(`
      ${COLLECT}
      const { signal } = await import('kensington');
      let collected = 0;
      const registry = new FinalizationRegistry(() => { collected++; });
      class Importer {
        constructor(i) {
          this.i = i;
        }

        apply(target) {
          target.set(this.i);
        }
      }
      const target = signal(-1, 'memoryBurstTarget');
      for (let i = 0; i < 1100; i++) {
        const importer = new Importer(i);
        registry.register(importer, i);
        importer.apply(target);
      }
      await collect();
      process.stdout.write(JSON.stringify({ alive: 1100 - collected, value: target.get() }));
    `, ['--expose-gc']);
    const { alive } = JSON.parse(output);
    assert.ok(alive <= 1, `${alive} of 1100 writers alive`);
  });

  it('does not keep a large string alive through a short slice of it that a signal held', () => {
    const output = runFresh(`
      ${COLLECT}
      const { signal } = await import('kensington');
      await collect();
      const base = process.memoryUsage().heapUsed;
      const text = signal('x', 'memorySliceText');
      for (let i = 0; i < 16; i++) {
        const doc = String.fromCharCode(65 + i).repeat(2 * 1024 * 1024) + i;
        text.set(doc.slice(i, i + 100));
        await new Promise(resolve => { setImmediate(resolve); });
      }
      await collect();
      process.stdout.write(JSON.stringify({ grew: (process.memoryUsage().heapUsed - base) / 1048576, text: text.get().length }));
    `, ['--expose-gc']);
    const { grew } = JSON.parse(output);
    assert.ok(grew < 12, `heap grew ${grew.toFixed(1)} MB`);
  });

  it('keeps only the start of a long error message and stack', () => {
    const output = runFresh(`
      ${COLLECT}
      const { applyPendingReactiveUpdates, effect } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      console.error = () => {};
      console.warn = () => {};
      await collect();
      const base = process.memoryUsage().heapUsed;
      for (let i = 0; i < 60; i++) {
        const body = String.fromCharCode(65 + (i % 26)).repeat(256 * 1024) + i;
        try {
          effect(function memoryBadResponse() { throw new Error('Bad response ' + body); });
        } catch {
          // Logged by the app.
        }
        try {
          applyPendingReactiveUpdates();
        } catch {
          // Logged by the app.
        }
      }
      await collect();
      const grew = (process.memoryUsage().heapUsed - base) / 1048576;
      const data = JSON.parse(inspect({ format: 'json' }));
      const longest = Math.max(...data.errors.map(item => item.message.length));
      process.stdout.write(JSON.stringify({ grew, longest }));
    `, ['--expose-gc']);
    const { grew, longest } = JSON.parse(output);
    assert.ok(longest > 1000 && longest < 2100, `longest message ${longest}`);
    assert.ok(grew < 8, `heap grew ${grew.toFixed(1)} MB`);
  });

  it('does not keep an entry the app removed in place from a value it set', () => {
    const output = runFresh(`
      ${COLLECT}
      const { computed, effect, signal } = await import('kensington');
      const refs = [];
      const cache = new Map();
      for (let i = 0; i < 20; i++) {
        const doc = { body: [i] };
        refs.push(new WeakRef(doc));
        cache.set('doc' + i, doc);
      }
      const session = signal({ user: 'ann', cache }, 'memorySession');
      const count = computed(() => session.get().cache.size);
      effect(() => { count.get(); });
      cache.clear();
      await collect();
      process.stdout.write(JSON.stringify({ alive: refs.filter(ref => ref.deref() !== undefined).length }));
    `, ['--expose-gc']);
    const { alive } = JSON.parse(output);
    // The last doc can stay alive in the loop's own frame without inspect, so only the rest count.
    assert.ok(alive <= 1, `${alive} of 20 docs alive`);
  });

  it('does not keep a timeout that already fired when the app clears it', () => {
    const output = runFresh(`
      ${COLLECT}
      await import('kensington');
      const payloads = [];
      const handles = [];
      // The debounce shape. The timeout fires, then the next keystroke clears it anyway.
      for (let i = 0; i < 200; i++) {
        const payload = { rows: [i] };
        payloads.push(new WeakRef(payload));
        const handle = setTimeout(value => value, 0, payload);
        handles.push(new WeakRef(handle));
        await new Promise(resolve => { setTimeout(resolve, 1); });
        clearTimeout(handle);
      }
      await collect();
      const alive = refs => refs.filter(ref => ref.deref() !== undefined).length;
      process.stdout.write(JSON.stringify({ payloads: alive(payloads), handles: alive(handles) }));
    `, ['--expose-gc']);
    const { payloads, handles } = JSON.parse(output);
    assert.ok(handles <= 1, `${handles} of 200 handles alive`);
    assert.ok(payloads <= 1, `${payloads} of 200 payloads alive`);
  });

  it('does not keep the signal of a binding retired for an error once the app drops both', () => {
    const output = runFresh(`
      ${COLLECT}
      const { applyPendingReactiveUpdates, signal } = await import('kensington');
      const { _bindingEffect } = await import('../../esm/lib/reactive/signal.js');
      const { inspectState } = await import('../../esm/lib/inspect/hook.js');
      console.error = () => {};
      process.on('uncaughtException', () => {});
      const signals = [];
      for (let i = 0; i < 50; i++) {
        const value = signal({ ok: true });
        signals.push(new WeakRef(value));
        _bindingEffect(value, next => {
          if (!next.ok) {
            throw new Error('bad value');
          }
        });
        value.set({ ok: false, rows: [i] });
        try {
          applyPendingReactiveUpdates();
        } catch {
          // The binding's error is what this test makes.
        }
      }
      await collect();
      const retired = [...inspectState.retired.values()];
      process.stdout.write(JSON.stringify({
        alive: signals.filter(ref => ref.deref() !== undefined).length,
        retired: retired.length,
        strong: retired.filter(meta => meta.boundSignal !== undefined).length,
      }));
    `, ['--expose-gc']);
    const { alive, retired, strong } = JSON.parse(output);
    assert.ok(retired > 0, 'the bindings were retired for their errors');
    assert.equal(strong, 0, 'no retired binding holds its signal strongly');
    assert.ok(alive <= 1, `${alive} of 50 signals alive`);
  });

  it('does not keep an object a stopped prop binding read back from its element', () => {
    const output = runFresh(`
      ${COLLECT}
      const { JSDOM } = await import('jsdom');
      const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
      for (const name of ['window', 'document', 'Node', 'Element', 'HTMLElement', 'Comment', 'Text', 'DocumentFragment',
        'MutationObserver', 'Event', 'CustomEvent', 'customElements', 'ShadowRoot']) {
        globalThis[name] = name === 'window' ? dom.window : dom.window[name];
      }
      const { applyPendingReactiveUpdates, signal, t } = await import('kensington');
      const { inspectState } = await import('../../esm/lib/inspect/hook.js');
      const values = [];
      for (let i = 0; i < 50; i++) {
        const data = { rows: [i] };
        values.push(new WeakRef(data));
        const element = t.div({ prop: { data: signal(data) } }).toElement();
        document.body.append(element);
        applyPendingReactiveUpdates();
        await new Promise(resolve => { setTimeout(resolve, 0); });
        element.remove();
        applyPendingReactiveUpdates();
      }
      await collect();
      const retired = [...(inspectState.retired?.values() ?? [])];
      process.stdout.write(JSON.stringify({
        alive: values.filter(ref => ref.deref() !== undefined).length,
        readBack: retired.filter(meta => typeof meta.readBack?.value === 'object' && meta.readBack.value !== null).length,
      }));
    `, ['--expose-gc']);
    const { alive, readBack } = JSON.parse(output);
    assert.equal(readBack, 0, 'no stopped binding keeps an object it read back');
    assert.ok(alive <= 1, `${alive} of 50 values alive`);
  });
});

describe('inspect recording never breaks the app', () => {
  it('notifies readers of a write when Error.prepareStackTrace throws', () => {
    const output = runFresh(`
      const { applyPendingReactiveUpdates, effect, signal } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      console.warn = () => {};
      const value = signal(1, 'prepareValue');
      let seen;
      effect(function prepareReader() { seen = value.get(); });
      Error.prepareStackTrace = () => { throw new Error('prepare failed'); };
      let thrown = '';
      try {
        // A string in a number signal is a warning, which records where the write came from.
        value.set('two');
        applyPendingReactiveUpdates();
      } catch (err) {
        thrown = String(err.message);
      }
      const text = inspect();
      Error.prepareStackTrace = undefined;
      process.stdout.write(JSON.stringify({ seen, held: value.value, thrown, failed: text.includes('failed to') }));
    `);
    assert.deepEqual(JSON.parse(output), { seen: 'two', held: 'two', thrown: '', failed: false });
  });

  it('records a revoked Proxy thrown by an effect and lets the flush run the next effect', () => {
    const output = runFresh(`
      const { applyPendingReactiveUpdates, effect, signal } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      console.error = () => {};
      const thrownValues = [];
      process.on('uncaughtException', err => { thrownValues.push(err); });
      const source = signal(0);
      const { proxy, revoke } = Proxy.revocable({}, {});
      revoke();
      let laterRuns = 0;
      effect(function throwsRevoked() {
        if (source.get() > 0) {
          throw proxy;
        }
      });
      effect(() => {
        source.get();
        laterRuns++;
      });
      source.set(1);
      try {
        applyPendingReactiveUpdates();
      } catch (err) {
        thrownValues.push(err);
      }
      await new Promise(resolve => { setTimeout(resolve, 0); });
      const errors = JSON.parse(inspect({ format: 'json' })).errors.map(item => item.message);
      process.stdout.write(JSON.stringify({ laterRuns, same: thrownValues.length > 0 && thrownValues.every(value => value === proxy), errors }));
    `);
    assert.deepEqual(JSON.parse(output), { laterRuns: 2, same: true, errors: ['[object Object]'] });
  });

  it('keeps reporting the graph when a binding or effect reads a signal with no inspect accessors', () => {
    const output = runFresh(`
      import { JSDOM } from 'jsdom';
      const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
      for (const name of ['window', 'document', 'Node', 'Element', 'HTMLElement', 'Comment', 'Text', 'DocumentFragment', 'MutationObserver']) {
        globalThis[name] = name === 'window' ? dom.window : dom.window[name];
      }
      const { applyPendingReactiveUpdates, effect, signal, t } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      // A signal from an older runtime copy shares the reactive state but has no inspect accessors.
      const older = Object.assign(signal('a'), { _inspectMeta: undefined, _inspectRead: undefined });
      document.body.append(t.div(older).toElement());
      const reader = effect(function readsOlder() { older.get(); });
      older.set('b');
      applyPendingReactiveUpdates();
      const data = JSON.parse(inspect({ format: 'json' }));
      process.stdout.write(JSON.stringify({
        text: document.body.textContent,
        error: data.error ?? null,
        effects: data.counts.effects,
        noDeps: data.noDependencies.map(item => item.label),
        entity: inspect(reader).split('\\n')[0],
        why: inspect.why(reader).includes('failed'),
        bindingWhy: inspect.why(document.body.firstChild),
      }));
      process.exit(0);
    `);
    const result = JSON.parse(output);
    assert.equal(result.text, 'b');
    assert.equal(result.error, null);
    assert.equal(result.effects, 1);
    assert.deepEqual(result.noDeps, []);
    assert.match(result.entity, /^effect#\d+ "readsOlder"/);
    assert.equal(result.why, false);
    assert.doesNotMatch(result.bindingWhy, /reads no signal/);
    assert.match(result.bindingWhy, /is bound to a signal that inspect does not track/);
  });

  it('records an error whose stack getter throws and lets the flush run the next effect', () => {
    const output = runFresh(`
      const { applyPendingReactiveUpdates, effect, signal } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      console.error = () => {};
      // The effect's own error is rethrown on a microtask, so it surfaces as uncaught. Any other
      // error that surfaces, such as one from reading the stack, is kept and fails the test.
      const surfaced = [];
      process.on('uncaughtException', err => { surfaced.push(err.message); });
      const source = signal(0, 'stackGetterSource');
      let laterRuns = 0;
      effect(function stackGetterThrower() {
        if (source.get() > 0) {
          const err = new Error('first');
          Object.defineProperty(err, 'stack', {
            get() {
              throw new Error('stack getter');
            },
          });
          throw err;
        }
      });
      effect(() => {
        source.get();
        laterRuns++;
      });
      inspect();
      source.set(1);
      let thrown;
      try {
        applyPendingReactiveUpdates();
      } catch (err) {
        thrown = err.message;
      }
      await new Promise(resolve => { setTimeout(resolve, 0); });
      const errors = JSON.parse(inspect({ format: 'json' })).errors;
      process.stdout.write(JSON.stringify({ laterRuns, thrown: thrown ?? null, surfaced, errors }));
      process.exit(0);
    `);
    const { laterRuns, thrown, surfaced, errors } = JSON.parse(output);
    assert.equal(laterRuns, 2, 'the effect queued after the failing one ran');
    assert.equal(thrown, null);
    assert.deepEqual(surfaced, ['first']);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].label, 'stackGetterThrower');
    assert.equal(errors[0].message, 'Error: first');
    assert.match(errors[0].source, /^\[eval1\]:\d+:\d+$/);
    // The stack could not be read, so the error names no line of its own.
    assert.equal(errors[0].at, null);
  });

  it('loads and formats a Blob shim that defines size on each instance', () => {
    const output = runFresh(`
      globalThis.Blob = class Blob {
        constructor() {
          Object.defineProperty(this, 'size', { value: 3, enumerable: true });
        }
      };
      const { signal } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      const held = signal(new Blob(), 'shimmedBlob');
      process.stdout.write(inspect(held));
    `);
    // The shim's size getter is its own, so the Blob is shown as the plain object it is.
    assert.match(output, /^signal#\d+ "shimmedBlob" \S+:\d+:\d+\n {2}value {2}\{ size: 3 \}\n/);
  });
});
