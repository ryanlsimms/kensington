// Baselines and checkpoints for kensington/inspect. A baseline is the state that change numbers
// are measured from. Every summary moves the rolling baseline, and inspect.checkpoint() saves
// one that later calls can measure from without moving it.

import { isObservedRoot } from '../reactive/dom-tracker.js';
import {
  collect,
  countersOf,
  countKinds,
  isDetachedButActive,
  isStopped,
  pageRootOf,
  sourceKey,
} from './entities.js';
import { inspectNow, inspectState, pruneHeld } from './hook.js';
import { expiredCheckpoint, stackOf } from './shared.js';
import { parseSource, sourceOf } from './source.js';

// A window shorter than this, or a signal younger than this, is too short to give a rate.
export const MIN_RATE_SECONDS = 1;
const CHECKPOINT_LIMIT = 8;

export const EXPIRED_CHECKPOINT = expiredCheckpoint('inspect.checkpoint()');

// Whether effects and bindings grew in the window that just closed, and the lines that made the new
// ones. A window that made nothing and changed no count, as when a summary is asked for twice in a
// row, carries the window before it over, so looking twice does not hide a steady leak. A window
// that made anything starts fresh, so an effect opened and closed again is not taken for quiet.
function growthOf(previous, records, counts) {
  if (previous.activation) {
    return { grew: { effects: false, bindings: false }, grewSites: { effects: new Set(), bindings: new Set() } };
  }
  const quiet = inspectState.nextId === previous.lastId
    && counts.effects === previous.counts.effects && counts.bindings === previous.counts.bindings;
  if (quiet) {
    return { grew: previous.grew, grewSites: previous.grewSites };
  }
  const grewSites = { effects: new Set(), bindings: new Set() };
  for (const { meta } of records) {
    if (meta.id > previous.lastId && (meta.kind === 'effect' || meta.kind === 'binding')) {
      grewSites[`${meta.kind}s`].add(sourceKey(sourceOf(meta)));
    }
  }
  return {
    grew: {
      effects: counts.effects > previous.counts.effects,
      bindings: counts.bindings > previous.counts.bindings,
    },
    grewSites,
  };
}

// The bindings on the page now, and of those the ones in a document or shadow root that the
// dom-tracker observes, whose removal stops them a moment later. See leakKind.
function connectedOf(records) {
  const ids = new Set();
  const watched = new Set();
  for (const { meta } of records) {
    const element = meta.state === 'active' ? meta.elementRef?.deref() : undefined;
    const root = element === undefined ? undefined : pageRootOf(element);
    if (root !== undefined) {
      ids.add(meta.id);
      if (isObservedRoot(root)) {
        watched.add(meta.id);
      }
    }
  }
  return { connected: ids, watched };
}

/**
 * Whether a summary reports a binding or node effect as leaked. It is off the page and still
 * subscribed, and the baseline saw it off the page too, or saw it on the page. A node from
 * toElement() that is not inserted yet was never on the page, so it needs the second sighting.
 * @param {object} entity
 * @param {object} baseline
 * @returns {'detached' | 'left' | undefined}
 */
export function leakKind(entity, baseline) {
  if (entity.detachedButActive !== true) {
    return undefined;
  }
  if (baseline.detached.has(entity.id)) {
    return 'detached';
  }
  // One whose removal the dom-tracker has yet to see is about to stop, so it needs the second
  // sighting too.
  const pending = entity.stopPending === true && baseline.watched.has(entity.id);
  return baseline.connected.has(entity.id) && !pending ? 'left' : undefined;
}

/**
 * The state of every live record now, to measure the next window from.
 * @param {{ meta: object }[]} records The records that are not stopped.
 * @param {object} counts Live entities by kind, from countKinds.
 * @param {Set<number>} detached Ids of bindings seen detached while still subscribed.
 * @param {Map<string, object>} sites Timers and listeners by the line that added them.
 * @returns {object}
 */
