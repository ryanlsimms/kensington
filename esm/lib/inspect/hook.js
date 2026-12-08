import { getSharedReactiveState, peekSharedReactiveState } from '../reactive/shared-state.js';
import {
  ACTIVE_PARAM,
  ALLOW_FLAG,
  collectionSize,
  dataProperty,
  DEFAULT_BRIDGE_PORT,
  ELEMENT_NODE,
  entityName,
  errorText,
  GLOBAL_NAME,
  isErrorObject,
  isLocalHostName,
  isPlumbing,
  isProxyValue,
  keptText,
  metaOf,
  metaOfSignal,
  PORT_PARAM,
  stackOf,
  TEXT_NODE,
  WARNING_PREFIX,
} from './shared.js';
import { noteInternalClass, parseSource } from './source.js';

// Recording side of kensington/inspect. The reactive core calls into this module, from signal.js,
// lifecycle.js, map-with-key.js, and warnings.js, the hydration and custom element property code
// in render/, the comment, content, and literal tag classes, and the live client and state. Every
// entry point returns immediately unless inspect is active, and the slim build swaps this file for
// a stub of no-op exports.
//
// Activation is decided once, when the first copy of this module loads.
// - Node turns on when KENSINGTON_INSPECT=1 is set before kensington is first imported.
// - A browser tab turns on with ?__kensington_inspect__=1 in the URL and off with =0. The
//   state is kept in sessionStorage so later reloads in the same tab stay on. An optional
//   ?__kensington_inspect_port__=N names the port of the kensington-inspect bridge.

// How many warnings are kept. The oldest is dropped when another arrives.
export const WARNING_LIMIT = 50;
// How many signals one effect's writes are remembered for, so inspect can find cycles.
const MAX_WRITES = 20;
// The last few set() calls on each signal, with the line that made them, so a reader can see
// what changed a value and in what order across signals.
export const RECENT_SETS = 3;
// Bindings and tag effects stopped while their element was out of the page. Kept until the
// element is collected, so a summary can say when the same element came back.
const STOPPED_ON_PAGE_LIMIT = 50;
// A runaway is RATE_BATCH events of one kind on one entity inside RATE_WINDOW_MS. The clock
// is only read once per batch, so counting costs one comparison per event.
export const RATE_BATCH = 256;
const RATE_WINDOW_MS = 1000;
// This many writes to one signal in one tick are reported as several writers in one action.
export const REPEATED_IN_TICK = 3;

function readParams() {
  try {
    const search = globalThis.location?.search;
    return typeof search === 'string' ? new URLSearchParams(search) : null;
  } catch {
    return null;
  }
}

