// The registry walk and the entity snapshot for kensington/inspect. collect() reads the live
// records from the weak registry, and describe() turns one record into a plain entity object
// that the analysis modules and the formatter read.
//
// Everything here is observational. It reads stored state through `_peek()` and the snapshot
// accessors on Signal, and never calls `.get()` or `.value`.

import { isTracked } from '../reactive/dom-tracker.js';
import { _depIdsSnapshot, _peek } from '../reactive/signal.js';
import { formatValue, useElementText } from './format.js';
import { boundSignalOf, inspectNow, inspectState, platformCall, platformGet, RATE_BATCH, runDepIds } from './hook.js';
import {
  entityName,
  entityRef,
  FRAGMENT_NODE,
  isDerived,
  isPlumbing,
  isSignal,
  MAX_WRITERS_NAMED,
  metaOf,
  metaOfSignal,
  stackOf,
} from './shared.js';
import { describeFrames, parseSource, sourceOf, stopSiteOf } from './source.js';

/**
 * The IDs of the effects and computeds subscribed to a signal. A static copy.
 * @param {object} sig
 * @returns {number[]}
 */
export function subscriberIds(sig) {
  const ids = [];
  for (const fn of sig._inspectRead()[1]) {
    const id = fn._inspect?.id;
    if (id !== undefined) {
      ids.push(id);
    }
  }
  return ids;
}

// How many levels of a value a listing or summary line expands.
export const LIST_DEPTH = 2;

const COUNT_KEYS = {
  signal: 'signals',
  computed: 'computeds',
  transform: 'computeds',
  effect: 'effects',
  binding: 'bindings',
};

// The counters a baseline keeps for each entity, and the meta field each one reads. A change
// since the baseline is the meta's count now less the baseline's.
const COUNTERS = {
  runs: 'runCount',
  sets: 'setCount',
  noops: 'noopSets',
  time: 'timeTotal',
  same: 'sameValueRuns',
  remote: 'remoteSets',
  guard: 'guardNoops',
  mutated: 'mutatedNoops',
  unread: 'unreadSets',
  // The subscribers each write woke, summed when each write happened.
  fanout: 'fanoutTotal',
};

const COUNTER_ENTRIES = Object.entries(COUNTERS);
const ZERO_DELTA = Object.freeze(Object.fromEntries(COUNTER_ENTRIES.map(([key]) => [key, 0])));
// Refreshed by every collect() call.
const hiddenIds = new Set();

export function visibleIds(ids) {
  return hiddenIds.size === 0 ? ids : ids.filter(id => !hiddenIds.has(id));
}

// The id list of an entity that has none, shared and frozen.
const NO_IDS = Object.freeze([]);

// The ids in a Set as a visible list, or the shared empty list.
function idsOf(set) {
  return set === undefined || set.size === 0 ? NO_IDS : visibleIds([...set]);
}

// True for runtime plumbing that the last collect() left out.
export function isHiddenId(id) {
  return hiddenIds.has(id);
}

/**
 * A stand-in for an effect or binding run function that is gone or was not found. It has no
 * subscriptions, so it describes the meta as a run that will never run again.
 * @param {object} meta
 * @returns {{ _inspect: object, _cleanups: never[] }}
 */
export function placeholderRun(meta) {
  return { _inspect: meta, _cleanups: [] };
}

// The <template> whose content fragment is `fragment`, among the templates in the document, in
// open shadow roots, and nested in their contents. Template contents sit in a fragment of their
// own, never connected. A fragment no template owns, such as one the app has not inserted yet,
// would rescan every template once per element, so one scan serves the rest of the task, and
// collect() starts each listing with a fresh one.
const templateOwners = new WeakMap();
// Whether this task's scan ran, and whether a read in it failed.
let scannedThisTask = false;
let scanFailed = false;
// What templateOwning gives when a failed read leaves the owner unknown.
const UNKNOWN_OWNER = {};
function forgetTemplateScan() {
  scannedThisTask = false;
  scanFailed = false;
}