export function captureBaseline(records, counts, detached, sites) {
  const entities = new Map();
  const previous = inspectState.baseline;
  const now = inspectNow();
  for (const { meta } of records) {
    const counters = countersOf(meta);
    // Only a signal is set, so only a signal has a source key to keep.
    if (meta.kind !== 'signal') {
      entities.set(meta.id, counters);
      continue;
    }
    counters.source = sourceKey(sourceOf(meta));
    counters.writesThisTick = meta.tickOfWrites === inspectState.tick ? meta.writesThisTick : 0;
    entities.set(meta.id, counters);
  }
  return {
    tick: inspectState.tick,
    counts,
    entities,
    detached,
    // Bindings and node effects whose node was on the page, so one that has left it and is still
    // subscribed by the next summary is a leak without a second sighting.
    ...connectedOf(records),
    eventSeq: inspectState.eventSeq,
    // Write numbers above this were made in the window, so a list of recent writes can tell which.
    writeSeq: inspectState.writeSeq,
    // Stop numbers above this were stopped in the window.
    stopSeq: inspectState.stopSeq,
    // Hydrations numbered above this happened in the window.
    hydrationSeq: inspectState.hydrationSeq,
    // Ids above this were made in the window. An entity at or below it that the baseline did not
    // record was already stopped, so its counters belong to an earlier window.
    lastId: inspectState.nextId,
    at: now,
    held: new Map([...sites].map(([key, site]) => [key, site.active])),
    // The most writes to each signal in one tick since this baseline. See notePerTick.
    repeated: new Map(),
    // Whether effects and bindings grew in the window that just closed, and the lines that made
    // the new ones. Growth since load is just creation. One more in a single window is often a
    // component opened once, so the next window's leak check reports growth of one only when this
    // window grew too, from the same line.
    ...growthOf(previous, records, counts),
    activation: false,
  };
}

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

// Active intervals and window or document listeners, counted by what they are and the line that
// added them. The call site is parsed once and the Error that recorded it is dropped. Listeners
// count by target and line, not by event type, so a listener added under a new event name on every
// run, such as `chat:${room}`, still piles up under one count. The site lists the types, and when
// they differ its name ends in `*` after the part they share.
export function heldBySite() {
  const sites = new Map();
  pruneHeld();
  for (const entry of inspectState.held) {
    if (entry.source === undefined) {
      entry.source = parseSource(stackOf(entry.origin));
      entry.origin = undefined;
    }
    // The library's own timers and listeners name no app line.
    if (entry.source === '') {
      continue;
    }
    const listener = entry.kind === 'listener' && entry.target !== undefined && entry.type !== undefined;
    const key = listener ? `${entry.target} ${entry.source}` : `${entry.what} ${entry.source}`;
    const site = sites.get(key) ?? { kind: entry.kind, what: entry.what, source: entry.source, active: 0, types: [] };
    site.active++;
    if (listener && !site.types.includes(entry.type)) {
      site.types.push(entry.type);
      site.what = site.types.length === 1 ? entry.what : `${entry.target} ${commonStart(site.types)}*`;
    }
    sites.set(key, site);
  }
  return sites;
}

// Saves the current state under a new token, without moving the rolling baseline.
export function createCheckpoint() {
  const records = collect();
  const live = records.filter(record => !isStopped(record.meta));
  const detached = new Set(live.filter(({ meta }) => isDetachedButActive(meta)).map(({ meta }) => meta.id));
  const baseline = captureBaseline(live, countKinds(records), detached, heldBySite());
  const { checkpoints } = inspectState;
  inspectState.checkpointNonce ??= Math.random().toString(36).slice(2);
  const token = `cp-${inspectState.checkpointNonce}-${++inspectState.checkpointSequence}`;
  checkpoints.set(token, { ...baseline, label: 'checkpoint' });
  if (checkpoints.size > CHECKPOINT_LIMIT) {
    checkpoints.delete(checkpoints.keys().next().value);
  }
  return token;
}

// The rolling baseline, or the checkpoint that `since` names. Undefined for an unknown token. Null is
// what inspect.checkpoint() returns while inspect is off, so it means the rolling baseline too.
export function resolveBaseline(since) {
  return since === undefined || since === null ? inspectState.baseline : inspectState.checkpoints.get(since);
}