function readStorage() {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

// Whether a hostname, or this page's own when none is given, is a local development host.
// ALLOW_FLAG lets a page opt in on any other host, for example on a staging site. Without it,
// the URL param and the remembered tab flag are ignored everywhere except a local host.
export function isLocalHost(hostname) {
  try {
    return isLocalHostName(String(hostname ?? globalThis.location?.hostname ?? ''));
  } catch {
    return false;
  }
}

function browserActivationAllowed() {
  try {
    return isLocalHost() || globalThis[ALLOW_FLAG] === true;
  } catch {
    return false;
  }
}

function parsePort(value) {
  const port = Number(value);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : undefined;
}

// Writes a console warning. A missing or locked-down console is never an error.
export function warn(message) {
  try {
    globalThis.console?.warn?.(message);
  } catch {
    // A missing or locked-down console must never break import.
  }
}

function warnIgnored() {
  warn(
    `${WARNING_PREFIX} inspect was requested by the URL but ignored because this host is not local. `
    + 'Local hosts are localhost, 127.0.0.1, [::1], and names ending in .localhost or .test. '
    + `Set globalThis.${ALLOW_FLAG} = true before kensington loads to allow it here. `
    + 'The kensington-inspect bridge still accepts local pages only, '
    + 'so call __kensington_inspect__() in the page instead. '
    + 'Inspect is meant for development only.',
  );
}

// KENSINGTON_INSPECT_QUIET=1 in the environment, or globalThis.__kensington_inspect_quiet__ = true
// before kensington loads, silences the notice that inspect is on and the module check, for
// example in a test run that turns inspect on for every file.
const QUIET_FLAG = '__kensington_inspect_quiet__';

function inspectQuiet() {
  try {
    return globalThis[QUIET_FLAG] === true || globalThis.process?.env?.KENSINGTON_INSPECT_QUIET === '1';
  } catch {
    return false;
  }
}

/**
 * True in Node, Bun, or Deno, even with a DOM such as happy-dom or jsdom installed as globals.
 * @returns {boolean}
 */
export function inNodeProcess() {
  try {
    const { process } = globalThis;
    return typeof process?.versions?.node === 'string' && typeof process.getBuiltinModule === 'function';
  } catch {
    return false;
  }
}

function warnActive() {
  if (inspectQuiet()) {
    return;
  }
  let fromEnvironment = false;
  try {
    fromEnvironment = globalThis.process?.env?.KENSINGTON_INSPECT === '1';
  } catch {
    // A locked-down process object reads as the browser case.
  }
  const intro = 'Kensington inspect is ON. It slows rendering and records every signal, '
    + 'so it is meant for development only.';
  const off = fromEnvironment
    ? 'If this is production, remove KENSINGTON_INSPECT from the environment.'
    : `This tab keeps it on across reloads. Reload with ?${ACTIVE_PARAM}=0 in the URL to turn it off.`;
  warn(`${intro} ${off}`);
}

// Returns { active, port }. Every read is guarded because sandboxed iframes and strict
// privacy settings can throw on location or sessionStorage access.
function detectActivation() {
  try {
    if (globalThis.process?.env?.KENSINGTON_INSPECT === '1') {
      return { active: true, port: parsePort(globalThis.process.env.KENSINGTON_INSPECT_PORT) ?? DEFAULT_BRIDGE_PORT };
    }
  } catch {
    // Fall through to the browser rules.
  }
  const params = readParams();
  if (params === null) {
    return { active: false, port: DEFAULT_BRIDGE_PORT };
  }
  const flag = params.get(ACTIVE_PARAM);
  if (!browserActivationAllowed()) {
    if (flag === '1') {
      warnIgnored();
    }
    return { active: false, port: DEFAULT_BRIDGE_PORT };
  }
  const storage = readStorage();
  try {
    if (flag === '1') {
      const port = parsePort(params.get(PORT_PARAM));
      storage?.setItem(ACTIVE_PARAM, '1');
      if (port === undefined) {
        storage?.removeItem(PORT_PARAM);
      } else {
        storage?.setItem(PORT_PARAM, String(port));
      }
      return { active: true, port: port ?? DEFAULT_BRIDGE_PORT };
    }
    if (flag === '0') {
      storage?.removeItem(ACTIVE_PARAM);
      storage?.removeItem(PORT_PARAM);
      return { active: false, port: DEFAULT_BRIDGE_PORT };
    }
    if (storage?.getItem(ACTIVE_PARAM) === '1') {
      return { active: true, port: parsePort(storage.getItem(PORT_PARAM)) ?? DEFAULT_BRIDGE_PORT };
    }
  } catch {
    // A storage write can throw (quota, privacy mode). The URL param still applies to this load.
    return { active: flag === '1', port: parsePort(params.get(PORT_PARAM)) ?? DEFAULT_BRIDGE_PORT };
  }
  return { active: false, port: DEFAULT_BRIDGE_PORT };
}

// True while inspect reads the clock itself, and 'once' for the read the runtime makes right after
// recording a warning. Neither is an app run's read. See clockWrapper.
let ownClock = false;

export function inspectNow() {
  ownClock = true;
  try {
    return globalThis.performance ? globalThis.performance.now() : Date.now();
  } finally {
    ownClock = false;
  }
}

// The baseline that change numbers are measured from before the first summary. It is empty, so
// every entity's change equals its lifetime total. Every later baseline starts from this shape.
function initialBaseline() {
  return {
    tick: 0,
    counts: { signals: 0, computeds: 0, effects: 0, bindings: 0 },
    entities: new Map(),
    detached: new Set(),
    // The same fields as every baseline captureBaseline makes, so readers need no guards.
    connected: new Set(),
    watched: new Set(),
    eventSeq: 0,
    writeSeq: 0,
    stopSeq: 0,
    hydrationSeq: 0,
    // Every entity is made in the window since load.
    lastId: 0,
    at: inspectNow(),
    held: new Map(),
    // The most writes to each signal in one tick since this baseline. See notePerTick.
    repeated: new Map(),
    grew: { effects: false, bindings: false },
    grewSites: { effects: new Set(), bindings: new Set() },
    activation: true,
  };
}

// Shared across runtime copies so a separately loaded bundle sees the same registry.
// The registry holds WeakRefs to signals and effect run functions. Dead refs are pruned by
// inspect() calls, and by addToRegistry() whenever the registry has grown enough since the last prune,
// so construction never touches a FinalizationRegistry.
export const inspectState = getSharedReactiveState('inspect:v1', () => {
  const { active, port } = detectActivation();
  // Beside the slim build this copy only reads, and the slim core records nothing.
  if (active && peekSharedReactiveState('inspect:slim-core') !== true) {
    warnActive();
  }
  return {
    active,
    port,
    nextId: 0,
    tick: 0,
    registry: new Set(),
    warnings: [],
    // Counts every set() on any signal or computed. Orders writes across signals.
    writeSeq: 0,
    // Counts warnings and errors, so a summary can say which arrived since its baseline.
    eventSeq: 0,
    // Orders runs, which write numbers cannot, since a run may write nothing.
    runSeq: 0,
    // Counts stops after an error, so a summary can tell whether one happened in its window.
    stopSeq: 0,
    // Counts hydrations, so a summary can list those since its baseline.
    hydrationSeq: 0,
    stoppedWithElement: [],
    // Intervals and window or document listeners that are still active. See watchHeld.
    held: new Set(),
    // The run that scheduled the callback running now, if any. See watchAsyncOrigins.
    asyncOrigin: undefined,
    // Until the first summary, "since the last summary" means "since load". An empty
    // baseline makes every entity's change equal its lifetime total.
    baseline: active ? initialBaseline() : null,
    checkpoints: active ? new Map() : undefined,
    checkpointSequence: 0,
  };
});

// The reactive runtime's shared state, which signal.js hands over at load. The hook reads the
// running effect and computed from it, so a call site never reads them only to pass them here.
let reactiveState;

// The meta of the effect or computed that is currently running.
function runningMeta() {
  return reactiveState?.currentEffect?._inspect;
}

// testdouble.js gives each fake a toString of its own that names it.
function isTestDouble(fn) {
  return Object.hasOwn(fn, 'toString') && typeof fn.toString === 'function' && /^\[test double\b/.test(String(fn.toString()));
}

/**
 * A mock, spy, or stub that records the calls it gets for the test to read. jest and vitest mock
 * functions, sinon spies and stubs, jasmine spies, and testdouble.js fakes.
 * @param {unknown} fn
 * @returns {boolean}
 */
export function isMockFunction(fn) {
  if (typeof fn !== 'function') {
    return false;
  }
  try {
    const { mock, calls } = fn;
    if (fn._isMockFunction === true || (mock !== null && typeof mock === 'object' && Array.isArray(mock.calls))) {
      return true;
    }
    if (fn.isSinonProxy === true) {
      return true;
    }
    if (calls !== null && typeof calls === 'object' && typeof calls.all === 'function' && typeof fn.and === 'object') {
      return true;
    }
    return isTestDouble(fn);
  } catch {
    return false;
  }
}

/**
 * The clock of @sinonjs/fake-timers, which jest and vitest use too, that a fake timer carries.
 * A vitest spy put over such a fake carries it as well. Undefined for any other function.
 * @param {unknown} fn
 * @returns {{ tick: Function } | undefined}
 */
export function fakeClockOf(fn) {
  if (typeof fn !== 'function') {
    return undefined;
  }
  try {
    const { clock } = fn;
    return clock !== null && typeof clock === 'object' && typeof clock.tick === 'function' ? clock : undefined;
  } catch {
    return undefined;
  }
}

const NODE_TIMER_NAMES = [
  'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate',
];

// Node's own node:timers module, or undefined where it cannot be reached.
function nodeTimers() {
  try {
    return globalThis.process?.getBuiltinModule?.('node:timers');
  } catch {
    return undefined;
  }
}

// Node's mock.timers puts bound private methods, such as `bound #createTimer`, on node:timers as
// well as on the globals. An app's own bound private method put on a global, such as a timer
// tracker's, leaves node:timers alone, so it is not taken for a fake. On a Node too old to reach
// node:timers from here, the name alone decides.
function isNodeMockTimer(fn) {
  if (!/^bound #/.test(fn.name)) {
    return false;
  }
  const { process } = globalThis;
  if (typeof process?.getBuiltinModule !== 'function') {
    return typeof process?.versions?.node === 'string' && globalThis.Bun === undefined;
  }
  const timers = nodeTimers();
  return NODE_TIMER_NAMES.some(name => typeof timers?.[name] === 'function' && timers[name].name === fn.name);
}

// Playwright's page.clock puts plain functions over the window's timers and keeps the real ones,
// bound, on globalThis.__pwClock.builtins. Undefined where there is no such clock.
function playwrightBuiltins() {
  try {
    const builtins = globalThis.__pwClock?.builtins;
    if (typeof builtins?.setTimeout === 'function' && typeof builtins.clearTimeout === 'function') {
      return builtins;
    }
  } catch {
    // A page global that throws is no clock of Playwright's.
  }
  return undefined;
}

const NATIVE_SOURCE = /\{\s*\[native code\]\s*\}\s*$/;

// With Playwright's clock installed, its fakes are arrow functions over the clock's api. A wrapper
// another library put over the timers, such as zone.js's or an error monitor's, is a plain
// function, so it is not taken for one. A wrapper inspect put over the fake counts through
// noteFakeWrapper.
function isPlaywrightFake(fn) {
  const clock = globalThis.__pwClock;
  if (clock === null || typeof clock !== 'object' || inspectState.ownTimers?.has(fn) === true) {
    return false;
  }
  if (Object.values(playwrightBuiltins() ?? {}).includes(fn)) {
    return false;
  }
  const source = Function.prototype.toString.call(fn);
  return !NATIVE_SOURCE.test(source) && !Object.hasOwn(fn, 'prototype') && /^(?:async\s*)?(?:\(|[\w$]+\s*=>)/.test(source);
}

/**
 * Whether a timer function belongs to a fake clock, as far as inspect can tell. A fake of
 * @sinonjs/fake-timers, which jest and vitest use too, carries its clock. Node's mock.timers
 * functions are bound private methods that node:timers also holds. Playwright's page.clock keeps
 * the real timers beside its fakes. A jest mock function records its calls. Wrappers inspect put
 * over any of these count too. An arbitrary wrapper over real timers, such as an error monitor's
 * or an app's bound timer tracker, does not.
 * @param {unknown} fn
 * @returns {boolean}
 */
export function isFakeTimer(fn) {
  if (typeof fn !== 'function') {
    return false;
  }
  if (inspectState.fakeTimers?.has(fn) === true) {
    return true;
  }
  try {
    return fakeClockOf(fn) !== undefined || fn._isMockFunction === true || isNodeMockTimer(fn) || isPlaywrightFake(fn);
  } catch {
    return false;
  }
}

// The function under inspect's own timer wrappers, by wrapper. See libraryTimeout.
function noteWrapped(from, to) {
  inspectState.wrappedTimers ??= new WeakMap();
  inspectState.wrappedTimers.set(to, from);
}

// Remembers that a wrapper inspect made calls a fake clock's timer.
function noteFakeWrapper(from, to) {
  if (isFakeTimer(from)) {
    inspectState.fakeTimers ??= new WeakSet();
    inspectState.fakeTimers.add(to);
  }
}

// How many fake clocks deep realTimer looks for the real timer, and how many wrappers deep a walk
// looks past inspect's own timer wrappers. Either walk gives up past its depth.
const FAKE_TIMER_DEPTH = 4;
const WRAPPER_DEPTH = 8;

// The real timer behind a fake one, which @sinonjs/fake-timers keeps on its clock to put back on
// uninstall. Undefined when only a fake is in reach.
function realTimer(fn, name) {
  let current = fn;
  for (let depth = 0; depth < FAKE_TIMER_DEPTH && isFakeTimer(current); depth++) {
    const saved = current.clock?.[`_${name}`];
    if (typeof saved !== 'function' || saved === current) {
      return undefined;
    }
    current = saved;
  }
  return typeof current === 'function' && !isFakeTimer(current) ? current : undefined;
}

// The longest delay setTimeout holds. A longer one fires after 1 ms.
const MAX_TIMER_MS = 2 ** 31 - 1;

// Timers for when every timer in reach belongs to a fake clock installed before kensington loaded,
// as Node's mock.timers installs one. Atomics.waitAsync measures time that no fake clock touches,
// and a MessageChannel runs each callback in a task of its own. The port keeps the process alive
// only while a timer that was not unref'd is pending. Without a SharedArrayBuffer, as in a page that
// is not cross-origin isolated, there is only `soon`, so a wait on a stopped fake clock can still
// end. Undefined where there is no MessageChannel.
function fallbackTimers() {
  try {
    const { MessageChannel: Channel, SharedArrayBuffer: Shared } = globalThis;
    const waitAsync = globalThis.Atomics?.waitAsync;
    if (typeof Channel !== 'function') {
      return undefined;
    }
    const timed = typeof Shared === 'function' && typeof waitAsync === 'function';
    // Taken now, before inspect wraps then(), so the wait is never followed as the app's.
    const { then } = Promise.prototype;
    const cell = timed ? new Int32Array(new Shared(4)) : undefined;
    const { port1, port2 } = new Channel();
    const queue = [];
    let held = 0;
    function hold(change) {
      held += change;
      if (held > 0) {
        port1.ref?.();
      } else {
        port1.unref?.();
      }
    }
    function release(handle) {
      if (handle.held) {
        handle.held = false;
        hold(-1);
      }
    }
    function makeHandle() {
      const handle = { held: true, cancelled: false };
      handle.unref = function unref() {
        release(handle);
        return handle;
      };
      hold(1);
      return handle;
    }
    function post(handle, callback) {
      queue.push(() => {
        release(handle);
        if (!handle.cancelled) {
          callback();
        }
      });
      port2.postMessage(0);
    }
    port1.onmessage = () => {
      queue.shift()?.();
    };
    port1.unref?.();
    function soon(callback) {
      const handle = makeHandle();
      post(handle, callback);
      return handle;
    }
    function clear(handle) {
      if (handle !== null && typeof handle === 'object') {
        handle.cancelled = true;
        release(handle);
      }
    }
    if (!timed) {
      return { soon, clear };
    }
    return {
      soon,
      clear,
      start(callback, ms) {
        const handle = makeHandle();
        // A delay past what a timer holds runs at once, as setTimeout's does.
        const asked = Number(ms) || 0;
        const delay = asked > MAX_TIMER_MS ? 1 : Math.max(1, asked);
        then.call(waitAsync(cell, 0, 0, delay).value, () => {
          post(handle, callback);
        });
        return handle;
      },
    };
  } catch {
    return undefined;
  }
}

// Inspect's own timers, for closing a tick, the module check, the bridge, and inspect.repeat().
// In Node they come from node:timers, which the fake clocks of jest and vitest leave alone.
// Elsewhere they are the globals from when the first copy of this module loaded, before a test
// could install a fake clock. Either way such a fake clock never holds them up. A fake clock that
// was installed before kensington loaded and that also replaced node:timers, as @sinonjs/fake-timers
// and Node's mock.timers do, is looked past. See realTimer. So is the clock of Playwright's
// page.clock installed before the page loaded, through the real timers it keeps. Where only a fake
// is in reach, a browser still gets `soon` from a MessageChannel, so a wait on a stopped fake clock
// ends. Bun's fake timers stop every timer and clock, but not setImmediate.
function loadNativeTimers() {
  let source = globalThis;
  try {
    const timers = nodeTimers();
    if (typeof timers?.setTimeout === 'function' && typeof timers.clearTimeout === 'function') {
      source = timers;
    }
  } catch {
    // No Node builtins here.
  }
  // Only Node's and Bun's own setImmediate is used. In a browser it can only be a polyfill, which
  // a fake clock may replace or which may run late, so a browser closes ticks with a timer.
  const native = source !== globalThis || globalThis.Bun !== undefined;
  if (!native) {
    source = playwrightBuiltins() ?? source;
  }
  const start = realTimer(source.setTimeout, 'setTimeout');
  const clear = realTimer(source.clearTimeout, 'clearTimeout');
  const soon = native ? realTimer(source.setImmediate, 'setImmediate') : undefined;
  const timed = start !== undefined && clear !== undefined;
  if (timed && (soon !== undefined || !native)) {
    return { start, clear, soon };
  }
  const fallback = fallbackTimers();
  if (fallback === undefined) {
    return { start: source.setTimeout, clear: source.clearTimeout, soon: native ? source.setImmediate : undefined };
  }
  if (timed) {
    return { start, clear, soon: soon ?? fallback.soon };
  }
  if (fallback.start !== undefined) {
    return { start: fallback.start, clear: fallback.clear, soon: soon ?? fallback.soon };
  }
  return { start: source.setTimeout, clear: source.clearTimeout, soon: soon ?? fallback.soon };
}

function nativeTimers() {
  inspectState.timers ??= loadNativeTimers();
  return inspectState.timers;
}

/**
 * A timer of inspect's own, which no fake clock holds up and no repeat follows. Returns the
 * handle, or undefined where there are no timers.
 * @param {Function} callback
 * @param {number} ms
 * @returns {unknown}
 */
export function inspectTimeout(callback, ms) {
  try {
    const { start } = nativeTimers();
    return typeof start === 'function' ? start.call(globalThis, callback, ms) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Runs the callback in a task of inspect's own soon after this one, where setImmediate exists, as
 * in Node and Bun. Returns false where it does not. With `unref`, the task never keeps the
 * process alive, so a write in a beforeExit handler does not schedule another turn forever.
 * @param {Function} callback
 * @param {{ unref?: boolean }} [options]
 * @returns {boolean}
 */
export function inspectImmediate(callback, options = {}) {
  try {
    const { soon } = nativeTimers();
    if (typeof soon !== 'function') {
      return false;
    }
    const handle = soon.call(globalThis, callback);
    if (options.unref === true) {
      handle?.unref?.();
    }
    return true;
  } catch {
    return false;
  }
}

// Runs the callback in an unref'd task of inspect's own soon after this one, by setImmediate where
// it exists, else by a timer.
function soonUnref(callback) {
  if (!inspectImmediate(callback, { unref: true })) {
    inspectTimeout(callback, 0)?.unref?.();
  }
}

export function inspectClearTimeout(handle) {
  try {
    const { clear } = nativeTimers();
    if (handle !== undefined && typeof clear === 'function') {
      clear.call(globalThis, handle);
    }
  } catch {
    // A timer that cannot be cleared only fires late and does nothing.
  }
}

// Whether a global timer function is one of inspect's wrappers, rather than the native one or
// a fake clock's, such as sinon's or jest's, installed over inspect's.
export function isOwnTimer(fn) {
  return typeof fn === 'function' && inspectState.ownTimers?.has(fn) === true;
}

// A global timer as it was before anything wrapped it, Node's own from node:timers or the
// browser's native one. A fake clock installed before kensington loaded puts it back when it is
// removed, from under inspect's wrappers.
// A fake clock that was on the globals at load, such as jest's under jest-environment-jsdom,
// keeps the timer it replaced, which may be plain JavaScript, and puts it back when removed. A bound
// function prints as native code too, so one is a base only when it is Node's own.
function isBaseTimer(fn, name) {
  if (isOwnTimer(fn) || isFakeTimer(fn) || isMockFunction(fn)) {
    return false;
  }
  try {
    if (inspectState.loadBases?.has(fn) === true) {
      return true;
    }
    if (nodeTimers()?.[name] === fn) {
      return true;
    }
    return !/^bound /.test(fn.name) && NATIVE_SOURCE.test(Function.prototype.toString.call(fn));
  } catch {
    return false;
  }
}

// A full core says so the first time it records something, so a full build loaded beside the
// slim one is not reported as slim.
function markFullCore() {
  if (inspectState.fullCore !== true) {
    inspectState.fullCore = true;
    getSharedReactiveState('inspect:full-core', () => true);
  }
}

// 'slim' when the page runs only the slim build, whose core records nothing, so a summary would be empty.
export function inspectStatus() {
  if (peekSharedReactiveState('inspect:slim-core') === true && peekSharedReactiveState('inspect:full-core') !== true) {
    return 'slim';
  }
  return inspectState.active ? 'active' : 'off';
}

// Every inspect runtime in this process or page adds itself here. The CommonJS build keeps its
// own registry, so a copy of kensington loaded through require() records into a separate graph
// that this one cannot see.
const RUNTIMES_KEY = Symbol.for('kensington.inspect.runtimes.v1');

// Vite and vitest run ESM source inside a wrapper that also defines module, so their own
// import function is checked first.
export function runtimeFormat() {
  // eslint-disable-next-line camelcase
  if (typeof __vite_ssr_import__ === 'function') {
    return 'esm';
  }
  return typeof module === 'object' && module?.exports ? 'cjs' : 'esm';
}

function registerRuntime() {
  try {
    let list = globalThis[RUNTIMES_KEY];
    if (list === undefined) {
      list = { count: 0, runtimes: [] };
      Object.defineProperty(globalThis, RUNTIMES_KEY, { value: list, configurable: true });
    }
    if (inspectState.runtimeId === undefined) {
      list.count++;
      inspectState.runtimeId = list.count;
      list.runtimes.push({ id: list.count, format: runtimeFormat() });
    }
  } catch {
    // A frozen global. Other runtimes then go unnamed.
  }
}

// Other kensington inspect runtimes in this process or page that do not share this registry,
// such as a CommonJS copy beside the ESM one, as [{ format: 'cjs' }].
export function otherRuntimes() {
  try {
    const list = globalThis[RUNTIMES_KEY];
    if (list === undefined) {
      return [];
    }
    return list.runtimes.filter(entry => entry.id !== inspectState.runtimeId).map(entry => ({ format: entry.format }));
  } catch {
    return [];
  }
}

// True in a browser page, where the self-help text should talk about URL params rather
// than environment variables.
export function inspectInBrowser() {
  try {
    return typeof globalThis.document !== 'undefined' && typeof globalThis.location?.search === 'string';
  } catch {
    return false;
  }
}

// Runs fn with no effect or computed running, and returns what it returns. Inspect reads through
// this, so a read it makes can never subscribe whatever effect or computed called it.
export function withoutTracking(fn) {
  const state = reactiveState;
  if (state === undefined || state === null) {
    return fn();
  }
  const effectBefore = state.currentEffect;
  const computedBefore = state.currentComputed;
  state.currentEffect = null;
  state.currentComputed = null;
  try {
    return fn();
  } finally {
    state.currentEffect = effectBefore;
    state.currentComputed = computedBefore;
  }
}

// signal.js registers its shared state, so warnings can be attributed to the effect or computed
// that is running without warnings.js importing signal.js.
export function setInspectContext(state) {
  reactiveState = state;
}

function labelFromKey(key) {
  if (typeof key === 'string') {
    return key;
  }
  if (typeof key === 'number' || typeof key === 'bigint') {
    return String(key);
  }
  if (typeof key === 'symbol') {
    return key.description ?? '';
  }
  return '';
}

// The typeof a value, with arrays told apart. Array.isArray runs no trap, so a proxied array, as
// Vue and MobX make, is an array too. It throws only for a revoked proxy, which then counts by its
// typeof.
function typeName(value) {
  try {
    return Array.isArray(value) ? 'array' : typeof value;
  } catch {
    return typeof value;
  }
}

// How many entries one snapshot copies in all, and how many levels of nested arrays, plain
// objects, Sets, and Maps it follows.
const SNAPSHOT_LIMIT = 2000;
const SNAPSHOT_DEPTH = 3;

// A value with more entries than a snapshot can take, which is counted before anything is copied.
// Counting a large object's keys is the slow part, so an object found too large once is not
// counted again, as a store's shared index set again and again would be.
const TOO_MANY = Object.freeze([]);
const tooLarge = new WeakSet();

function readEntries(value, limit) {
  if (Array.isArray(value)) {
    if (value.length > limit) {
      return TOO_MANY;
    }
    const entries = [];
    for (let index = 0; index < value.length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, index);
      entries.push(descriptor?.get ?? descriptor?.value);
    }
    return entries;
  }
  if (value instanceof Set) {
    return collectionSize(value) > limit ? TOO_MANY : [...Set.prototype.values.call(value)];
  }
  if (value instanceof Map) {
    if (collectionSize(value) * 2 > limit) {
      return TOO_MANY;
    }
    const entries = [];
    for (const [key, item] of Map.prototype.entries.call(value)) {
      entries.push(key, item);
    }
    return entries;
  }
  if (value === null || typeof value !== 'object') {
    return undefined;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return undefined;
  }
  if (tooLarge.has(value)) {
    return TOO_MANY;
  }
  const keys = Object.keys(value);
  if (keys.length * 2 > limit) {
    if (keys.length * 2 > SNAPSHOT_LIMIT) {
      tooLarge.add(value);
    }
    return TOO_MANY;
  }
  const entries = [];
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    entries.push(key, descriptor?.get === undefined ? descriptor?.value : descriptor.get);
  }
  return entries;
}

// The entries of an array, plain object, Set, or Map, or undefined for any other value. A getter
// is kept as the function and never called, since it can run arbitrary code. A Proxy, or a value
// whose reads throw, counts as unreadable. One with more than `limit` entries gives TOO_MANY.
function entriesOf(value, limit) {
  if (isProxyValue(value)) {
    return undefined;
  }
  try {
    return readEntries(value, limit);
  } catch {
    return undefined;
  }
}

// True for a value that can be held weakly or keyed in a WeakMap, an object or a function.
function isObjectLike(value) {
  return (typeof value === 'object' && value !== null) || typeof value === 'function';
}

// A copy of a container's entries, as a flat array in the order entriesOf gives them. The
// containers inside it are copied too, a few levels deep, under `nested` by entry index. An object
// entry is kept as a WeakRef, so an entry the app removed in place, such as a cleared cache, is not
// kept alive by the copy. Every object is wrapped, so a slot that holds an object is always one of
// these WeakRefs, even when the app's own entry is a WeakRef.
function takeSnapshot(value, depth, budget) {
  const entries = entriesOf(value, budget.left);
  if (entries === undefined || entries === TOO_MANY || entries.length > budget.left) {
    return undefined;
  }
  budget.left -= entries.length;
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (!isObjectLike(entry)) {
      continue;
    }
    const nested = depth > 1 ? takeSnapshot(entry, depth - 1, budget) : undefined;
    if (nested !== undefined) {
      entries.nested ??= new Map();
      entries.nested.set(index, nested);
    }
    entries[index] = new WeakRef(entry);
  }
  return entries;
}

// True when a snapshot's slot no longer matches the entry now. A slot whose object was collected
// differs, since nothing the app holds now can be that object.
function slotDiffers(slot, entry) {
  if (!isObjectLike(slot)) {
    return !Object.is(entry, slot);
  }
  return !isObjectLike(entry) || slot.deref() !== entry;
}

// So the next set or run can tell whether the same object came back with different contents.
// Larger values are not copied.
function shallowSnapshot(value) {
  return takeSnapshot(value, SNAPSHOT_DEPTH, { left: SNAPSHOT_LIMIT });
}

// Whether the entries read from a value now differ from a snapshot of them.
function entriesDiffer(snapshot, current) {
  if (current === undefined || current === TOO_MANY || current.length !== snapshot.length) {
    return true;
  }
  for (let index = 0; index < current.length; index++) {
    if (slotDiffers(snapshot[index], current[index])) {
      return true;
    }
  }
  for (const [index, nested] of snapshot.nested ?? []) {
    if (entriesDiffer(nested, entriesOf(current[index], nested.length))) {
      return true;
    }
  }
  return false;
}

export function snapshotDiffers(snapshot, value) {
  const current = entriesOf(value, snapshot.length);
  return current !== undefined && entriesDiffer(snapshot, current);
}

// True when a signal holds the object it was last set to, and its contents, including Set and Map
// entries and nested arrays and objects a few levels down, changed since then.
export function changedSinceSet(meta, value) {
  return meta?.lastSnapshot !== undefined && snapshotDiffers(meta.lastSnapshot, value);
}

// inspect.repeat() marks every entity, interval, and listener made while a repeat runs with the
// run of the action that made it, or with the repeat's outside mark when other code made it. The
// action's run is followed through its synchronous part, the timers, immediates, microtasks, and
// promise callbacks it starts, the effect runs its writes schedule, and the connected callbacks of
// elements it makes. A mark is { session, run, late }. A late mark is for work a followed callback
// did after the action had settled. See repeat.js.
export function startRepeatSession() {
  const session = { outside: undefined };
  session.outside = { session, run: -1, late: false };
  inspectState.repeatSession = session;
  inspectState.creationMark = undefined;
  return session;
}

export function endRepeatSession(session) {
  if (inspectState.repeatSession === session) {
    inspectState.repeatSession = undefined;
  }
  inspectState.creationMark = undefined;
}

// The marks for one run of the action. `settled` turns true once the action has settled.
export function repeatRunMarks(session, run) {
  const marks = { settled: false, mark: undefined, lateMark: undefined };
  marks.mark = { session, run, late: false, marks };
  marks.lateMark = { session, run, late: true, marks };
  return marks;
}

// Runs fn with a creation mark, and puts the one before back after.
export function withCreationMark(mark, fn) {
  const outer = inspectState.creationMark;
  inspectState.creationMark = mark;
  try {
    return fn();
  } finally {
    inspectState.creationMark = outer;
  }
}

// The mark something made now gets, or undefined when no repeat runs.
function creationMark() {
  const session = inspectState.repeatSession;
  if (session === undefined) {
    return undefined;
  }
  const mark = inspectState.creationMark;
  return mark?.session === session ? mark : session.outside;
}

// The action's mark a callback started now carries, or undefined when the action did not start it.
function followedMark() {
  const mark = inspectState.creationMark;
  return mark !== undefined && mark.run >= 0 && mark.session === inspectState.repeatSession ? mark : undefined;
}

// A callback the action started runs with its run's mark. Once the action has settled it is late.
function markWhenRun(mark) {
  return mark.late || !mark.marks.settled ? mark : mark.marks.lateMark;
}

// How many microtask turns a timer callback's mark lasts after it returns. See keepThroughMicrotasks.
const MICROTASK_TURNS = 32;
// How many microtask turns the action's own mark may last while its promise is pending. Each turn
// queues the next, so other tasks, the repeat's time limit included, wait until the turns run out.
// A promise that waits on a timer or on I/O ends the turns early this way and costs about a
// millisecond.
export const ACTION_TURNS = 10000;
const nativeThen = Promise.prototype.then;
const RESOLVED = Promise.resolve();

// Inspect's own microtasks go through a resolved promise's original then(), so a fake
// queueMicrotask, such as the one sinon installs, never holds them up and a repeat never follows them.
function queueTurn(callback) {
  (inspectState.originalThen ?? nativeThen).call(RESOLVED, callback);
}

// Sets an inspectState key, when one is given, to `value` for up to `turns` microtask turns, then
// clears it unless something else replaced it first. With `waiting`, the turns also end once
// waiting() is false. `ended` is called when the turns end, with true when they ran out while
// waiting() was still true. Returns false, with the key cleared, when no turn could be queued.
function keepForTurns(options = {}) {
  const { key, value, turns, waiting, ended } = options;
  if (key !== undefined) {
    inspectState[key] = value;
  }
  let left = turns;
  function turn() {
    if (key !== undefined && inspectState[key] !== value) {
      return;
    }
    left--;
    const still = waiting === undefined || waiting();
    if (left > 0 && still) {
      queueTurn(turn);
      return;
    }
    if (key !== undefined) {
      inspectState[key] = undefined;
    }
    ended?.(left === 0 && still);
  }
  try {
    queueTurn(turn);
  } catch {
    if (key !== undefined) {
      inspectState[key] = undefined;
    }
    return false;
  }
  return true;
}

// Every microtask that runs right after a task was queued by that task or by its other microtasks,
// so the code after an await that a followed timer resolved is the action's too, as in
// `await new Promise(resolve => setTimeout(resolve, 20))`. The mark stays for a bounded number of
// microtask turns, all inside the same checkpoint, and is gone before the next task starts. With
// `pending`, the action's own promise, the mark stays while pending() is true, up to ACTION_TURNS,
// so an async action keeps its mark through any number of awaits that need no task.
// A followed task of an action whose promise is still pending keeps the mark the same way, so the
// awaits after the action's own timer are the action's too.
export function keepThroughMicrotasks(mark, pending) {
  const marks = mark.marks;
  const waiting = pending ?? (marks?.pending?.() === true ? marks.pending : undefined);
  if (waiting === undefined) {
    return keepForTurns({ key: 'creationMark', value: mark, turns: MICROTASK_TURNS });
  }
  // When the mark runs out of turns while the action's promise is still pending, turns go on
  // without the mark for as long again. No task can run meanwhile, so if the promise settles during
  // them the action was still running microtasks, and what it made after the mark ran out was
  // marked as other code's. A promise still pending after them was waiting for a task.
  function settledInTurns(ranOut) {
    if (!ranOut) {
      marks.ranPastTurns = true;
    }
  }
  function watchRanOut(ranOut) {
    if (ranOut && marks !== undefined) {
      keepForTurns({ turns: ACTION_TURNS, waiting, ended: settledInTurns });
    }
  }
  return keepForTurns({ key: 'creationMark', value: mark, turns: ACTION_TURNS, waiting, ended: watchRanOut });
}

/**
 * Wraps a callback so it runs with the creation mark of the action that started it, or returns it
 * as it is when no repeat runs or the code starting it is not the action's. A task, such as a
 * timer, keeps the mark through the microtasks that follow it. See keepThroughMicrotasks.
 * @param {Function} callback
 * @param {boolean} [task] True for a timer, immediate, or animation frame callback.
 * @returns {Function}
 */
export function followCallback(callback, task = false) {
  if (inspectState.repeatSession === undefined || typeof callback !== 'function') {
    return callback;
  }
  const mark = followedMark();
  if (mark === undefined) {
    return callback;
  }
  return function inspectFollowed(...args) {
    const outer = inspectState.creationMark;
    const now = markWhenRun(mark);
    inspectState.creationMark = now;
    try {
      return callback.apply(this, args);
    } finally {
      if (!task || !keepThroughMicrotasks(now)) {
        inspectState.creationMark = outer;
      }
    }
  };
}

// Clears the mark a followed timer left for its microtasks, for the repeat's own code.
export function clearCreationMark() {
  inspectState.creationMark = undefined;
}

// An effect or binding that a write queues runs later, in a flush. It runs with the mark of the
// code that queued it, so what a run made because the action wrote is the action's. A run the
// action and other code both queued counts as the action's.
export function noteScheduled(run) {
  const meta = run._inspect;
  if (meta === undefined) {
    return;
  }
  if (inspectState.repeatSession !== undefined && (meta.scheduledMark === undefined || meta.scheduledMark === null)) {
    meta.scheduledMark = inspectState.creationMark ?? null;
  }
}

function enterScheduledMark(meta) {
  meta.outerMark = inspectState.creationMark ?? null;
  inspectState.creationMark = meta.scheduledMark ?? undefined;
  meta.scheduledMark = undefined;
}

function leaveScheduledMark(meta) {
  inspectState.creationMark = meta.outerMark ?? undefined;
  meta.outerMark = undefined;
}

// An Error holds the frames it captured, and each frame the object it ran on, until its stack is
// read once and kept as a string. An origin can name an app object that way, such as the signal a
// transform ran on.
function flattenStack(error) {
  try {
    return typeof error?.stack === 'string';
  } catch {
    // A stack getter that throws holds nothing inspect can let go of.
    return false;
  }
}

// The stacks of origins, writes, and other events are read once their task is over, so the handler
// that wrote, and the row it closed over, are not kept alive by the record. A task reads a chunk of
// them, and a burst larger than that is read over the tasks after it. A chunk is at least half of
// what is waiting, so an app that makes more each task than one chunk does not grow the queue.
const FLATTEN_CHUNK = 1000;
let unflattened = [];
let flattenHead = 0;

function flattenPending(limit = Infinity) {
  const end = Math.min(unflattened.length, flattenHead + limit);
  for (; flattenHead < end; flattenHead++) {
    flattenStack(unflattened[flattenHead]);
    unflattened[flattenHead] = undefined;
  }
  if (flattenHead >= unflattened.length) {
    unflattened = [];
    flattenHead = 0;
  }
}

// Reads the next chunk, and comes back in a later task while any are left.
function flattenChunk() {
  if (unflattened.length === 0) {
    return;
  }
  flattenPending(Math.max(FLATTEN_CHUNK, Math.ceil((unflattened.length - flattenHead) / 2)));
  if (unflattened.length > 0) {
    soonUnref(flattenChunk);
  }
}

function flattenLater(error) {
  if (error === undefined) {
    return;
  }
  unflattened.push(error);
  if (unflattened.length === 1) {
    soonUnref(flattenChunk);
  }
}

function flattenMeta(meta) {
  flattenStack(meta.origin);
  flattenStack(meta.stopOrigin?.error);
  flattenStack(meta.noopOrigin);
  flattenStack(meta.lastOutsideOrigin);
  for (const entry of meta.recentSets ?? []) {
    flattenStack(entry.origin);
  }
  for (const entry of meta.asyncStarts ?? []) {
    flattenStack(entry.error);
  }
}

// The rolling baseline and every checkpoint.
function allBaselines() {
  return [inspectState.baseline, ...inspectState.checkpoints.values()];
}

/**
 * Reads every stack inspect still holds as captured frames, so nothing it keeps holds an app object
 * through a frame. Repeat calls it before it collects garbage and counts what is still alive.
 */
export function flattenHeldStacks() {
  flattenPending();
  for (const ref of inspectState.registry) {
    const owner = ref.deref();
    const meta = metaOf(owner);
    if (meta !== undefined) {
      flattenMeta(meta);
    }
  }
  for (const meta of inspectState.retired?.values() ?? []) {
    flattenMeta(meta);
  }
  for (const { meta } of inspectState.stoppedWithElement) {
    flattenMeta(meta);
  }
  for (const meta of inspectState.discarded ?? []) {
    flattenMeta(meta);
  }
  for (const entry of inspectState.held) {
    flattenStack(entry.origin);
  }
}

// The registry size below which addToRegistry never prunes.
const PRUNE_MIN = 1024;
const PRUNE_GROWTH = 0.25;

// Drops the peaks of signals that were collected, other than the discarded ones the summary still
// names. Without this, a page that makes signals and writes each a few times in one task would keep
// one peak, and its setter stacks, for every signal it ever made.
function pruneRepeated(baselines, live) {
  for (const meta of inspectState.discarded ?? []) {
    live.add(meta.id);
  }
  for (const baseline of baselines) {
    for (const id of baseline.repeated.keys()) {
      if (!live.has(id)) {
        baseline.repeated.delete(id);
      }
    }
  }
}

// Drops the refs whose owner was collected. A page or test run that makes and drops many short-lived
// entities without asking inspect for anything would otherwise keep one dead WeakRef for each.
function pruneRegistry() {
  const { registry } = inspectState;
  const baselines = allBaselines().filter(baseline => baseline.repeated.size > 0);
  // The ids still alive, gathered only when a peak may name a signal that is gone.
  const live = baselines.length > 0 ? new Set() : undefined;
  for (const ref of registry) {
    const owner = ref.deref();
    if (owner === undefined) {
      registry.delete(ref);
    } else if (live !== undefined) {
      live.add(metaOf(owner)?.id);
    }
  }
  if (live !== undefined) {
    pruneRepeated(baselines, live);
  }
  // Pruning again only once the registry has grown by a quarter, and by at least PRUNE_MIN, keeps the
  // cost per registration constant.
  inspectState.pruneAt = Math.ceil(registry.size * (1 + PRUNE_GROWTH)) + PRUNE_MIN;
}

function addToRegistry(owner) {
  inspectState.registry.add(new WeakRef(owner));
  if (inspectState.registry.size >= (inspectState.pruneAt ?? PRUNE_MIN)) {
    pruneRegistry();
  }
}

// The signals a computed's run made, so its next run can mark the unkeyed ones as discarded. A
// rerun makes fresh ones in their place, and state set on the old ones is lost.
const MADE_LIMIT = 500;
const DISCARDED_LIMIT = 20;

function noteMade(maker, sig) {
  if (maker === undefined || maker.hidden === true || maker.kind === 'effect' || maker.kind === 'binding') {
    return;
  }
  maker.madeSignals ??= [];
  if (maker.madeSignals.length < MADE_LIMIT) {
    maker.madeSignals.push(new WeakRef(sig));
  }
}

// Marks what the maker's earlier runs made, other than keyed signals, which persist, as discarded by
// this run or stop. One that had been set is kept in a short list, so the summary and why can name
// it after it is collected.
function noteDiscarded(maker) {
  const made = maker.madeSignals;
  if (made === undefined || made.length === 0) {
    return;
  }
  maker.madeSignals = [];
  for (const ref of made) {
    const meta = metaOfSignal(ref.deref());
    // A keyed signal persists across runs, so it stays among what the maker made.
    if (meta?.keyed === true) {
      maker.madeSignals.push(ref);
    }
    if (meta === undefined || meta.keyed === true || meta.discardedBy !== undefined) {
      continue;
    }
    // `made` is how many signals the run before made, so the summary can tell a rerun that made
    // fewer, as when a row was deleted.
    meta.discardedBy = {
      id: maker.id,
      kind: maker.kind,
      label: maker.label,
      run: maker.runStarts ?? 0,
      tick: inspectState.tick,
      seq: inspectState.writeSeq,
      made: made.length,
    };
    if (meta.setCount > 0 && meta.hidden !== true && meta.derived !== true) {
      // Kept past the signal's life to name it, so it holds none of the app's values.
      flattenMeta(meta);
      meta.lastSnapshot = undefined;
      meta.heldValues = undefined;
      inspectState.discarded ??= [];
      inspectState.discarded.push(meta);
      if (inspectState.discarded.length > DISCARDED_LIMIT) {
        inspectState.discarded.shift();
      }
    }
  }
}

// A copy of a short piece of a string. A slice can keep the whole string it came from alive. The
// engine shares the parent only for a slice of 13 or more characters, so a shorter one is kept as it
// is. A round trip through JSON is exact, lone surrogates included, and many times faster than
// splitting the string into characters.
const SLICE_MIN = 13;

// A string kept past the call that passed it, copied so it holds no larger string alive. Any other
// value is returned as it is.
function keptString(value) {
  return typeof value !== 'string' || value.length < SLICE_MIN ? value : JSON.parse(JSON.stringify(value));
}

// A longer initial string is not kept for the comparison.
const MAX_INITIAL = 200;

// Returns undefined when inspect is off. Callers keep the result and gate all later
// bookkeeping on `meta !== undefined`, which keeps the off path to one check.
export function createSignalMeta(sig, initial) {
  if (!inspectState.active) {
    return undefined;
  }
  markFullCore();
  addToRegistry(sig);
  // The run that made it, if any, so why can tell a signal a computed made with a key, or one a
  // rerun replaced, from a signal elsewhere that shares its label or its line.
  const maker = runningMeta();
  const meta = {
    id: ++inspectState.nextId,
    kind: 'signal',
    madeBy: maker?.id,
    madeInRun: maker?.runStarts,
    // Its place among the signals its maker's run made, and its initial value when that is a
    // primitive, so the summary can tell a rerun that rebuilt the same state from one that made
    // state for another row or record.
    madeSlot: maker?.madeSignals?.length ?? 0,
    initialPrimitive: typeof initial !== 'object' && typeof initial !== 'function',
    initialValue: typeof initial === 'object' || typeof initial === 'function'
      || (typeof initial === 'string' && initial.length > MAX_INITIAL)
      ? undefined
      : keptString(initial),
    // When it was made, so a rate covers only the time it existed.
    createdAt: inspectNow(),
    // The initial value counts as the first value, so set-type-changed blames the write that
    // changed the type and not the one that changed it back.
    valueType: initial === null || initial === undefined ? undefined : typeName(initial),
    // The contents of the last value set, so a set of the same object can tell a value changed
    // in place from one that was not.
    lastSnapshot: shallowSnapshot(initial),
    label: '',
    // Parsed lazily by source.js. The engine formats the stack on first read.
    origin: new Error('inspect origin'),
    repeatMark: creationMark(),
    source: undefined,
    internal: false,
    stopped: false,
    sleeping: false,
    everSubscribed: false,
    setCount: 0,
    noopSets: 0,
    // Sets that changed the value while nothing read the signal.
    unreadSets: 0,
    // The subscribers each set woke, summed at each set.
    fanoutTotal: 0,
    // No-op sets of an object whose contents changed since the last set.
    mutatedNoops: 0,
    // True for kensington's own signals that mirror app state, such as mapWithKey items.
    derived: false,
    remoteSets: 0,
    untrackedReads: 0,
    runCount: 0,
    timeTotal: 0,
    timeMax: 0,
    sameValueRuns: 0,
    lastRunTick: 0,
    lastError: undefined,
    rows: undefined,
  };
  // Its frames hold the closures that made it. A signal made in a computed's run would otherwise
  // keep that run, and the deps of the run before it, alive.
  flattenLater(meta.origin);
  noteMade(maker, sig);
  return meta;
}

// An effect's meta is created before its run function exists, so the run is added to
// the registry by a separate call once `run._inspect` has been assigned.
export function registerInspectRun(run) {
  if (run._inspect !== undefined) {
    addToRegistry(run);
  }
}

// Where a tag with signal-bound attributes or content was created, such as a t.div(...) call.
// A binding is made several calls deep inside toElement(), often from a shared mount helper, so
// the binding takes its line from the tag. Kept in a WeakMap, so a tag carries nothing extra.
const tagOrigins = new WeakMap();

export function recordTagOrigin(tag) {
  if (inspectState.active) {
    // The tag's class names, as this build names them, tell its frames from app code in a bundle.
    noteInternalClass(tag);
    const origin = new Error('inspect origin');
    // Its frames hold the object whose method made the tag, for as long as the tag lives.
    flattenLater(origin);
    tagOrigins.set(tag, origin);
  }
}

export function tagOriginOf(tag) {
  return tagOrigins.get(tag);
}

// Entities made in one synchronous stretch of code share a turn. The turn ends at the next
// microtask, so code after an await, a timer, or an event starts a new one.
function endTurn() {
  inspectState.turnOpen = false;
  // A described effect is made in the same turn. One that never was keeps no callback past it.
  inspectState.nextEffect = undefined;
  inspectState.turn = (inspectState.turn ?? 0) + 1;
}

function creationStamp() {
  if (inspectState.turnOpen !== true) {
    inspectState.turnOpen = true;
    queueTurn(endTurn);
  }
  // The run that made it, if any. A later one from the same line made by another run of the same
  // creator is a replacement, and one made by the same run is a sibling. See takesPlaceOf.
  const creator = runningMeta();
  return {
    turn: inspectState.turn ?? 0,
    tick: inspectState.tick,
    writeSeq: inspectState.writeSeq,
    creator: creator?.id,
    creatorRun: creator?.runStarts,
    creatorRef: creator === undefined ? undefined : new WeakRef(creator),
  };
}

export function createEffectMeta(fn, options = {}, boundSignal = undefined) {
  if (!inspectState.active) {
    return undefined;
  }
  markFullCore();
  // A description belongs only to the callback it was made for.
  const description = inspectState.nextEffect;
  inspectState.nextEffect = undefined;
  const next = description?.fn === fn ? description : undefined;
  const tagOrigin = next?.origin;
  const label = next?.label;
  const meta = {
    id: ++inspectState.nextId,
    kind: options.binding ? 'binding' : 'effect',
    label: typeof label === 'string' && label !== '' ? label : (typeof fn?.name === 'string' ? fn.name : ''),
    // The tag already captured the app call site and queued its stack for flattening.
    origin: tagOrigin ?? new Error('inspect origin'),
    repeatMark: creationMark(),
    source: undefined,
    internal: options.internal === true,
    state: 'active',
    untrackedReads: 0,
    runCount: 0,
    timeTotal: 0,
    timeMax: 0,
    lastRunTick: 0,
    lastError: undefined,
    boundSignal,
    ownerRef: undefined,
    elementRef: next?.elementRef,
    target: next?.target ?? '',
    // When it was made, so a summary can tell a retry from a sibling made by the same loop.
    created: creationStamp(),
  };
  // Its frames hold the closures that made it. A computed's run can close over the deps of the run
  // before, so an unread origin would keep every earlier generation alive.
  if (tagOrigin === undefined) {
    flattenLater(meta.origin);
  }
  return meta;
}

// A tick is one task that changed reactive state, such as an event handler, a timer, or a
// network callback, together with the updates it caused. It advances on the first write or
// flush in a task and not again until the next task, so one click is one tick.
// The event a listener runs for, also when only window.event shows it, as in jsdom, where the
// global object is not the window.
function eventNow() {
  try {
    const own = globalThis.event;
    if (typeof own === 'object' && own !== null) {
      return own;
    }
  } catch {
    // A global event getter that throws shows no event.
  }
  try {
    const page = globalThis.window;
    return page !== undefined && page !== globalThis && typeof page.event === 'object' && page.event !== null
      ? page.event
      : undefined;
  } catch {
    return undefined;
  }
}

function eventTypeOf(event) {
  return typeof event?.type === 'string' ? event.type : undefined;
}

// The type of an event dispatched to a window or document listener, kept for the microtasks that
// follow it, so a write an async listener makes after an await is tied to that event's listeners.
// Gone before the next task.
function noteDispatched(event) {
  keepForTurns({ key: 'recentEventType', value: eventTypeOf(event), turns: MICROTASK_TURNS });
}

// What started the current task, as far as inspect can tell. 'other' covers I/O callbacks,
// MessageChannel messages, and fetch responses, which inspect cannot tell apart, so writes from
// several of them may land in one tick.
function taskSource(event) {
  if (event !== undefined) {
    return 'event';
  }
  return inspectState.inTimer === true ? 'timer' : 'other';
}

// Whether the current tick should take this write. One browser event can run several listeners,
// and they share the event object. A listener can dispatch another event, or call click() or
// focus(), and that nested event is part of the same action while the first one is still being
// dispatched. A listener inside a shadow tree sees no event at all, so a tick that opened with
// none takes the first event that appears.
function tickTakes(event) {
  if (inspectState.tickOpen !== true) {
    return false;
  }
  const open = inspectState.tickEvent;
  if (event === undefined || event === open) {
    return true;
  }
  if (open === undefined) {
    inspectState.tickEvent = event;
    return true;
  }
  return open.eventPhase !== 0;
}

// The global timers inspect wraps so each callback starts its own tick.
const TICK_TIMERS = ['setTimeout', 'setInterval', 'setImmediate'];

// The global timers wrapFakeClock wraps. The clear functions release the intervals they clear.
const WRAPPED_TIMERS = [...TICK_TIMERS, 'clearTimeout', 'clearInterval'];

// The wrappers watchHeld puts over each global timer at load, by name. wrapFakeClock puts them
// back over a global timer that a fake clock restored when it was removed. Filled in where the
// wrappers are defined.
const LOAD_WRAPPERS = {};

// Properties of a function that are its own by nature, never copied to a wrapper.
const FUNCTION_KEYS = new Set(['length', 'name', 'prototype', 'caller', 'arguments']);

// When a callback was scheduled, as the write number then and whether a listener scheduled it. A
// write from the callback can then tell a value it carried from before a later write, such as a
// response to an older keystroke, from one it made after that write. A promise callback or a
// microtask queued outside a listener keeps what the code that queued it was scheduled with, so a
// flush queued by a timer's write carries the timer's.
function scheduledNow(inherit) {
  const event = eventNow();
  if (inherit && event === undefined && inspectState.scheduled !== undefined) {
    return inspectState.scheduled;
  }
  return { writeSeq: inspectState.writeSeq, inEvent: event !== undefined };
}

// Wraps a callback so it runs with an inspectState key set to value, such as the schedule it was
// queued with or the run that started it, and puts the one before back after.
function withStateKey(key, value, callback) {
  if (typeof callback !== 'function') {
    return callback;
  }
  return function inspectOrigin(...args) {
    const outer = inspectState[key];
    inspectState[key] = value;
    try {
      return callback.apply(this, args);
    } finally {
      inspectState[key] = outer;
    }
  };
}

// A timer callback starts a new task, so it starts a new tick. The next write or flush opens it.
// A fake clock runs the callback inside the test's own code, as in clock.tick(300), and that code
// goes on running after it. So the callback's schedule is not kept past its return there, or a
// write the test makes next would count as the timer's. Otherwise the code after an await that the
// timer resolved runs in the microtasks after it, so the schedule stays for a bounded number of
// microtask turns. It is gone before the next task.
function timerTask(callback, fake = false) {
  const scheduled = scheduledNow(false);
  return function inspectTask(...args) {
    inspectState.tickOpen = false;
    const outer = inspectState.inTimer;
    const outerScheduled = inspectState.scheduled;
    inspectState.inTimer = true;
    inspectState.scheduled = scheduled;
    try {
      return callback.apply(this, args);
    } finally {
      inspectState.inTimer = outer;
      if (fake) {
        inspectState.scheduled = outerScheduled;
      } else {
        keepForTurns({ key: 'scheduled', value: scheduled, turns: MICROTASK_TURNS });
      }
    }
  };
}

// Intervals, and listeners on window and document, that are still active, with the stack of the
// call that added each one. Inspect cannot see these through the reactive graph, and one added
// again on every run or every open without being removed is a common leak.
function holdEntry(entry) {
  entry.repeatMark = creationMark();
  flattenLater(entry.origin);
  inspectState.held.add(entry);
  return entry;
}

// A timer's id. Node timer handles are objects that also convert to a number, and either can be
// passed back. Undefined for a handle object with no id, as Node's mock.timers returns.
function timerId(handle) {
  if (!isObjectLike(handle)) {
    return handle;
  }
  try {
    return typeof handle[Symbol.toPrimitive] === 'function' ? handle[Symbol.toPrimitive]() : undefined;
  } catch {
    return undefined;
  }
}

// The intervals still active, by id. One map for every wrapper inspect puts over setInterval, also
// over a fake clock's, so a clear through any of them releases the interval.
function heldTimers() {
  inspectState.heldTimers ??= new Map();
  return inspectState.heldTimers;
}

// The intervals still active, by handle object. A handle is never kept alive by inspect, since a
// fake clock's handle can carry the callback, and a clock that drops its timers without clearing
// them would otherwise leave every callback pinned here.
function heldHandles() {
  inspectState.heldHandles ??= new WeakMap();
  return inspectState.heldHandles;
}

// A handle object is looked up by itself only. Every interval inspect holds by a handle object is in
// heldHandles. Reading the id of any other handle would pin it. Node keeps a timer whose id was read
// until it is cleared, and a timeout that already fired is never taken off that list.
function timerEntry(handle) {
  if (isObjectLike(handle)) {
    return heldHandles().get(handle);
  }
  return handle === undefined ? undefined : heldTimers().get(handle);
}

function isHeldTimer(handle) {
  return handle === undefined || timerEntry(handle) !== undefined;
}

function dropTimer(entry) {
  const byId = heldTimers();
  if (entry.id !== undefined && byId.get(entry.id) === entry) {
    byId.delete(entry.id);
  }
  const handle = entry.handle?.deref();
  if (handle !== undefined) {
    heldHandles().delete(handle);
  }
  entry.handle = undefined;
  entry.clock = undefined;
  inspectState.held.delete(entry);
  inspectState.fakeHeld?.delete(entry);
}

function releaseTimer(handle) {
  const entry = timerEntry(handle);
  if (entry !== undefined) {
    dropTimer(entry);
  }
}

// Whether an interval was stopped by a path no wrapper of inspect's sees. Node's own handle says so
// once cleared through node:timers, `using`, or anything else. A handle that is the timer itself,
// as Node's are and Node's mock.timers' are, is collected once nothing runs it. A clock shaped like
// @sinonjs/fake-timers, which jest and vitest use, drops the timer from clock.timers on a reset,
// and its handle is a fresh object that says nothing.
function timerStopped(entry) {
  const handle = entry.handle?.deref();
  if (entry.handle !== undefined && handle === undefined && entry.collectable) {
    return true;
  }
  try {
    if (handle?._destroyed === true) {
      return true;
    }
    if (entry.clock === undefined) {
      return false;
    }
    const clock = entry.clock.deref();
    if (clock === undefined || (Array.isArray(clock.methods) && !clock.methods.includes('setInterval'))) {
      return true;
    }
    const { timers } = clock;
    if (timers === null || typeof timers !== 'object') {
      return true;
    }
    return timers instanceof Map ? !timers.has(entry.id) : !Object.hasOwn(timers, entry.id);
  } catch {
    return false;
  }
}

/**
 * Lets go of the intervals that were stopped without inspect seeing it. Run when the held list is
 * read, and now and then as intervals start, so the list stays near the number still running.
 */
export function pruneHeld() {
  inspectState.heldSincePrune = 0;
  for (const entry of inspectState.held) {
    if (entry.kind === 'interval' && timerStopped(entry)) {
      dropTimer(entry);
    }
  }
  inspectState.heldAfterPrune = inspectState.held.size;
}

// The fewest intervals started between two prunes. Each prune walks the held list once, so waiting
// for as many starts as the list held after the last one keeps the cost per start constant.
const PRUNE_HELD_MIN = 64;

// Node can also stop a timer through the handle itself, with close() or Symbol.dispose.
export function releaseOnHandle(handle, key, release = releaseTimer) {
  try {
    const original = handle[key];
    if (typeof original !== 'function') {
      return;
    }
    handle[key] = {
      [original.name || 'dispose'](...args) {
        const result = original.apply(this, args);
        release(this);
        return result;
      },
    }[original.name || 'dispose'];
  } catch {
    // A frozen handle. Its entry goes once Node marks the handle destroyed.
  }
}

// Holds an interval until it is cleared. The caller checks isHeldTimer first, so an interval that
// a wrapper of inspect's under this one already holds is held once. `fake` is the fake clock's
// setInterval that started it, if one did.
function holdInterval(handle, origin, fake) {
  inspectState.heldSincePrune = (inspectState.heldSincePrune ?? 0) + 1;
  if (inspectState.heldSincePrune > Math.max(PRUNE_HELD_MIN, inspectState.heldAfterPrune ?? 0)) {
    pruneHeld();
  }
  const entry = holdEntry({ kind: 'interval', what: 'setInterval', origin });
  const id = timerId(handle);
  if (id !== undefined) {
    entry.id = id;
    heldTimers().set(id, entry);
  }
  if (isObjectLike(handle)) {
    heldHandles().set(handle, entry);
    entry.handle = new WeakRef(handle);
    entry.collectable = id === undefined || '_idleTimeout' in handle;
    releaseOnHandle(handle, 'close');
    if (typeof Symbol.dispose === 'symbol') {
      releaseOnHandle(handle, Symbol.dispose);
    }
  }
  if (fake !== undefined) {
    const clock = fakeClockOf(fake);
    if (clock !== undefined) {
      entry.clock = new WeakRef(clock);
    }
    inspectState.fakeHeld ??= new Set();
    inspectState.fakeHeld.add(entry);
  }
}

// Whether a fake clock is on the global setInterval, under any wrappers inspect put over it. False
// once the clock was removed and the timer it replaced is back. Undefined when a wrapper inspect
// cannot see through is in the way.
function fakeClockOn() {
  let current = globalThis.setInterval;
  for (let depth = 0; depth < WRAPPER_DEPTH && typeof current === 'function'; depth++) {
    if (isFakeTimer(current)) {
      return true;
    }
    const inner = inspectState.wrappedTimers?.get(current);
    if (inner === undefined) {
      return isBaseTimer(current, 'setInterval') ? false : undefined;
    }
    current = inner;
  }
  return undefined;
}

// The intervals of a fake clock that was removed never run again, as when jest.useRealTimers(),
// clock.uninstall(), or mock.timers.reset() drops them without clearing each one.
function releaseRemovedFake() {
  if (inspectState.fakeHeld === undefined || inspectState.fakeHeld.size === 0 || fakeClockOn() !== false) {
    return;
  }
  for (const entry of inspectState.fakeHeld) {
    dropTimer(entry);
  }
}

const PROMISIFY_CUSTOM = Symbol.for('nodejs.util.promisify.custom');

// The promisified form of a wrapped setTimeout or setImmediate. It calls the wrapper, so the
// callback is followed like any other. A call with an options object, such as an AbortSignal, is
// left to Node's own version, which inspect cannot follow.
function promisifiedTimer(native, wrapped, delayed) {
  return function promisified(...args) {
    const options = delayed ? args[2] : args[1];
    if (options !== undefined) {
      return native.apply(this, args);
    }
    const value = delayed ? args[1] : args[0];
    return new Promise(resolve => {
      wrapped.call(globalThis, () => resolve(value), ...(delayed ? [args[0]] : []));
    });
  };
}

/**
 * Gives a wrapper the name of the function it stands in for. A minifier renames the wrapper's own
 * declaration, and code that reads the name, such as a check for a native function, would see it.
 * @param {Function} to
 * @param {Function} from
 * @returns {Function} to
 */
export function keepName(to, from) {
  try {
    Object.defineProperty(to, 'name', { value: from.name, configurable: true });
  } catch {
    // A wrapper whose name cannot be set keeps its own.
  }
  return to;
}

/**
 * Node attaches util.promisify support to its timer functions. A wrapper without it breaks
 * promisify(setTimeout), and inspect must not change how an app behaves. `kind` is 'timeout' or
 * 'immediate' for a wrapper whose promisified form should go through the wrapper too.
 * @param {Function} from
 * @param {Function} to
 * @param {'timeout' | 'immediate'} [kind]
 * @returns {Function} to
 */
export function copyTimerProps(from, to, kind) {
  keepName(to, from);
  inspectState.ownTimers ??= new WeakSet();
  inspectState.ownTimers.add(to);
  noteFakeWrapper(from, to);
  noteWrapped(from, to);
  // Every own property goes along, such as the `clock` a fake installed before kensington loaded
  // carries, which testing libraries look for to tell that fake timers are on.
  for (const key of Reflect.ownKeys(from)) {
    if (!FUNCTION_KEYS.has(key)) {
      try {
        // Node defines the promisified form as a getter that loads it on first use.
        const native = key === PROMISIFY_CUSTOM && kind !== undefined ? from[key] : undefined;
        const descriptor = typeof native === 'function'
          ? { value: promisifiedTimer(native, to, kind === 'timeout'), configurable: true, writable: true }
          : Object.getOwnPropertyDescriptor(from, key);
        Object.defineProperty(to, key, descriptor);
      } catch {
        // A property that cannot be copied stays on the original only.
      }
    }
  }
  return to;
}

// clearTimeout also clears an interval.
function clearWrapper(clear, name) {
  return copyTimerProps(clear, {
    [name](handle) {
      releaseTimer(handle);
      return clear.call(this, handle);
    },
  }[name]);
}

// Wraps a fake clock's timer so each of its callbacks starts its own tick. The fake's own
// properties, such as the `clock` that testing libraries look for, are copied over, so code
// that checks for a fake clock still finds one.
// Its setInterval holds each interval it starts until it is cleared, as inspect's own wrapper over
// the real setInterval does, and its clearTimeout and clearInterval release them.
function tickingFake(fake, name) {
  const sync = isFakeTimer(fake);
  if (name === 'clearTimeout' || name === 'clearInterval') {
    return clearWrapper(fake, name);
  }
  function ticking(callback, ...rest) {
    return fake.call(this, typeof callback === 'function' ? timerTask(callback, sync) : callback, ...rest);
  }
  function holding(...args) {
    const handle = ticking.apply(this, args);
    if (!isHeldTimer(handle)) {
      holdInterval(handle, new Error('inspect interval'), sync ? fake : undefined);
    }
    return handle;
  }
  return copyTimerProps(fake, name === 'setInterval' ? holding : ticking);
}

// The timers a fake clock of @sinonjs/fake-timers, which jest and vitest use too, already holds.
// A Map in newer versions and a plain object in older ones, made when the first timer is.
// Playwright's page.clock keeps a Map on its controller. Undefined for any other fake clock.
function pendingFakeTimers(fake) {
  const { clock } = fake;
  if (clock === null || typeof clock !== 'object' || typeof clock.tick !== 'function') {
    const timers = isPlaywrightFake(fake) ? globalThis.__pwClock?.controller?._timers : undefined;
    return timers instanceof Map ? [...timers.values()] : undefined;
  }
  const { timers } = clock;
  if (timers === null || typeof timers !== 'object') {
    return [];
  }
  return timers instanceof Map ? [...timers.values()] : Object.values(timers);
}

// A global whose setter ignores the wrapper, such as an accessor with a no-op setter, is not tried
// again on every write. Returns true when the global kept its old value, and notes it as one.
function keptOldValue(name, current) {
  if (globalThis[name] !== current) {
    return false;
  }
  inspectState.unwrappable ??= new WeakSet();
  inspectState.unwrappable.add(current);
  return true;
}

// A fake clock installed over inspect's timer wrappers, such as the one sinon, jest, vitest, or
// Node's mock.timers installs after kensington loaded, runs every timer callback inside one real
// task, such as one clock.tick(). Its timers are wrapped the first time a write or flush sees it,
// so each callback starts its own tick as a real timer's does. Uninstalling the clock puts
// inspect's wrappers back by assignment, so it is unaffected. A jest mock function is left alone,
// as are a sinon, jasmine, or testdouble.js spy or stub, since tests read the calls they
// record. Callbacks scheduled before the wrap are wrapped in place
// where the clock lets inspect reach them. Where it does not, as with Node's mock.timers, that
// clock stays opaque and its ticks are not reported. See fakeClockOver. A wrapper over real timers,
// such as one an error monitor installs, is wrapped the same way but is never opaque, since its
// callbacks run in tasks of their own. A global timer that a fake clock installed before
// kensington loaded put back when it was removed, Node's own or the browser's, gets the wrappers
// inspect put over it at load again, so intervals and timer chains are still followed. The
// intervals a removed fake clock still held are let go then. Also run by inspect.repeat() before
// each run, since an action can start an interval before it writes.
export function wrapFakeClock() {
  if (inspectState.ownTimers === undefined) {
    return;
  }
  for (const name of WRAPPED_TIMERS) {
    try {
      let current = globalThis[name];
      // Wrappers of repeats that ended, which a fake clock removed since put back, give way to
      // what they wrap.
      let inner = current;
      let left = inspectState.repeatTimers?.get(inner);
      while (left?.ended.ended === true) {
        inner = left.inner;
        left = inspectState.repeatTimers.get(inner);
      }
      if (inner !== current) {
        globalThis[name] = inner;
        current = globalThis[name];
      }
      if (typeof current !== 'function' || isOwnTimer(current) || isMockFunction(current)) {
        continue;
      }
      if (inspectState.unwrappable?.has(current) === true) {
        continue;
      }
      if (isBaseTimer(current, name)) {
        globalThis[name] = LOAD_WRAPPERS[name](current, name);
        keptOldValue(name, current);
        continue;
      }
      const wrapped = tickingFake(current, name);
      globalThis[name] = wrapped;
      if (keptOldValue(name, current) || !TICK_TIMERS.includes(name)) {
        continue;
      }
      const pending = pendingFakeTimers(current);
      if (pending === undefined && isFakeTimer(current)) {
        inspectState.opaqueFakes ??= new WeakSet();
        inspectState.opaqueFakes.add(wrapped);
      }
      for (const timer of pending ?? []) {
        if (typeof timer?.func === 'function' && !Object.hasOwn(timer, 'inspectTask')) {
          timer.inspectTask = true;
          timer.func = timerTask(timer.func, true);
        }
      }
    } catch {
      // A frozen global. Its callbacks share the task that runs them.
    }
  }
  releaseRemovedFake();
}

function advanceTick() {
  wrapFakeClock();
  const event = eventNow();
  const source = taskSource(event);
  if (tickTakes(event)) {
    if (source === 'other') {
      inspectState.tickSource = 'other';
    }
    inspectState.tickEventType ??= eventTypeOf(event);
    return;
  }
  inspectState.tickEvent = event;
  inspectState.tickSource = source;
  // The type of the event that ran the task, or of one dispatched just before it, as when an async
  // listener writes after an await. See noteDispatched.
  inspectState.tickEventType = eventTypeOf(event) ?? inspectState.recentEventType;
  inspectState.tickOpen = true;
  inspectState.tick++;
  // Inspect's own task, so it is never counted as async work of the run that wrote, and a fake
  // clock never keeps the tick open. It is unref'd, so it never keeps a process alive. A process
  // that exits with the tick still open has nothing left to write in it.
  function close() {
    inspectState.tickOpen = false;
    // Neither is read once the task is over, and the event's target may be an element the app
    // just removed.
    inspectState.tickEvent = undefined;
    inspectState.outsideWrite = undefined;
  }
  soonUnref(close);
}

// An explicit applyPendingReactiveUpdates(), which a test uses to mark the end of one action, closes
// the tick, so the next write or flush starts a new one. A handler that flushes so it can measure
// the page is still inside its event, so the flush does not end the action.
export function noteExplicitFlush() {
  if (inspectState.active && eventNow() === undefined) {
    inspectState.tickOpen = false;
  }
}

// Warnings that every row of a list raises from one line, such as an effect made in each
// mapWithKey row. Each row is its own entity, so keyed by entity they would fill the buffer and
// push other warnings out. They are kept as one entry for the line instead.
const WARNINGS_BY_SITE = new Set([
  'effect-in-computed',
  'effect-in-effect',
  'computed-in-effect',
  'signal-in-effect',
  'set-in-computed',
  'mapwithkey-in-reactive',
]);
// How many entity ids one entry for a line keeps.
const SITE_ENTITY_IDS = 20;
// How many distinct entity ids one entry for a line counts.
const SITE_SEEN_LIMIT = 10000;

// `withStack` keeps the call site, which names the app code behind a runtime warning. A repeat
// only bumps the count, so a loop that warns thousands of times builds one stack.
function pushWarning(code, text, entityId, withStack, data) {
  // A warning's message can quote an app error. It is cut and copied before it is compared, so a
  // repeat of a long message still matches the entry it repeats.
  const message = keptText(text);
  // A warning raised before the action's first write still belongs to that action.
  advanceTick();
  const { warnings, tick } = inspectState;
  // A warning that repeats, even across many ticks, stays one entry with a count.
  let same = warnings.findLast(entry => (
    entry.code === code && entry.entityId === entityId && entry.message === message
  ));
  let stack;
  let site;
  if (same === undefined && withStack === true && WARNINGS_BY_SITE.has(code)) {
    stack = stackOf(new Error('inspect warning'));
    site = parseSource(stack);
    same = site === '' ? undefined : warnings.findLast(entry => (
      entry.code === code && entry.site === site && entry.message === message
    ));
    if (same !== undefined && entityId !== undefined) {
      // The entry names the latest entity, and keeps the first few ids so a lookup can find it.
      // Every id is remembered up to a limit, so a row past the first few that warns again is not
      // counted twice.
      same.entityIds ??= [];
      same.seenIds ??= new Set(same.entityIds);
      if (!same.seenIds.has(entityId) && same.seenIds.size < SITE_SEEN_LIMIT) {
        same.seenIds.add(entityId);
        same.entityCount = same.seenIds.size;
        if (same.entityIds.length < SITE_ENTITY_IDS) {
          same.entityIds.push(entityId);
        }
      }
    }
    if (same !== undefined) {
      same.entityId = entityId;
    }
  }
  const seq = ++inspectState.eventSeq;
  // The write number when it was last raised, and the run of its entity that raised it, so why can
  // check whether a later write or run has made the warning history.
  const writeSeq = inspectState.writeSeq;
  const runner = runningMeta();
  const run = entityId !== undefined && runner?.id === entityId ? runner.runStarts : undefined;
  if (same !== undefined) {
    same.count++;
    same.lastTick = tick;
    same.lastSeq = seq;
    same.lastWriteSeq = writeSeq;
    same.lastRun = run;
    // The latest raise's fields, for a check that needs the latest one, such as a refused live
    // write the app has since undone.
    same.lastData = data;
    return;
  }
  warnings.push({
    code,
    message,
    entityId,
    tick,
    lastTick: tick,
    lastSeq: seq,
    lastWriteSeq: writeSeq,
    lastRun: run,
    count: 1,
    stack: withStack === true ? (stack ?? stackOf(new Error('inspect warning'))) : undefined,
    // Structured details, so the summary never has to parse them back out of the message.
    data,
    // Set for a warning kept once per line. See WARNINGS_BY_SITE.
    site,
    entityIds: site === undefined || entityId === undefined ? undefined : [entityId],
  });
  if (warnings.length > WARNING_LIMIT) {
    warnings.shift();
  }
}

const BUNDLE_CHECK_MS = 1500;

function shortLocation(file, line, column) {
  const origin = globalThis.location?.origin;
  const path = typeof file === 'string' && origin !== undefined ? file.replace(`${origin}/`, '') : file;
  return path ? ` (${path.replace(/\?[^:)\s]*$/, '')}:${line}:${column})` : '';
}

// The inspect module can load after the check, for example from a lazy chunk. Look again a few
// times, and when it has appeared, say the earlier warning no longer applies.
const LATE_LOAD_CHECKS_MS = [1000, 5000, 15000];

function laterUnref(callback, ms) {
  try {
    inspectTimeout(callback, ms)?.unref?.();
  } catch {
    // No timers. The check is only a hint.
  }
}

function watchLateLoad(step) {
  if (step >= LATE_LOAD_CHECKS_MS.length) {
    return;
  }
  laterUnref(() => {
    if (typeof globalThis[GLOBAL_NAME] === 'function') {
      warn(`${WARNING_PREFIX} the inspect module has loaded now, so the earlier warning about it no longer applies.`);
      return;
    }
    watchLateLoad(step + 1);
  }, LATE_LOAD_CHECKS_MS[step]);
}

// Says so when inspect is on but inspect() was never installed, because nothing imported the
// inspect module, or because the page runs the slim build, whose core records nothing.
function checkInspectLoaded(inBrowser) {
  if (typeof globalThis[GLOBAL_NAME] === 'function' || inspectQuiet()) {
    return;
  }
  watchLateLoad(0);
  if (inspectStatus() === 'slim') {
    warn(
      `${WARNING_PREFIX} inspect is on, but this page runs the slim build, whose core records nothing. `
      + 'Use the full build while debugging, for example dist/kensington.js in place of dist/kensington-slim.js.',
    );
    return;
  }
  const where = inBrowser ? 'page' : 'process';
  const bundle = inBrowser ? ', or load dist/kensington-inspect.js beside a dist build,' : '';
  warn(
    `${WARNING_PREFIX} inspect is on for this ${where}, but the inspect module is not loaded. `
    + `Add import 'kensington/inspect' to your dev entry point${bundle} so ${GLOBAL_NAME}() exists.`,
  );
}

// Under a test runner, a test file that never imports the inspect module is normal, so the
// module check stays quiet there. The runners' environment variables are inherited by processes a
// test spawns, such as a dev server, so each runner is recognized by what only its own test
// processes have. node:test passes --test flags to each test file and loads its harness. vitest
// keeps its worker state and jest its matchers on the global. bun test runs a test file as main.
const BUN_TEST_FILE = /[._](?:test|spec)\.[cm]?[jt]sx?$/;

function underTestRunner() {
  try {
    const node = globalThis.process;
    const env = node?.env ?? {};
    const testFlags = (node?.execArgv ?? []).some(arg => arg === '--test' || arg.startsWith('--test-'));
    if (testFlags || node?.moduleLoadList?.includes?.('NativeModule internal/test_runner/harness') === true) {
      return true;
    }
    if (env.VITEST !== undefined && globalThis.__vitest_worker__ !== undefined) {
      return true;
    }
    const jestGlobals = globalThis[Symbol.for('$$jest-matchers-object')] !== undefined
      || typeof globalThis.expect?.getState === 'function';
    if (env.JEST_WORKER_ID !== undefined && jestGlobals) {
      return true;
    }
    const main = globalThis.Bun?.main;
    return env.NODE_ENV === 'test' && typeof main === 'string' && BUN_TEST_FILE.test(main);
  } catch {
    return false;
  }
}

// The module check, unless a test runner runs this process. The runner is looked for when the
// check runs, since a test file may import kensington before its runner's own module. The timer is
// unref'd, so a short script still exits on time.
function watchModule(inBrowser) {
  laterUnref(() => {
    if (!underTestRunner()) {
      checkInspectLoaded(inBrowser);
    }
  }, BUNDLE_CHECK_MS);
}

// Records page errors that no effect owns, so a failure outside the reactive graph still shows up
// in the summary, and says so if the inspect module never made it into the bundle.
function watchPage() {
  const page = globalThis;
  if (typeof page.document === 'undefined' || typeof page.addEventListener !== 'function') {
    watchModule(false);
    return;
  }
  page.addEventListener('error', event => {
    const where = shortLocation(event.filename, event.lineno, event.colno);
    pushWarning('uncaught-error', `${event.message}${where}`, undefined);
  });
  page.addEventListener('unhandledrejection', event => {
    pushWarning('unhandled-rejection', errorText(event.reason), undefined);
  });
  // A bundler can drop the root's unused inspect export. The explicit subpath registers it. A
  // DOM such as happy-dom or jsdom in Node gets the advice for Node.
  watchModule(!inNodeProcess());
}

// Called once per RATE_BATCH events. If this batch arrived inside the window the entity is
// in a burst. A signal also keeps the stack of the set() call that crossed the checkpoint,
// which names the code that is driving it.
function checkRate(meta, kind) {
  // A computed is set by the runtime each time it recomputes. Its run rate says the same
  // thing, and the setter would only be the runtime.
  if (kind === 'sets' && meta.kind !== 'signal') {
    return;
  }
  const now = inspectNow();
  const key = kind === 'sets' ? 'setRateAt' : 'runRateAt';
  const since = meta[key];
  meta[key] = now;
  if (since === undefined || now - since >= RATE_WINDOW_MS) {
    return;
  }
  const perSecond = Math.round((RATE_BATCH * 1000) / Math.max(now - since, 1));
  meta.burst = {
    kind,
    at: now,
    perSecond,
    stack: kind === 'sets' ? stackOf(new Error('inspect setter')) : undefined,
  };
  if (meta.burstReported !== true) {
    meta.burstReported = true;
    const what = kind === 'sets' ? 'was set' : 'ran';
    pushWarning(
      kind === 'sets' ? 'runaway-signal' : 'runaway-effect',
      `${meta.kind} ${what} ${RATE_BATCH} times in under ${RATE_WINDOW_MS / 1000} second (about ${perSecond} per second)`,
      meta.id,
    );
  }
}

// The helpers below are the only way the runtime writes to a meta. Each one accepts
// undefined and returns at once, so call sites stay a single unconditional call. The slim
// build replaces them with empty functions, which lets the bundler delete the calls.

function describeMeta(meta, kind, label) {
  if (meta === undefined) {
    return;
  }
  if (kind !== undefined) {
    meta.kind = kind;
  }
  if (typeof label === 'string' && label !== '') {
    meta.label = label;
  }
}

export function markMetaInternal(meta) {
  if (meta !== undefined) {
    meta.internal = true;
  }
}

// How many stopped or failed effects and bindings are kept after their run function is collected.
const RETIRED_LIMIT = 500;

/**
 * The signal a binding writes to the page, while something else still holds it. A stopped
 * binding keeps it only weakly. See releaseStopped.
 * @param {object} meta
 * @returns {object | undefined}
 */
export function boundSignalOf(meta) {
  return meta.boundSignal ?? meta.boundRef?.deref();
}

// What a binding keeps of the app's values, held weakly or let go. A running binding's own closure
// keeps its signal alive, so the weak reference still finds it. An object the element read back is
// only shown, never compared, so nothing is lost. The last value written is compared with the signal
// while the binding runs, so only a stopped binding lets it go.
function releaseValues(meta, stopped) {
  if (meta.boundSignal !== undefined) {
    meta.boundRef = new WeakRef(meta.boundSignal);
    meta.boundSignal = undefined;
  }
  if (stopped && isObjectLike(meta.lastApplied)) {
    meta.lastApplied = undefined;
  }
  if (isObjectLike(meta.readBack?.value)) {
    meta.readBack = undefined;
  }
}

// A stopped effect or binding can outlive its run function in inspect's own lists. What it keeps
// there must not hold the app's values, or inspect would keep alive what the app let go of, and
// repeat would blame the app for it.
function releaseStopped(meta) {
  flattenStack(meta.origin);
  flattenStack(meta.stopOrigin?.error);
  releaseValues(meta, true);
  meta.readContents = undefined;
}

function oldestRetiredId(retired) {
  for (const [id, kept] of retired) {
    if (kept.lastError === undefined) {
      return id;
    }
  }
  return retired.keys().next().value;
}

// Nothing holds a stopped effect's run function, or one whose first run threw, so garbage collection
// would take its meta with it, and the error and the work it did in the window would vanish from the
// summary. The meta is kept here instead, until summary.js releases it at a later baseline. Once
// there are too many, the oldest without an error goes first, so a list of stopped rows does not
// push out the error the summary leads with.
function retireMeta(meta) {
  if (meta.kind !== 'effect' && meta.kind !== 'binding') {
    return;
  }
  flattenStack(meta.origin);
  // A binding retired for an error can still be running, and the list outlives the app's hold on it.
  releaseValues(meta, meta.state !== 'active');
  inspectState.retired ??= new Map();
  const { retired } = inspectState;
  retired.delete(meta.id);
  retired.set(meta.id, meta);
  if (retired.size > RETIRED_LIMIT) {
    retired.delete(oldestRetiredId(retired));
  }
}

// An error from before the stop is history. Nothing will run again to clear or repeat it. The stop
// is numbered, so a summary can tell whether it happened in its window.
function noteStoppedAfterError(meta) {
  inspectState.stopSeq++;
  meta.stopSeq = inspectState.stopSeq;
  // Where the stop falls among errors, so a summary can tell a stop by an error from a later one.
  meta.stopEventSeq = inspectState.eventSeq;
  // And among writes, so a summary can tell whether what it set was written again after it stopped.
  meta.stopWriteSeq = inspectState.writeSeq;
  if (meta.lastError !== undefined) {
    meta.lastError.stoppedAfter = true;
  }
}

export function markMetaStopped(sig) {
  const meta = metaOfSignal(sig);
  if (meta !== undefined) {
    if (meta.stopped !== true) {
      noteDiscarded(meta);
    }
    meta.stopped = true;
    noteStoppedAfterError(meta);
  }
}

// A keyed row patched in place stops its old bindings and makes new ones on the same element.
// That is a rerender, not a binding stopped while its element stays on the page.
export function noteKeyedPatch(entering) {
  if (inspectState.active) {
    inspectState.keyedPatchDepth = (inspectState.keyedPatchDepth ?? 0) + (entering ? 1 : -1);
  }
}

// Where an effect or computed was stopped, so why can name the reader a signal lost and the line
// that stopped it. A binding stops when its element leaves the page, which says where already.
function noteStopOrigin(meta) {
  // A first run that threw stopped its own entity, so its stop site is only where it was made.
  if (meta.kind === 'binding' || meta.hidden === true || meta.internal === true || meta.stopOrigin !== undefined
    || meta.firstRunThrew === true) {
    return;
  }
  advanceTick();
  meta.stopOrigin = { tick: inspectState.tick, seq: inspectState.writeSeq, error: new Error('inspect stop') };
}

// What an effect read when it was paused or stopped, which unsubscribing then clears, so why can
// name it as the reader a signal lost. Pausing first and stopping later keeps the reads from the
// pause.
export function noteStopReads(meta, run) {
  if (meta === undefined || run?._cleanups === undefined || run._cleanups.length === 0) {
    return;
  }
  const ids = [];
  for (const dep of run._cleanups) {
    const depMeta = metaOfSignal(dep);
    if (depMeta !== undefined && depMeta.hidden !== true) {
      ids.push(depMeta.id);
    }
  }
  meta.lastDepIds = ids;
}

// What a binding read when it stopped, its signal and what that signal read when it went to
// sleep, so a signal that is still written after its element left the page can name the binding.
function bindingStopReads(meta) {
  const bound = meta.kind === 'binding' ? metaOfSignal(boundSignalOf(meta)) : undefined;
  if (bound !== undefined && meta.lastDepIds === undefined) {
    meta.lastDepIds = [bound.id, ...(bound.kind === 'signal' ? [] : bound.lastDepIds ?? [])];
  }
}

export function setMetaState(meta, state) {
  if (meta === undefined) {
    return;
  }
  // Pausing or stopping drops the queued run, so the mark it was queued with goes too. Otherwise a
  // later resume() would run with an old run's mark.
  if (state !== 'active') {
    meta.scheduledMark = undefined;
  }
  if (state === 'stopped' && meta.state !== 'stopped') {
    const patching = inspectState.keyedPatchDepth > 0;
    noteStoppedAfterError(meta);
    retireMeta(meta);
    noteStopOrigin(meta);
    noteDiscarded(meta);
    // A binding a keyed patch stopped was replaced by a new one on the same element, so why leaves
    // it out of what an element or a selector names.
    if (patching) {
      meta.keyedPatched = true;
    } else if (meta.elementRef !== undefined && !meta.hidden && meta.firstRunThrew !== true) {
      const list = inspectState.stoppedWithElement;
      list.push({ meta, tick: inspectState.tick });
      if (list.length > STOPPED_ON_PAGE_LIMIT) {
        list.shift();
      }
    }
    bindingStopReads(meta);
    releaseStopped(meta);
  }
  meta.state = state;
}

// A computed that goes to sleep lets go of its sources. What it read then is kept, so a binding
// stopped with its element can name the signals it no longer follows. See bindingStopReads.
export function setMetaSleeping(meta, sleeping, run) {
  if (meta !== undefined) {
    // The run that wakes it recomputes a value nothing changed, so it is not a wasted run.
    meta.waking = meta.sleeping === true && sleeping === false;
    meta.sleeping = sleeping;
    if (sleeping) {
      noteStopReads(meta, run);
    }
  }
}

export function noteSubscribed(sig) {
  const meta = metaOfSignal(sig);
  if (meta !== undefined) {
    meta.everSubscribed = true;
  }
}

const UNTRACKED_SOURCES = 20;

// A `.value` read while an effect or computed is running does not subscribe it. The reader keeps
// a count, so inspect can say that is why it has no dependencies, and which signals it read that
// way, so it can say which change it missed.
export function noteUntrackedRead(sig) {
  const source = metaOfSignal(sig);
  const meta = runningMeta();
  if (meta === undefined) {
    // A callback a run started that reads a signal before it writes it builds on the current
    // value, as an appended page does, so its write is no older value. See noteSupersededWrite.
    if (source !== undefined && inspectState.asyncOrigin !== undefined) {
      // The origin's own Error marks it, so the signal does not keep the writer's meta.
      source.readInOrigin = inspectState.asyncOrigin.error;
    }
    return;
  }
  meta.untrackedReads++;
  if (source !== undefined && source.hidden !== true) {
    meta.untrackedFrom ??= new Set();
    if (meta.untrackedFrom.size < UNTRACKED_SOURCES) {
      meta.untrackedFrom.add(source.id);
    }
  }
}

// An effect made while a computed was running belongs to that computed's run. When the computed
// stops, an effect that is still going has outlived what created it.
export function noteOwner(run) {
  const meta = run._inspect;
  const owner = reactiveState?.currentComputed ?? null;
  if (meta !== undefined && owner !== null) {
    meta.ownerRef = new WeakRef(owner);
  }
}

// A short, cheap stand-in for a value. Primitives are kept as they are, so a string id and a
// number id still look different. Objects are named by type and size, so a write record never
// keeps an old object alive.
const PREVIEW_KEYS = 4;
const PREVIEW_STRING = 20;

// One level of an object, so a write of { orders: [], total: 15 } can be told from another write
// of the same shape. Nested values are named by type and size only.
function shallowText(value) {
  if (value === null || value === undefined || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (typeof value === 'string') {
    return JSON.stringify(value.length > PREVIEW_STRING ? `${value.slice(0, PREVIEW_STRING)}...` : value);
  }
  if (isProxyValue(value)) {
    return 'Proxy';
  }
  if (Array.isArray(value)) {
    return `Array(${value.length})`;
  }
  if (typeof value === 'object') {
    return value instanceof Map || value instanceof Set ? `${value instanceof Map ? 'Map' : 'Set'}(${collectionSize(value)})` : '{...}';
  }
  return typeof value;
}

function objectPreview(value) {
  const keys = Object.keys(value);
  const parts = [];
  for (const key of keys.slice(0, PREVIEW_KEYS)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    // Getters can run arbitrary code, including reactive reads. Never invoke one.
    parts.push(`${key}: ${descriptor?.get === undefined ? shallowText(descriptor?.value) : '[getter]'}`);
  }
  if (keys.length > PREVIEW_KEYS) {
    parts.push(`...${keys.length - PREVIEW_KEYS} more`);
  }
  return `{ ${parts.join(', ')} }`;
}

// The first few items of an array, so two writes of results for different inputs look different.
function arrayPreview(value) {
  const parts = [];
  const shown = Math.min(value.length, PREVIEW_KEYS);
  for (let index = 0; index < shown; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, index);
    parts.push(descriptor?.get === undefined ? shallowText(descriptor?.value) : '[getter]');
  }
  if (value.length > shown) {
    parts.push(`...${value.length - shown} more`);
  }
  return `[${parts.join(', ')}]`;
}

function briefObject(value) {
  if (typeof value === 'function') {
    return { primitive: false, text: `[Function ${dataProperty(value, 'name') || 'anonymous'}]` };
  }
  if (Array.isArray(value)) {
    return { primitive: false, text: arrayPreview(value) };
  }
  if (value instanceof Map || value instanceof Set) {
    return { primitive: false, text: `${value instanceof Map ? 'Map' : 'Set'}(${collectionSize(value)})` };
  }
  const name = dataProperty(dataProperty(value, 'constructor'), 'name');
  if (name && name !== 'Object') {
    return { primitive: false, text: name };
  }
  return { primitive: false, text: objectPreview(value) };
}

// A Proxy is named only. Every read of one can run app code or throw.
const BRIEF_STRING = 200;

function briefValue(value) {
  // A long string is kept cut short, so a large document set on every edit is not kept whole.
  if (typeof value === 'string' && value.length > BRIEF_STRING) {
    return { primitive: true, value: `${keptString(value.slice(0, BRIEF_STRING))}...`, length: value.length };
  }
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) {
    return { primitive: true, value: keptString(value) };
  }
  if (isProxyValue(value)) {
    return { primitive: false, text: 'Proxy' };
  }
  try {
    return briefObject(value);
  } catch {
    return { primitive: false, text: 'Unreadable' };
  }
}

// A value from briefValue as text. A primitive is printed as JSON where it can be.
function briefText(brief) {
  return brief.primitive ? JSON.stringify(brief.value) ?? String(brief.value) : brief.text;
}

function withArticle(word) {
  return /^[aeiou]/.test(word) ? `an ${word}` : `a ${word}`;
}

// A value that changes type, such as an id that was a number and is now a string, makes every
// === comparison against the old kind fail without an error. null and undefined are left out,
// because "nothing yet" is a normal starting value.
function noteType(meta, value) {
  if (value === null || value === undefined || meta.hidden === true) {
    return;
  }
  const type = typeName(value);
  if (meta.valueType === undefined) {
    meta.valueType = type;
    return;
  }
  if (meta.valueType !== type && meta.typeWarned !== true) {
    meta.typeWarned = true;
    const shown = typeof value === 'string' ? JSON.stringify(value.length > 40 ? `${value.slice(0, 40)}...` : value) : '';
    pushWarning(
      'set-type-changed',
      `a signal that held ${withArticle(meta.valueType)} was set to ${withArticle(type)}${shown === '' ? '' : ` (${shown})`}. `
      + 'Comparisons with === between the two always fail. '
      + 'Values read from the DOM, such as dataset, input values, and URL params, are strings.',
      meta.id,
      true,
      { from: meta.valueType, to: type, value: shown },
    );
  }
  meta.valueType = type;
}

// The app line that started a piece of async work, parsed once and kept on it.
function siteOf(start) {
  start.site ??= parseSource(stackOf(start.error)) ?? '';
  return start.site;
}

// True when a newer run of the origin's effect started async work from the line this callback's
// work was started from. Without a line to compare, any newer async start counts.
function startedAgain(origin) {
  const site = siteOf(origin);
  return (origin.meta.asyncStarts ?? []).some(start => (
    start.run > origin.run && (site === '' || siteOf(start) === site)
  ));
}

/**
 * True when the writer's latest run started async work, from the line the given callback's work
 * was started from when that is known. A run that cleared state and started no request is not
 * waiting on a callback.
 * @param {object} writer
 * @param {object} [origin]
 * @returns {boolean}
 */
export function asyncStartedInLatestRun(writer, origin) {
  const run = writer.runStarts ?? 0;
  if ((writer.lastAsyncRun ?? -1) !== run) {
    return false;
  }
  const site = origin === undefined ? '' : siteOf(origin);
  return site === '' || (writer.asyncStarts ?? []).some(start => start.run === run && siteOf(start) === site);
}

function noteSupersededWrite(meta) {
  const origin = inspectState.asyncOrigin;
  // Superseded means a newer run of the same effect started async work of its own. A rerun that
  // returned early, or a timer that keeps rescheduling itself, did not replace this callback.
  if (origin === undefined || (origin.meta.lastAsyncRun ?? 0) <= origin.run || meta.hidden === true
    || meta.readInOrigin === origin.error || !startedAgain(origin)) {
    return;
  }
  const from = origin.meta;
  pushWarning(
    'superseded-async-write',
    `set from a callback that ${entityName(from)} started in an earlier run. That ${from.kind} has run again since, `
    + 'so this value is for an older input and may overwrite a newer one. Ignore results from older runs, '
    + 'for example by checking a run counter or aborting the old request.',
    meta.id,
    true,
    { by: from.id, byName: entityName(from) },
  );
}

// Several writes to one signal in one task usually mean one action ran several handlers, such
// as listeners or timers added again without removing the old ones.
const TICK_ORIGINS = 8;

// A fake clock whose callbacks inspect cannot tell apart, because its timers could not be
// wrapped, such as jest's legacy mock timers, or because callbacks it already held could not be
// reached. Its writes would look like one action running several writers, so its ticks are not
// reported while it is installed.
function fakeClockOver() {
  if (inspectState.ownTimers === undefined) {
    return false;
  }
  try {
    const { setTimeout: later, setInterval: every } = globalThis;
    const opaque = inspectState.opaqueFakes;
    return !isOwnTimer(later) || !isOwnTimer(every) || opaque?.has(later) === true || opaque?.has(every) === true;
  } catch {
    return false;
  }
}

function notePerTick(meta, origin) {
  const { tick } = inspectState;
  if (meta.tickOfWrites === tick) {
    meta.writesThisTick++;
  } else {
    meta.tickOfWrites = tick;
    meta.writesThisTick = 1;
    meta.tickOrigins = [];
  }
  // The setter stacks of this tick's last few writes, so the peak can name its lines after the
  // short recent-writes list has moved on. Each keeps its write number, so a baseline taken partway
  // through the tick leaves out the writes made before it.
  if (origin !== undefined) {
    meta.tickOrigins.push({ error: origin, writeSeq: meta.lastWriteSeq });
    if (meta.tickOrigins.length > TICK_ORIGINS) {
      meta.tickOrigins.shift();
    }
  }
  // A source of 'other' means the tick may hold several I/O callbacks that inspect cannot tell apart.
  if (meta.writesThisTick >= REPEATED_IN_TICK && !(inspectState.tickSource === 'other' && fakeClockOver())) {
    // The rolling baseline and every checkpoint keep their own peak, measured from when each was
    // taken, so writes from before a summary are never added to writes after it.
    for (const baseline of allBaselines()) {
      const before = baseline.tick === tick ? (baseline.entities.get(meta.id)?.writesThisTick ?? 0) : 0;
      const count = meta.writesThisTick - before;
      if (count > (baseline.repeated.get(meta.id)?.count ?? 0)) {
        const origins = meta.tickOrigins.filter(entry => entry.writeSeq > baseline.writeSeq).map(entry => entry.error);
        // The event type, so the summary names only listeners that this kind of event runs.
        const eventType = inspectState.tickEventType;
        baseline.repeated.set(meta.id, { count, tick, source: inspectState.tickSource ?? 'other', origins, eventType });
      }
    }
  }
}

// The effects and computeds that have set a signal, kept on the signal too, so why finds the
// writer of every signal a writer sets, past the few its own writes list keeps.
const MAX_WRITERS = 20;

// `seq` is the write number of a write that changed the signal. Each writer's latest one is kept
// per signal, since a writer's own latest write may have gone to another signal.
function noteWrittenBy(meta, writerId, seq) {
  meta.writtenBy ??= new Set();
  if (meta.writtenBy.size < MAX_WRITERS) {
    meta.writtenBy.add(writerId);
  }
  if (seq !== undefined && meta.writtenBy.has(writerId)) {
    meta.writerSeqs ??= new Map();
    meta.writerSeqs.set(writerId, seq);
  }
}

// The effect or computed whose run started the callback that is setting a signal now, such as a
// .then() callback or a timer it set. Undefined for a set outside any such callback.
function asyncWriterOf(meta) {
  const from = inspectState.asyncOrigin?.meta;
  return from === undefined || from.hidden === true || from.id === meta.id ? undefined : from;
}

// A set from a callback a run started is that writer's, so why names it rather than calling the
// set one from outside any effect.
function noteAsyncWrite(from, meta) {
  meta.asyncWrittenBy ??= new Set();
  if (meta.asyncWrittenBy.size < MAX_WRITERS) {
    meta.asyncWrittenBy.add(from.id);
  }
  meta.lastAsyncSetSeq = meta.lastWriteSeq;
  // Each writer's latest set from a callback, so why can tell a run's write that no callback
  // has followed since, such as a loading flag a request never cleared.
  meta.asyncWriterSeqs ??= new Map();
  if (meta.asyncWriterSeqs.size < MAX_WRITERS || meta.asyncWriterSeqs.has(from.id)) {
    // Only the line the callback was started from is needed, so the writer's meta, which can
    // outlive the writer, is not kept by the signal.
    const started = inspectState.asyncOrigin;
    const origin = started === undefined ? undefined : { error: started.error };
    meta.asyncWriterSeqs.set(from.id, { writeSeq: meta.lastWriteSeq, tick: inspectState.tick, origin });
  }
  noteWrittenBy(meta, from.id, meta.lastWriteSeq);
}

// A run wrote the signal with this id, whether or not the value changed. Reading a signal with
// .value in order to write it is how an effect avoids a loop, so it is not a missed read.
function noteWriteBy(writer, written, id, seq) {
  writer.runWrites?.add(id);
  writer.untrackedFrom?.delete(id);
  writer.writes ??= new Set();
  if (writer.writes.size < MAX_WRITES) {
    writer.writes.add(id);
  }
  noteWrittenBy(written, writer.id, seq);
}

// Records which signals a run writes, so inspect can say that two effects feed each other. A
// write to a live signal's transport copy is the app's write to the placeholder it holds.
function noteRunWrite(run, meta) {
  const writer = run?._inspect;
  const id = meta.placeholderId ?? meta.id;
  if (writer === undefined || writer.id === id) {
    return;
  }
  writer.wroteThisRun = true;
  // The write number of its latest write, so a summary can tell a cycle that turned in its window.
  writer.lastWroteSeq = inspectState.writeSeq;
  writer.runChanges?.add(id);
  noteWriteBy(writer, meta.placeholderMeta ?? meta, id, inspectState.writeSeq);
}

// What kind of code made a write. 'event' is a listener, 'async' a callback a run started,
// 'untied' a write outside any run and event, such as after an await or in a timer, 'run' an
// effect or computed, and 'remote' the server. Undefined for kensington's own copies.
function writeKind(options = {}) {
  const { remote, plumbing, outside, asyncWriter, inEvent } = options;
  if (remote === true) {
    return 'remote';
  }
  if (plumbing) {
    return undefined;
  }
  if (!outside) {
    return 'run';
  }
  if (asyncWriter !== undefined) {
    return 'async';
  }
  return inEvent ? 'event' : 'untied';
}

// How many writes of each kind a signal got, with the setter stacks of the last few, so a listing
// can name every writer line and not only the lines of the last few writes.
const WRITER_ORIGINS = 3;

function noteWriterKind(meta, kind, origin) {
  meta.writerKinds ??= new Map();
  let entry = meta.writerKinds.get(kind);
  if (entry === undefined) {
    entry = { count: 0, origins: [] };
    meta.writerKinds.set(kind, entry);
  }
  entry.count++;
  if (origin !== undefined) {
    entry.origins.push(origin);
    if (entry.origins.length > WRITER_ORIGINS) {
      entry.origins.shift();
    }
  }
}

// The last few primitive values a signal held, with the kind of write that set each, so the
// summary can tell a write that put back a value from before the latest one. Strings of two or
// more characters and numbers only, since short values repeat by chance.
const HELD_VALUES = 16;
// A longer string is kept as a short key made from its length and a sample of its characters, so
// a large document set on every edit is not kept whole. Equal strings give equal keys.
const HELD_STRING = 200;
const HELD_SAMPLE = 512;
const HASH_MODULUS = 2 ** 32;

function isTellingValue(value) {
  return (typeof value === 'string' && value.length >= 2) || (typeof value === 'number' && Number.isFinite(value));
}

function heldKey(value) {
  if (!isTellingValue(value)) {
    return undefined;
  }
  // The key is kept, and a string compares by value, so a copy matches the value it came from.
  if (typeof value !== 'string' || value.length <= HELD_STRING) {
    return keptString(value);
  }
  let hash = 7;
  const step = Math.max(1, Math.floor(value.length / HELD_SAMPLE));
  for (let i = 0; i < value.length; i += step) {
    hash = ((hash * 31) + value.charCodeAt(i)) % HASH_MODULUS;
  }
  return keptString(`\u0000${value.length}:${hash}:${value.slice(0, 32)}:${value.slice(-32)}`);
}

// Trimmed and lower case, so a write that only normalizes what the user typed, such as a debounced
// trim, is not taken for an older value put back.
function normalized(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : value;
}

// The untied or async write of the current tick, so an effect that copies it into another signal
// in the flush that follows is tied to it. See noteHeldValue.
function noteOutsideWrite(kind, origin) {
  if (kind === 'untied' || kind === 'async') {
    inspectState.outsideWrite = { tick: inspectState.tick, origin };
  }
}

// True when a write puts back a value the signal held before its latest write from a listener,
// such as a server echo landing after the user typed more. When inspect knows when the callback
// was scheduled, it must have been scheduled before that listener write, and the value must be
// one the signal held by then. A callback scheduled after it, such as a debounced trim, a rollback
// after a failed save, or an undo, acts on what the user typed last. Without a schedule, as after
// an await on I/O, a write that only normalizes the latest value does not count.
function isWriteBack(meta, value, key) {
  const lastEvent = meta.lastEventWrite;
  if (lastEvent === undefined || key === undefined || Object.is(key, lastEvent.value)) {
    return false;
  }
  const scheduled = inspectState.scheduled;
  if (scheduled === undefined) {
    if (typeof value === 'string' && Object.is(normalized(value), normalized(lastEvent.text))) {
      return false;
    }
  } else if (scheduled.writeSeq >= lastEvent.writeSeq) {
    return false;
  }
  const by = scheduled === undefined ? lastEvent.writeSeq - 1 : scheduled.writeSeq;
  return meta.heldValues.some(entry => (
    entry.writeSeq < lastEvent.writeSeq && entry.writeSeq <= by && Object.is(entry.value, key)
  ));
}

function noteHeldValue(meta, value, options = {}) {
  const { kind, origin, updater } = options;
  meta.heldValues ??= [];
  const held = meta.heldValues;
  const seq = meta.lastWriteSeq;
  const key = heldKey(value);
  // An effect that copies an untied or async write of the same tick into this signal, as from a
  // response into a draft, is that write's, and named by its line.
  const outside = inspectState.outsideWrite;
  const fromOutside = kind === 'run' && outside?.tick === inspectState.tick && inspectState.scheduled !== undefined;
  if ((kind === 'untied' || kind === 'async' || fromOutside) && updater !== true && isWriteBack(meta, value, key)) {
    const lastEvent = meta.lastEventWrite;
    meta.writeBack = {
      seq,
      tick: inspectState.tick,
      value: briefValue(value),
      eventValue: lastEvent.brief,
      origin: fromOutside ? outside.origin : origin,
      eventOrigin: lastEvent.origin,
      throughRun: fromOutside,
      count: (meta.writeBack?.count ?? 0) + 1,
    };
  }
  if (kind === 'event') {
    meta.lastEventWrite = {
      writeSeq: seq,
      value: key,
      brief: briefValue(value),
      // The key is the short string itself, already copied.
      text: typeof value === 'string' && value.length <= HELD_STRING ? key : undefined,
      origin,
    };
  }
  const scheduled = inspectState.scheduled;
  held.push({
    writeSeq: seq,
    tick: inspectState.tick,
    value: key,
    kind,
    updater: updater === true,
    scheduled: kind === 'untied' || kind === 'async' ? scheduled : undefined,
  });
  if (held.length > HELD_VALUES) {
    held.shift();
  }
  noteOutsideWrite(updater === true ? undefined : kind, origin);
}

// The fields that name a record, in the order they are checked.
const IDENTITY_FIELDS = ['id', 'key', 'uuid', '_id'];

// The own field of a record that holds the row key, as mapWithKey('cid') keys rows, or undefined.
function keyFieldOf(value, key) {
  for (const field of Object.keys(value)) {
    if (Object.is(Object.getOwnPropertyDescriptor(value, field)?.value, key)) {
      return field;
    }
  }
  return undefined;
}

// True when a row key follows its record, so a key never holds another record. A key read from an
// id-like field, or any key that is not a whole number, such as a client key 'c1', names the item.
// A whole number in a field such as pos may be a position.
function keyFollowsItem(field, key) {
  return field !== undefined && (IDENTITY_FIELDS.includes(field) || !Number.isInteger(key));
}

// What a record is, as { field, text } where text is `field "value"`, from its first id-like field
// other than the row key's own field. A record with none is named by its other primitive fields
// when the key is a whole number in one of its fields, as a position is. Undefined for a value
// that names nothing, and for a row whose key follows its record.
function identityOf(value, key) {
  if (typeof value !== 'object' || value === null || isProxyValue(value)) {
    return undefined;
  }
  try {
    const keyField = key === undefined ? undefined : keyFieldOf(value, key);
    if (keyFollowsItem(keyField, key)) {
      return undefined;
    }
    for (const field of IDENTITY_FIELDS) {
      const id = field === keyField ? undefined : Object.getOwnPropertyDescriptor(value, field)?.value;
      if (typeof id === 'string' || typeof id === 'number') {
        return { field, text: `${field} ${JSON.stringify(id)}` };
      }
    }
    if (keyField === undefined) {
      return undefined;
    }
    const fields = [];
    const descriptions = [];
    for (const field of Object.keys(value)) {
      const data = Object.getOwnPropertyDescriptor(value, field)?.value;
      if (field !== keyField && (typeof data === 'string' || typeof data === 'number')) {
        fields.push(field);
        descriptions.push(`${field} ${JSON.stringify(data)}`);
        if (fields.length === 3) { break; }
      }
    }
    return fields.length === 0 ? undefined : { field: fields.join(' '), text: descriptions.join(', ') };
  } catch {
    // A value whose fields cannot be read names nothing.
  }
  return undefined;
}

// A mapWithKey row whose key now holds a different record, such as key 0 after the first item was
// deleted. State the row made stays with the key, so it moves to the other record. Only a change in
// the value of the field that named the record counts, so a record that gains an id or swaps a
// temporary id under a stable client key is still the same record.
function noteItemIdentity(meta, value) {
  const identity = identityOf(value, meta.rowKey);
  const before = meta.itemIdentity;
  if (identity !== undefined && before !== undefined && identity.field === before.field
    && identity.text !== before.text) {
    meta.identityChange = { seq: meta.lastWriteSeq, tick: inspectState.tick, from: before.text, to: identity.text };
  }
  meta.itemIdentity = identity ?? before;
}

// How many runs a write wakes, counted when it happens. Runtime plumbing such as the effect that
// keeps a mapWithKey row awake is left out, as the listings leave it out.
function subscribersNow(sig) {
  let count = 0;
  for (const fn of sig._inspectRead()[1]) {
    const subscriber = fn._inspect;
    if (subscriber !== undefined && subscriber.hidden !== true) {
      count++;
    }
  }
  return count;
}

// `fromApp` is true when the running effect or computed made the write. `updater` is true when
// set() was given a function, which computes the value from the current one, so it cannot
// overwrite a newer value with an older one.
export function noteSet(sig, remote, fromApp, next, updater) {
  const meta = metaOfSignal(sig);
  if (meta === undefined) {
    return;
  }
  const run = fromApp ? reactiveState?.currentEffect : undefined;
  advanceTick();
  meta.setCount++;
  meta.fanoutTotal += subscribersNow(sig);
  meta.lastWriteSeq = ++inspectState.writeSeq;
  meta.lastChangeTick = inspectState.tick;
  if (meta.kind === 'signal') {
    meta.noopsAfterChange = 0;
    // How many runs read the signal when it changed.
    if (sig._inspectRead()[1].size === 0) {
      meta.unreadSets++;
    }
    // kensington's own copies mirror an app write that inspect already recorded on the app's
    // signal, so they are never the action that wrote too often or too late.
    const plumbing = isPlumbing(meta);
    // A set outside any run, as from an event handler or a timer.
    const outside = (run === undefined || run === null) && remote !== true && !plumbing;
    if (outside && updater !== true) {
      noteSupersededWrite(meta);
    }
    noteType(meta, next);
    if (meta.rowKey !== undefined) {
      noteItemIdentity(meta, next);
    }
    // A burst of server updates is not one action running several writers.
    const origin = remote === true ? undefined : new Error('inspect setter');
    flattenLater(origin);
    // A run that makes a signal and writes it in a loop, as a temporary, is one action's own work.
    const writer = run?._inspect;
    const ownTemporary = writer !== undefined && meta.madeBy === writer.id && meta.madeInRun === writer.runStarts;
    if (remote !== true && !plumbing && !ownTemporary) {
      notePerTick(meta, origin);
    }
    // A set outside any run, so why can say a writer effect is not the only code that sets it. One
    // from a callback a run started belongs to that run.
    const asyncWriter = outside ? asyncWriterOf(meta) : undefined;
    // A set outside any run that no run is known to have started, and no event, such as a write
    // after an await. Several in a row can be responses landing out of order. See asyncRaces. An
    // updater builds on the current value, as an appended page does, so it never overwrites a
    // newer one. A listener run by dispatchEvent() in a DOM that sets only window.event is an event.
    const inEvent = outside && asyncWriter === undefined && eventNow() !== undefined;
    const untied = outside && asyncWriter === undefined && updater !== true && !inEvent;
    const kind = writeKind({ remote, plumbing, outside, asyncWriter, inEvent });
    if (asyncWriter !== undefined) {
      noteAsyncWrite(asyncWriter, meta);
    } else if (outside) {
      meta.outsideSets = (meta.outsideSets ?? 0) + 1;
      meta.lastOutsideSetTick = inspectState.tick;
      meta.lastOutsideSetSeq = meta.lastWriteSeq;
      meta.lastOutsideOrigin = origin;
    }
    meta.lastSnapshot = shallowSnapshot(next);
    meta.recentSets ??= [];
    meta.recentSets.push({
      seq: meta.lastWriteSeq,
      tick: inspectState.tick,
      value: briefValue(next),
      // Remote writes come from the server, where there is no app line to show.
      origin,
      untied,
      kind,
      // The write number when the callback that wrote it was scheduled, when inspect knows it. See
      // scheduledNow.
      scheduled: untied ? inspectState.scheduled?.writeSeq : undefined,
    });
    if (meta.recentSets.length > RECENT_SETS) {
      meta.recentSets.shift();
    }
    if (kind !== undefined) {
      noteWriterKind(meta, kind, origin);
      noteHeldValue(meta, next, { kind, origin, updater });
    }
  }
  noteRunWrite(run, meta);
  if (remote === true) {
    meta.remoteSets++;
  } else {
    // A write the app made, as opposed to one the server sent. A local write after a refused one
    // means the app moved on from it.
    meta.lastLocalWriteSeq = meta.lastWriteSeq;
  }
  if (meta.setCount % RATE_BATCH === 0) {
    checkRate(meta, 'sets');
  }
}

// set() with the value the signal already holds notifies nobody. That is expected for a
// primitive, but for an object or array it usually means the value was changed in place and
// then set back, so the first one is reported. `updater` is true when set() was given a function.
export function noteNoopSet(sig, value, updater) {
  let meta = metaOfSignal(sig);
  // The transport copy of a live signal only repeats what the app set on its placeholder.
  while (meta?.kind === 'signal' && meta.placeholderMeta !== undefined) {
    meta = meta.placeholderMeta;
  }
  // A computed that recomputes to the object it already holds goes through set() too. That is
  // normal, and sameValueRuns counts it, so only a signal the author writes is reported.
  if (meta === undefined || meta.kind !== 'signal') {
    return;
  }
  const writer = runningMeta();
  // A run that sets a signal it did not change still wrote it. A thrown run reached that write.
  if (writer !== undefined && writer.id !== meta.id) {
    noteWriteBy(writer, meta, meta.id);
  }
  const isObject = typeof value === 'object' && value !== null;
  // Setting the same object again is harmless when its contents did not change, such as picking
  // the row that is already selected. Only a changed object was changed in place.
  const mutated = isObject && changedSinceSet(meta, value);
  // An effect often resets a value to the one it may already have, such as loading.set(false)
  // on an empty query or the selected row set again after an unrelated row changed. That is a
  // guard, not a lost write. The lost write this counts, a captured value set again from a
  // handler, happens outside any run, or sets an object that was changed in place. An updater
  // such as set(n => Math.min(n + 1, max)) computes from the current value, so one that keeps it
  // is a clamp at its limit, not a lost write.
  if (!mutated && (writer !== undefined || updater === true)) {
    // Counted apart, so why can say a writer ran and kept the value, rather than that nothing
    // set it.
    meta.guardNoops = (meta.guardNoops ?? 0) + 1;
    meta.guardNoopBy = writer?.id;
    meta.guardNoopUpdater = writer === undefined;
    meta.guardNoopTick = inspectState.tick;
    return;
  }
  // A set that notified nobody still ran in a task of its own, so why can name its tick.
  advanceTick();
  meta.noopSets++;
  meta.noopsAfterChange = (meta.noopsAfterChange ?? 0) + 1;
  // A number set again from a timer or after an await is often a value captured before the change.
  // A string or flag set again, such as a tab clicked twice or a server echo, is usually harmless.
  meta.noopNumber = typeof value === 'number';
  meta.noopInEvent = eventNow() !== undefined;
  // The line that set it, so the summary can name it. Parsed lazily by recentNoopSource.
  meta.noopOrigin = new Error('inspect setter');
  flattenLater(meta.noopOrigin);
  meta.noopSource = undefined;
  // When the latest no-op set came, in run order, so why can still name it after the summary
  // window moved, for as long as a reader has not run since.
  meta.lastNoopRunSeq = inspectState.runSeq;
  meta.lastNoopTick = inspectState.tick;
  if (isObject) {
    meta.lastSnapshot = shallowSnapshot(value);
  }
  if (mutated) {
    meta.mutatedNoops++;
    // The write it followed. A later set that changes the value makes it history.
    meta.lastMutatedNoopWriteSeq = meta.lastWriteSeq ?? 0;
    // When it came, so why names this set rather than a later plain one.
    meta.lastMutatedNoopRunSeq = inspectState.runSeq;
    meta.lastMutatedNoopTick = inspectState.tick;
  }
  if (meta.noopWarned !== true && mutated) {
    meta.noopWarned = true;
    pushWarning(
      'set-same-reference',
      'set() was given the object it already holds, so nothing was notified. '
      + 'If it was changed in place, set a new object or array instead.',
      meta.id,
      true,
    );
  }
}

// True when the computed returned a source's value whose contents still match what was last set
// into that source. Then the change came from upstream, through a set(), and this computed only
// passed it along. A computed that sorts its source in place changes the contents without a set,
// so it still matches nothing and is still reported.
// A computed that passes another computed's value along is followed down to the signal it came from.
const PASS_THROUGH_DEPTH = 10;

function passesASourceThrough(run, result, depth = 0) {
  if (depth > PASS_THROUGH_DEPTH) {
    return false;
  }
  for (const dep of run?._cleanups ?? []) {
    const depMeta = metaOfSignal(dep);
    if (depMeta === undefined || !Object.is(dep._inspectRead?.()[0], result)) {
      continue;
    }
    if (depMeta.kind === 'signal') {
      if (depMeta.lastSnapshot !== undefined && !snapshotDiffers(depMeta.lastSnapshot, result)) {
        return true;
      }
    } else if (passesASourceThrough(depMeta.computedRun?.deref(), result, depth + 1)) {
      return true;
    }
  }
  return false;
}

// Recognize a then method without invoking an application getter.
export function isThenable(value) {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function') || isProxyValue(value)) {
    return false;
  }
  try {
    return typeof dataProperty(value, 'then') === 'function';
  } catch {
    return false;
  }
}