// Each read goes through the platform, so an element that overrides one never runs app code. A
// root with no platform querySelectorAll holds nothing to scan.
function scanTemplates(doc) {
  const roots = [doc];
  for (let index = 0; index < roots.length; index++) {
    for (const element of platformCall(roots[index], 'querySelectorAll', '*') ?? []) {
      const shadow = platformGet(element, 'shadowRoot');
      if (shadow !== null && shadow !== undefined) {
        roots.push(shadow);
      }
      const content = platformGet(element, 'localName') === 'template' ? platformGet(element, 'content') : undefined;
      if (content !== undefined && content !== null) {
        templateOwners.set(content, element);
        roots.push(content);
      }
    }
  }
}

function templateOwning(fragment) {
  const known = templateOwners.get(fragment);
  if (known !== undefined) {
    return known;
  }
  if (scannedThisTask) {
    return scanFailed ? UNKNOWN_OWNER : undefined;
  }
  const doc = globalThis.document;
  if (doc === undefined || doc === null) {
    return undefined;
  }
  scannedThisTask = true;
  queueMicrotask(forgetTemplateScan);
  try {
    scanTemplates(doc);
  } catch {
    scanFailed = true;
  }
  return templateOwners.get(fragment) ?? (scanFailed ? UNKNOWN_OWNER : undefined);
}

function inIdOrder(records) {
  for (let i = 1; i < records.length; i++) {
    if (records[i - 1].meta.id > records[i].meta.id) {
      return false;
    }
  }
  return true;
}

// Walks the weak registry, drops dead refs, and returns the live { handle, meta } records, then the
// retired effects and bindings whose run function was collected. See retireMeta in hook.js.
export function collect() {
  const records = [];
  const seen = new Set();
  hiddenIds.clear();
  forgetTemplateScan();
  for (const ref of inspectState.registry) {
    const handle = ref.deref();
    const meta = handle === undefined ? undefined : metaOf(handle);
    if (meta === undefined) {
      inspectState.registry.delete(ref);
      continue;
    }
    seen.add(meta.id);
    // Runtime plumbing is left out of every listing, count, and dependency list.
    if (meta.hidden === true) {
      hiddenIds.add(meta.id);
      continue;
    }
    records.push({ handle, meta });
  }
  for (const meta of inspectState.retired?.values() ?? []) {
    if (seen.has(meta.id)) {
      continue;
    }
    if (meta.hidden === true) {
      hiddenIds.add(meta.id);
      continue;
    }
    // The run function is gone, so it will never run again. A stand-in with no subscriptions
    // describes it the same way, and it counts as stopped.
    meta.collected = true;
    // Nothing will write through it again, so it no longer holds the signal and its value.
    meta.boundSignal = undefined;
    records.push({ handle: placeholderRun(meta), meta });
  }
  // The registry keeps creation order, so the records are usually in id order already.
  if (!inIdOrder(records)) {
    records.sort((a, b) => a.meta.id - b.meta.id);
  }
  return records;
}

/**
 * Whether an entity's counters belong to the window since a baseline. The baseline saw it live, or
 * it was made after the baseline.
 * @param {object} baseline
 * @param {number} id
 * @returns {boolean}
 */
export function countsInWindow(baseline, id) {
  return baseline.entities.has(id) || id > baseline.lastId;
}

/**
 * Whether a recorded error is history, because another run has started since the one that threw.
 * @param {{ lastError: { run: number }, runStarts?: number }} meta
 * @returns {boolean}
 */
export function errorResolved(meta) {
  return meta.lastError.run !== (meta.runStarts ?? 0);
}

/**
 * Lets go of retired metas that the next window no longer needs. A stopped entity's work belongs
 * to the window it ran in, so it is kept only while a checkpoint saw it live. A first-run error
 * stays until a later entity from its line replaces it.
 * @param {Set<number>} keep Ids whose error is still the current state.
 */
export function releaseRetired(keep) {
  const { retired, checkpoints } = inspectState;
  if (retired === undefined) {
    return;
  }
  for (const [id, meta] of retired) {
    const current = keep.has(id) && (meta.lastError === undefined || meta.lastError.stoppedAfter !== true);
    const checkpointed = [...checkpoints.values()].some(checkpoint => countsInWindow(checkpoint, id));
    if (!current && !checkpointed) {
      retired.delete(id);
    }
  }
}

export function isStopped(meta) {
  return meta.stopped === true || meta.state === 'stopped' || meta.collected === true;
}

export function activeFirst(records) {
  return [...records.filter(record => !isStopped(record.meta)), ...records.filter(record => isStopped(record.meta))];
}

