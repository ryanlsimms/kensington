// inspect.repeat() for kensington/inspect. Runs an action again and again, counts what the action
// made that stays alive after each run, and reports the counts that kept going up.
//
// What the action made is decided when it is made, not by when it shows up. hook.js marks every
// effect, binding, signal, computed, interval, and listener made while a repeat runs with the run of
// the action that made it, or with the repeat's outside mark when other code made it. See
// startRepeatSession. Only marked entities are counted, so background work that happens to run
// during a repeat is reported apart and never blamed on the action.

import { _depIdsSnapshot, applyPendingReactiveUpdates } from '../reactive/signal.js';
import { collect, isStopped, subscriberIds } from './entities.js';
import { formatRepeat, repeatToData } from './format.js';
import {
  ACTION_TURNS,
  boundSignalOf,
  clearCreationMark,
  copyTimerProps,
  endRepeatSession,
  fakeClockOf,
  flattenHeldStacks,
  followCallback,
  inspectClearTimeout,
  inspectImmediate,
  inspectState,
  inspectTimeout,
  isFakeTimer,
  isMockFunction,
  isOwnTimer,
  keepName,
  keepThroughMicrotasks,
  otherRuntimes,
  pruneHeld,
  releaseOnHandle,
  repeatRunMarks,
  runDepIds,
  startRepeatSession,
  withCreationMark,
  wrapFakeClock,
} from './hook.js';
import { onPage } from './page.js';
import {
  errorText,
  FORMATS,
  isSignal,
  metaOf,
  metaOfSignal,
  oneOfProblem,
  REPEAT_OPTIONS,
  stackOf,
  unknownOptions,
} from './shared.js';
import { parseSource, sourceOf } from './source.js';

const REPEAT_TIMES = 5;
const REPEAT_LIMIT = 50;
// The warm-up sample and at least two more, so there are two changes to compare.
const MIN_SAMPLES = 3;
// A count that grew in some runs and never went down must have grown in at least this many.
const MIN_PARTIAL_RISES = 2;
// How long one run of the action may take before the repeat gives up, at least this many
// milliseconds and at least this many times wait.
const SETTLE_LIMIT_MS = 5000;
const SETTLE_LIMIT_WAITS = 20;
// The longest delay a timer holds. A longer one wraps to 1 ms. The deadline for a run is
// SETTLE_LIMIT_WAITS times wait, so wait may be at most that share of it.
const MAX_TIMER_MS = 2 ** 31 - 1;
const MAX_WAIT_MS = Math.floor(MAX_TIMER_MS / SETTLE_LIMIT_WAITS);
// New entities held only by app objects are listed when at least this many from one line are alive.
const UNSEEN_MIN = 2;
// Sets after its run settled that make a signal nothing reads count as still being written.
const STILL_WRITTEN_SETS = 2;
// What other code made during the repeat is listed when at least this many are still alive.
const BACKGROUND_MIN = 2;
// At most this many lines of what other code made.
const BACKGROUND_LINES = 3;

export const REPEAT_BUSY = 'another inspect.repeat() is still running. Await it before starting the next one, '
  + 'since both would mark what the other one\'s action makes.';

const REPEAT_USAGE = 'inspect.repeat(action, { times, wait, format }) runs action once to warm up, then the '
  + 'given number of times (5 by default), and reports what kept growing. action may be async.';

// How many of inspect's own immediates may pass while a 0 ms timer has not fired before the
// timers count as stopped. Real timers fire within the first few.
const STOPPED_CLOCK_IMMEDIATES = 20000;

// An action that has not settled after this many more of inspect's immediates, with the timers
// stopped, is given up on. Bun stops every clock as well, so there is no time to measure.
const STOPPED_ACTION_IMMEDIATES = 100000;

// How long a 0 ms timer from the global setTimeout may lag one of inspect's own before the global
// one counts as a fake clock's. Longer than the 20 ms a fake clock that follows real time, such as
// vitest's shouldAdvanceTime, waits between steps.
const FAKE_CLOCK_GRACE_MS = 25;

// Ends a wait early when the timers are stopped, as Bun's fake timers stop them, since none of
// the timers the wait is for can fire then. A 0 ms timer is the probe. Immediates still run, so
// once many have passed without it the clock counts as stopped.
function watchStoppedClock(finish, limit = STOPPED_CLOCK_IMMEDIATES) {
  let fired = false;
  const probe = inspectTimeout(() => { fired = true; }, 0);
  let count = 0;
  function step() {
    if (fired) {
      return;
    }
    count++;
    if (count >= limit) {
      inspectClearTimeout(probe);
      finish();
    } else {
      inspectImmediate(step);
    }
  }
  inspectImmediate(step);
  // Stops watching, once what the wait was for has happened.
  return function stopWatching() {
    if (!fired) {
      fired = true;
      inspectClearTimeout(probe);
    }
  };
}

// The repeat's own waits use inspect's timers, so a fake clock, such as one a test installed,
// never holds the repeat up.
function afterTask(ms) {
  return new Promise(resolve => {
    const wait = { done: false, handle: undefined };
    function finish() {
      if (!wait.done) {
        wait.done = true;
        inspectClearTimeout(wait.handle);
        resolve();
      }
    }
    wait.handle = inspectTimeout(finish, ms);
    if (wait.handle === undefined) {
      finish();
      return;
    }
    watchStoppedClock(finish);
  });
}