// The first object in the latest array result of a computed that held one, held weakly, so why can
// tell a computed that filters a copy of a signal's array captured earlier. See staleItemsFinding.
// An empty array keeps the item, since a filter that now excludes everything is the case to name.
// Any other result clears it, so a computed that switched to a scalar or to a list of primitives
// does not keep naming an item it no longer returns.
function noteResultItem(meta, result) {
  try {
    if (!isProxyValue(result) && Array.isArray(result)) {
      if (result.length === 0) {
        return;
      }
      for (let index = 0; index < Math.min(result.length, SNAPSHOT_LIMIT); index++) {
        const item = Object.getOwnPropertyDescriptor(result, index)?.value;
        if (typeof item === 'object' && item !== null && !isProxyValue(item)) {
          meta.lastItemRef = new WeakRef(item);
          return;
        }
      }
    }
  } catch {
    // A result inspect cannot read names no item.
  }
  meta.lastItemRef = undefined;
}

// Counts a computed rerun that produced the value it already had. When that value is an array or
// object whose contents changed since the last run, it was changed in place, so nothing that
// reads the computed was told.
export function noteSameValue(meta, result, previous, run) {
  if (meta === undefined) {
    return;
  }
  // So a computed that reads this one can follow a passed-along value back to its signal.
  meta.computedRun ??= new WeakRef(run);
  noteResultItem(meta, result);
  if (meta.runCount === 0 || !Object.is(result, previous)) {
    meta.lastChangeTick = inspectState.tick;
  } else {
    if (meta.waking !== true) {
      meta.sameValueRuns++;
    }
    // When it last kept its value, so why can tell whether that run came after a reader's last run.
    meta.lastSameSeq = inspectState.writeSeq;
    const changed = meta.resultSnapshot !== undefined && snapshotDiffers(meta.resultSnapshot, result)
      && !passesASourceThrough(run, result);
    if (changed) {
      // A later run that returns a new reference makes the in-place change history.
      meta.lastMutatedSeq = inspectState.writeSeq;
    }
    if (meta.mutationWarned !== true && changed) {
      meta.mutationWarned = true;
      pushWarning(
        'computed-mutated-value',
        'a computed returned the same array or object it returned last time, with different contents, '
        + 'so nothing that reads it updated. It was changed in place, often by sort(), reverse(), or splice() '
        + "on a signal's value, which changes that signal too, or by refilling one reused array. Return a new array "
        + 'or object on every run, for example with filter() or [...list].sort(), rather than reusing or mutating one.',
        meta.id,
      );
    }
  }
  meta.resultSnapshot = meta.hidden === true ? undefined : shallowSnapshot(result);
  if (meta.promiseWarned !== true && isThenable(result)) {
    meta.promiseWarned = true;
    pushWarning(
      'computed-returned-promise',
      'a computed returned a Promise, so its value is the Promise and not the result. '
      + 'An async function cannot be a computed. Signals read after an await are not tracked either. '
      + 'Compute from signals synchronously, and set a signal from the async code.',
      meta.id,
    );
  }
}

