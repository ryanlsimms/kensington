// Run with KENSINGTON_INSPECT=1 (see the test-inspect script).
//
// Correctness property. Calling inspect() in any form must not change the reactive graph.
// No run counts move, no subscriber sets change, nothing leaves or joins the scheduler
// queue, and a sleeping computed stays asleep.
// Named function expressions give effects and computeds the labels these tests assert on.
/* eslint-disable prefer-arrow-callback */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { applyPendingReactiveUpdates, computed, effect, Kensington, signal } from 'kensington';
import { inspect } from 'kensington/inspect';
import { _internalComputed } from 'kensington/reactive';

import { subscriberIds } from '../../esm/lib/inspect/entities.js';
import { errorText } from '../../esm/lib/inspect/shared.js';
import { _peek } from '../../esm/lib/reactive/signal.js';
import { runFresh } from './helpers/inspect.js';

// Holds a value in a signal and returns what inspect prints for it.
function inspectHeld(value) {
  const held = signal(null);
  held.set(value);
  return inspect(held);
}

function inspectEveryWay(targets) {
  inspect();
  inspect({ kind: 'signal', limit: 0 });
  inspect({ kind: 'computed', limit: 0 });
  inspect({ kind: 'effect', limit: 0 });
  inspect({ kind: 'unused', limit: 0 });
  inspect({ sort: 'time' });
  inspect('observational');
  for (const target of targets) {
    inspect(target);
  }
}