// What a jest, vitest, or node:test mock function runs when called, so a call through it is not
// recorded as the test's. A vitest spy over a fake timer carries the fake's clock, whose own timer
// of the same name stands in. Undefined when a mock does not say, as a node:test mock never does.
function unmocked(fn, name) {
  if (!isMockFunction(fn)) {
    return fn;
  }
  try {
    const implementation = fn.getMockImplementation?.();
    if (typeof implementation === 'function') {
      return implementation;
    }
    const clock = fakeClockOf(fn);
    if (typeof clock?.[name] === 'function') {
      return function viaClock(...args) {
        return clock[name](...args);
      };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

// Which clock the action's timers run on. A 0 ms timer from the global setTimeout races one of
// inspect's own. 'fake' when inspect's fires and the global one does not, as under the fake clocks
// of sinon, jest, vitest, and Node's mock.timers. 'stopped' when neither fires, as under Bun's fake
// timers. Otherwise 'real'. A jest or vitest mock races through the implementation it wraps, so the
// test's call counts stay its own, or through its fake clock. A mock that says neither is taken as
// real.
function probeClock(globalStart, globalClear) {
  const start = unmocked(globalStart, 'setTimeout');
  const clear = unmocked(globalClear, 'clearTimeout');
  if (start === undefined) {
    return Promise.resolve('real');
  }
  return new Promise(resolve => {
    let done = false;
    let globalFired = false;
    let handle;
    let own;
    let stopWatching = () => {};
    function finish(kind) {
      if (done) {
        return;
      }
      done = true;
      stopWatching();
      if (kind !== 'real') {
        inspectClearTimeout(own);
        try {
          clear?.call(globalThis, handle);
        } catch {
          // A fake clock that cannot clear only keeps one empty timer.
        }
      }
      resolve(kind);
    }
    try {
      handle = start.call(globalThis, () => {
        globalFired = true;
        finish('real');
      }, 0);
    } catch {
      finish('real');
      return;
    }
    own = inspectTimeout(() => {
      own = inspectTimeout(() => finish(globalFired ? 'real' : 'fake'), FAKE_CLOCK_GRACE_MS);
    }, 0);
    if (own === undefined) {
      finish('real');
      return;
    }
    stopWatching = watchStoppedClock(() => finish('stopped'));
  });
}

// Read once at load, before a test can install a fake clock.
const performanceNow = typeof globalThis.performance?.now === 'function'
  ? globalThis.performance.now.bind(globalThis.performance)
  : Date.now;

// Lets the action's updates, and any timers it started within `wait` ms, finish before counting.
async function settle(wait) {
  applyPendingReactiveUpdates();
  await afterTask(wait);
  applyPendingReactiveUpdates();
  await afterTask(0);
}

// Node timer handles are objects that also convert to a number, and either can be passed back.
function handleKeys(handle) {
  const primitive = typeof handle?.[Symbol.toPrimitive] === 'function' ? handle[Symbol.toPrimitive]() : undefined;
  return primitive === undefined ? [handle] : [handle, primitive];
}

// Whether a creation mark is one this repeat's action made, in one of its runs.
function isActionMark(mark, session) {
  return mark?.session === session && mark.run >= 0;
}

// True while the action's code runs, in its synchronous part or in a callback it started.
function inAction(session) {
  return isActionMark(inspectState.creationMark, session);
}

// The global function, with any wrapper of a repeat that ended taken off first. A spy or fake
// installed over a repeat's wrapper and removed after the repeat ended puts that wrapper back, and
// wrapping it again would stack one more layer on every repeat.
function endedInner(scope, name) {
  let current = scope[name];
  let left = inspectState.repeatTimers?.get(current);
  while (left?.ended.ended === true) {
    current = left.inner;
    left = inspectState.repeatTimers.get(current);
  }
  if (current !== scope[name]) {
    try {
      scope[name] = current;
    } catch {
      // A frozen global keeps the leftover, which only passes calls through.
    }
  }
  return current;
}

// Replaces a global function for the length of the repeat. Returns a function that puts it back,
// unless something installed over it since.
function swapGlobal(scope, name, make) {
  if (scope === null || (typeof scope !== 'object' && typeof scope !== 'function')) {
    return () => {};
  }
  const own = Object.hasOwn(scope, name);
  const original = endedInner(scope, name);
  if (typeof original !== 'function') {
    return () => {};
  }
  // A minifier renames the wrapper, so it takes the original's name. See keepName.
  const wrapped = keepName(make(original), original);
  try {
    scope[name] = wrapped;
  } catch {
    // A frozen global. The repeat still runs without it.
    return () => {};
  }
  return function restore() {
    try {
      if (scope[name] !== wrapped) {
        return;
      }
      // A method from a prototype, such as scheduler.postTask, goes back to coming from it.
      if (own) {
        scope[name] = original;
      } else {
        delete scope[name];
      }
    } catch {
      // The action made the global read-only. Its wrapper stays, and passes calls through once
      // the repeat has ended.
    }
  };
}

// Code that calls setTimeout or setInterval on node:timers skips the globals. For the length of
// the repeat the module object hands out inspect's wrappers too, so the action's timers from
// `timers.setTimeout()` or a CommonJS `require('node:timers').setTimeout()` are followed the same
// way. ESM named imports of node:timers are bindings fixed at load and are not followed, since
// re-syncing them would also leave every other builtin's ESM exports in whatever state code had
// stubbed them in. Only done when the globals are inspect's and do not wrap a fake clock's.
function swapNodeTimers(scope) {
  let timers;
  try {
    timers = scope.process?.getBuiltinModule?.('node:timers');
  } catch {
    return () => {};
  }
  const ours = [scope.setTimeout, scope.setInterval].every(fn => isOwnTimer(fn) && !isFakeTimer(fn));
  if (timers === undefined || !ours) {
    return () => {};
  }
  const names = ['setTimeout', 'setInterval', 'setImmediate', 'clearTimeout', 'clearInterval'];
  const restores = names
    .filter(name => typeof scope[name] === 'function')
    .map(name => swapGlobal(timers, name, () => scope[name]));
  return function restore() {
    for (const restoreOne of restores) {
      restoreOne();
    }
  };
}

// Takes off the repeat's wrappers. The last one installed comes off first.
function restoreAll(restores) {
  for (const restore of restores.reverse()) {
    restore();
  }
  restores.length = 0;
}

function installActionTimers(session, restores) {
  const scope = globalThis;
  const start = scope.setTimeout;
  const clear = scope.clearTimeout;
  const clearRepeating = scope.clearInterval;
  const tracker = {
    pending: new Map(),
    mocked: [start, clear, clearRepeating].some(isMockFunction),
    stop() {},
  };
  // A fake clock installed during the repeat and removed after it puts these wrappers back, as does
  // a spy put over one and restored after the repeat. They are marked, so wrapFakeClock and the next
  // repeat swap such a leftover for what it wraps instead of wrapping it again.
  const ended = { ended: false };
  function leftover(inner, wrapper) {
    inspectState.repeatTimers ??= new WeakMap();
    inspectState.repeatTimers.set(wrapper, { inner, ended });
    return wrapper;
  }
  function followTask(name) {
    return original => leftover(original, ({
      [name](callback, ...rest) {
        return original.call(this, followCallback(callback, true), ...rest);
      },
    })[name]);
  }
  restores.push(swapGlobal(scope, 'queueMicrotask', original => leftover(original, function queueMicrotask(callback) {
    return original.call(this, followCallback(callback));
  })));
  restores.push(swapGlobal(scope, 'requestAnimationFrame', followTask('requestAnimationFrame')));
  restores.push(swapGlobal(scope, 'requestIdleCallback', followTask('requestIdleCallback')));
  restores.push(swapGlobal(scope.scheduler, 'postTask', followTask('postTask')));
  if (typeof scope.process === 'object' && scope.process !== null) {
    function wrapNextTick(original) {
      return leftover(original, function nextTick(callback, ...args) {
        return original.call(this, followCallback(callback), ...args);
      });
    }
    restores.push(swapGlobal(scope.process, 'nextTick', wrapNextTick));
  }
  tracker.stop = function stop() {
    ended.ended = true;
    restoreAll(restores);
    // A cancelled timer the app still holds reaches this map through its callback, which would
    // keep every other timer in it alive.
    tracker.pending.clear();
  };
  if (typeof start !== 'function' || typeof clear !== 'function' || tracker.mocked) {
    return tracker;
  }
  function release(entry) {
    for (const key of entry.keys) {
      tracker.pending.delete(key);
    }
  }
  // Each handle object finds its entry here even after it fired and left pending, so a clear
  // that comes later still marks it. A WeakMap keeps no handle alive.
  const entries = new WeakMap();
  function releaseHandle(handle) {
    const entry = handle !== null && typeof handle === 'object' ? entries.get(handle) : tracker.pending.get(handle);
    if (entry !== undefined) {
      entry.cleared = true;
      release(entry);
    }
  }
  function hold(entry) {
    if (ended.ended || entry.cleared) {
      return;
    }
    for (const key of entry.keys) {
      tracker.pending.set(key, entry);
    }
  }
  // refresh() schedules the timeout again, even from its own callback after it was released. A
  // cleared timeout stays cleared. Node sets _onTimeout to null when it clears a timeout, also
  // when clearTimeout got its numeric id, which releaseHandle cannot map back to a fired entry.
  // A timeout that only fired keeps its callback. Reading the id here would leak the handle.
  function holdOnRefresh(handle, entry) {
    try {
      const original = handle.refresh;
      if (typeof original !== 'function') {
        return;
      }
      handle.refresh = function refresh(...args) {
        const result = original.apply(this, args);
        if (this._onTimeout === null) {
          entry.cleared = true;
        }
        hold(entry);
        return result;
      };
    } catch {
      // A frozen handle. A refresh of it is not counted.
    }
  }
  function setTimeout(callback, ...rest) {
    if (!inAction(session) || typeof callback !== 'function') {
      return start.call(this, callback, ...rest);
    }
    const entry = { keys: [] };
    const handle = start.call(this, function inspectRepeatTimer(...args) {
      release(entry);
      return callback.apply(this, args);
    }, ...rest);
    entry.keys = handleKeys(handle);
    hold(entry);
    // Node can also stop a timer through the handle itself.
    if (handle !== null && typeof handle === 'object') {
      entries.set(handle, entry);
      holdOnRefresh(handle, entry);
      releaseOnHandle(handle, 'close', releaseHandle);
      if (typeof Symbol.dispose === 'symbol') {
        releaseOnHandle(handle, Symbol.dispose, releaseHandle);
      }
    }
    return handle;
  }
  restores.push(swapGlobal(scope, 'setTimeout', () => leftover(start, copyTimerProps(start, setTimeout, 'timeout'))));
  // Marked as inspect's own, so wrapFakeClock does not wrap them while the repeat runs.
  function clearTimeout(handle) {
    releaseHandle(handle);
    return clear.call(this, handle);
  }
  restores.push(swapGlobal(scope, 'clearTimeout', () => leftover(clear, copyTimerProps(clear, clearTimeout))));
  // clearInterval clears a timeout too.
  if (typeof clearRepeating === 'function') {
    const wrappedClear = leftover(clearRepeating, copyTimerProps(clearRepeating, function clearInterval(handle) {
      releaseHandle(handle);
      return clearRepeating.call(this, handle);
    }));
    restores.push(swapGlobal(scope, 'clearInterval', () => wrappedClear));
  }
  restores.push(swapNodeTimers(scope));
  return tracker;
}

// Counts the setTimeout calls the action makes, in its synchronous part or in a callback it
// started, that have not fired, so each count can say how many are pending. hook.js carries the
// action's mark into those callbacks. A timer that reschedules itself forever stays pending.
// queueMicrotask, process.nextTick, requestAnimationFrame, requestIdleCallback, and
// scheduler.postTask callbacks the action starts carry its mark too, and so do the timers of
// node:timers. The wrappers come off when the repeat ends, even when the action threw or timed
// out. One installed over them since is left alone. A test's mock or spy on setTimeout,
// clearTimeout, or clearInterval is left as it is, so it records only the action's own calls, and
// the pending timers are not counted then. `mocked` says so.
function watchActionTimers(session) {
  // Each wrapper's restore is kept as it goes on, so a setup that fails partway, as on a throwing
  // global getter, takes off what it had installed before the error reaches the caller.
  const restores = [];
  try {
    return installActionTimers(session, restores);
  } catch (err) {
    restoreAll(restores);
    throw err;
  }
}

function pendingCount(tracker) {
  return new Set(tracker.pending.values()).size;
}

function addCount(counts, key, item, amount) {
  const entry = counts.get(key) ?? { item, count: 0 };
  entry.count += amount;
  counts.set(key, entry);
}

// The mapWithKey list each row's item signal belongs to, from the rows each list keeps. Each list
// is also kept under its id, for an item signal whose row the list has dropped. See countUnread.
function rowLists(records) {
  const lists = new Map();
  for (const { meta } of records) {
    if (meta.rows !== undefined) {
      lists.set(meta.id, meta);
    }
    for (const entry of meta.rows?.values() ?? []) {
      if (entry?.itemSignal !== undefined) {
        lists.set(entry.itemSignal, meta);
      }
    }
  }
  return lists;
}

// The app line a binding came from, which is the line that created its tag, or else the line that
// made the signal it shows. Bindings on one kind of tag from different places are counted apart.
function bindingSite(meta) {
  const site = sourceOf(meta);
  if (site !== '') {
    return site;
  }
  const signal = boundSignalOf(meta);
  const bound = signal === undefined ? undefined : metaOf(signal);
  return bound === undefined ? '' : sourceOf(bound);
}

// Every live record, including the runtime's hidden plumbing, which still links app entities.
function allRecords() {
  const records = [];
  for (const ref of inspectState.registry) {
    const handle = ref.deref();
    const meta = handle === undefined ? undefined : metaOf(handle);
    if (meta !== undefined) {
      records.push({ handle, meta });
    }
  }
  return records;
}

function linkedIds(handle, meta, children) {
  const ids = isSignal(handle) ? [...subscriberIds(handle), ..._depIdsSnapshot(handle)] : runDepIds(handle);
  return [...ids, ...(children.get(meta.id) ?? [])];
}

// Ids of the entities that something long-lived still holds. Roots are what existed when the
// warm-up run had settled, so state the warm-up made lazily counts as long-lived, and what is
// attached to an element in the page. From a root the walk
// follows subscribers, which a signal holds, dependencies, which a computed or effect holds,
// and effects a computed's run made. Inspect cannot see plain JS references such as arrays,
// maps, and closures, so the walk does not reach an entity held only that way.
function reachableIds(rootId) {
  const records = allRecords().filter(({ meta }) => !isStopped(meta));
  const byId = new Map(records.map(record => [record.meta.id, record]));
  const children = new Map();
  for (const { meta } of records) {
    const ownerId = metaOfSignal(meta.ownerRef?.deref())?.id;
    if (ownerId !== undefined) {
      children.set(ownerId, [...(children.get(ownerId) ?? []), meta.id]);
    }
  }
  const reached = new Set();
  const queue = [];
  function reach(id) {
    if (!reached.has(id) && byId.has(id)) {
      reached.add(id);
      queue.push(id);
    }
  }
  for (const { meta } of records) {
    if (meta.id <= rootId || onPage(meta)) {
      reach(meta.id);
    }
  }
  while (queue.length > 0) {
    const { handle, meta } = byId.get(queue.pop());
    for (const id of linkedIds(handle, meta, children)) {
      reach(id);
    }
  }
  return reached;
}

// The mark something was made with, when the action of this repeat made it. Undefined otherwise.
function actionMark(mark, session) {
  return isActionMark(mark, session) ? mark : undefined;
}

// Whether something was made during this repeat by code outside the action.
function isOutside(mark, session) {
  return mark?.session === session && !isActionMark(mark, session);
}

// What an action can leave behind, counted by where it came from. Each count keeps a structured
// item that says what it counts. Only what something long-lived still holds is counted. See
// reachableIds. Intervals and window or document listeners are held by the page or process.
// Counts one effect, binding, or signal or computed with subscribers under where it came from.
// `late` keeps what the action's callbacks made after it had settled apart.
function countEntity(counts, record, lists, late) {
  const { handle, meta } = record;
  const tail = late ? ' late' : '';
  if (meta.kind === 'effect') {
    const site = sourceOf(meta);
    addCount(counts, `effect ${site}${tail}`, { kind: 'effect', site, late }, 1);
  } else if (meta.kind === 'binding') {
    const tag = meta.elementRef?.deref()?.localName ?? 'node';
    const site = bindingSite(meta);
    // Bindings in the page and bindings on elements only the app holds are counted apart, so rows
    // a list adds and removes do not hide elements that pile up off the page.
    const shown = onPage(meta);
    addCount(counts, `binding ${tag} ${site} ${shown}${tail}`, { kind: 'binding', tag, site, onPage: shown, late }, 1);
  } else if (isSignal(handle) && subscriberIds(handle).length > 0) {
    // A mapWithKey row's item signal is made inside the runtime, so it is named by its list.
    const list = lists.get(handle);
    if (list === undefined) {
      const site = sourceOf(meta);
      addCount(counts, `${meta.kind} ${site}${tail}`, { kind: meta.kind, site, late }, 1);
    } else {
      const item = { kind: 'rowSignal', id: list.id, entityKind: list.kind, label: list.label, late };
      addCount(counts, `rowSignal ${list.id}${tail}`, item, 1);
    }
  }
}

// Counts a signal or computed that no effect, binding, or computed reads anymore. A cache that
// holds one per key keeps it alive after its readers moved on, so it shows only where something
// outside the graph holds it. One a computed's run made is stopped when the computed runs again,
// and is counted too while something still holds it. Row item signals are counted with their list.
// One whose row the list has dropped is made inside the runtime, so it is named by the list that
// made it rather than by a line.
function countUnread(counts, record, lists) {
  const { handle, meta } = record;
  if ((meta.kind !== 'signal' && meta.kind !== 'computed') || meta.internal === true || meta.collected === true) {
    return;
  }
  if (!isSignal(handle) || lists.has(handle)) {
    return;
  }
  if (subscriberIds(handle).length > 0) {
    return;
  }
  if (meta.rowKey !== undefined && meta.madeBy !== undefined) {
    const list = lists.get(meta.madeBy);
    const entityKind = list?.kind ?? 'computed';
    const item = { kind: 'rowSignal', id: meta.madeBy, entityKind, label: list?.label, unread: true, late: false };
    addCount(counts, `rowSignal ${meta.madeBy} unread`, item, 1);
    return;
  }
  const site = sourceOf(meta);
  addCount(counts, `${meta.kind} ${site} unread`, { kind: meta.kind, site, unread: true, late: false }, 1);
}

// Whether a record is one the counts look at. Hidden runtime plumbing is left out, except bindings.
function isCounted(meta) {
  return !isStopped(meta) && (meta.internal !== true || meta.kind === 'binding');
}

// The rows of a list the action's runs added. A row's item signal carries the mark of the run that added it.
function countRows(counts, meta, session) {
  let made = 0;
  let late = 0;
  for (const entry of meta.rows.values()) {
    const item = entry?.itemSignal === undefined ? undefined : metaOf(entry.itemSignal);
    const mark = actionMark(item?.repeatMark, session);
    if (mark !== undefined) {
      made += mark.late ? 0 : 1;
      late += mark.late ? 1 : 0;
    }
  }
  const item = { kind: 'rows', id: meta.id, entityKind: meta.kind, label: meta.label };
  if (made > 0) {
    addCount(counts, `rows ${meta.id}`, { ...item, late: false }, made);
  }
  if (late > 0) {
    addCount(counts, `rows ${meta.id} late`, { ...item, late: true }, late);
  }
}

// A stack frame of code that has no file, as code run by Playwright's page.evaluate(), the DevTools
// console, eval, or new Function. V8 prints `<anonymous>:1:5` or `eval at`, Firefox `> eval` or
// `debugger eval code`, and WebKit a frame with no location, such as `eval code@`, `anonymous@`,
// `evaluate@`, or a bare `@`. A native frame ends in `@[native code]`, so it does not count.
const UNFILED_FRAME = /<anonymous>:\d+:\d+|\beval at |> eval:\d+|debugger eval code|^\s*(?:eval code|[^@\s]*)@\s*$/m;

// The longest start that every event type shares.
function commonStart(types) {
  let start = types[0];
  for (const type of types) {
    while (!type.startsWith(start)) {
      start = start.slice(0, -1);
    }
  }
  return start;
}

// Listeners count by target and line, not by event type, so a listener added under a new event
// name on every run, such as `chat:${room}`, still piles up under one count. The item lists the
// types. When they differ its name ends in `*` after the part they share.
function countListener(counts, entry, key, late) {
  const found = counts.get(key);
  const types = found?.item.types ?? [];
  if (!types.includes(entry.type)) {
    types.push(entry.type);
  }
  const name = types.length === 1 ? entry.what : `${entry.target} ${commonStart(types)}*`;
  const item = { kind: 'held', name, site: entry.source, late, types };
  if (found === undefined) {
    counts.set(key, { item, count: 1 });
  } else {
    found.item = item;
    found.count += 1;
  }
}

// Intervals and window or document listeners still active, by the line that added them. `pick`
// says which marks count, and returns whether one counted as late.
function countHeld(counts, pick) {
  pruneHeld();
  for (const entry of inspectState.held) {
    const late = pick(entry.repeatMark, entry);
    if (late === undefined) {
      continue;
    }
    if (entry.source === undefined) {
      const stack = stackOf(entry.origin);
      entry.source = parseSource(stack);
      // Code with no file names no line, but it is the app's, so it is counted at an unknown line.
      entry.unfiled = entry.source === '' && typeof stack === 'string' && UNFILED_FRAME.test(stack);
      entry.origin = undefined;
    }
    // The library's own timers and listeners name no app line.
    if (entry.source === '' && !entry.unfiled) {
      continue;
    }
    const tail = late ? ' late' : '';
    if (entry.kind === 'listener' && typeof entry.target === 'string') {
      countListener(counts, entry, `held listener ${entry.target} ${entry.source}${tail}`, late);
    } else {
      const item = { kind: 'held', name: entry.what, site: entry.source, late };
      addCount(counts, `held ${entry.what} ${entry.source}${tail}`, item, 1);
    }
  }
}

// What the action's runs made that is still alive and held, counted by where it came from.
function growthSample(startId, session) {
  const counts = new Map();
  const reached = reachableIds(startId);
  const all = collect();
  const lists = rowLists(all);
  const records = all.filter(({ meta }) => isCounted(meta) && reached.has(meta.id));
  // A list's rows are counted once, as rows, so their item signals are not counted again.
  const rowsCounted = new Set(records.filter(({ meta }) => meta.rows !== undefined).map(({ meta }) => meta));
  for (const record of records) {
    const { handle, meta } = record;
    const mark = actionMark(meta.repeatMark, session);
    if (mark !== undefined && !rowsCounted.has(lists.get(handle))) {
      countEntity(counts, record, lists, mark.late);
    }
    if (meta.rows !== undefined) {
      countRows(counts, meta, session);
    }
  }
  countHeld(counts, mark => actionMark(mark, session)?.late);
  return counts;
}

function countIn(sample, key) {
  return sample.get(key)?.count ?? 0;
}

// Which run an entity made by other code was made in, from the last entity id before each run,
// or -1 for one made before the first run.
function runOfId(id, runStarts) {
  let run = -1;
  for (let index = 0; index < runStarts.length && id > runStarts[index]; index++) {
    run = index;
  }
  return run;
}

// What code outside the action made during the repeat that is still alive and held. An item made
// exactly once in every run is marked `everyRun`, since it moved in step with the action, which may
// have started it through a timer or channel inspect cannot follow.
function backgroundSample(startId, session, runStarts) {
  const counts = new Map();
  const byRun = runStarts.map(() => new Map());
  const reached = reachableIds(startId);
  const records = collect();
  const lists = rowLists(records);
  for (const record of records) {
    const { meta } = record;
    if (isCounted(meta) && reached.has(meta.id) && isOutside(meta.repeatMark, session)) {
      countEntity(counts, record, lists, false);
      const run = runOfId(meta.id, runStarts);
      if (run >= 0) {
        countEntity(byRun[run], record, lists, false);
      }
    }
  }
  countHeld(counts, mark => (isOutside(mark, session) ? false : undefined));
  byRun.forEach((runCounts, run) => {
    countHeld(runCounts, (mark, entry) => (isOutside(mark, session) && entry.repeatRun === run ? false : undefined));
  });
  const items = [...counts.entries()].map(([key, entry]) => {
    const everyRun = byRun.length >= MIN_SAMPLES && byRun.every(runCounts => countIn(runCounts, key) === 1);
    return { ...entry.item, count: entry.count, everyRun };
  });
  const total = items.reduce((sum, item) => sum + item.count, 0);
  if (total < BACKGROUND_MIN) {
    return { count: 0, items: [] };
  }
  items.sort((a, b) => b.count - a.count);
  return { count: total, items: items.slice(0, BACKGROUND_LINES), more: Math.max(0, items.length - BACKGROUND_LINES) };
}

// Notes which run each interval or listener other code added during it was added in.
function stampHeldRun(session, run) {
  for (const entry of inspectState.held) {
    if (entry.repeatRun === undefined && isOutside(entry.repeatMark, session)) {
      entry.repeatRun = run;
    }
  }
}

// Whether a count never went down from one sample to the next.
function neverDown(series) {
  return series.every((count, index) => index === 0 || count >= series[index - 1]);
}

/**
 * Sorts each count of what the action made into how it grew. `after` holds the sample after each
 * run, the warm-up first. Every count already holds only what the action made, so the shape of
 * the series is all that is left to judge.
 * - grown. Up after every run.
 * - partial. Up after at least two runs and never down.
 * - late. Either of those, for what timers or promise callbacks the action started made after the
 *   action had settled.
 * Exported because tests import it.
 * @param {Map<string, object>[]} after
 * @returns {{ grown: object[], partial: object[], late: object[] }}
 */
export function classifyGrowth(after) {
  const runs = after.length - 1;
  const keys = new Set(after.flatMap(sample => [...sample.keys()]));
  const grown = [];
  const partial = [];
  const late = [];
  for (const key of keys) {
    const series = after.map(sample => countIn(sample, key));
    const first = series[0];
    const last = series[runs];
    if (last <= first) {
      continue;
    }
    const rose = series.slice(1).filter((count, index) => count > series[index]).length;
    const everyRun = rose === runs;
    if (!everyRun && (rose < MIN_PARTIAL_RISES || !neverDown(series))) {
      continue;
    }
    const holder = after.findLast(sample => sample.has(key));
    const { late: isLate, ...item } = holder.get(key).item;
    const base = { ...item, first, last };
    if (isLate === true) {
      late.push({ ...base, rose, runs });
    } else if (everyRun) {
      grown.push({ ...base, perRepeat: (last - first) / runs });
    } else {
      partial.push({ ...base, rose, runs });
    }
  }
  function bySize(a, b) {
    return (b.last - b.first) - (a.last - a.first);
  }
  return { grown: grown.sort(bySize), partial: partial.sort(bySize), late: late.sort(bySize) };
}

// The sets so far of each signal a counted run of the action made, by id, taken once that run has
// settled. Only numbers are kept, so nothing here holds a signal alive.
function noteRunWrites(writes, session, run) {
  const now = performanceNow();
  for (const { handle, meta } of collect()) {
    const mark = actionMark(meta.repeatMark, session);
    if (mark !== undefined && mark.run === run && meta.kind === 'signal' && isSignal(handle) && !writes.has(meta.id)) {
      writes.set(meta.id, { sets: meta.setCount, at: now });
    }
  }
}

// The signals the action made that nothing reads and that are still being set long after the run
// that made them settled, by where they came from. A requestAnimationFrame or timer loop that
// outlives the view it drew keeps writing them. At least one for every run that can show it, which
// is every counted run but the last, so a signal set once or twice late does not show.
function stillWritten(writes, runs) {
  const now = performanceNow();
  const counts = new Map();
  for (const { handle, meta } of collect()) {
    const before = writes.get(meta.id);
    if (before === undefined || meta.internal === true || meta.derived === true || meta.collected === true) {
      continue;
    }
    const sets = meta.setCount - before.sets;
    if (sets < STILL_WRITTEN_SETS || subscriberIds(handle).length > 0) {
      continue;
    }
    const site = sourceOf(meta);
    const entry = counts.get(site) ?? { kind: 'signal', site, unread: true, count: 0, sets: 0, ms: 0 };
    entry.count++;
    entry.sets += sets;
    entry.ms += now - before.at;
    counts.set(site, entry);
  }
  return [...counts.values()]
    .filter(entry => entry.count >= Math.max(UNSEEN_MIN, runs - 1))
    .map(({ sets, ms, ...item }) => ({ ...item, perSecond: ms > 0 ? Math.round((sets * 1000) / ms) : 0 }))
    .sort((a, b) => b.count - a.count);
}

// What the action made that is still alive after garbage collection, though nothing the walk
// follows holds it, by where it came from. Signals and computeds nothing reads are counted along
// with effects, bindings, and read signals. Something inspect cannot see, such as an array, a map,
// or a closure, keeps it. Only possible where gc() is exposed, as in Node with --expose-gc.
async function aliveUnseen(startId, session) {
  if (typeof globalThis.gc !== 'function') {
    return undefined;
  }
  // What inspect itself keeps holds no app object through a captured stack, so what survives is
  // held by the app.
  flattenHeldStacks();
  // A WeakRef read in the current task keeps its target alive until the task ends.
  await afterTask(0);
  globalThis.gc();
  const reached = reachableIds(startId);
  const counts = new Map();
  const records = collect();
  const lists = rowLists(records);
  for (const record of records) {
    const { meta } = record;
    if (reached.has(meta.id) || actionMark(meta.repeatMark, session) === undefined) {
      continue;
    }
    if (isCounted(meta)) {
      countEntity(counts, record, lists, false);
    }
    countUnread(counts, record, lists);
  }
  return [...counts.values()]
    .filter(entry => entry.count >= UNSEEN_MIN)
    .map(entry => {
      const { late, ...item } = entry.item;
      return { ...item, count: entry.count };
    })
    .sort((a, b) => b.count - a.count);
}

// An entity as the kind, id, label, and source that name it, holding none of its values.
function entityOf(meta) {
  return { kind: meta.kind, id: meta.id, label: meta.label, source: sourceOf(meta) };
}

function repeatEvents(sinceSeq, startCounts) {
  const records = collect();
  const errors = records
    .filter(({ meta }) => meta.lastError !== undefined && meta.lastError.eventSeq > sinceSeq)
    .map(({ meta }) => ({ entity: entityOf(meta), message: meta.lastError.message }));
  const metaById = new Map(records.map(({ meta }) => [meta.id, meta]));
  // A warning raised before the repeat too counts only what was raised during it.
  const warnings = inspectState.warnings
    .filter(warning => warning.lastSeq > sinceSeq)
    .map(warning => {
      const meta = metaById.get(warning.entityId);
      return {
        code: warning.code,
        count: warning.count - (startCounts.get(warning) ?? 0),
        entity: meta === undefined ? null : entityOf(meta),
        // A warning kept once per line counts the entities from that line, and keeps the first few.
        entityCount: warning.entityCount ?? (warning.entityId === undefined ? 0 : 1),
        entityIds: warning.entityIds ?? (warning.entityId === undefined ? [] : [warning.entityId]),
      };
    })
    .filter(warning => warning.count > 0);
  return { errors, warnings };
}

/**
 * A problem with the arguments, or undefined. Checked like every other inspect option, so a
 * typo is reported rather than ignored.
 * @param {unknown} action
 * @param {object} options
 * @returns {string | undefined}
 */
export function repeatProblem(action, options) {
  if (typeof action !== 'function') {
    return `action must be a function.\n${REPEAT_USAGE}`;
  }
  const unknown = Object.keys(options).filter(key => !REPEAT_OPTIONS.includes(key));
  if (unknown.length > 0) {
    return `${unknownOptions(unknown, REPEAT_OPTIONS)}\n${REPEAT_USAGE}`;
  }
  const { times = REPEAT_TIMES, wait = 0, format } = options;
  if (!Number.isInteger(times) || times < 2 || times > REPEAT_LIMIT) {
    return `times must be a whole number from 2 to ${REPEAT_LIMIT}.\n${REPEAT_USAGE}`;
  }
  if (!Number.isFinite(wait) || wait < 0 || wait > MAX_WAIT_MS) {
    return `wait must be a number of milliseconds from 0 to ${MAX_WAIT_MS}.\n${REPEAT_USAGE}`;
  }
  return oneOfProblem('format', format, FORMATS);
}

// Whether the action's promise is still pending. Made outside runAction, so the function an
// entity's mark reaches through its marks closes over this small state only, never the action or
// what it captured.
function stillRunning(state) {
  return () => state.running;
}

const TIMED_OUT = Symbol('timed out');
const STOPPED = Symbol('stopped');

// Runs the action once, with its run's mark while its synchronous part runs and the microtasks
// after it until its promise settles, so code after any number of awaits that need no task, such
// as `await Promise.resolve()`, is the action's. One that has not settled within `limit` ms is
// given up on, so a promise that never settles cannot leave the wrappers installed.
// With the timers stopped, as Bun's fake timers stop them, the deadline cannot fire either, so the
// action is also given up on once many immediates have passed with the clock still stopped.
async function runAction(action, index, limit, marks) {
  let timer;
  let stopWatching = () => {};
  try {
    const result = withCreationMark(marks.mark, () => action(index));
    if (result !== null && typeof result === 'object' && typeof result.then === 'function') {
      const deadline = new Promise(resolve => {
        timer = inspectTimeout(() => resolve(TIMED_OUT), limit);
        stopWatching = watchStoppedClock(() => resolve(STOPPED), STOPPED_ACTION_IMMEDIATES);
      });
      const state = { running: true };
      const settled = Promise.race([Promise.resolve(result).then(() => undefined), deadline]).then(value => {
        state.running = false;
        return value;
      });
      // A timer the action started and awaits keeps the mark the same way. See keepThroughMicrotasks.
      marks.pending = stillRunning(state);
      keepThroughMicrotasks(marks.mark, marks.pending);
      const outcome = await settled;
      const timedOut = { index, timedOut: true, limit };
      if (outcome === TIMED_OUT) {
        return { ...timedOut, message: `the action had not settled after ${limit} ms` };
      }
      if (outcome === STOPPED) {
        const message = 'the action had not settled and the timers are stopped by a fake clock';
        return { ...timedOut, stopped: true, message };
      }
    }
    return undefined;
  } catch (err) {
    return { index, message: errorText(err) };
  } finally {
    inspectClearTimeout(timer);
    stopWatching();
    // An entity the action made keeps its mark, and the mark keeps these marks, for as long as it
    // lives. Nothing that reaches the action stays on them.
    marks.pending = undefined;
  }
}

// True while a repeat runs anywhere in this page or process. A repeat that has made no progress
// for longer than one run may take is stuck, for example on a fake clock that inspect could not
// avoid, so it is ended here and the next repeat runs.
export function repeatRunning() {
  const running = inspectState.repeatRunning;
  if (running === undefined || running === false) {
    return false;
  }
  if (performanceNow() - running.progress <= running.stale) {
    return true;
  }
  running.end();
  return false;
}

// Marks a repeat as running in this page or process, so another one waits until it ends. The
// repeat counts as stuck once it has made no progress for `staleMs`. See repeatRunning. end() stops
// the timer tracking and the session once.
function startRunning(session, tracker, staleMs) {
  const running = {
    progress: performanceNow(),
    stale: staleMs,
    ended: false,
    end() {
      if (running.ended) {
        return;
      }
      running.ended = true;
      // The session ends and the next repeat may start whatever stopping the tracker ran into.
      try {
        tracker.stop();
      } finally {
        endRepeatSession(session);
        if (inspectState.repeatRunning === running) {
          inspectState.repeatRunning = false;
        }
      }
    },
  };
  inspectState.repeatRunning = running;
  return running;
}

// Runs the action once to warm up and then `times` more, and samples what it made after each run
// that settled. Stops after a run that failed, or once the repeat has ended.
async function runEach(action, repeat) {
  const { times, wait, settleLimitMs, session, tracker, running, startId } = repeat;
  const runs = {
    after: [],
    pending: [],
    writes: new Map(),
    // The last entity id before each run, so what other code made can be placed in the run it was made in.
    runStarts: [],
    rootId: startId,
    failed: undefined,
    ranPastTurns: false,
  };
  // The first run is a warm-up. Caches, lazy setup, and first renders are not leaks.
  for (let index = 0; index <= times && runs.failed === undefined && !running.ended; index++) {
    running.progress = performanceNow();
    // The action can install or remove a fake clock, and start an interval before it writes.
    wrapFakeClock();
    stampHeldRun(session, index - 1);
    runs.runStarts.push(inspectState.nextId);
    const marks = repeatRunMarks(session, index);
    runs.failed = await runAction(action, index, settleLimitMs, marks);
    // The action's last timer may have left its mark for the microtasks after it, this one included.
    clearCreationMark();
    // What the action's callbacks make from here on is made after it settled.
    marks.settled = true;
    running.progress = performanceNow();
    await settle(wait);
    // Set when the action's mark ran out of turns while it still ran. See keepThroughMicrotasks.
    runs.ranPastTurns ||= marks.ranPastTurns === true;
    if (index === 0) {
      // What the warm-up made and is still alive is long-lived from here on, such as a store
      // the first run created lazily.
      runs.rootId = inspectState.nextId;
    }
    if (runs.failed === undefined) {
      runs.after.push(growthSample(runs.rootId, session));
      runs.pending.push(pendingCount(tracker));
      if (index > 0) {
        noteRunWrites(runs.writes, session, index);
      }
    }
  }
  return runs;
}

// What a repeat found, before it is formatted. `found` holds what was sampled after the runs ended.
function repeatResult(runs, found) {
  const { after, pending, ranPastTurns, failed } = runs;
  const enough = after.length >= MIN_SAMPLES;
  const growth = enough ? classifyGrowth(after) : { grown: [], partial: [], late: [] };
  return {
    times: Math.max(0, after.length - 1),
    enough,
    ...growth,
    // What code outside the action made during the repeat and is still alive. Never counted as
    // the action's, and listed only when there are a few.
    background: found.background,
    // New entities the action made that are still alive after garbage collection, that only app
    // objects inspect cannot see hold. Undefined when gc() is not exposed.
    aliveUnseen: found.unseen,
    // Signals the action made that nothing reads and that were still being set after the run that
    // made them settled, at least one per counted run but the last. Undefined with too few runs.
    stillWritten: found.written,
    // Timers the action started that were still pending at each count. A timer longer than wait
    // and a timer chain that never stops look the same when counted.
    pendingTimers: pending.at(-1) ?? 0,
    pendingFirst: pending[0] ?? 0,
    // True when setTimeout, clearTimeout, or clearInterval was a test's mock or spy, which the
    // repeat leaves alone, so pending timers were not counted.
    timersMocked: found.timersMocked,
    // The microtask turns an async action's mark lasted when it ran past them, or 0. What it made
    // after that was marked as other code's.
    ranPastTurns: ranPastTurns ? ACTION_TURNS : 0,
    // 'fake' when the action's timers run on a fake clock that only fires when advanced, 'stopped'
    // when every timer is stopped, as under Bun's fake timers, or null.
    fakeClock: found.clock === 'real' ? null : found.clock,
    // Other kensington runtimes in this page or process keep their own registry.
    otherRuntimes: otherRuntimes(),
    ...repeatEvents(found.sinceSeq, found.warningCounts),
    failed,
  };
}

/**
 * Runs the action once to warm up and then `times` more, sampling what it made after each run.
 * @param {function(number): (void | Promise<void>)} action
 * @param {{ times?: number, wait?: number, format?: 'text' | 'json' }} options Already checked.
 * @returns {Promise<string>}
 */
export async function runRepeat(action, options) {
  const { times = REPEAT_TIMES, wait = 0, format } = options;
  const sinceSeq = inspectState.eventSeq;
  const warningCounts = new Map(inspectState.warnings.map(warning => [warning, warning.count]));
  const startId = inspectState.nextId;
  const settleLimitMs = Math.max(SETTLE_LIMIT_MS, SETTLE_LIMIT_WAITS * wait);
  // A fake clock installed or removed since the last write gets inspect's wrappers first.
  wrapFakeClock();
  // The global timers before the repeat wraps them, for probing which clock they run on.
  const globalStart = globalThis.setTimeout;
  const globalClear = globalThis.clearTimeout;
  const session = startRepeatSession();
  let tracker;
  try {
    tracker = watchActionTimers(session);
  } catch (err) {
    endRepeatSession(session);
    throw err;
  }
  const running = startRunning(session, tracker, settleLimitMs + wait + SETTLE_LIMIT_MS);
  let runs;
  const found = { clock: 'real', sinceSeq, warningCounts };
  try {
    // The action never starts on the caller's stack, so a mark it leaves for its microtasks never
    // reaches the code that called inspect.repeat().
    await afterTask(0);
    if (typeof globalStart === 'function') {
      found.clock = await probeClock(globalStart, globalClear);
    }
    runs = await runEach(action, { times, wait, settleLimitMs, session, tracker, running, startId });
    stampHeldRun(session, runs.runStarts.length - 1);
    found.background = backgroundSample(startId, session, runs.runStarts);
    if (runs.after.length >= MIN_SAMPLES) {
      found.written = stillWritten(runs.writes, runs.after.length - 1);
    }
    // A signal still being set is held by whatever sets it, so it is listed once, with those.
    const writtenSites = new Set((found.written ?? []).map(item => item.site));
    function notWritten(item) {
      return item.unread !== true || item.kind === 'rowSignal' || !writtenSites.has(item.site);
    }
    found.unseen = (await aliveUnseen(runs.rootId, session))?.filter(notWritten);
  } finally {
    running.end();
  }
  found.timersMocked = tracker.mocked;
  const result = repeatResult(runs, found);
  return format === 'json' ? JSON.stringify(repeatToData(result)) : formatRepeat(result);
}