// Stands in for the root of an element whose root inspect could not read.
const UNKNOWN_ROOT = {};
// How many templates deep findPageRoot follows an element in a template's content to the page.
const MAX_TEMPLATE_DEPTH = 8;

// The document or shadow root an element is shown through, or undefined when it is off the page.
// An element in the content of a <template> on the page counts as on it, since its bindings keep
// updating there and leave with the template.
// Each read goes through the platform, so a method an element overrides never runs, and a read
// that fails gives UNKNOWN_ROOT, which counts as on the page, so it is never reported as a leak.
function findPageRoot(element) {
  let node = element;
  for (let depth = 0; node !== undefined && node !== null && depth < MAX_TEMPLATE_DEPTH; depth++) {
    try {
      const connected = platformGet(node, 'isConnected');
      const root = platformCall(node, 'getRootNode');
      if (typeof connected !== 'boolean' || root === undefined) {
        return UNKNOWN_ROOT;
      }
      if (connected) {
        return root;
      }
      if (platformGet(root, 'nodeType') !== FRAGMENT_NODE || platformGet(root, 'host') !== undefined) {
        return undefined;
      }
      node = templateOwning(root);
      if (node === UNKNOWN_OWNER) {
        return UNKNOWN_ROOT;
      }
    } catch {
      return UNKNOWN_ROOT;
    }
  }
  return undefined;
}

// Element to page root, filled while a summary runs, so the several checks of one binding's element
// walk the tree once. The page does not change while a summary is built. See withPageRoots.
let pageRoots;
const OFF_PAGE = {};

export function pageRootOf(element) {
  if (pageRoots === undefined) {
    return findPageRoot(element);
  }
  let root = pageRoots.get(element);
  if (root === undefined) {
    root = findPageRoot(element) ?? OFF_PAGE;
    pageRoots.set(element, root);
  }
  return root === OFF_PAGE ? undefined : root;
}

/**
 * Runs fn with page roots kept per element, and drops them after.
 * @param {Function} fn
 * @returns {*} What fn returns.
 */
export function withPageRoots(fn) {
  const outer = pageRoots;
  pageRoots ??= new WeakMap();
  try {
    return fn();
  } finally {
    pageRoots = outer;
  }
}

// The element a binding or tag effect is attached to, as `tag#id.class [target]`.
export function describeElement(meta) {
  if (meta.elementRef === undefined) {
    return undefined;
  }
  const target = meta.target === '' ? '' : ` [${meta.target}]`;
  const element = meta.elementRef.deref();
  if (element === undefined) {
    return `(collected)${target}`;
  }
  // Read through the platform, since an element class may override any of these with app code.
  const tag = platformGet(element, 'localName') ?? platformGet(element, 'nodeName');
  let text = typeof tag === 'string' ? tag.toLowerCase() : 'node';
  const id = platformGet(element, 'id');
  if (typeof id === 'string' && id !== '') {
    text += `#${id}`;
  }
  const classes = platformCall(element, 'getAttribute', 'class');
  if (typeof classes === 'string' && classes !== '') {
    for (const name of classes.trim().split(/\s+/, 2)) {
      if (name !== '') {
        text += `.${name}`;
      }
    }
  }
  return `${text}${pageRootOf(element) === undefined ? ' (detached)' : ''}${target}`;
}

useElementText(describeElement);

export function isDetachedButActive(meta) {
  if (meta.elementRef === undefined || meta.state !== 'active') {
    return false;
  }
  const element = meta.elementRef.deref();
  return element === undefined || pageRootOf(element) === undefined;
}

// The host of a shadow root, or null for any other node. A detached <a> has a host property too,
// so only a document fragment's host counts. A read that fails gives null.
export function shadowHost(node) {
  try {
    if (platformGet(node, 'nodeType') !== FRAGMENT_NODE) {
      return null;
    }
    const host = platformGet(node, 'host');
    return host !== undefined && host !== null && typeof host === 'object' ? host : null;
  } catch {
    return null;
  }
}

// The node above this one, across a shadow root to its host, or null at the top or when the read
// fails.
export function parentAcross(node) {
  let parent;
  try {
    parent = platformGet(node, 'parentNode');
  } catch {
    return null;
  }
  return parent ?? shadowHost(node);
}