// These take the signal, effect handle, or run function itself and look the meta up, so
// the call site passes nothing the bundler has to keep when the hook is stubbed out.

// The label is a key, turned into text only once there is a meta to label, so inspect costs
// nothing while it is off.
export function describeSignal(sig, key) {
  const meta = metaOfSignal(sig);
  if (meta !== undefined) {
    describeMeta(meta, undefined, labelFromKey(key));
    // A signal a computed makes with a key is kept across its runs.
    if (key !== undefined && meta.madeBy !== undefined) {
      meta.keyed = true;
    }
  }
}

// A computed is labeled by its key, else by the function's name. Outside a computed the
// key does not affect identity, but it is still the name the author chose.
export function describeComputed(sig, kind, fn, key) {
  const meta = metaOfSignal(sig);
  if (meta !== undefined) {
    describeMeta(meta, kind, labelFromKey(key) || fn.name);
  }
}

// The app write the server refused, the latest app write of that value, else the latest app write.
function rejectedSetEntry(meta, tried) {
  const local = (meta.recentSets ?? []).filter(entry => entry.origin !== undefined);
  return local.findLast(item => briefText(item.value) === tried) ?? local.at(-1);
}

// The server refused a live write and put its own value back. Local state that assumed the
// write went through is now out of step, and nothing else says so.
export function noteLiveRejected(sig, reason, attempted, restored) {
  const meta = metaOfSignal(sig);
  if (meta === undefined || !inspectState.active) {
    return;
  }
  const tried = briefText(briefValue(attempted));
  const back = briefText(briefValue(restored));
  const entry = rejectedSetEntry(meta, tried);
  const at = entry === undefined ? '' : parseSource(stackOf(entry.origin)) ?? '';
  const where = at === '' ? '' : ` The refused set() was at ${at}.`;
  pushWarning(
    'live-write-rejected',
    `the server refused set(${tried}) on live signal "${sig._liveName}" (${reason ?? 'unknown'}) and put back `
    + `${back}.${where} State changed on the assumption that the write would succeed, such as a list of picked `
    + 'items, is now out of step. Undo it when set() rejects, or derive it from the live signal.',
    meta.id,
    true,
    {
      name: sig._liveName,
      attempted: tried,
      reason: reason ?? 'unknown',
      restored: back,
      at,
      // The tick and write number of the refused set, so why can find local state the same action set.
      ...(entry === undefined ? {} : { setTick: entry.tick, setSeq: entry.seq }),
      // The write number at the refusal, so a summary can tell local state set again after it.
      rejectedSeq: inspectState.writeSeq,
    },
  );
}