describe('inspect is observational', () => {
  it('skips array and row accessors while recording and formatting signals', () => {
    let reads = 0;
    function read() { reads++; return 2; }
    const array = [];
    Object.defineProperty(array, 0, { get: read });
    const sig = signal(array, 'arrayWithAccessor');
    sig.set(array);
    inspect(sig);
    computed(() => array).get();
    const result = Object.defineProperty({}, 'then', { get: read });
    computed(() => result).get();
    const collection = new Map([['key', 1]]);
    Object.defineProperty(collection, 'size', { get: read });
    Object.defineProperty(collection, Symbol.iterator, { get: read });
    const collectionSignal = signal(collection);
    collectionSignal.set(collection);
    inspect(collectionSignal);
    const row = Object.defineProperty({}, 'extra', { get: read, enumerable: true });
    row.id = 1;
    signal([row]).mapWithKey('id', item => item.id).get();
    assert.equal(reads, 0);
  });

  it('does not run, wake, subscribe, or flush anything', () => {
    const source = signal(1, 'observationalSource');
    let computedRuns = 0;
    let sleepyRuns = 0;
    let effectRuns = 0;
    let pausedRuns = 0;

    const live = computed(function observationalLive() {
      computedRuns++;
      return source.get() * 2;
    });
    const sleepy = computed(function observationalSleepy() {
      sleepyRuns++;
      return source.get() * 3;
    });
    const active = effect(function observationalActive() {
      effectRuns++;
      live.get();
    });
    const paused = effect(function observationalPaused() {
      pausedRuns++;
      source.get();
    });
    const stopped = effect(function observationalStopped() { source.get(); });
    const waker = effect(() => { sleepy.get(); });

    paused.pause();
    stopped.stop();
    waker.stop();
    applyPendingReactiveUpdates();

    // Leave work queued. source changed, so `active` is pending and `sleepy` is stale.
    source.set(2);

    const before = {
      computedRuns,
      sleepyRuns,
      effectRuns,
      pausedRuns,
      sourceSubs: subscriberIds(source),
      liveSubs: subscriberIds(live),
      sleepySubs: subscriberIds(sleepy),
      sleepyPeek: _peek(sleepy),
    };
    assert.deepStrictEqual(before.sleepyPeek, { value: 3, stale: 'sleeping' });

    const targets = [source, live, sleepy, active, paused, stopped];
    inspectEveryWay(targets);
    inspectEveryWay(targets);

    assert.equal(computedRuns, before.computedRuns);
    assert.equal(sleepyRuns, before.sleepyRuns);
    assert.equal(effectRuns, before.effectRuns);
    assert.equal(pausedRuns, before.pausedRuns);
    assert.deepStrictEqual(subscriberIds(source), before.sourceSubs);
    assert.deepStrictEqual(subscriberIds(live), before.liveSubs);
    assert.deepStrictEqual(subscriberIds(sleepy), before.sleepySubs);
    assert.deepStrictEqual(_peek(sleepy), before.sleepyPeek);

    // The queued effect is still queued, and still runs exactly once when applied.
    assert.match(inspect(), /pending \(1\)\n {2}user effect#\d+ "observationalActive"/);
    applyPendingReactiveUpdates();
    assert.equal(effectRuns, before.effectRuns + 1);
    assert.equal(pausedRuns, before.pausedRuns);
    assert.equal(sleepyRuns, before.sleepyRuns);

    active.stop();
    paused.stop();
  });

  it('reports a coalesced computed with a queued update as pending without running it', () => {
    const source = signal(1);
    let runs = 0;
    const coalesced = _internalComputed(() => {
      runs++;
      return source.get() + 1;
    }, { coalesce: true });
    // A coalesced update is queued while notifications are in flight. Inspect from inside
    // a subscriber that runs during that window.
    let seen;
    let seenText;
    const probe = computed(() => {
      source.get();
      seen = _peek(coalesced);
      inspect();
      seenText = inspect(coalesced);
      return null;
    });
    const keepProbe = effect(() => { probe.get(); });
    const keepCoalesced = effect(() => { coalesced.get(); });
    applyPendingReactiveUpdates();
    const runsBefore = runs;

    source.set(2);
    // The probe ran inside the notification window, while the coalesced update was queued.
    assert.deepStrictEqual(seen, { value: 2, stale: 'pending' });
    assert.match(seenText, /\n {2}value {2}2\n {2}stale {2}update pending, value may be out of date\n/);
    applyPendingReactiveUpdates();
    assert.equal(runs, runsBefore + 1);
    assert.deepStrictEqual(_peek(coalesced), { value: 3, stale: false });

    keepProbe.stop();
    keepCoalesced.stop();
  });

  it('does not run attribute getters when it records where a tag was created', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    for (const wrap of [value => value, signal]) {
      let reads = 0;
      const aria = wrap({ get label() { reads++; return 'Close'; } });
      const button = tt.button({ aria });
      assert.equal(button.toString(), '<button aria-label="Close"></button>');
      assert.equal(reads, 1);
    }
  });
  it('never throws into app code or runs traps for a signal that holds a Proxy', () => {
    const { proxy: revoked, revoke } = Proxy.revocable({}, {});
    revoke();
    let trapCalls = 0;
    const guarded = new Proxy({ a: 1 }, {
      get(target, key) {
        trapCalls++;
        return Reflect.get(target, key);
      },
      ownKeys() {
        trapCalls++;
        throw new Error('ownKeys not allowed');
      },
      getPrototypeOf() {
        trapCalls++;
        return Object.prototype;
      },
    });
    const kept = signal(revoked, 'observationalRevoked');
    const later = signal(null, 'observationalGuarded');
    later.set(guarded);
    later.set(guarded);
    kept.set(revoked);
    const passed = computed(function observationalProxyComputed() {
      return later.get();
    });
    assert.equal(computed(() => revoked).get(), revoked);
    const handle = effect(() => { passed.get(); kept.get(); });
    applyPendingReactiveUpdates();
    inspectEveryWay([kept, later, passed]);
    inspect({ format: 'json' });
    inspect.why(later);
    assert.equal(trapCalls, 0);
    assert.match(inspect(later), /Proxy/);
    handle.stop();
  });

  it('answers options read through a throwing getter with text instead of throwing', () => {
    const target = signal(0, 'throwingOptionTarget');
    const format = { get format() { throw new Error('format getter failed'); } };
    const limit = { get limit() { throw new Error('limit getter failed'); } };
    const tag = { get _isKensingtonTag() { throw new Error('tag getter failed'); } };
    assert.equal(inspect(format), 'inspect: failed to read the options. format getter failed');
    assert.equal(inspect.why(target, limit), 'inspect: failed to read the options. limit getter failed');
    assert.equal(inspect('throwingOptionTarget', limit), 'inspect: failed to read the options. limit getter failed');
    assert.equal(inspect.why(tag), 'inspect: failed to read the options. tag getter failed');
  });

  it('reads an Error without running its getters or toString', () => {
    let reads = 0;
    function read() { reads++; return 'from getter'; }
    const ownGetter = new Error('kept');
    Object.defineProperty(ownGetter, 'message', { get: read });
    class NamedError extends Error {
      get name() { return read(); }
    }
    const withToString = new Error('kept');
    withToString.message = { toString: read };
    assert.match(inspectHeld(ownGetter), /value {2}\[Error\]/);
    assert.match(inspectHeld(new NamedError('kept')), /value {2}\[NamedError: kept\]/);
    assert.match(inspectHeld(withToString), /value {2}\[Error\]/);
    assert.equal(errorText(ownGetter), 'Error');
    assert.equal(errorText(new NamedError('kept')), 'NamedError: kept');
    assert.equal(errorText({ toString: read }), '[object Object]');
    assert.equal(reads, 0);
    assert.match(inspectHeld(new TypeError('boom')), /value {2}\[TypeError: boom\]/);
    assert.equal(errorText(new TypeError('boom')), 'TypeError: boom');
  });

  it('reads a Date through the built-in methods', () => {
    let calls = 0;
    function call() { calls++; return 0; }
    const own = new Date(0);
    own.getTime = call;
    own.toISOString = call;
    class OverriddenDate extends Date {
      getTime() { return call(); }
      toISOString() { return call(); }
    }
    assert.match(inspectHeld(own), /value {2}1970-01-01T00:00:00\.000Z/);
    assert.match(inspectHeld(new OverriddenDate(0)), /value {2}1970-01-01T00:00:00\.000Z/);
    assert.equal(calls, 0);
    assert.match(inspectHeld(new Date(NaN)), /value {2}\[Date invalid\]/);
  });

  it('reads typed arrays, views, buffers, and blobs through the built-in accessors', () => {
    let reads = 0;
    function read() { reads++; return 99; }
    class Bytes extends Uint8Array {
      get byteLength() { return read(); }
    }
    class NamedBytes extends Uint8Array {
      static get name() { return read(); }
    }
    const ownConstructor = new Uint8Array(2);
    Object.defineProperty(ownConstructor, 'constructor', { get: read });
    class View extends DataView {
      get byteLength() { return read(); }
    }
    class ByteBuffer extends ArrayBuffer {
      get byteLength() { return read(); }
    }
    class Data extends Blob {
      get size() { return read(); }
    }
    assert.match(inspectHeld(new Bytes(2)), /value {2}\[Bytes\(2\)\]/);
    assert.match(inspectHeld(new NamedBytes(1)), /value {2}\[Uint8Array\(1\)\]/);
    assert.match(inspectHeld(ownConstructor), /value {2}\[Uint8Array\(2\)\]/);
    assert.match(inspectHeld(new View(new ArrayBuffer(4))), /value {2}\[View\(4\)\]/);
    assert.match(inspectHeld(new ByteBuffer(4)), /value {2}\[ArrayBuffer\(4\)\]/);
    assert.match(inspectHeld(new Data(['ab'])), /value {2}\[Data\(2\)\]/);
    assert.equal(reads, 0);
    assert.match(inspectHeld(new Float64Array(3)), /value {2}\[Float64Array\(24\)\]/);
    assert.match(inspectHeld(new File(['abc'], 'a.txt')), /value {2}\[File\(3\)\]/);
  });

  it('reads back a bound property only through the platform, so a caller gains no dependency', () => {
    const output = runFresh(`
      import { JSDOM } from 'jsdom';
      const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
      for (const name of ['window', 'document', 'Node', 'Element', 'HTMLElement', 'Comment', 'Text', 'DocumentFragment',
        'MutationObserver', 'Event', 'CustomEvent', 'customElements', 'ShadowRoot']) {
        globalThis[name] = name === 'window' ? dom.window : dom.window[name];
      }
      const { applyPendingReactiveUpdates, effect, Kensington, signal, t } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      const { readBack } = await import('../../esm/lib/inspect/hook.js');
      const backing = signal('a', 'observedBacking');
      let getterCalls = 0;
      customElements.define('observed-widget', class extends HTMLElement {
        stored = 0;
        get size() { getterCalls++; return backing.get(); }
        set size(value) { this.stored = value; }
      });
      const k = new Kensington();
      const widget = k.createCustomTag('observed-widget')({ prop: { size: signal(1, 'observedSize') } }).toElement();
      const input = t.input({ prop: { value: signal('hello', 'observedValue') } }).toElement();
      document.body.append(widget, input);
      applyPendingReactiveUpdates();
      let runs = 0;
      effect(function observedCaller() {
        runs++;
        inspect();
        inspect.why(widget);
        inspect.checkpoint();
      });
      applyPendingReactiveUpdates();
      backing.set('b');
      applyPendingReactiveUpdates();
      const read = target => readBack({ elementRef: new WeakRef(target), target: 'prop:' + target.dataset.prop });
      widget.dataset.prop = 'size';
      input.dataset.prop = 'value';
      const field = document.createElement('observed-widget');
      field.dataset.prop = 'stored';
      field.stored = 5;
      input.value = 'typed';
      process.stdout.write(JSON.stringify({ runs, getterCalls, widget: read(widget), input: read(input), field: read(field) }));
    `);
    const result = JSON.parse(output.slice(output.indexOf('{')));
    assert.equal(result.runs, 1);
    assert.equal(result.getterCalls, 0);
    assert.equal(result.widget, undefined);
    assert.deepEqual(result.input, { value: 'typed' });
    assert.deepEqual(result.field, { value: 5 });
  });

  it('reads back attributes, text, and element names without running methods an element overrides', () => {
    const output = runFresh(`
      import { JSDOM } from 'jsdom';
      const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
      for (const name of ['window', 'document', 'Node', 'Element', 'HTMLElement', 'Comment', 'Text', 'DocumentFragment',
        'MutationObserver', 'Event', 'CustomEvent', 'customElements', 'ShadowRoot']) {
        globalThis[name] = name === 'window' ? dom.window : dom.window[name];
      }
      const { applyPendingReactiveUpdates, Kensington, signal } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      const { readBack } = await import('../../esm/lib/inspect/hook.js');
      // The renderer itself calls getAttribute, with inspect off too. Only calls from inspect count.
      const calls = [];
      function note(name) {
        if (new Error().stack.includes('/lib/inspect/')) {
          calls.push(name);
        }
      }
      customElements.define('loud-widget', class extends HTMLElement {
        getAttribute(name) { note('getAttribute'); return super.getAttribute(name); }
        get textContent() { note('textContent'); return 'app text'; }
        get id() { note('id'); return 'app-id'; }
        get localName() { note('localName'); return 'app-name'; }
      });
      const k = new Kensington();
      const title = signal('a', 'loudTitle');
      const widget = k.createCustomTag('loud-widget')({ title, class: 'card' }).toElement();
      document.body.append(widget);
      applyPendingReactiveUpdates();
      title.set('b');
      applyPendingReactiveUpdates();
      const text = inspect({ kind: 'binding' });
      inspect.why(widget);
      const back = readBack({ elementRef: new WeakRef(widget), target: 'title' });
      process.stdout.write(JSON.stringify({ calls, back, named: /loud-widget\\.card \\[title\\]/.test(text) }));
    `);
    const result = JSON.parse(output.slice(output.indexOf('{')));
    assert.deepEqual(result, { calls: [], back: { value: 'b' }, named: true });
  });

  it('reports an element adopted from another window as unknown, never as a wrong value', () => {
    const output = runFresh(`
      import { JSDOM } from 'jsdom';
      const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
      const other = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
      for (const name of ['window', 'document', 'Node', 'Element', 'HTMLElement', 'Comment', 'Text', 'DocumentFragment',
        'MutationObserver', 'Event', 'CustomEvent', 'customElements', 'ShadowRoot']) {
        globalThis[name] = name === 'window' ? dom.window : dom.window[name];
      }
      const { applyPendingReactiveUpdates, signal, t } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      const { readBack } = await import('../../esm/lib/inspect/hook.js');
      const title = signal('before', 'adoptedTitle');
      const local = t.div({ title, class: 'local' }).toElement();
      const adopted = t.div({ title, class: 'adopted' }).toElement();
      document.body.append(local);
      other.window.document.body.append(other.window.document.adoptNode(adopted));
      title.set('after');
      applyPendingReactiveUpdates();
      const read = element => readBack({ elementRef: new WeakRef(element), target: 'title' });
      process.stdout.write(JSON.stringify({
        attribute: adopted.getAttribute('title'),
        local: read(local),
        adopted: read(adopted) ?? null,
        mismatches: JSON.parse(inspect({ format: 'json' })).pageMismatches.length,
      }));
    `);
    // The adopted element keeps its first window's classes, which inspect does not match against
    // this window, so its readback is unknown. Unknown never counts as a page mismatch.
    const result = JSON.parse(output.slice(output.indexOf('{')));
    assert.deepEqual(result, { attribute: 'after', local: { value: 'after' }, adopted: null, mismatches: 0 });
  });

  it('finds the page root of an element without running a getRootNode it overrides', () => {
    const output = runFresh(`
      import { JSDOM } from 'jsdom';
      const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
      for (const name of ['window', 'document', 'Node', 'Element', 'HTMLElement', 'Comment', 'Text', 'DocumentFragment',
        'MutationObserver', 'Event', 'CustomEvent', 'customElements', 'ShadowRoot']) {
        globalThis[name] = name === 'window' ? dom.window : dom.window[name];
      }
      const { applyPendingReactiveUpdates, signal, t } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      const title = signal('a', 'rootTitle');
      const element = t.div({ title, class: 'rooted' }).toElement();
      document.body.append(element);
      applyPendingReactiveUpdates();
      inspect();
      let calls = 0;
      element.getRootNode = () => { calls++; throw new Error('getRootNode override'); };
      element.matches = () => { calls++; throw new Error('matches override'); };
      title.set('b');
      applyPendingReactiveUpdates();
      const data = JSON.parse(inspect({ format: 'json' }));
      const listed = inspect({ selector: '.rooted' });
      process.stdout.write(JSON.stringify({
        connected: element.isConnected,
        calls,
        leaks: data.leaks.length,
        detached: inspect({ kind: 'binding' }).includes('(detached)'),
        listed: /div\\.rooted \\[title\\]/.test(listed),
      }));
    `);
    const result = JSON.parse(output.slice(output.indexOf('{')));
    assert.deepEqual(result, { connected: true, calls: 0, leaks: 0, detached: false, listed: true });
  });

  it('names a Promise, WeakMap, or WeakSet without running a constructor getter', () => {
    let reads = 0;
    function read() { reads++; return Object; }
    const values = [Promise.resolve(), new WeakMap(), new WeakSet()];
    for (const value of values) {
      Object.defineProperty(value, 'constructor', { get: read });
    }
    assert.match(inspectHeld(values[0]), /value {2}\[Promise\]/);
    assert.match(inspectHeld(values[1]), /value {2}\[WeakMap\]/);
    assert.match(inspectHeld(values[2]), /value {2}\[WeakSet\]/);
    assert.equal(reads, 0);
  });
});