// True when the element, or the root of the detached tree it sits in, is registered to stop its
// bindings when it leaves the page. The removal's MutationObserver records may not have been
// delivered yet, so those bindings are about to stop. See leakKind.
function isStopPending(meta) {
  for (let node = meta.elementRef?.deref(); node !== undefined && node !== null; node = parentAcross(node)) {
    if (isTracked(node)) {
      return true;
    }
  }
  return false;
}

// Every counter a baseline keeps, as the meta holds it now.
export function countersOf(meta) {
  // One literal, in the order of COUNTERS, since a baseline of a large page makes many.
  return {
    runs: meta.runCount ?? 0,
    sets: meta.setCount ?? 0,
    noops: meta.noopSets ?? 0,
    time: meta.timeTotal ?? 0,
    same: meta.sameValueRuns ?? 0,
    remote: meta.remoteSets ?? 0,
    guard: meta.guardNoops ?? 0,
    mutated: meta.mutatedNoops ?? 0,
    unread: meta.unreadSets ?? 0,
    fanout: meta.fanoutTotal ?? 0,
  };
}

// Each counter's change since the baseline.
export function deltaOf(meta, baseline) {
  const before = baseline.entities.get(meta.id);
  // An entity made before the baseline that it did not record was already stopped then, so
  // nothing it counted belongs to the window.
  const stoppedBefore = !countsInWindow(baseline, meta.id);
  // Most entities on a large page did nothing in the window, and they share one frozen delta.
  if (stoppedBefore) {
    return ZERO_DELTA;
  }
  let delta = ZERO_DELTA;
  for (const [key, field] of COUNTER_ENTRIES) {
    const change = (meta[field] ?? 0) - (before?.[key] ?? 0);
    if (change !== 0) {
      if (delta === ZERO_DELTA) {
        delta = { ...ZERO_DELTA };
      }
      delta[key] = change;
    }
  }
  return delta;
}

// Names the baseline that change numbers are measured from.
export function windowLabel(baseline) {
  return baseline.activation ? 'load' : (baseline.label ?? 'last summary');
}

function describeBurst(meta) {
  const { burst } = meta;
  if (burst === undefined) {
    return undefined;
  }
  return {
    kind: burst.kind,
    at: burst.at,
    batch: RATE_BATCH,
    perSecond: burst.perSecond,
    secondsAgo: Math.max(0, Math.round((inspectNow() - burst.at) / 1000)),
    source: parseSource(burst.stack),
    frames: describeFrames(burst.stack, 3),
  };
}

function describeRows(meta, depth) {
  if (meta.rows === undefined) {
    return undefined;
  }
  const rows = [];
  for (const [key, entry] of meta.rows) {
    const innerMeta = metaOfSignal(entry.inner);
    const itemId = metaOfSignal(entry.itemSignal)?.id;
    rows.push({
      key: formatValue(key, depth),
      mapFnRunCount: innerMeta?.runCount ?? 0,
      lastRunTick: innerMeta?.lastRunTick ?? 0,
      // The per-key item signal is runtime plumbing. Leaving it out means an empty list
      // really does say that mapFn read no reactive state of its own.
      innerDepIds: visibleIds(_depIdsSnapshot(entry.inner)).filter(id => id !== itemId),
    });
  }
  return rows;
}

// The signals a run reads that inspect does not track, such as one from an older runtime copy of
// kensington that has no inspect meta. They still make the run rerun.
function untrackedDeps(run) {
  // A binding holds its one signal on its meta, because it never enters track().
  const bound = run?._inspect === undefined ? undefined : boundSignalOf(run._inspect);
  if (bound !== undefined) {
    return metaOfSignal(bound) === undefined ? 1 : 0;
  }
  let count = 0;
  for (const sig of run?._cleanups ?? []) {
    if (metaOfSignal(sig) === undefined) {
      count++;
    }
  }
  return count;
}

// What a binding reads, so a listing answers "why did this element not update" in one line.
export function describeReads(meta) {
  const bound = boundSignalOf(meta);
  const boundMeta = metaOfSignal(bound);
  if (boundMeta === undefined) {
    return undefined;
  }
  return {
    ref: entityRef(boundMeta),
    kind: boundMeta.kind,
    id: boundMeta.id,
    label: boundMeta.label,
    source: sourceOf(boundMeta),
    deps: boundMeta.kind === 'signal' ? 0 : visibleIds(_depIdsSnapshot(bound)).length,
  };
}