// Whether each prototype seen so far belongs to a class the platform defined. Keyed by window, then
// by prototype.
const platformPrototypes = new WeakMap();

// True when a prototype is the prototype of a class the platform defined, such as
// HTMLInputElement or Node. The platform puts each of its classes on the window as a
// non-enumerable property under the class name, while a class the app defines is either not on
// the window or was put there by an assignment or a var, which makes it enumerable. A class that
// customElements has a name for is the app's, wherever the window holds it. Only own data
// properties are read, so no getter of the app runs.
function isPlatformPrototype(proto, view) {
  // The answer depends on the window asked, so each window keeps its own.
  let known = platformPrototypes.get(view);
  if (known === undefined) {
    known = new WeakMap();
    platformPrototypes.set(view, known);
  }
  const cached = known.get(proto);
  if (cached !== undefined) {
    return cached;
  }
  let platform = false;
  const ctor = Object.getOwnPropertyDescriptor(proto, 'constructor')?.value;
  const name = typeof ctor === 'function' ? Object.getOwnPropertyDescriptor(ctor, 'name')?.value : undefined;
  if (typeof name === 'string' && name !== '') {
    const held = Object.getOwnPropertyDescriptor(view, name);
    const defined = view.customElements?.getName?.(ctor);
    platform = held !== undefined && !held.enumerable && held.value === ctor && ctor.prototype === proto
      && (defined === undefined || defined === null);
  }
  known.set(proto, platform);
  return platform;
}