// The computed whose run created an effect, if it is still around to ask.
function describeOwner(meta) {
  const ownerMeta = metaOfSignal(meta.ownerRef?.deref());
  if (ownerMeta === undefined) {
    return undefined;
  }
  return {
    kind: ownerMeta.kind,
    id: ownerMeta.id,
    label: ownerMeta.label,
    stopped: ownerMeta.stopped === true,
    stopSeq: ownerMeta.stopSeq ?? 0,
  };
}

// The last few writes to a signal, oldest first. The setter line is parsed once and kept,
// and the Error that recorded it is dropped after that.
export function recentSetsOf(meta) {
  return (meta.recentSets ?? []).map(entry => {
    if (entry.source === undefined) {
      entry.source = parseSource(stackOf(entry.origin));
      entry.origin = undefined;
    }
    return {
      seq: entry.seq,
      tick: entry.tick,
      value: entry.value.primitive ? formatValue(entry.value.value, 0) : entry.value.text,
      source: entry.source,
      untied: entry.untied === true,
      scheduled: entry.scheduled,
    };
  });
}

// Every kind of code that wrote a signal, with how many writes and the lines of its last few, so a
// listing names the writers that the last few writes leave out. Empty when one line wrote it all.
const WRITER_KIND_ORDER = ['event', 'untied', 'async', 'run', 'remote'];

export function writersOf(meta) {
  const kinds = meta?.writerKinds;
  if (kinds === undefined) {
    return [];
  }
  const writers = [];
  for (const kind of WRITER_KIND_ORDER) {
    const entry = kinds.get(kind);
    if (entry === undefined) {
      continue;
    }
    entry.sources = [...new Set([
      ...(entry.sources ?? []),
      ...entry.origins.map(origin => parseSource(stackOf(origin))).filter(Boolean),
    ])].slice(-MAX_WRITERS_NAMED);
    entry.origins = [];
    writers.push({ kind, count: entry.count, sources: entry.sources });
  }
  const lines = new Set(writers.flatMap(writer => writer.sources));
  return writers.length < 2 && lines.size < 2 ? [] : writers;
}

function describeSignal(parts) {
  const { handle, meta, depth, baseline, delta, stopped, lastError } = parts;
  const peeked = _peek(handle);
  // Runtime plumbing is left out here too, so a subscriber id can always be looked up.
  const subIds = visibleIds(subscriberIds(handle));
  const rawDepIds = meta.kind === 'signal' ? [] : _depIdsSnapshot(handle);
  const depIds = visibleIds(rawDepIds);
  // The line behind the latest no-op set. The Error that recorded it is dropped once parsed.
  if (meta.noopOrigin !== undefined) {
    meta.noopSource = parseSource(stackOf(meta.noopOrigin));
    meta.noopOrigin = undefined;
  }
  const peak = baseline.repeated.get(meta.id);
  return {
    id: meta.id,
    kind: meta.kind,
    label: meta.label,
    source: sourceOf(meta),
    sourceQuery: meta.sourceQuery,
    internal: meta.internal && meta.kind !== 'binding',
    // Kensington's own copies of app state, such as mapWithKey item signals and the transport's
    // copy of a live signal. Their writes mirror an app write, so they are never blamed.
    plumbing: isPlumbing(meta),
    stopped,
    collected: meta.collected === true,
    runCount: meta.runCount,
    timeTotal: meta.timeTotal,
    timeMax: meta.timeMax,
    lastError,
    burst: describeBurst(meta),
    delta,
    lastChangeTick: meta.lastChangeTick,
    lastRunTick: meta.lastRunTick,
    value: formatValue(peeked.value, depth),
    stale: meta.kind === 'signal' ? false : peeked.stale,
    subIds,
    depIds,
    // Runtime plumbing it reads, such as the version counter behind a keyed computed. It is left
    // out of depIds, yet it still makes the computed rerun.
    hiddenDeps: rawDepIds.length - depIds.length,
    createdAt: meta.createdAt,
    setCount: meta.setCount,
    remoteSets: meta.remoteSets,
    noopSets: meta.noopSets,
    noopSource: meta.noopSource ?? '',
    untrackedReads: meta.untrackedReads,
    untrackedFrom: idsOf(meta.untrackedFrom),
    everSubscribed: meta.everSubscribed,
    sameValueRuns: meta.sameValueRuns,
    // Counted at each write, so a subscriber that came later adds nothing and one that left still counts.
    fanout: delta.fanout,
    rows: describeRows(meta, depth),
    lastWriteSeq: meta.lastWriteSeq ?? 0,
    mostInTick: peak?.count ?? 0,
    mostInTickAt: peak?.tick,
    mostInTickOrigins: peak?.origins,
    mostInTickEvent: peak?.eventType,
  };
}

/**
 * A plain snapshot of one record, with each counter's change since the baseline.
 * @param {{ handle: object, meta: object }} record
 * @param {number} depth How many levels of the value to expand.
 * @param {object} baseline The baseline that `delta` and `mostInTick` are measured from.
 * @param {{ light?: boolean }} [options] With light, the element text is left for elementText to
 * read when the entity is printed, so a summary of a page with many bindings stays fast.
 * @returns {object}
 */
export function describe(record, depth, baseline, options = {}) {
  const { handle, meta } = record;
  const delta = deltaOf(meta, baseline);
  const stopped = isStopped(meta);
  // An error is current only while the run that threw is the latest run. Once another run has
  // started, it is history, and it is never reported as the present state.
  const lastError = meta.lastError === undefined
    ? undefined
    : { ...meta.lastError, resolved: errorResolved(meta) };
  // Each kind is built as one object literal, which a summary of a large page makes many of.
  if (isSignal(handle)) {
    return describeSignal({ handle, meta, depth, baseline, delta, stopped, lastError });
  }
  const rawDepIds = runDepIds(handle);
  const depIds = visibleIds(rawDepIds);
  const untracked = untrackedDeps(handle);
  const detachedButActive = isDetachedButActive(meta);
  const light = options.light === true;
  return {
    id: meta.id,
    kind: meta.kind,
    label: meta.label,
    source: sourceOf(meta),
    // The query the creating module was loaded with. Set by sourceOf.
    sourceQuery: meta.sourceQuery,
    internal: meta.internal && meta.kind !== 'binding',
    plumbing: isPlumbing(meta),
    stopped,
    // A retired effect or binding whose run function was garbage collected.
    collected: meta.collected === true,
    runCount: meta.runCount,
    timeTotal: meta.timeTotal,
    timeMax: meta.timeMax,
    lastError,
    burst: describeBurst(meta),
    delta,
    lastChangeTick: meta.lastChangeTick,
    lastRunTick: meta.lastRunTick,
    state: meta.collected === true ? 'collected' : meta.state,
    untrackedReads: meta.untrackedReads,
    // The signals its last run read with .value, so a summary can name the one it missed.
    untrackedFrom: idsOf(meta.untrackedFrom),
    reads: describeReads(meta),
    owner: describeOwner(meta),
    writes: idsOf(meta.writes),
    sameValueRuns: 0,
    depIds,
    hiddenDeps: rawDepIds.length - depIds.length + untracked,
    // Signals it reads that inspect does not track. See untrackedDeps.
    untrackedDeps: untracked,
    // With light, elementText reads the element text when the entity is printed.
    element: light ? undefined : describeElement(meta),
    elementMeta: light && meta.elementRef !== undefined ? meta : undefined,
    detachedButActive,
    stopPending: detachedButActive && isStopPending(meta),
    lastRunWrote: meta.lastRunWrote,
    lastWroteSeq: meta.lastWroteSeq ?? 0,
    lastRunChanges: meta.lastRunChanges === undefined ? undefined : idsOf(meta.lastRunChanges),
    // Where it was stopped, and what it read then, so a detail view names both.
    stop: stopped ? stopSiteOf(meta) : undefined,
    stopReads: stopped && meta.lastDepIds !== undefined ? visibleIds(meta.lastDepIds) : undefined,
  };
}

export function countKinds(records) {
  const counts = { signals: 0, computeds: 0, effects: 0, bindings: 0 };
  for (const { meta } of records) {
    if (!isStopped(meta)) {
      counts[COUNT_KEYS[meta.kind]]++;
    }
  }
  return counts;
}

// Entity id to its name, for the id lists in a detail view.
export function refsFor(records) {
  return new Map(records.map(({ meta }) => [meta.id, entityName(meta)]));
}

// True when the latest run threw and no run has started since.
function lastRunThrew(entity) {
  return entity.lastError !== undefined && entity.lastError.resolved !== true;
}