// The window an element belongs to, read through the platform's own ownerDocument getter so an
// element class that overrides it is never run. A node in a template's content, or a document,
// has a document with no window, and the page's window stands in, since its classes are the same.
function viewOf(element) {
  const getter = Object.getOwnPropertyDescriptor(globalThis.Node?.prototype ?? {}, 'ownerDocument')?.get;
  const doc = getter === undefined ? undefined : getter.call(element);
  return doc?.defaultView ?? globalThis.window ?? globalThis;
}

// The property a platform class defines for a node, past any the app put over it on the node or
// on a class of its own, such as a custom element that overrides getAttribute or textContent.
// Undefined when no platform class defines it or the chain holds a Proxy.
// Where the window holds no Node class, as in a test that put only document on globalThis, no
// prototype can be told apart, and the nearest definition is used as a plain read would.
function platformMember(node, name) {
  let view;
  let nearest;
  for (let proto = Object.getPrototypeOf(node); proto !== null; proto = Object.getPrototypeOf(proto)) {
    if (isProxyValue(proto)) {
      return undefined;
    }
    const descriptor = Object.getOwnPropertyDescriptor(proto, name);
    if (descriptor === undefined) {
      continue;
    }
    nearest ??= descriptor;
    view ??= viewOf(node);
    if (isPlatformPrototype(proto, view)) {
      return descriptor;
    }
  }
  const knowsNode = view !== undefined && typeof Object.getOwnPropertyDescriptor(view, 'Node')?.value === 'function';
  return knowsNode ? undefined : nearest;
}

/**
 * Reads a DOM property, such as textContent or id, through the platform's own accessor, so reading
 * it never runs app code. Undefined when no platform class defines it.
 * @param {object} node
 * @param {string} name
 * @returns {unknown}
 */
export function platformGet(node, name) {
  const descriptor = platformMember(node, name);
  return typeof descriptor?.get === 'function' ? descriptor.get.call(node) : descriptor?.value;
}

/**
 * Calls a DOM method, such as getAttribute, as the platform defines it. Undefined when no platform
 * class defines it.
 * @param {object} node
 * @param {string} name
 * @param {unknown[]} args
 * @returns {unknown}
 */
export function platformCall(node, name, ...args) {
  const method = platformMember(node, name)?.value;
  return typeof method === 'function' ? method.apply(node, args) : undefined;
}

/**
 * Calls visit with each node between a content binding's two comments, in order, read through the
 * platform. The walk stops when visit returns false. Returns true when it reached the last comment,
 * and false when the comments are no longer in one parent in that order or visit stopped it. A read
 * that fails throws, for the caller to treat as unknown.
 * @param {object} first
 * @param {object} last
 * @param {(node: object) => boolean} visit
 * @returns {boolean}
 */
export function eachSlotNode(first, last, visit) {
  const parent = platformGet(first, 'parentNode');
  if (parent === null || parent === undefined || parent !== platformGet(last, 'parentNode')) {
    return false;
  }
  for (let node = platformGet(first, 'nextSibling'); node !== last; node = platformGet(node, 'nextSibling')) {
    if (node === null || node === undefined || visit(node) === false) {
      return false;
    }
  }
  return true;
}

// The text between a content binding's two comments, or undefined when they are no longer in one
// parent in that order.
function slotText(first, last) {
  let text = '';
  function addText(node) {
    const type = platformGet(node, 'nodeType');
    if (type !== ELEMENT_NODE && type !== TEXT_NODE) {
      return true;
    }
    const part = platformGet(node, 'textContent');
    if (typeof part !== 'string') {
      return false;
    }
    text += part;
    return true;
  }
  return eachSlotNode(first, last, addText) ? text : undefined;
}

// What a bound DOM property reads back, as { value }, read only through what the platform
// defines. A data property, own or inherited, gives its value. An accessor runs only when a
// platform class defines it, as HTMLInputElement defines value. An accessor the app defines,
// such as a custom element's getter, may read signals or run other app code, so it gives
// undefined and the property is not read back. The element itself may be a Proxy the platform
// made, as jsdom makes a select to index its options, so only a prototype is checked for one.
function readNativeProp(element, name) {
  let view;
  for (let proto = element; proto !== null; proto = Object.getPrototypeOf(proto)) {
    if (proto !== element && isProxyValue(proto)) {
      return undefined;
    }
    const descriptor = Object.getOwnPropertyDescriptor(proto, name);
    if (descriptor === undefined) {
      continue;
    }
    if (!('get' in descriptor)) {
      return { value: descriptor.value };
    }
    if (descriptor.get === undefined || proto === element) {
      return undefined;
    }
    view ??= viewOf(element);
    return isPlatformPrototype(proto, view) ? { value: descriptor.get.call(element) } : undefined;
  }
  return { value: undefined };
}

// What the page shows now for a binding's target, as { value }, or undefined when it cannot be
// read back. A content binding whose comments are no longer in one parent reads the element's
// whole text, as { removed: true, value }.
export function readBack(meta) {
  try {
    const element = meta?.elementRef?.deref();
    const target = meta?.target ?? '';
    if (element === undefined || target === '' || target === 'class' || target === 'style') {
      return undefined;
    }
    if (target === '(content)') {
      const first = meta.slot?.[0].deref();
      const last = meta.slot?.[1].deref();
      if (first === undefined || last === undefined) {
        return undefined;
      }
      const text = slotText(first, last);
      if (text === undefined) {
        const whole = platformGet(element, 'textContent');
        return typeof whole === 'string' ? { removed: true, value: keptText(whole) } : undefined;
      }
      return { value: text };
    }
    if (target.startsWith('prop:')) {
      return readNativeProp(element, target.slice('prop:'.length));
    }
    if (target.includes('(') || target.includes(':')) {
      return undefined;
    }
    // Undefined when the platform's getAttribute cannot be found, so the value is unknown.
    const value = platformCall(element, 'getAttribute', target);
    return value === undefined ? undefined : { value };
  } catch {
    return undefined;
  }
}

// The contents a run saw of each signal it read that had been changed in place since it was last
// set. A reader that saw the set contents keeps no entry. Then why can tell a reader that ran after
// an in-place change, and shows it, from one that ran before it. Only a value that differs from its
// last set is copied, so the common case costs one comparison per object read. An entry for a
// signal the run no longer reads is dropped, so a long-lived reader keeps only what it reads now.
function noteReadContents(meta, deps) {
  const current = meta.readContents === undefined ? undefined : new Set();
  for (const dep of deps) {
    const depMeta = metaOfSignal(dep);
    if (depMeta !== undefined) {
      current?.add(depMeta.id);
    }
    if (depMeta === undefined || depMeta.kind !== 'signal' || depMeta.lastSnapshot === undefined) {
      continue;
    }
    const value = dep._inspectRead()[0];
    if (snapshotDiffers(depMeta.lastSnapshot, value)) {
      meta.readContents ??= new Map();
      meta.readContents.set(depMeta.id, shallowSnapshot(value));
    } else {
      meta.readContents?.delete(depMeta.id);
    }
  }
  if (current !== undefined) {
    for (const id of meta.readContents.keys()) {
      if (!current.has(id)) {
        meta.readContents.delete(id);
      }
    }
  }
}

// The last value a binding wrote to the page, and what the element read back right after, so
// inspect can tell a binding that missed a change from an element that something else changed
// afterwards.
export function noteApplied(meta, value) {
  if (meta !== undefined) {
    noteReadContents(meta, [boundSignalOf(meta)]);
    meta.applied = true;
    meta.lastApplied = value;
    meta.readBack = readBack(meta);
  }
}

// The comments a content binding writes between, so inspect can read back what the page shows.
// The first apply runs before the slot is known, so the read back is taken again here.
export function noteBindingSlot(handle, first, last) {
  const meta = handle?._inspect;
  if (meta !== undefined) {
    meta.slot = [new WeakRef(first), new WeakRef(last)];
    if (meta.applied === true) {
      meta.readBack = readBack(meta);
    }
  }
}

// The transport's copy of a live signal declared before connectLive(). The app holds the
// placeholder, so writes it makes through the placeholder are recorded there.
export function linkLiveCopy(copy, placeholder) {
  const meta = metaOfSignal(copy);
  const placeholderMeta = metaOfSignal(placeholder);
  if (meta !== undefined && placeholderMeta !== undefined) {
    meta.transportCopy = true;
    meta.placeholderId = placeholderMeta.id;
    meta.placeholderMeta = placeholderMeta;
  }
}

// Runtime plumbing that would only add noise, such as the version counter behind a keyed
// computed or the effect that keeps a mapWithKey row awake. Hidden entities are left out
// of every listing, count, and dependency list.
// Takes a signal, or an effect handle.
export function hideHandle(handle) {
  const meta = metaOf(handle);
  if (meta !== undefined) {
    meta.hidden = true;
  }
}

export function attachSignalRows(sig, rows, label) {
  const meta = metaOfSignal(sig);
  if (meta !== undefined) {
    meta.rows = rows;
    // The handle is what the caller holds, even though an internal computed backs it.
    meta.internal = false;
    describeMeta(meta, undefined, label);
  }
}

// `origin` is the Error its tag recorded where the app created it. See recordTagOrigin.
export function attachHandleElement(handle, elementRef, target, label, origin) {
  const meta = handle._inspect;
  if (meta !== undefined) {
    if (origin !== undefined) {
      meta.origin = origin;
      meta.source = undefined;
    }
    meta.elementRef = elementRef;
    meta.target = target ?? '';
    describeMeta(meta, undefined, label);
    // The first apply runs before the element and target are known.
    if (meta.applied === true) {
      meta.readBack = readBack(meta);
    }
  }
}

// A tag's effect or binding is described before its first run, so one whose first run throws, and
// which never returns a handle, still names its element, target, and the tag's line. The next
// effect meta made for this callback takes it. Returns the callback.
export function describeNextEffect(fn, elementRef, target, label, origin) {
  if (inspectState.active) {
    inspectState.nextEffect = { fn, elementRef, target, label, origin };
  }
  return fn;
}

// The signals a run read last time. Compared after the run to find a dependency it dropped.
export function depsBeforeRun(meta, run) {
  return meta === undefined ? undefined : run._cleanups.slice();
}

function changedSince(dep, seq) {
  const depMeta = metaOfSignal(dep);
  return depMeta !== undefined && depMeta.hidden !== true && (depMeta.lastWriteSeq ?? 0) > seq ? depMeta : undefined;
}

// What the latest run stopped reading, and what changed before it, so why can say a branch such as
// `loading.get() ? 'Loading' : user.get()` dropped a signal rather than guess at another one.
function noteBranchDrops(meta, after, before, previousCheckedSeq) {
  meta.lastDropped = undefined;
  if (before.length === 0 || previousCheckedSeq === undefined) {
    return;
  }
  const kept = new Set(after);
  const ids = [];
  let firstDropped = -1;
  for (let index = 0; index < before.length; index++) {
    const dep = before[index];
    const depMeta = kept.has(dep) ? undefined : metaOfSignal(dep);
    if (depMeta !== undefined && depMeta.hidden !== true) {
      ids.push(depMeta.id);
      firstDropped = firstDropped === -1 ? index : firstDropped;
    }
  }
  if (ids.length > 0) {
    // The branch condition is read before what it guards, so the cause is the changed signal the
    // previous run read last before the first one dropped. Any changed one it still reads is the
    // fallback.
    const guards = before.slice(0, firstDropped).filter(dep => kept.has(dep)).reverse();
    const cause = guards.map(dep => changedSince(dep, previousCheckedSeq)).find(depMeta => depMeta !== undefined)
      ?? after.map(dep => changedSince(dep, previousCheckedSeq)).find(depMeta => depMeta !== undefined);
    meta.lastDropped = { ids, causeId: cause?.id, tick: inspectState.tick };
  }
}

// A run that something triggered, which then read nothing that changed, and dropped a signal
// that did change, has stopped depending on what triggered it. A value cached outside the
// run, in a module variable or a memo, is the usual cause. A run that still reads something
// that changed is left alone, because a branch such as `if (loading.get()) return` drops
// signals on purpose.
export function noteDroppedDeps(meta, run, before) {
  if (before === undefined) {
    return;
  }
  noteReadContents(meta, run._cleanups);
  const previousCheckedSeq = meta.depsCheckedWriteSeq;
  meta.depsCheckedWriteSeq = inspectState.writeSeq;
  noteBranchDrops(meta, run._cleanups, before, previousCheckedSeq);
  if (previousCheckedSeq === undefined || meta.droppedWarned === true || meta.hidden === true || before.length === 0) {
    return;
  }
  const after = run._cleanups;
  if (after.some(dep => changedSince(dep, previousCheckedSeq) !== undefined)) {
    return;
  }
  const kept = new Set(after);
  for (const dep of before) {
    const depMeta = kept.has(dep) ? undefined : changedSince(dep, previousCheckedSeq);
    if (depMeta !== undefined) {
      meta.droppedWarned = true;
      pushWarning(
        'dropped-dependency',
        `reran after ${depMeta.kind}#${depMeta.id} changed but did not read it this time, so it no longer updates when it changes. `
        + 'A value cached outside the callback, in a module variable or a memo, is the usual cause.',
        meta.id,
        false,
        { dropped: depMeta.id, kind: depMeta.kind },
      );
      return;
    }
  }
}

export function runStart(meta) {
  if (meta === undefined) {
    return 0;
  }
  if (meta.scheduledMark !== undefined) {
    enterScheduledMark(meta);
  }
  // What the last run that did not throw wrote, so a run that throws can say which of those it did
  // not reach. A run that threw stopped partway, so its writes are not what a run would reach.
  if (meta.runStarts !== undefined && meta.lastError?.run !== meta.runStarts) {
    meta.lastCleanRunWrites = meta.lastRunWrites;
  }
  meta.runStarts = (meta.runStarts ?? 0) + 1;
  noteDiscarded(meta);
  // An error recorded after this point came from inside this run. See noteError.
  meta.runStartEventSeq = inspectState.eventSeq;
  meta.wroteThisRun = false;
  // Writes and .value reads are kept per run, so an old branch never explains the current one.
  meta.runWrites = new Set();
  // Only the writes that changed a value. A set to the value already held notifies nobody, so it
  // cannot carry a loop on.
  meta.runChanges = new Set();
  meta.untrackedFrom = undefined;
  return inspectNow();
}

export function runEnd(meta, start) {
  if (meta === undefined) {
    return;
  }
  if (meta.outerMark !== undefined) {
    leaveScheduledMark(meta);
  }
  const elapsed = inspectNow() - start;
  meta.runCount++;
  meta.timeTotal += elapsed;
  if (elapsed > meta.timeMax) {
    meta.timeMax = elapsed;
  }
  meta.lastRunTick = inspectState.tick;
  // A signal whose write number is above this changed after the run ended.
  meta.lastRunWriteSeq = inspectState.writeSeq;
  // A run that woke a sleeping computed is over. See setMetaSleeping.
  meta.waking = false;
  // Orders runs, which write numbers cannot, since a run may write nothing.
  inspectState.runSeq++;
  meta.lastRunOrder = inspectState.runSeq;
  meta.lastRunWrote = meta.wroteThisRun === true;
  // Which signals the last run wrote, so a cycle can be called settled when its effects stopped
  // writing the signals that close the loop, even if they still write something else.
  meta.lastRunWrites = meta.runWrites;
  meta.lastRunChanges = meta.runChanges;
  if (meta.runCount % RATE_BATCH === 0) {
    checkRate(meta, 'runs');
  }
}

// The entity that last threw each error object, and the event it was recorded as. See noteError.
const errorThrowers = new WeakMap();

// What a run that threw on its first run had read, so the summary can tell a retry after one of
// those signals changed. The reader is passed in because this module never imports the runtime.
/**
 * The IDs of the signals an effect or computed run is subscribed to now. A binding holds its one
 * signal on its meta, because it never enters track().
 * @param {Function} [run]
 * @returns {number[]}
 */
export function runDepIds(run) {
  const ids = [];
  if (run === undefined) {
    return ids;
  }
  const bound = run._inspect === undefined ? undefined : boundSignalOf(run._inspect);
  if (bound !== undefined) {
    const id = run._inspect.state === 'active' ? metaOfSignal(bound)?.id : undefined;
    if (id !== undefined) {
      ids.push(id);
    }
    return ids;
  }
  for (const sig of run._cleanups) {
    const id = metaOfSignal(sig)?.id;
    if (id !== undefined) {
      ids.push(id);
    }
  }
  return ids;
}

export function noteFailedReads(meta, run) {
  if (meta !== undefined) {
    meta.failedReads = runDepIds(run);
    // Only a first run that throws comes here. Its stop is the error's, not its element leaving.
    meta.firstRunThrew = true;
    // A tag effect runs once its element is on the page. When that element leaves, its error goes
    // with it. See errorsSince.
    const element = meta.elementRef?.deref();
    meta.failedOnPage = element !== undefined && platformGet(element, 'isConnected') === true;
  }
}

// `stoppedBy` is true when the error itself stopped the entity, as a throw in an effect's first run
// does. That error stays the current state, since nothing ran after it.
export function noteError(meta, err, stoppedBy = false) {
  if (meta === undefined) {
    return;
  }
  // An error raised before the action's first write still belongs to that action.
  advanceTick();
  // An error that another run threw first and this one let through, as an effect that resumes or
  // creates another does, names the run that threw it. That run was nested inside this one, so it
  // recorded the error after this run started. Two runs that each throw one stored error, as the
  // readers of a failed resource do, each threw it themselves.
  const isObject = isObjectLike(err);
  const thrower = isObject ? errorThrowers.get(err) : undefined;
  const letThrough = thrower !== undefined && thrower.id !== meta.id
    && thrower.eventSeq > (meta.runStartEventSeq ?? Infinity);
  const eventSeq = ++inspectState.eventSeq;
  if (isObject && !letThrough) {
    errorThrowers.set(err, { id: meta.id, kind: meta.kind, label: meta.label, eventSeq });
  }
  meta.lastError = {
    // The run that threw it, by name only, so it holds none of that run's values.
    thrownBy: letThrough ? { kind: thrower.kind, id: thrower.id, label: thrower.label } : undefined,
    stoppedBy: stoppedBy === true,
    message: errorText(err),
    // Cut short like the message, so a retired meta keeps no large error text.
    stack: isErrorObject(err) ? keptText(stackOf(err)) : undefined,
    tick: inspectState.tick,
    eventSeq,
    // Which run threw. A later run that started means the error is history, not the current state.
    run: meta.runStarts ?? 0,
    // The signals the last clean run wrote that the failing run did not reach. A signal written
    // only on another branch is not one this run was going to write.
    skipped: [...(meta.lastCleanRunWrites ?? [])].filter(id => meta.runWrites?.has(id) !== true),
  };
  // Kept past garbage collection, so the error stays in the summary until something replaces it.
  retireMeta(meta);
}

export function noteRunError(run, err) {
  noteError(run._inspect, err);
}

// A run from resume() throws to its caller, not through a flush, so its error is recorded here.
export function resumeRun(run) {
  try {
    run();
  } catch (err) {
    noteRunError(run, err);
    throw err;
  }
}

export function noteFlush() {
  if (inspectState.active) {
    advanceTick();
  }
}

// Called for every throttledError and throttledWarn, before the console throttle, so the
// buffer still shows a warning the console suppressed. Repeats from the same entity in
// the same tick collapse into one entry with a count.
export function recordWarning(code, message, run, data) {
  if (inspectState.active) {
    pushWarning(code, message, run?._inspect?.id ?? runningMeta()?.id, true, data);
    // The runtime reads Date.now() next to throttle the console message. That read is not the run's.
    ownClock = 'once';
  }
}

// A timer callback starts a new task, so it starts a new tick. `timer` is the function that will
// run it, so a fake clock under a wrapper is known too. See timerTask.
function asTask(callback, timer) {
  return timerTask(callback, isFakeTimer(timer));
}

// kensington's own promise callbacks and timers. They go through the original then() and
// setTimeout(), so they never tie a callback to the app's run that happened to be running.
export function libraryThen(promise, onFulfilled, onRejected) {
  const then = inspectState.originalThen;
  if (then !== undefined) {
    try {
      return then.call(promise, onFulfilled, onRejected);
    } catch {
      // Not a native promise, such as a polyfilled thenable. Its own then() still works.
    }
  }
  return promise.then(onFulfilled, onRejected);
}

// What the global setTimeout calls once inspect's own wrappers are looked past, the function code
// would call with inspect off. Undefined when it is not a function.
function setTimeoutBelowInspect() {
  let current = globalThis.setTimeout;
  for (let depth = 0; depth < WRAPPER_DEPTH && isOwnTimer(current); depth++) {
    current = inspectState.wrappedTimers?.get(current);
  }
  return typeof current === 'function' && !isOwnTimer(current) ? current : undefined;
}

// The setTimeout code would call with inspect off, the current global with inspect's own wrappers
// looked past. So a fake clock a test installs after load runs kensington's timers too, and one it
// removes since, as clock.uninstall() and jest.useRealTimers() do, is never called again. The
// setTimeout from before inspect wrapped it is the fallback when no function is found that way.
export function libraryTimeout(callback, ms) {
  if (inspectState.originalSetTimeout === undefined) {
    return setTimeout(callback, ms);
  }
  const later = setTimeoutBelowInspect() ?? inspectState.originalSetTimeout;
  return later.call(globalThis, asTask(callback, later), ms);
}

function intervalWrapper(start) {
  return copyTimerProps(start, function setInterval(callback, ...rest) {
    const task = typeof callback === 'function' ? followCallback(asTask(callback, start), true) : callback;
    const handle = start.call(this, task, ...rest);
    if (!isHeldTimer(handle)) {
      holdInterval(handle, new Error('inspect interval'));
    }
    return handle;
  });
}

// A jest or vitest mock put on a global before kensington loaded, such as jest's legacy fake timers
// or a spy from a setup file, is left as it is, since the test reads the calls it records. Its
// callbacks are not followed. See isMockFunction.
function watchIntervals(scope) {
  const { setInterval: start, clearInterval: clear, clearTimeout: clearOne } = scope;
  if (typeof start !== 'function' || typeof clear !== 'function' || isMockFunction(start)) {
    return;
  }
  scope.setInterval = intervalWrapper(start);
  if (!isMockFunction(clear)) {
    scope.clearInterval = clearWrapper(clear, 'clearInterval');
  }
  if (typeof clearOne === 'function' && !isMockFunction(clearOne)) {
    scope.clearTimeout = clearWrapper(clearOne, 'clearTimeout');
  }
}

function listenerKey(type, options) {
  const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
  return `${type}|${capture}`;
}

// The members the platform reads from the options of addEventListener and removeEventListener, in
// the order it reads them. Inherited dictionary members come first, then the rest by name.
const ADD_OPTIONS = ['capture', 'once', 'passive', 'signal'];
const REMOVE_OPTIONS = ['capture'];

// The event type as the platform converts it, once. An object type runs its toString or
// Symbol.toPrimitive, which can answer differently each time, so the wrappers convert it here and
// pass the string on. A symbol throws, as it does in the platform.
function convertedType(type) {
  return `${type}`;
}

// Options an app passes can be read through getters, and a getter can answer differently each
// time. The wrappers read each member exactly once, as the platform would, and hand the platform a
// plain copy, so turning inspect on never changes how a listener is added. A member left undefined
// stays absent, since an absent passive differs from a false one. A getter that throws throws here,
// before anything is added, as it would in the platform's own conversion.
function listenerOptions(options, names) {
  if (options === null || (typeof options !== 'object' && typeof options !== 'function')) {
    return options;
  }
  const plain = {};
  for (const name of names) {
    const value = options[name];
    if (value !== undefined) {
      plain[name] = value;
    }
  }
  return plain;
}

// The method the target's prototype chain holds, under any own property put over it, such as a
// spy a test setup file installs before kensington loads. Inspect adds its own listeners through
// it, so a spy records only the app's calls.
function inheritedMethod(target, name, fallback) {
  try {
    for (let proto = Object.getPrototypeOf(target); proto !== null; proto = Object.getPrototypeOf(proto)) {
      const own = Object.getOwnPropertyDescriptor(proto, name)?.value;
      if (typeof own === 'function') {
        return own;
      }
    }
  } catch {
    // A proxy or exotic object. The method in reach is used.
  }
  return fallback;
}

// True when inspect leaves a listener's AbortSignal alone, because it has aborted or its aborted
// cannot be read without throwing. The platform reads its own state, so the app's call goes on.
function untrackedSignal(signal) {
  try {
    return signal?.aborted === true;
  } catch {
    return true;
  }
}

// A listener for these, even a passive one, can keep the page out of the back-forward cache, so
// inspect never adds its own for them.
const UNWATCHED_TYPES = new Set(['unload', 'beforeunload']);