function isUnused(entity) {
  if (entity.stopped || entity.internal) {
    return false;
  }
  if (entity.kind === 'signal') {
    return entity.setCount > 0 && !entity.everSubscribed;
  }
  if (entity.kind === 'binding') {
    return false;
  }
  if (entity.kind === 'effect') {
    return entity.state === 'active' && entity.depIds.length === 0 && entity.hiddenDeps === 0;
  }
  // A sleeping computed has released its sources, and one that never ran is only lazy, so zero deps
  // says nothing about either.
  return entity.stale !== 'sleeping' && entity.runCount > 0 && entity.depIds.length === 0 && entity.hiddenDeps === 0
    && !lastRunThrew(entity);
}

export function matchesKind(entity, kind) {
  if (kind === undefined) {
    return true;
  }
  if (kind === 'unused') {
    return isUnused(entity);
  }
  if (kind === 'computed') {
    return isDerived(entity.kind);
  }
  return entity.kind === kind;
}

export function sortValue(entity) {
  return entity.delta.time;
}

// A computed that something reads, or an effect that is running, and yet depends on no signal.
// It ran once and will never run again. That is sometimes intended, and usually a `.value`
// read where `.get()` was meant, or a signal read inside an async callback.
export function isReadingNothing(entity) {
  // Hidden plumbing, such as a keyed computed's version counter, still reruns it. A last run that
  // threw may have stopped before it read any signal, so its empty reads say nothing.
  if (entity.stopped || entity.internal || entity.depIds.length > 0 || entity.hiddenDeps > 0 || lastRunThrew(entity)) {
    return false;
  }
  if (entity.kind === 'effect') {
    return entity.state === 'active';
  }
  if (isDerived(entity.kind)) {
    return entity.stale !== 'sleeping' && entity.subIds.length > 0;
  }
  return false;
}

// The signals and computeds a record reads right now, without describing it.
export function depIdsOf(record) {
  if (isSignal(record.handle)) {
    return record.meta.kind === 'signal' ? [] : visibleIds(_depIdsSnapshot(record.handle));
  }
  return visibleIds(runDepIds(record.handle));
}

/**
 * Every id reached from `depIds`, however deep. `depsOf(id)` returns what that id reads, or
 * undefined when it is not known. A signal reads nothing, so the walk stops there.
 * @param {number[]} depIds
 * @param {(id: number) => number[] | undefined} depsOf
 * @returns {Set<number>}
 */
export function readClosure(depIds, depsOf) {
  const reached = new Set();
  const queue = [...depIds];
  while (queue.length > 0) {
    const id = queue.pop();
    if (!reached.has(id)) {
      reached.add(id);
      const next = depsOf(id);
      if (next !== undefined) {
        queue.push(...next);
      }
    }
  }
  return reached;
}

// Entities that kensington makes for a page, such as DOM bindings, are created inside the
// library. sourceOf gives most of them no app line. A source that names a library file, as one
// set from a source map or made by a second copy of the package does, counts as the runtime too.
const RUNTIME_SOURCE = /(?:^|\/)(?:node_modules\/kensington\/|(?:esm|cjs)\/lib\/(?:reactive|render|util|inspect)\/)/;

// The group key for a creation site.
export function sourceKey(source) {
  return source === '' || RUNTIME_SOURCE.test(source) ? '(runtime)' : source;
}

export function groupEntities(entities, by) {
  const groups = new Map();
  for (const entity of entities) {
    const key = by === 'label' ? (entity.label === '' ? '(unlabeled)' : entity.label) : sourceKey(entity.source);
    let group = groups.get(key);
    if (group === undefined) {
      group = { key, count: 0, kinds: new Map(), idle: 0 };
      groups.set(key, group);
    }
    group.count++;
    if (entity.kind === 'signal' && entity.subIds.length === 0 && entity.setCount === 0) {
      group.idle++;
    }
    group.kinds.set(entity.kind, (group.kinds.get(entity.kind) ?? 0) + 1);
  }
  return [...groups.values()]
    .map(group => ({
      key: group.key,
      count: group.count,
      // One kind is named alone, since the count already says how many.
      mix: (group.kinds.size === 1 ? [...group.kinds.keys()] : [...group.kinds].map(([kind, count]) => `${kind}=${count}`))
        .join(' ') + (group.idle > 0 ? ` idle=${group.idle}` : ''),
    }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}