function watchListeners(target, name) {
  const { addEventListener: add, removeEventListener: remove } = target;
  if (typeof add !== 'function' || typeof remove !== 'function') {
    return undefined;
  }
  const ownAdd = inheritedMethod(target, 'addEventListener', add);
  const ownRemove = inheritedMethod(target, 'removeEventListener', remove);
  // listener -> "type|capture" -> entry
  const byListener = new WeakMap();
  // The event types inspect notes dispatches of, one passive capture listener each, with how many
  // held listeners of that type there are. See noteDispatched. The capture listener comes off with
  // the last of them, so an app that names its events by id, such as `row:${id}`, does not leave
  // one behind for every name it ever used.
  const noted = new Map();
  function watchType(type) {
    if (UNWATCHED_TYPES.has(type)) {
      return;
    }
    const count = noted.get(type) ?? 0;
    noted.set(type, count + 1);
    if (count > 0) {
      return;
    }
    try {
      ownAdd.call(target, type, noteDispatched, { capture: true, passive: true });
    } catch {
      // A target that refuses it. Writes after an await then name no listeners.
    }
  }
  function unwatchType(type) {
    const count = noted.get(type);
    if (count === undefined) {
      return;
    }
    if (count > 1) {
      noted.set(type, count - 1);
      return;
    }
    noted.delete(type);
    try {
      ownRemove.call(target, type, noteDispatched, true);
    } catch {
      // A target that refuses it keeps the listener, which only notes the event type.
    }
  }
  target.addEventListener = function addEventListener(givenType, listener, given) {
    // A bare addEventListener() call in a module has no this and adds to the global object.
    const self = this ?? target;
    const type = convertedType(givenType);
    const options = listenerOptions(given, ADD_OPTIONS);
    const signal = options?.signal;
    const isListener = isObjectLike(listener);
    const key = listenerKey(type, options);
    const registrations = byListener.get(listener) ?? new Map();
    if (self !== target || !isListener || untrackedSignal(signal) || registrations.has(key)) {
      return add.call(self, type, listener, options);
    }
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    watchType(type);
    const entry = holdEntry({ kind: 'listener', what: `${name} ${type}`, target: name, type, origin: new Error('inspect listener') });
    let onceFired;
    function release() {
      if (registrations.get(key) !== release) {
        return;
      }
      registrations.delete(key);
      inspectState.held.delete(entry);
      try {
        signal?.removeEventListener('abort', release);
      } catch {
        // A signal that refuses it keeps a listener that does nothing once released.
      }
      if (onceFired !== undefined) {
        ownRemove.call(self, type, onceFired, capture);
      }
      unwatchType(type);
    }
    // A once listener is held until its event fires. A companion once listener, added just
    // before it, fires in the same dispatch and releases it.
    if (options?.once) {
      onceFired = () => {
        release();
      };
      ownAdd.call(self, type, onceFired, { capture, once: true });
    }
    let result;
    try {
      result = add.call(self, type, listener, options);
    } catch (err) {
      inspectState.held.delete(entry);
      if (onceFired !== undefined) {
        ownRemove.call(self, type, onceFired, capture);
      }
      unwatchType(type);
      throw err;
    }
    registrations.set(key, release);
    byListener.set(listener, registrations);
    // The app's listener is added by now, so inspect's bookkeeping never throws in its place.
    try {
      signal?.addEventListener('abort', release, { once: true });
    } catch {
      // A signal that refuses it. Its listener then stays held after an abort.
    }
    return result;
  };
  keepName(target.addEventListener, add);
  // Releases what a removal took off. A removal can pass through both this own wrapper and the one
  // on EventTarget.prototype, and release() does nothing the second time.
  function forget(type, listener, options) {
    if (isObjectLike(listener)) {
      byListener.get(listener)?.get(listenerKey(type, options))?.();
    }
  }
  target.removeEventListener = function removeEventListener(givenType, listener, given) {
    const self = this ?? target;
    const type = convertedType(givenType);
    const options = listenerOptions(given, REMOVE_OPTIONS);
    const result = remove.call(self, type, listener, options);
    if (self === target) {
      forget(type, listener, options);
    }
    return result;
  };
  keepName(target.removeEventListener, remove);
  return forget;
}

// A removal through EventTarget.prototype.removeEventListener.call(window, ...) skips the own
// wrapper watchListeners put on window and document, so the prototype's method releases too. It
// keeps the native method's name, length, and property attributes. `forgets` maps each watched
// target to what releases its listeners.
function watchPrototypeRemove(forgets) {
  try {
    const proto = globalThis.EventTarget?.prototype;
    const descriptor = proto === undefined ? undefined : Object.getOwnPropertyDescriptor(proto, 'removeEventListener');
    const remove = descriptor?.value;
    if (forgets.size === 0 || typeof remove !== 'function' || isMockFunction(remove)) {
      return;
    }
    function removeEventListener(givenType, listener, given) {
      const type = convertedType(givenType);
      const options = listenerOptions(given, REMOVE_OPTIONS);
      const result = remove.call(this, type, listener, options);
      forgets.get(this ?? globalThis)?.(type, listener, options);
      return result;
    }
    Object.defineProperty(removeEventListener, 'length', { value: remove.length, configurable: true });
    keepName(removeEventListener, remove);
    Object.defineProperty(proto, 'removeEventListener', { ...descriptor, value: removeEventListener });
  } catch {
    // A frozen prototype. Such a removal then stays held.
  }
}

// The async starts a run keeps, newest last, so a write can tell whether a newer run started work
// from the same line.
const ASYNC_STARTS = 16;

// A callback handed to .then(), .catch(), .finally(), or setTimeout() during a run keeps the run
// it came from. When it writes a signal after its effect or computed has started a newer run, the
// write is for an older input, such as a slow response landing after a faster one.
function originNow(inherit) {
  const meta = runningMeta();
  if (meta === undefined || meta.hidden === true) {
    return inherit ? inspectState.asyncOrigin : undefined;
  }
  meta.lastAsyncRun = meta.runStarts ?? 0;
  // Where the run started it, so a later run that started async work elsewhere, such as a focus
  // call after a guarded load, does not make this callback's write superseded.
  const origin = { meta, run: meta.lastAsyncRun, error: new Error('inspect async') };
  flattenLater(origin.error);
  meta.asyncStarts ??= [];
  meta.asyncStarts.push(origin);
  if (meta.asyncStarts.length > ASYNC_STARTS) {
    meta.asyncStarts.shift();
  }
  return origin;
}

function timeoutWrapper(later) {
  return copyTimerProps(later, function setTimeout(callback, ...rest) {
    if (typeof callback !== 'function') {
      return later.call(this, callback, ...rest);
    }
    const origin = originNow(false);
    const task = followCallback(asTask(callback, later), true);
    return later.call(this, origin === undefined ? task : withStateKey('asyncOrigin', origin, task), ...rest);
  }, 'timeout');
}

function watchAsyncOrigins(scope) {
  const proto = scope.Promise?.prototype;
  const original = proto?.then;
  if (typeof original === 'function') {
    inspectState.originalThen = original;
    // catch() and finally() call then(), so this covers them too. An await does not, so a write
    // after an await in an async function is not tied to a run.
    proto.then = function then(onFulfilled, onRejected) {
      // A promise chain carries the run along. A timer does not, so a clock that reschedules
      // itself is not tied to the run that first started it.
      const origin = originNow(true);
      const scheduled = scheduledNow(true);
      const tied = origin !== undefined;
      const fulfilled = tied ? withStateKey('asyncOrigin', origin, onFulfilled) : onFulfilled;
      const rejected = tied ? withStateKey('asyncOrigin', origin, onRejected) : onRejected;
      return original.call(
        this,
        followCallback(withStateKey('scheduled', scheduled, fulfilled)),
        followCallback(withStateKey('scheduled', scheduled, rejected)),
      );
    };
    keepName(proto.then, original);
  }
  // A microtask keeps the schedule of the code that queued it. See scheduledNow.
  const micro = scope.queueMicrotask;
  if (typeof micro === 'function' && !isMockFunction(micro)) {
    scope.queueMicrotask = copyTimerProps(micro, function queueMicrotask(callback) {
      return micro.call(this, withStateKey('scheduled', scheduledNow(true), callback));
    });
  }
  const later = scope.setTimeout;
  if (typeof later === 'function') {
    inspectState.originalSetTimeout = later;
    // A mock is left as it is. See watchIntervals.
    if (!isMockFunction(later)) {
      scope.setTimeout = timeoutWrapper(later);
    }
  }
}

// Node's setImmediate callbacks are tasks too. They carry no run, only a new tick.
function immediateWrapper(soon) {
  return copyTimerProps(soon, function setImmediate(callback, ...rest) {
    const task = typeof callback === 'function' ? followCallback(asTask(callback, soon), true) : callback;
    return soon.call(this, task, ...rest);
  }, 'immediate');
}

function watchImmediates(scope) {
  const soon = scope.setImmediate;
  // A mock is left as it is. See watchIntervals.
  if (typeof soon === 'function' && !isMockFunction(soon)) {
    scope.setImmediate = immediateWrapper(soon);
  }
}

Object.assign(LOAD_WRAPPERS, {
  setTimeout: timeoutWrapper,
  setInterval: intervalWrapper,
  setImmediate: immediateWrapper,
  clearTimeout: clearWrapper,
  clearInterval: clearWrapper,
});

// The names of the accessors on a prototype chain, below HTMLElement.
function prototypeAccessors(start) {
  const names = new Set();
  const stop = globalThis.HTMLElement?.prototype;
  let proto = start;
  while (proto !== null && proto !== stop) {
    for (const name of Object.getOwnPropertyNames(proto)) {
      const descriptor = Object.getOwnPropertyDescriptor(proto, name);
      if (descriptor !== undefined && (descriptor.get !== undefined || descriptor.set !== undefined)) {
        names.add(name);
      }
    }
    proto = Object.getPrototypeOf(proto);
  }
  return names;
}

// The own data properties of an element that hide one of the given class accessors.
function shadowingProps(element, accessors) {
  return Object.getOwnPropertyNames(element).filter(prop => (
    accessors.has(prop) && Object.hasOwn(Object.getOwnPropertyDescriptor(element, prop) ?? {}, 'value')
  ));
}

/**
 * The own data properties of an upgraded custom element that hide an accessor of its class. A
 * property set on the element before customElements.define() stays on the element after the
 * upgrade, so the class setter never runs for it. An own accessor is left out, since an element
 * that defines one on itself does so on purpose. `beforeDefine` is true when inspect saw one of them
 * on the element just before define, false when it saw the element then without them, so a class
 * field or the constructor made them, and undefined when the element was not in the document then.
 * The class comes from the element's own prototype, so scoped registries work too.
 * @param {Element} element
 * @returns {{ props: string[], beforeDefine: boolean | undefined } | undefined}
 */
export function shadowedAccessors(element) {
  try {
    const name = element === undefined || element === null ? undefined : platformGet(element, 'localName');
    if (typeof name !== 'string' || !name.includes('-')) {
      return undefined;
    }
    // The names of the accessors the custom element class defines, below HTMLElement.
    const accessors = prototypeAccessors(Object.getPrototypeOf(element));
    if (accessors.size === 0) {
      return undefined;
    }
    const props = shadowingProps(element, accessors);
    if (props.length === 0) {
      return undefined;
    }
    const early = inspectState.shadowedAtDefine?.get(element);
    return { props, beforeDefine: early === undefined ? undefined : props.some(prop => early.has(prop)) };
  } catch {
    return undefined;
  }
}

// The most elements kept for the summary's list of properties set before define.
const SET_EARLY_LIMIT = 20;

// Keeps an element that had a property set before its element was defined, by WeakRef, for the
// summary. See setBeforeDefine.
function noteSetEarly(element) {
  inspectState.setEarly ??= [];
  inspectState.setEarly.push({ ref: new WeakRef(element), tick: inspectState.tick });
  if (inspectState.setEarly.length > SET_EARLY_LIMIT) {
    inspectState.setEarly.shift();
  }
}

// The own data properties of each element named `name` in the document that hide an accessor of
// the class about to be defined for it, kept by element, an empty set when it has none. See
// watchDefine.
function noteSetBeforeDefine(name, constructor) {
  const accessors = typeof constructor === 'function' ? prototypeAccessors(constructor.prototype) : new Set();
  if (accessors.size === 0) {
    return;
  }
  const found = globalThis.document?.getElementsByTagName?.(name) ?? [];
  for (let i = 0; i < found.length; i++) {
    const props = shadowingProps(found[i], accessors);
    inspectState.shadowedAtDefine ??= new WeakMap();
    inspectState.shadowedAtDefine.set(found[i], new Set(props));
    if (props.length > 0) {
      noteSetEarly(found[i]);
    }
  }
}

// Notes the own properties of elements already in the document that will hide a class accessor
// when their element is defined, so why can tell a property set before customElements.define()
// from a class field or constructor assignment of that name. They are read before the original
// define runs, since the upgrade runs the constructor. A class with no accessors on its prototype
// yet skips the scan, which walks the whole document, and its elements are left unknown. The wrapper
// goes on CustomElementRegistry.prototype with the original's property attributes, so a later
// patch of the prototype still runs, define.length stays 2, and scoped registries are covered too.
function watchDefine(registry) {
  const proto = Object.getPrototypeOf(registry);
  const descriptor = proto === null ? undefined : Object.getOwnPropertyDescriptor(proto, 'define');
  const original = descriptor?.value;
  const replaceable = descriptor?.writable === true || descriptor?.configurable === true;
  if (typeof original !== 'function' || isMockFunction(original) || !replaceable) {
    return;
  }
  function define(name, constructor, ...options) {
    try {
      noteSetBeforeDefine(name, constructor);
    } catch {
      // Inspect never breaks define(). The note is only lost.
    }
    return original.call(this, name, constructor, ...options);
  }
  keepName(define, original);
  Object.defineProperty(proto, 'define', { ...descriptor, value: define });
}

// Notes the real timers behind the fake clock that is on the globals when inspect loads, which
// the clock puts back when it is removed. See isBaseTimer.
function noteLoadBases(scope) {
  for (const name of WRAPPED_TIMERS) {
    try {
      const real = isFakeTimer(scope[name]) ? realTimer(scope[name], name) : undefined;
      if (real !== undefined) {
        inspectState.loadBases ??= new WeakSet();
        inspectState.loadBases.add(real);
      }
    } catch {
      // A global that cannot be read is no fake.
    }
  }
}

// Notes on the run in progress that it read the clock, as Date.now() or performance.now(). Time is
// not a signal, so a computed or binding that reads it never reruns as time passes. Only the latest
// run's read counts. See clockReadOf.
function clockWrapper(original, name) {
  function now(...args) {
    if (ownClock === 'once') {
      ownClock = false;
    } else if (ownClock !== true) {
      const meta = peekSharedReactiveState('signal')?.currentEffect?._inspect;
      if (meta !== undefined) {
        meta.clockRead = { name, run: meta.runStarts };
      }
    }
    return original.apply(this, args);
  }
  return now;
}

function watchClock(scope) {
  for (const [owner, name] of [[scope.Date, 'Date.now()'], [scope.performance, 'performance.now()']]) {
    const original = owner?.now;
    if (typeof original === 'function' && !isMockFunction(original)) {
      try {
        owner.now = keepName(clockWrapper(original, name), original);
      } catch {
        // A clock that cannot be replaced stays unwatched.
      }
    }
  }
}

/**
 * The clock read the latest run of an entity made, such as 'Date.now()', or undefined.
 * @param {object} meta
 * @returns {string | undefined}
 */
export function clockReadOf(meta) {
  return meta?.clockRead !== undefined && meta.clockRead.run === meta.runStarts ? meta.clockRead.name : undefined;
}

function watchHeld() {
  try {
    noteLoadBases(globalThis);
    watchClock(globalThis);
    watchIntervals(globalThis);
    watchImmediates(globalThis);
    watchAsyncOrigins(globalThis);
    if (typeof globalThis.document !== 'undefined') {
      const forgets = new Map();
      for (const [target, name] of [[globalThis, 'window'], [globalThis.document, 'document']]) {
        const forget = watchListeners(target, name);
        if (forget !== undefined) {
          forgets.set(target, forget);
        }
      }
      watchPrototypeRemove(forgets);
    }
    if (typeof globalThis.customElements === 'object' && globalThis.customElements !== null) {
      watchDefine(globalThis.customElements);
    }
  } catch {
    // A frozen global. Inspect works without this.
  }
}

if (inspectState.active) {
  registerRuntime();
}

// One set of page listeners, however many copies of the runtime share this state.
if (inspectState.active && inspectState.watching !== true) {
  inspectState.watching = true;
  // Taken before watchHeld wraps the globals.
  nativeTimers();
  watchPage();
  watchHeld();
}

// Hydrations whose client render shows other text than the server's HTML, newest last.
const HYDRATION_LIMIT = 20;
// How far into each tree the text check looks.
const HYDRATION_NODES = 2000;

// Elements whose content the HTML parser treats differently from a client render, so they are never
// compared. A noscript holds text when scripts run, and a template holds a fragment.
const HYDRATION_SKIPPED = new Set(['noscript', 'template']);
// Sections the HTML parser adds to a table written without them, so their rows stand in for them.
const TABLE_SECTIONS = new Set(['tbody', 'thead', 'tfoot']);

// An element's tag name in lower case, or undefined for another node. Hydration reads the app's
// elements, so each read goes through the platform. See platformGet.
function tagOf(node) {
  if (node === null || node === undefined || platformGet(node, 'nodeType') !== ELEMENT_NODE) {
    return undefined;
  }
  const name = platformGet(node, 'localName');
  return typeof name === 'string' ? name.toLowerCase() : '';
}

function childElements(node) {
  const children = platformGet(node, 'children');
  return children === undefined || children === null ? [] : [...children];
}

// The child elements of a node that a hydration compares, with a table's sections replaced by
// their rows, so a server tree with a parser-made tbody pairs with a client tree without one.
function hydratedChildren(nodes, inTable) {
  const found = [];
  for (const node of nodes) {
    const name = tagOf(node);
    if (name === undefined || HYDRATION_SKIPPED.has(name)) {
      continue;
    }
    if (inTable && TABLE_SECTIONS.has(name)) {
      found.push(...hydratedChildren(childElements(node), false));
    } else {
      found.push(node);
    }
  }
  return found;
}

// An element's own text, without its child elements', trimmed.
function ownText(element) {
  let text = '';
  function next(node) {
    return platformGet(node, 'nextSibling');
  }
  for (let node = platformGet(element, 'firstChild'); node !== null && node !== undefined; node = next(node)) {
    if (platformGet(node, 'nodeType') === TEXT_NODE) {
      text += platformGet(node, 'data');
    }
  }
  return text.trim();
}

function elementName(element) {
  const tag = tagOf(element) || 'node';
  const id = platformGet(element, 'id');
  return typeof id === 'string' && id !== '' ? `${tag}#${id}` : tag;
}

/**
 * The custom elements on the page that still have an own property, set before customElements.define,
 * that hides a setter of their class. A class that moves such a property onto its setter, as in
 * connectedCallback, leaves none, so only the ones that still hold are listed.
 * @returns {{ element: Element, name: string, props: string[], tick: number }[]}
 */
export function setBeforeDefine() {
  const found = [];
  for (const entry of inspectState.setEarly ?? []) {
    const element = entry.ref.deref();
    if (element === undefined || element === null || platformGet(element, 'isConnected') !== true) {
      continue;
    }
    const early = inspectState.shadowedAtDefine?.get(element);
    const props = (shadowedAccessors(element)?.props ?? []).filter(prop => early?.has(prop) === true);
    if (props.length > 0) {
      found.push({ element, name: elementName(element), props, tick: entry.tick });
    }
  }
  return found;
}

// The two lists paired by position, last pair first, so popping them walks in document order.
function pairsOf(before, after) {
  const pairs = [];
  for (let i = Math.min(before.length, after.length) - 1; i >= 0; i--) {
    pairs.push([before[i], after[i]]);
  }
  return pairs;
}

function noteHydrationChange(options = {}) {
  const { name, element, from, to } = options;
  inspectState.hydrations ??= [];
  inspectState.hydrations.push({
    name,
    element: elementName(element),
    elementRef: new WeakRef(element),
    from: briefValue(from),
    to: briefValue(to),
    tick: inspectState.tick,
    // Numbered, so a summary can tell the ones in its window. See captureBaseline.
    seq: ++inspectState.hydrationSeq,
  });
  if (inspectState.hydrations.length > HYDRATION_LIMIT) {
    inspectState.hydrations.shift();
  }
}

/**
 * Hydration is about to put the client render in place of the server's HTML. The two trees are
 * walked together, element by element, and the first element whose own text differs is kept, so
 * a summary can say the client render differs from the server's, as when a context value differs
 * between them. The walk stops at the first element whose tag differs, since past that point the
 * trees no longer pair up. The changed client element is held weakly, so why() can tell its
 * bindings from others on elements with the same tag.
 * @param {string} name The component name.
 * @param {Node[]} serverNodes The server's mount elements.
 * @param {Node[]} clientNodes The client render.
 */
export function noteHydrated(name, serverNodes, clientNodes) {
  if (!inspectState.active) {
    return;
  }
  try {
    const stack = pairsOf(hydratedChildren([...serverNodes], false), hydratedChildren([...clientNodes], false));
    let compared = 0;
    while (stack.length > 0 && compared < HYDRATION_NODES) {
      const [before, after] = stack.pop();
      compared++;
      if (tagOf(before) !== tagOf(after)) {
        return;
      }
      const from = ownText(before);
      const to = ownText(after);
      if (from !== to) {
        noteHydrationChange({ name, element: after, from, to });
        return;
      }
      const inTable = tagOf(after) === 'table';
      const serverChildren = hydratedChildren(childElements(before), inTable);
      stack.push(...pairsOf(serverChildren, hydratedChildren(childElements(after), inTable)));
    }
  } catch {
    // A tree inspect cannot read. Hydration goes on as it would without inspect.
  }
}

// Labels the item signal and the row computed that mapWithKey makes for a key. The item signal
// mirrors the app's list, so it is marked derived and its writes are never blamed on the app.
export function labelMapRow(item, inner, key) {
  const meta = metaOfSignal(item);
  if (meta === undefined) {
    return;
  }
  meta.derived = true;
  // The key, and what the item it holds is, so a write that gives the key another item can be told
  // apart. See noteItemIdentity.
  meta.rowKey = key;
  meta.itemIdentity = identityOf(item._readInternal?.(), key);
  const label = labelFromKey(key);
  if (label !== '') {
    describeSignal(item, `item ${label}`);
    describeSignal(inner, `row ${label}`);
  }
}

