// The no-argument summary of kensington/inspect. Builds one plain object from the registry and
// the baseline, which format.js renders as text or projects to JSON. Every section is
// measured from the same baseline, so its numbers cover one window.

import { _inspectScheduler, _peek } from '../reactive/signal.js';
import { captureBaseline, heldBySite, leakKind, MIN_RATE_SECONDS } from './baseline.js';
import {
  collect,
  countKinds,
  countsInWindow,
  deltaOf,
  describe,
  errorResolved,
  groupEntities,
  isDetachedButActive,
  isReadingNothing,
  isStopped,
  LIST_DEPTH,
  readClosure,
  recentSetsOf,
  releaseRetired,
  sourceKey,
  windowLabel,
  withPageRoots,
  writersOf,
} from './entities.js';
import { formatSummary, summaryToData } from './format.js';
import {
  boundSignalOf,
  inspectNow,
  inspectState,
  otherRuntimes,
  RECENT_SETS,
  REPEATED_IN_TICK,
  setBeforeDefine,
  WARNING_LIMIT,
} from './hook.js';
import { holdsNode, onPage, pageMismatches, reportedLeaks, stoppedOnPage } from './page.js';
import { isDerived, isPlumbing, metaOfSignal, pushTo, stackOf } from './shared.js';
import { parseSource, sourceOf } from './source.js';

// Signals made at one line, none set, and as many from that line gone, before the line counts as
// rebuilding state.
const CHURN_MIN = 3;
// Active timers or listeners from one line before they count as piling up.
const PILING_MIN = 2;
const HOT_COUNT = 3;
// The first summary covers everything since load, where most entities ran once. These floors
// keep a healthy page's first summary quiet. Later summaries cover one action and show
// the top entries without a floor.
const HOT_MIN_RUNS = 20;
const HOT_MIN_MS = 5;
// Growth in effects or bindings in one window before it counts as a leak without the window before
// growing too.
const LEAK_MIN_GROWTH = 2;
const MAX_CYCLES = 5;
const MAX_CYCLE_LENGTH = 6;
// Steps the cycle search may take in one summary. Dense loops are found in a few steps, so this only
// stops a search that would enumerate paths for long.
const MAX_CYCLE_VISITS = 10000;

// True when the effect's last run did not change any of these signals. Setting one to the value it
// already held notifies nobody, so it does not count.
function lastRunSkipped(effect, ids) {
  return effect.lastRunChanges === undefined
    ? effect.lastRunWrote === false
    : !effect.lastRunChanges.some(id => ids.includes(id));
}

// A loop needs every step to write. One effect whose last run did not write the signal that
// carries the loop on has broken it, so the cycle has stopped.
function isSettled(steps) {
  return steps.some(step => lastRunSkipped(step.effect, [step.via.id]));
}

// Each effect id mapped to the id of the loop group it is in. Two effects share a group when each can
// reach the other through writes and reads, so a path that leaves the group of its start can never
// return to it. Iterative, so a long chain of effects does not overflow the stack.
function loopGroups(ids, next) {
  const back = new Map();
  for (const id of ids) {
    for (const to of next.get(id) ?? []) {
      pushTo(back, to, id);
    }
  }
  const order = [];
  const done = new Set();
  for (const id of ids) {
    if (done.has(id)) {
      continue;
    }
    done.add(id);
    const stack = [{ id, index: 0 }];
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      const out = next.get(top.id) ?? [];
      if (top.index < out.length) {
        const to = out[top.index];
        top.index += 1;
        if (!done.has(to)) {
          done.add(to);
          stack.push({ id: to, index: 0 });
        }
      } else {
        stack.pop();
        order.push(top.id);
      }
    }
  }
  const groups = new Map();
  for (let i = order.length - 1; i >= 0; i--) {
    const root = order[i];
    if (groups.has(root)) {
      continue;
    }
    groups.set(root, root);
    const pending = [root];
    while (pending.length > 0) {
      for (const from of back.get(pending.pop()) ?? []) {
        if (!groups.has(from)) {
          groups.set(from, root);
          pending.push(from);
        }
      }
    }
  }
  return groups;
}

// A settled cycle whose effects wrote nothing in the window is an old loop that stopped, such as an
// init effect that wrote once, so it is left out of the report.
function belongsToWindow(steps, baseline) {
  return !isSettled(steps) || steps.some(step => step.effect.lastWroteSeq > baseline.writeSeq);
}

/**
 * Effects that feed each other. An effect that writes a signal another effect reads, and so on
 * until the chain returns to where it started. A single effect that writes what it reads is the
 * shortest cycle. Found from the writes each effect has made, so it only names cycles that ran.
 * @param {object[]} entities
 * @param {object} baseline
 * @returns {{ steps: { effect: object, via: object }[], settled: boolean, isNew: boolean }[]}
 */
function findCycles(entities, baseline) {
  const writers = entities.filter(entity => entity.kind === 'effect' && entity.writes.length > 0);
  if (writers.length === 0) {
    return [];
  }
  const entitiesById = new Map(entities.map(entity => [entity.id, entity]));
  const readers = entities.filter(entity => entity.kind === 'effect');
  // Each written signal mapped to the effects whose read closure holds it, in entity order, so a
  // write looks up only its own readers instead of checking every effect.
  const writtenIds = new Set(writers.flatMap(writer => writer.writes));
  const readersOf = new Map();
  for (const reader of readers) {
    for (const id of readClosure(reader.depIds, dep => entitiesById.get(dep)?.depIds)) {
      if (!writtenIds.has(id)) {
        continue;
      }
      pushTo(readersOf, id, reader);
    }
  }
  const next = new Map(writers.map(writer => [
    writer.id,
    [...new Set(writer.writes.flatMap(id => (readersOf.get(id) ?? []).map(reader => reader.id)))],
  ]));
  const groups = loopGroups(readers.map(reader => reader.id), next);
  const cycles = [];
  const seen = new Set();
  let visits = 0;
  // Cycles in the window found so far. An old settled loop is found too but takes no place in the
  // report, so five of them cannot hide a new one.
  let inWindow = 0;

  // Stops once the report is full or the step budget is spent, and only follows readers in the
  // loop group of the start, since no other path leads back to it.
  function visit(start, effect, path) {
    for (const written of effect.writes) {
      for (const reader of readersOf.get(written) ?? []) {
        if (inWindow >= MAX_CYCLES || visits >= MAX_CYCLE_VISITS) {
          return;
        }
        visits += 1;
        if (groups.get(reader.id) !== groups.get(start.id)) {
          continue;
        }
        const step = { effect, via: entitiesById.get(written) };
        if (reader.id === start.id) {
          // One loop is listed once, whichever effect it starts from and however often it passes
          // through each one, so a two-effect loop is not listed as each of its turns.
          const key = [...new Set([...path, step].map(item => item.effect.id))].sort((a, b) => a - b).join(',');
          if (!seen.has(key)) {
            seen.add(key);
            const steps = [...path, step];
            cycles.push(steps);
            inWindow += belongsToWindow(steps, baseline) ? 1 : 0;
          }
        } else if (path.length < MAX_CYCLE_LENGTH && !path.some(item => item.effect.id === reader.id)) {
          visit(start, reader, [...path, step]);
        }
      }
    }
  }

  // A loop group where no effect wrote in the window and every effect's last run changed none of
  // what it writes holds only old settled cycles, which the report leaves out. Skipping it keeps
  // the step budget for the groups that can still be reported.
  const reportable = new Set();
  for (const writer of writers) {
    if (writer.lastWroteSeq > baseline.writeSeq || !lastRunSkipped(writer, writer.writes)) {
      reportable.add(groups.get(writer.id));
    }
  }
  for (const writer of writers) {
    if (reportable.has(groups.get(writer.id))) {
      visit(writer, writer, []);
    }
  }
  // An effect in a loop with other effects that also writes what it reads, as a guarded normalizer
  // does, is named by that loop. Its own one-step cycle would point at the guard, which settles on
  // its own, so it is left out, and loops of several effects come first.
  const shared = new Set(cycles
    .filter(steps => new Set(steps.map(step => step.effect.id)).size > 1)
    .flatMap(steps => steps.map(step => step.effect.id)));
  const ordered = [
    ...cycles.filter(steps => steps.length > 1),
    ...cycles.filter(steps => steps.length === 1 && !shared.has(steps[0].effect.id)),
  ];
  // A cycle is new when one of its effects ran in the window.
  return ordered
    .filter(steps => belongsToWindow(steps, baseline))
    .slice(0, MAX_CYCLES)
    .map(steps => ({ steps, settled: isSettled(steps), isNew: steps.some(step => step.effect.delta.runs > 0) }));
}

// Sites with more than one still active, and more than at the last summary. A timer or listener
// added on every open, render, or effect run and never removed piles up this way.
function pilingUp(sites, baseline) {
  const found = [];
  // Since load, everything is new. Steady pollers would read as piling up.
  if (baseline.activation) {
    return found;
  }
  for (const [key, site] of sites) {
    const previous = baseline.held.get(key) ?? 0;
    if (site.active >= PILING_MIN && site.active > previous) {
      found.push({ ...site, previous });
    }
  }
  return found.sort((a, b) => (b.active - b.previous) - (a.active - a.previous));
}

// Signals set in the window, newest write first, with their rate and their last few writes. A
// write from before the window is marked earlier.
function setsSince(liveEntities, metaById, baseline) {
  const now = inspectNow();
  const seconds = (now - baseline.at) / 1000;
  return liveEntities
    .filter(entity => entity.kind === 'signal' && !entity.internal && entity.delta.sets > 0)
    .sort((a, b) => b.lastWriteSeq - a.lastWriteSeq)
    .map(entity => {
      const count = entity.delta.sets;
      const lived = (now - Math.max(baseline.at, entity.createdAt ?? 0)) / 1000;
      const recent = recentSetsOf(metaById.get(entity.id))
        .map(entry => ({ ...entry, earlier: entry.seq <= baseline.writeSeq }));
      // Every writer line, when the last few writes leave one out.
      const shown = new Set(recent.map(entry => entry.source));
      const writers = writersOf(metaById.get(entity.id));
      return {
        writers: writers.some(writer => writer.sources.some(line => !shown.has(line))) ? writers : [],
        entity,
        count,
        rate: seconds >= MIN_RATE_SECONDS && lived >= MIN_RATE_SECONDS ? count / lived : undefined,
        inWindow: recent.filter(entry => entry.seq > baseline.writeSeq),
        recent,
      };
    });
}

function distinctSources(entries) {
  return [...new Set(entries.map(entry => entry.source).filter(source => source !== ''))];
}

const LISTENERS_NAMED = 3;

// Several listeners from one line still active, which a repeated write in one task can come from even
// when the window holds only the task itself and not the runs that added them.
function activeListenerSites(sites) {
  return [...sites.values()]
    .filter(site => site.kind === 'listener' && site.active >= PILING_MIN)
    .sort((a, b) => b.active - a.active);
}

// Several writes to one signal in one task. The lines come from the writes still kept, so they
// name the writers of the peak task only while those writes are among the last few. A signal that
// carries a listed cycle on is written once per turn of the loop, so the cycle is named instead.
function repeatedInTick(sets, cycles, sites) {
  const active = activeListenerSites(sites);
  // Only listeners for the event that ran the peak task, so a plain loop names none.
  function listenersFor(type) {
    if (type === undefined) {
      return [];
    }
    return active.filter(site => site.types?.includes(type) ?? site.what.endsWith(` ${type}`)).slice(0, LISTENERS_NAMED);
  }
  return sets
    .filter(item => !item.entity.plumbing && item.entity.mostInTick >= REPEATED_IN_TICK)
    .map(item => ({
      listeners: listenersFor(item.entity.mostInTickEvent),
      entity: item.entity,
      count: item.entity.mostInTick,
      tick: item.entity.mostInTickAt,
      cycle: cycles.find(cycle => cycle.steps.some(step => step.via?.id === item.entity.id)),
      // The peak keeps its own setter stacks, so its lines survive later writes.
      sources: item.entity.mostInTickOrigins === undefined
        ? distinctSources(item.recent.filter(entry => entry.tick === item.entity.mostInTickAt))
        : [...new Set(item.entity.mostInTickOrigins.map(origin => parseSource(stackOf(origin))).filter(Boolean))],
    }));
}

// True when inspect knows when every write's callback was scheduled, and they landed in that
// order. Then the latest write answers the latest request, as a poll's or an autosave's does, and
// no slow response landed after a newer one.
function inOrder(writes) {
  let newest = -1;
  for (const entry of writes) {
    if (entry.scheduled === undefined || entry.scheduled < newest) {
      return false;
    }
    newest = entry.scheduled;
  }
  return true;
}

// A signal written two or more times, from one line, outside any run and any event, such as after an
// await, after the last write to an input that an effect read and ran for each time. Each run
// started a request, and at most one of those writes is for the latest input, so a slow response
// may have landed after a newer one. Inspect cannot follow an await, so this is a guess. When it
// knows when each write's callback was scheduled and they landed in order, as a poll's do, it is
// left out. See inOrder.
function asyncRaces(sets, entitiesById, metaById) {
  const found = [];
  for (const item of sets) {
    const untied = item.inWindow.filter(entry => entry.untied);
    const lines = distinctSources(untied);
    if (untied.length < 2 || untied.length !== item.inWindow.length || lines.length !== 1 || inOrder(untied)) {
      continue;
    }
    for (const input of sets) {
      const after = untied.filter(entry => entry.seq > input.entity.lastWriteSeq).length;
      // The reader ran for each change only when the input changed at least as often as the writes.
      const often = after >= 2 && input.entity.delta.sets >= after;
      const reader = input === item || !often ? undefined : (input.entity.subIds ?? [])
        .map(id => entitiesById.get(id))
        .find(entity => entity?.kind === 'effect' && entity.delta.runs >= after
          && !(item.entity.subIds ?? []).includes(entity.id)
          // Each run started a request only when the effect started async work at all.
          && metaById.get(entity.id)?.lastAsyncRun !== undefined);
      if (reader !== undefined) {
        found.push({ type: 'race', entity: item.entity, input: input.entity, reader, count: after, source: lines[0] });
        break;
      }
    }
  }
  return found;
}

// The target of a binding to a form control's value or checked state.
export const VALUE_TARGET = /(^|:)(value|checked)$/;

// The form control a signal is bound to the value of, if any, from its subscribers.
const CONTROL_TAGS = new Set(['input', 'textarea', 'select']);

function boundControl(entity, entitiesById, metaById) {
  for (const id of entity.subIds ?? []) {
    const reader = entitiesById.get(id);
    const meta = metaById.get(id);
    const element = meta?.elementRef?.deref();
    if (reader?.kind === 'binding' && VALUE_TARGET.test(meta.target ?? '')
      && CONTROL_TAGS.has(element?.localName)) {
      return reader;
    }
  }
  return undefined;
}

// A signal bound to a form control's value that a listener writes, and that a write outside any run
// and listener, such as a server echo, later set back to a value it held before the listener's
// latest write. That overwrote what the user typed. See noteHeldValue.
function writeBacks(sets, entitiesById, metaById, baseline) {
  const found = [];
  for (const item of sets) {
    const back = metaById.get(item.entity.id)?.writeBack;
    const control = back === undefined || back.seq <= baseline.writeSeq
      ? undefined
      : boundControl(item.entity, entitiesById, metaById);
    if (control !== undefined) {
      back.source ??= parseSource(stackOf(back.origin));
      back.eventSource ??= parseSource(stackOf(back.eventOrigin));
      back.origin = undefined;
      back.eventOrigin = undefined;
      found.push({ type: 'writeBack', entity: item.entity, control, ...back });
    }
  }
  return found;
}

// A value distinctive enough that two signals holding it are unlikely to by chance. Small whole
// numbers, such as counts and page numbers, and numeric strings repeat across unrelated signals.
const DISTINCT_NUMBER = 1000;

function isDistinctive(value) {
  if (typeof value === 'string') {
    return value.length >= 2 && !/^\s*-?\d+(\.\d+)?\s*$/.test(value);
  }
  return typeof value === 'number' && (!Number.isInteger(value) || Math.abs(value) >= DISTINCT_NUMBER);
}

// The held entry of `values` that was current at write number `writeSeq`, if the kept values reach back.
function heldAt(values, writeSeq) {
  let found;
  for (const entry of values) {
    if (entry.writeSeq > writeSeq) {
      break;
    }
    found = entry;
  }
  return found;
}

// A signal set outside any run and listener, in a callback a listener scheduled, such as a debounced
// or throttled one, to the value another signal held when the callback was scheduled. A listener
// wrote that signal again after that, so the callback copied a value read before the latest
// change. Only distinctive primitives count, never an updater's result, and siblings from one
// line are listed once. See noteHeldValue.
function staleCopies(sets, metaById, baseline) {
  const found = [];
  const lines = new Set();
  for (const item of sets) {
    const held = metaById.get(item.entity.id)?.heldValues ?? [];
    const last = held.at(-1);
    const scheduled = last?.scheduled;
    if (last === undefined || last.updater || scheduled?.inEvent !== true || last.writeSeq <= baseline.writeSeq
      || (last.kind !== 'untied' && last.kind !== 'async') || !isDistinctive(last.value)) {
      continue;
    }
    for (const other of sets) {
      const values = metaById.get(other.entity.id)?.heldValues ?? [];
      const latest = values.at(-1);
      // The source's latest write is a listener's, after the callback was scheduled.
      if (other === item || latest === undefined || latest.kind !== 'event' || latest.writeSeq >= last.writeSeq
        || latest.writeSeq <= baseline.writeSeq || latest.writeSeq <= scheduled.writeSeq || latest.value === undefined
        || Object.is(latest.value, last.value)) {
        continue;
      }
      const then = heldAt(values, scheduled.writeSeq);
      if (then === undefined || !Object.is(then.value, last.value)) {
        continue;
      }
      const write = item.recent.find(entry => entry.seq === last.writeSeq);
      const source = write?.source ?? '';
      const key = `${other.entity.id} ${source}`;
      if (source !== '' && lines.has(key)) {
        break;
      }
      lines.add(key);
      const copied = other.recent.find(entry => entry.seq === latest.writeSeq);
      found.push({
        type: 'staleCopy',
        entity: item.entity,
        from: other.entity,
        value: write?.value ?? String(last.value),
        source,
        latest: { seq: latest.writeSeq, value: copied?.value ?? String(latest.value) },
      });
      break;
    }
  }
  return found;
}

// Every possible async problem among the signals set in the window.
function racesOf(sets, entitiesById, metaById, baseline) {
  return [
    ...asyncRaces(sets, entitiesById, metaById),
    ...writeBacks(sets, entitiesById, metaById, baseline),
    ...staleCopies(sets, metaById, baseline),
  ];
}

// How many signals from one line that the baseline saw are gone now. Rebuilt state replaces
// earlier signals from the same line. New rows only add to them. `kept` counts the replaced ones
// still in memory, which garbage not yet collected is too, and so is a signal something such as a
// cache keeps.
function replacedSince(baseline, key, liveById, metaById) {
  let replaced = 0;
  let kept = 0;
  for (const [id, before] of baseline.entities) {
    // A replaced signal is either collected or no longer read by anything that read it before.
    const now = liveById.get(id);
    if (before.source === key && (now === undefined || (now.everSubscribed && now.subIds.length === 0))) {
      replaced++;
      if (metaById.has(id)) {
        kept++;
      }
    }
  }
  return { replaced, kept };
}

// What a no-op set most likely is. 'mutated' when the object was changed in place, which is a
// fact. 'bug' for a number set again twice or more, or from a timer or after an await, which is
// often a value captured before the change. Anything else, such as a tab clicked again, a server
// echo of the same text, or a formatter that keeps the value, is 'harmless'.
function noopAdvice(entity, meta) {
  if (entity.delta.mutated > 0) {
    return 'mutated';
  }
  return meta?.noopNumber === true && (entity.delta.noops >= 2 || meta.noopInEvent !== true) ? 'bug' : 'harmless';
}

// The counter changes of an entity that no section lists, or undefined for any other. It is a
// binding, or kensington's own plumbing, such as a mapWithKey row's item signal or computed. It is
// live, was live at the baseline, its only counters that changed in the window are its runs and
// their time, it has no error or burst, a binding's element is on the page or it has none, its
// owner, if any, is live, and a computed has no update waiting. Every section either skips such an
// entity or looks it up by id.
function quietDelta(record, baseline) {
  const { meta } = record;
  const plumbing = (meta.kind === 'signal' && meta.derived === true)
    || (isDerived(meta.kind) && meta.internal === true);
  if ((meta.kind !== 'binding' && !plumbing) || isStopped(meta) || meta.lastError !== undefined
    || meta.burst !== undefined || !baseline.entities.has(meta.id)) {
    return undefined;
  }
  const delta = deltaOf(meta, baseline);
  if (delta.sets !== 0 || delta.noops !== 0 || delta.same !== 0 || delta.remote !== 0 || delta.guard !== 0
    || delta.mutated !== 0 || delta.unread !== 0) {
    return undefined;
  }
  if (meta.kind !== 'binding') {
    return meta.kind === 'signal' || _peek(record.handle).stale !== 'pending' ? delta : undefined;
  }
  if (isDetachedButActive(meta)) {
    return undefined;
  }
  const owner = meta.ownerRef?.deref();
  return owner === undefined || metaOfSignal(owner)?.stopped !== true ? delta : undefined;
}

// The quiet entities that ran in the window, as just their counters. hotSince picks from them, and
// a picked one is described then.
function quietRuns(quiet) {
  const ran = [];
  for (const [id, { record, delta }] of quiet) {
    if (record.meta.kind !== 'signal' && (delta.runs !== 0 || delta.time !== 0)) {
      ran.push({ id, kind: record.meta.kind, delta, stopped: false, quiet: true });
    }
  }
  return ran;
}

// The described entities by id, describing a quiet binding the first time it is looked up.
function lazyEntities(entities, quiet, baseline) {
  const byId = new Map(entities.map(entity => [entity.id, entity]));
  return {
    get(id) {
      let entity = byId.get(id);
      const record = entity === undefined ? quiet.get(id)?.record : undefined;
      if (record !== undefined) {
        entity = describe(record, LIST_DEPTH, baseline, { light: true });
        byId.set(id, entity);
      }
      return entity;
    },
  };
}

// The first live signal a mapWithKey row's callback made, which its key keeps, that something set.
// State never set, such as a hover flag nobody touched, is the same for every row, so nothing that
// differs moved with the key. A computed the row made only follows what it reads.
function rowState(inner, entitiesById) {
  for (const ref of inner?.madeSignals ?? []) {
    const made = metaOfSignal(ref.deref());
    const entity = made === undefined || !(made.setCount > 0) ? undefined : entitiesById.get(made.id);
    if (entity !== undefined && !entity.stopped && entity.kind === 'signal') {
      return entity;
    }
  }
  return undefined;
}

// mapWithKey rows whose key now holds a different record, by the record's id, and whose row made
// state. The state stays with the key, so it moved to the other record, as a star does when rows
// are keyed by position and one above is deleted. One per mapWithKey.
function keyMoves(records, entitiesById, baseline) {
  const found = [];
  for (const { meta } of records) {
    if (meta.rows === undefined || isStopped(meta)) {
      continue;
    }
    for (const [key, entry] of meta.rows) {
      const change = metaOfSignal(entry.itemSignal)?.identityChange;
      if (change === undefined || change.seq <= baseline.writeSeq) {
        continue;
      }
      const state = rowState(metaOfSignal(entry.inner), entitiesById);
      if (state !== undefined) {
        found.push({ type: 'keyMove', entity: state, owner: entitiesById.get(meta.id), key, ...change });
        break;
      }
    }
  }
  return found;
}

// Readers that read a signal or computed with .value on their last run, which changed after that
// run, while they follow other signals. The .value read did not subscribe, so the reader holds a
// result from the older value until another of its dependencies changes. A reader that follows
// nothing else is listed under no dependencies instead.
function missedValueReads(liveEntities, metaById, entitiesById, baseline) {
  const found = [];
  for (const entity of liveEntities) {
    const meta = metaById.get(entity.id);
    if (entity.kind === 'signal' || entity.stopped || meta?.untrackedFrom === undefined || entity.depIds.length === 0) {
      continue;
    }
    for (const id of meta.untrackedFrom) {
      const changed = metaById.get(id)?.lastWriteSeq ?? 0;
      const source = entitiesById.get(id);
      if (source !== undefined && changed > baseline.writeSeq && changed > (meta.lastRunWriteSeq ?? Infinity)
        && !entity.depIds.includes(id)) {
        found.push({ entity, source, seq: changed });
        break;
      }
    }
  }
  return found;
}

// The updates the scheduler has queued, by the entity each one runs.
function pendingOf(entitiesById) {
  const scheduler = _inspectScheduler();
  const pending = [];
  for (const run of scheduler.pending) {
    const entity = entitiesById.get(run._inspect?.id);
    if (entity !== undefined) {
      pending.push({ group: run._isInternal ? 'internal' : 'user', entity });
    }
  }
  for (const update of scheduler.pendingComputeds) {
    const entity = entitiesById.get(update._inspect?.id);
    if (entity !== undefined) {
      pending.push({ group: 'computed', entity });
    }
  }
  return { pending, pendingRuns: new Set(scheduler.pending) };
}

// Effects and bindings that grew in number since the baseline. Growth since load is just
// creation, so it is only reported between summaries. Plain signals and computeds are released by
// garbage collection, not by stop(), so their counts say little about leaks. Effects and
// bindings are stopped on purpose. One more is often a view opened once, so growth of one is
// reported only when the window before grew too, and a new one came from a line that grew then.
// A new binding, or an effect tied to a node such as a tag effect or a reactive comment's anchor,
// whose node is on the page is a list or view that grew on purpose. Those that leak with a rerender
// are the old ones, still subscribed after their nodes left, which the detached check reports, so
// only new ones off the page count as growth.
function growthSince(liveEntities, counts, baseline, metaById) {
  const growth = [];
  if (baseline.activation) {
    return growth;
  }
  for (const kind of ['effects', 'bindings']) {
    const grown = counts[kind] - baseline.counts[kind];
    if (grown <= 0) {
      continue;
    }
    const singular = kind.slice(0, -1);
    const created = liveEntities.filter(entity => entity.kind === singular && !baseline.entities.has(entity.id)
      && !onPage(metaById.get(entity.id)));
    if (created.length === 0) {
      continue;
    }
    const sites = baseline.grewSites?.[kind];
    const steady = baseline.grew?.[kind] === true
      && created.some(entity => sites?.has(sourceKey(entity.source)) === true);
    // The new ones still active, less the older ones that stopped, is the growth. Bindings count
    // only the new ones off the page.
    const by = Math.min(grown, created.length);
    if (by >= LEAK_MIN_GROWTH || steady) {
      const groups = groupEntities(created, 'source');
      const top = groups[0];
      growth.push({
        type: 'growth',
        kind,
        by,
        created: created.length,
        stopped: created.length - by,
        site: top?.key,
        siteCount: top?.count,
        // Every line tied for the most new ones, so a tie does not hide a second leak.
        sites: groups.filter(group => group.count === top?.count).map(group => group.key),
      });
    }
  }
  return growth;
}

// True when a fresh signal plausibly holds the same state as a lost one. It was made in the same
// place in its maker's run, so it belongs to the same row or slot, and with the same initial value.
// A fresh one that starts from another value, as a form rebuilt for another user does, is new
// state on purpose.
function sameSlot(lost, fresh) {
  if (fresh === undefined || fresh.madeSlot !== lost.madeSlot) {
    return false;
  }
  return !lost.initialPrimitive || !fresh.initialPrimitive || Object.is(lost.initialValue, fresh.initialValue);
}

// True when the rerun made fewer signals than the run before, as when a row was deleted, and no more
// set signals were lost than went away. The lost ones most likely belonged to the deleted rows.
function lostWithRemovedRows(lost, metaById, lostByRun) {
  const by = lost.discardedBy;
  const made = metaById.get(by.id)?.madeSignals?.length;
  if (made === undefined || by.made === undefined || made >= by.made) {
    return false;
  }
  return (lostByRun.get(`${by.id} ${by.run}`) ?? 0) <= by.made - made;
}

// True when every write to a signal came from a callback its maker's run started, such as a loaded
// flag a request sets. The rerun starts that work again for its own fresh signal.
function setByMakersWork(lost) {
  const kinds = lost.writerKinds;
  return kinds !== undefined && kinds.size === 1 && kinds.has('async')
    && [...(lost.asyncWrittenBy ?? [])].every(id => id === lost.madeBy);
}

// Signals that had been set, discarded by a rerun of the computed that made them, with a
// fresh unset one in their place, made by the same computed in the same slot from the same initial
// value, and read. The rerun rebuilt the state, so what the user set was lost. Fires for a single
// one, since one lost value is the bug. State only the maker's own async work set, such as a loaded
// flag, is made again by the rerun's work, so it does not count.
function discardedState(liveEntities, baseline, metaById, entitiesById) {
  const bySite = new Map();
  const candidates = (inspectState.discarded ?? []).filter(lost => {
    const by = lost.discardedBy;
    return by !== undefined && by.seq > baseline.writeSeq && lost.hidden !== true && !setByMakersWork(lost);
  });
  const lostByRun = new Map();
  for (const lost of candidates) {
    const key = `${lost.discardedBy.id} ${lost.discardedBy.run}`;
    lostByRun.set(key, (lostByRun.get(key) ?? 0) + 1);
  }
  for (const lost of candidates) {
    const by = lost.discardedBy;
    const site = sourceKey(sourceOf(lost));
    if (site === '(runtime)' || lostWithRemovedRows(lost, metaById, lostByRun)) {
      continue;
    }
    const fresh = liveEntities.find(entity => entity.kind === 'signal' && entity.id > lost.id
      && entity.setCount === 0 && entity.subIds.length > 0 && sourceKey(entity.source) === site
      && metaById.get(entity.id)?.madeBy === by.id && sameSlot(lost, metaById.get(entity.id)));
    if (fresh === undefined) {
      continue;
    }
    const item = bySite.get(site) ?? { type: 'discarded', site, count: 0 };
    item.count++;
    item.lost = {
      kind: 'signal',
      id: lost.id,
      label: lost.label,
      source: site,
      sets: lost.setCount,
      value: recentSetsOf(lost).at(-1)?.value,
      initial: lost.initialPrimitive && typeof lost.initialValue !== 'string'
        ? String(lost.initialValue)
        : JSON.stringify(lost.initialValue),
    };
    item.fresh = fresh;
    item.owner = entitiesById.get(by.id) ?? { id: by.id, kind: by.kind, label: by.label, source: '' };
    item.tick = by.tick;
    bySite.set(site, item);
  }
  return [...bySite.values()];
}

// Lines that rebuild signals. Signals made again and again from one line and never set, while
// about as many from that line went away, are the mark of state rebuilt along with the rows or
// requests that own it. New rows only add signals, and deleting a few rows replaces only a few.
function churnSince(liveEntities, baseline, metaById, entitiesById) {
  const churn = discardedState(liveEntities, baseline, metaById, entitiesById);
  if (baseline.activation) {
    return churn;
  }
  const fresh = liveEntities.filter(entity => (
    entity.kind === 'signal' && !entity.plumbing && !baseline.entities.has(entity.id)
  ));
  // Quiet entities are described when looked up. See quietDelta.
  const liveById = { get: id => (entitiesById.get(id)?.stopped === false ? entitiesById.get(id) : undefined) };
  for (const group of groupEntities(fresh, 'source')) {
    if (group.key === '(runtime)' || group.count < CHURN_MIN || churn.some(item => item.site === group.key)) {
      continue;
    }
    const idle = fresh.filter(entity => entity.setCount === 0 && sourceKey(entity.source) === group.key).length;
    // Signals made and discarded inside the window count as replaced too.
    const discardedHere = fresh.filter(entity => sourceKey(entity.source) === group.key
      && (metaById.get(entity.id)?.discardedBy?.seq ?? 0) > baseline.writeSeq).length;
    const earlier = replacedSince(baseline, group.key, liveById, metaById);
    const replaced = earlier.replaced + discardedHere;
    if (idle === group.count && replaced >= CHURN_MIN && replaced >= group.count / 2) {
      churn.push({ type: 'churn', site: group.key, count: group.count, replaced, kept: earlier.kept });
    }
  }
  return churn;
}

// The effects and computeds that took the most time in the window.
function hotSince(ranEntities, activation) {
  function significant(entity) {
    return !activation || entity.delta.runs >= HOT_MIN_RUNS || entity.delta.time >= HOT_MIN_MS;
  }
  // The top few, kept in order as they are found, so a large page is not sorted whole.
  const top = [];
  for (const entity of ranEntities) {
    if (entity.kind === 'signal' || entity.delta.runs <= 0 || !significant(entity)) {
      continue;
    }
    if (top.length === HOT_COUNT && top[HOT_COUNT - 1].delta.time >= entity.delta.time) {
      continue;
    }
    let at = top.findIndex(other => other.delta.time < entity.delta.time);
    if (at === -1) {
      at = top.length;
    }
    top.splice(at, 0, entity);
    top.length = Math.min(top.length, HOT_COUNT);
  }
  return top;
}

function runsSince(ranEntities) {
  let runs = 0;
  for (const entity of ranEntities) {
    if (entity.kind !== 'signal') {
      runs += entity.delta.runs;
    }
  }
  return runs;
}

// The live entities, and the stopped ones whose counters still belong to this window. A stopped
// entity counts when the baseline saw it live, or when it was made after the baseline. One
// stopped before the baseline ran in an earlier window.
function ranInWindow(entities, baseline) {
  return entities.filter(entity => !entity.stopped || countsInWindow(baseline, entity.id));
}

// True when an owner or creator is stopped, and not by the failed one's error passing through its
// run `run`. A stop recorded after that error came through was for another reason, such as its row
// being deleted.
function stoppedSince(meta, run, failed) {
  const error = meta.lastError;
  const sameFailure = error !== undefined && error.run === run
    && error.eventSeq > (failed.lastError?.eventSeq ?? Infinity);
  const stoppedLater = sameFailure && meta.stopEventSeq !== undefined && meta.stopEventSeq >= error.eventSeq;
  return isStopped(meta) && (!sameFailure || stoppedLater);
}

// True when the run that made an entity is gone, stopped or collected. A creator that the failed
// one's error stopped, by passing it through the run that made it, has not moved on from it.
function creatorGone(stamp, failed) {
  const creator = stamp.creatorRef?.deref();
  return creator === undefined || stoppedSince(creator, stamp.creatorRun, failed);
}

// True when a first-run error is history with nothing in its place. The computed or run that made
// it has stopped since, for another reason than this error, as a deleted mapWithKey row's computed
// does, or the element it ran on has left the page.
function leftBehind(failed) {
  if (failed === undefined) {
    return false;
  }
  if (failed.failedOnPage === true && !onPage(failed)) {
    return true;
  }
  if (failed.ownerRef !== undefined) {
    const owner = failed.ownerRef.deref();
    const ownerMeta = metaOfSignal(owner);
    if (owner === undefined || (ownerMeta !== undefined && stoppedSince(ownerMeta, ownerMeta.runStarts ?? 0, failed))) {
      return true;
    }
  }
  return failed.created?.creator !== undefined && creatorGone(failed.created, failed);
}

// True when the signal was written after `from` and no later than `to`. A signal's recent sets
// say when. Once they no longer reach back to `from`, or for a computed, which keeps none, a
// write after `from` is the best inspect can tell.
function writtenBetween(meta, from, to) {
  if ((meta?.lastWriteSeq ?? 0) <= from) {
    return false;
  }
  const sets = meta.recentSets;
  if (sets === undefined || sets.length === 0 || (sets.length >= RECENT_SETS && sets[0].seq > from)) {
    return true;
  }
  return sets.some(entry => entry.seq > from && entry.seq <= to);
}

// True when a signal the failed run read was written after it failed, and before the later
// entity was made. The cause of the failure may have changed, so the later one is a retry.
function readChangedBefore(failed, later, metaById) {
  const failedAt = failed.lastRunWriteSeq ?? 0;
  return later.writeSeq > failedAt && (failed.failedReads ?? []).some(id => (
    writtenBetween(metaById.get(id), failedAt, later.writeSeq)
  ));
}

// True when a later entity from the same line plausibly takes the place of one that failed. It has
// the same owner, and a binding also has the same element and target unless the failed one's
// element has left the page. One made inside a run takes its place when another run of the same
// creator made it, as a parent effect that reruns does, or when the failed one's creator is gone.
// One made by the same run is a sibling, such as the next row of one loop. For one made outside
// any run, inspect cannot tell a retry from another instance, such as a second card, so a later
// one takes its place only when a signal the failed run read changed before it was made.
function takesPlaceOf(failed, other, metaById) {
  // One whose owner was collected had an owner, so it is not the same as one made with none.
  if ((failed.ownerRef === undefined) !== (other.ownerRef === undefined)
    || failed.ownerRef?.deref() !== other.ownerRef?.deref()) {
    return false;
  }
  let movedOff = false;
  if (failed.kind === 'binding') {
    const sameElement = failed.elementRef?.deref() === other.elementRef?.deref() && failed.target === other.target;
    if (!sameElement && onPage(failed)) {
      return false;
    }
    movedOff = !sameElement;
  }
  const made = failed.created;
  const later = other.created;
  if (made === undefined || later === undefined) {
    return true;
  }
  if (made.creator !== undefined) {
    if (later.creator === made.creator) {
      return later.creatorRun !== made.creatorRun;
    }
    return creatorGone(made, failed);
  }
  if (later.creator !== undefined) {
    return false;
  }
  return (movedOff && later.turn > made.turn) || readChangedBefore(failed, later, metaById);
}

// Whether a later entity made on the same line, in the same role, has run without its latest run
// throwing, and whether it takes the failed one's place. A first-run throw stops its entity for
// good, so the app's only way to recover is to make another one, as a parent effect that reruns or
// a retry does. A later clean one that does not take its place, such as a second card, is noted.
function laterOnLine(entity, entities, metaById) {
  const failed = metaById.get(entity.id);
  const found = { replaced: false, laterClean: false };
  if (entity.source === '' || failed === undefined) {
    return found;
  }
  for (const other of entities) {
    if (other.id > entity.id && other.kind === entity.kind && other.source === entity.source && other.runCount > 0
      && (other.lastError === undefined || other.lastError.resolved === true)) {
      found.laterClean = true;
      if (takesPlaceOf(failed, metaById.get(other.id), metaById)) {
        found.replaced = true;
        return found;
      }
    }
  }
  return found;
}

/**
 * Whether a later entity from the same line has taken the place of one whose first run threw, by
 * the rule the summary uses. For inspect(id), so its detail agrees with the summary.
 * @param {object} entity The described entity.
 * @param {Array<{ handle: object, meta: object }>} records Every record from collect().
 * @returns {boolean}
 */
export function replacedOnLine(entity, records) {
  const metaById = new Map(records.map(record => [record.meta.id, record.meta]));
  const others = records
    .filter(record => record.meta.id > entity.id && record.meta.kind === entity.kind)
    .map(({ meta }) => ({
      id: meta.id,
      kind: meta.kind,
      source: sourceOf(meta),
      runCount: meta.runCount,
      lastError: meta.lastError === undefined ? undefined : { resolved: errorResolved(meta) },
    }));
  return laterOnLine(entity, others, metaById).replaced;
}

function groupByLine(entities) {
  const groups = new Map();
  for (const entity of entities) {
    pushTo(groups, `${entity.kind} ${entity.source}`, entity);
  }
  return groups;
}

// Errors and warnings are kept for the life of the page, so a summary marks the ones that
// arrived since its baseline. A test can then assert that one scenario added none.
function errorsSince(entities, sinceSeq, metaById, allEntities) {
  const shown = [];
  // The entities from each line, in each role, grouped once so each error walks only its own line.
  let byLine;
  function onLine(entity) {
    byLine ??= groupByLine(allEntities());
    return byLine.get(`${entity.kind} ${entity.source}`) ?? [];
  }
  for (const entity of entities) {
    const { lastError } = entity;
    if (lastError === undefined) {
      continue;
    }
    const isNew = lastError.eventSeq > sinceSeq;
    // An entity stopped after its error will never run again, so the error is history too. One
    // that the error itself stopped, as a throw in an effect's first run does, is still current
    // until a later entity from the same line, in the same role, runs cleanly.
    const firstRun = lastError.stoppedBy === true && lastError.stoppedAfter !== true
      && !leftBehind(metaById.get(entity.id));
    const later = firstRun ? laterOnLine(entity, onLine(entity), metaById) : undefined;
    const replaced = later?.replaced === true;
    const laterClean = firstRun && !replaced && later.laterClean;
    const stoppedBy = firstRun && !replaced;
    const stopped = !firstRun && (lastError.stoppedAfter === true || entity.stopped);
    // An error that a later clean run has replaced, or whose entity has stopped, is shown only in
    // the window it happened in.
    if ((!lastError.resolved && !stopped && !replaced) || isNew) {
      const at = parseSource(lastError.stack);
      // The signals the failing run did not reach, by name. One that is gone is named by its id.
      const skipped = (lastError.skipped ?? []).map(id => {
        const meta = metaById.get(id);
        return meta === undefined
          ? { kind: 'signal', id, label: '', source: '' }
          : { kind: meta.kind, id, label: meta.label, source: sourceOf(meta) };
      });
      entity.lastError = { ...lastError, skipped, stoppedBy, stopped, replaced, laterClean, isNew, at };
      shown.push(entity);
    }
  }
  return shown;
}

// The entity a warning names. A warning kept once per line names its latest entity, and when that
// one is gone, the newest one from the line that is still live.
function warningEntity(warning, entitiesById) {
  const entity = entitiesById.get(warning.entityId);
  if (entity !== undefined || warning.seenIds === undefined) {
    return entity;
  }
  let newest;
  for (const id of warning.seenIds) {
    const other = entitiesById.get(id);
    if (other !== undefined && !other.stopped && (newest === undefined || id > newest.id)) {
      newest = other;
    }
  }
  return newest;
}

// True when a refused live write left nothing out of step. The other signals the same action set
// were all set again after the refusal, as when the app undoes its optimistic change. With no other
// signal known to have been set in that action, it is not settled.
function rejectionUndone(warning, records) {
  const { setTick, rejectedSeq } = warning.lastData ?? warning.data ?? {};
  if (setTick === undefined || rejectedSeq === undefined) {
    return false;
  }
  let others = 0;
  for (const { meta } of records) {
    if (meta.kind !== 'signal' || meta.id === warning.entityId || isPlumbing(meta)
      || meta.placeholderMeta !== undefined || !(meta.recentSets ?? []).some(entry => entry.tick === setTick)) {
      continue;
    }
    others++;
    if ((meta.lastWriteSeq ?? 0) <= rejectedSeq) {
      return false;
    }
  }
  return others > 0;
}

function warningsSince(entitiesById, sinceSeq, records) {
  return inspectState.warnings.map(warning => {
    const entity = warningEntity(warning, entitiesById);
    return {
      ...warning,
      isNew: warning.lastSeq > sinceSeq,
      entity,
      source: parseSource(warning.stack),
      // An effect that reads and writes one signal has settled once its last run wrote none of
      // the signals it reads, the same rule a cycle uses. A refused live write has settled once
      // the app set its other state again.
      settled: (warning.code === 'set-in-effect' && entity?.depIds !== undefined
        && lastRunSkipped(entity, entity.depIds))
        || (warning.code === 'live-write-rejected' && rejectionUndone(warning, records)),
    };
  });
}

// True when something about the entity happened in the window. It was made or ran in it, or a
// signal it reads, with get() or with .value, was written in it.
function touchedInWindow(entity, entitiesById, baseline) {
  function written(id) {
    return (entitiesById.get(id)?.lastWriteSeq ?? 0) > baseline.writeSeq;
  }
  return entity.id > baseline.lastId || entity.delta.runs > 0
    || entity.depIds.some(written) || (entity.untrackedFrom ?? []).some(written);
}

/**
 * The hydrations that happened in the window since a baseline.
 * @param {object} baseline
 * @returns {object[]}
 */
export function hydrationsSince(baseline) {
  return (inspectState.hydrations ?? []).filter(item => item.seq > baseline.hydrationSeq);
}

// The signals an entity's last run read with .value, so the summary can say which read should
// have been get().
function untrackedEntities(entity, entitiesById) {
  return (entity.untrackedFrom ?? []).map(id => entitiesById.get(id)).filter(Boolean);
}

// A binding that missed a change is new when it, or the signal it is bound to, changed in the window.
function mismatchIsNew(item, metaById, entitiesById, baseline) {
  const entity = entitiesById.get(item.id);
  const meta = metaById.get(item.id);
  const bound = meta === undefined ? undefined : metaOfSignal(boundSignalOf(meta));
  return entity === undefined || touchedInWindow(entity, entitiesById, baseline)
    || (bound?.lastWriteSeq ?? 0) > baseline.writeSeq;
}

// True when a signal's latest write looks like a condition flipping, as a panel closing does. It is
// a boolean, null or undefined now, changed between truthy and falsy, or is a string, such as the
// name of a tab or a mode. A reader that still reads it and dropped another signal then took
// another branch. A number changing may be a step in a wizard or a count, so it is neither.
function looksLikeCondition(meta) {
  const sets = meta?.recentSets ?? [];
  const last = sets.at(-1)?.value;
  const previous = sets.at(-2)?.value;
  if (last === undefined || !last.primitive) {
    return false;
  }
  if (typeof last.value === 'boolean' || typeof last.value === 'string' || last.value === null
    || last.value === undefined) {
    return true;
  }
  return previous !== undefined && previous.primitive && Boolean(previous.value) !== Boolean(last.value);
}

// False when a signal was last written before the writer stopped, so its write was never undone.
function writtenAfterStop(signalMeta, writerMeta) {
  if (signalMeta === undefined || writerMeta?.stopWriteSeq === undefined) {
    return undefined;
  }
  return (signalMeta.lastWriteSeq ?? 0) > writerMeta.stopWriteSeq;
}

// True when a binding stopped because its element left the page, and the signal it showed was
// written again after that, as a requestAnimationFrame or timer loop nothing stopped keeps doing.
function leftPage(readerMeta, signalMeta) {
  return readerMeta.kind === 'binding' && readerMeta.elementRef !== undefined && readerMeta.keyedPatched !== true
    && readerMeta.firstRunThrew !== true && writtenAfterStop(signalMeta, readerMeta) === true;
}

// The reader a set-but-unread signal lost, so the line can name it. A live reader whose latest run
// stopped reading it comes first, since a value cached outside the callback looks like that. Then
// a stopped reader that read it when it stopped. `branch` is true when the reader still reads the
// signal that changed and that change looks like a condition, and `stillReads` when it still reads
// it at all, so a number such as a wizard step may have picked another branch too.
function lostReader(id, records, entitiesById, metaById) {
  let stopped;
  for (const { meta } of records) {
    const reads = meta.lastDropped?.ids.includes(id) === true || meta.lastDepIds?.includes(id) === true;
    if (meta.kind === 'signal' || !reads) {
      continue;
    }
    const reader = entitiesById.get(meta.id);
    if (reader === undefined || reader.kind === 'signal') {
      continue;
    }
    if (!reader.stopped && meta.lastDropped?.ids.includes(id) === true) {
      const cause = entitiesById.get(meta.lastDropped.causeId);
      const stillReads = cause !== undefined && reader.depIds.includes(cause.id);
      const branch = stillReads && looksLikeCondition(metaById.get(cause.id));
      return { type: 'dropped', reader, cause, branch, stillReads };
    }
    if (stopped === undefined && reader.stopped && meta.lastDepIds?.includes(id) === true) {
      stopped = leftPage(meta, metaById.get(id)) ? { type: 'leftPage', reader } : { type: 'stopped', reader };
    }
  }
  return stopped;
}

// The line that writes a signal now, and how often, for one still set after its element left the page.
function withCurrentWriter(entity, metaById, sets) {
  const reader = entity.lostReader;
  if (reader?.type !== 'leftPage') {
    return entity;
  }
  const writer = recentSetsOf(metaById.get(entity.id)).at(-1)?.source ?? '';
  const rate = sets.find(item => item.entity.id === entity.id)?.rate;
  return { ...entity, lostReader: { ...reader, writer, rate } };
}

// A stopped effect from the same line that wrote the same signal, which nothing has set since it
// stopped. Its value set once is stale, so a live sibling's write is not fine either. Each row set
// its own share, and one row going away left its share behind.
function stoppedSibling(entity, stoppedEntities, metaById) {
  for (const other of stoppedEntities) {
    if (other.id === entity.id || other.kind !== entity.kind || other.source !== entity.source) {
      continue;
    }
    const signal = entity.wrote.find(item => (other.writes ?? []).includes(item.id)
      && writtenAfterStop(metaById.get(item.id), metaById.get(other.id)) === false);
    if (signal !== undefined) {
      return { entity: other, signal };
    }
  }
  return undefined;
}

// The signals an effect has set.
function signalsWritten(entity, entitiesById) {
  return (entity.writes ?? []).map(id => entitiesById.get(id)).filter(item => item?.kind === 'signal');
}

// An effect that reads nothing and set a signal ran once to set it, which is often on purpose, as a
// value set when a row is made. One that read a signal with .value meant to subscribe.
function withWrites(entity, entitiesById, options) {
  const { stoppedEntities, metaById } = options;
  entity.wrote = signalsWritten(entity, entitiesById);
  entity.wroteOnce = entity.wrote.length > 0 && (entity.untrackedReads ?? 0) === 0;
  if (entity.wroteOnce) {
    entity.stoppedSibling = stoppedSibling(entity, stoppedEntities, metaById);
  }
  return entity;
}

// True when an entity's error is still the current state. No later run resolved it, its entity has
// not stopped since, and no later entity from its line took its place.
function isCurrentError(entity) {
  const error = entity.lastError;
  return !error.resolved && !error.stopped && !error.replaced;
}

// The entity of the first fact section that names one, in the order the text lists them. That is
// the first thing worth explaining. A guess, such as a possible problem or the advice on a no-op
// set or an unread signal, leads only when no fact is listed, since a correct pattern can look the
// same.
function firstProblem(summary) {
  const failing = summary.errors.find(isCurrentError);
  // An error another run threw and this one let through is explained where it was thrown.
  const thrower = summary.errors.find(entity => entity.id === failing?.lastError.thrownBy?.id);
  const current = thrower ?? failing;
  const detached = summary.leaks.find(item => item.type === 'detached')?.entity;
  const facts = [
    summary.runaway[0],
    summary.cycles.find(cycle => !cycle.settled)?.steps[0].effect,
    current,
    summary.warnings.find(warning => warning.isNew && !warning.settled && warning.entity !== undefined)?.entity,
    summary.noopSets.find(entity => entity.noopAdvice === 'mutated'),
    summary.stoppedOnPage[0],
    summary.pageMismatches[0],
    // A signal whose reader was stopped. That it was stopped is a fact.
    summary.unread.find(entity => entity.lostReader?.type === 'stopped' || entity.lostReader?.type === 'leftPage'),
    summary.orphaned[0],
    summary.noDependencies.find(entity => !entity.wroteOnce),
    summary.stale[0],
    detached,
    // A signal written once per piled-up listener. why on it names its writers.
    summary.repeatedInTick.find(item => item.cycle === undefined && item.listeners.length > 0)?.entity,
    // A warning from before the window that still holds is a better lead than the hot list.
    summary.warnings.find(warning => !warning.settled && warning.entity?.stopped === false)?.entity,
  ];
  const fact = facts.find(entity => entity !== undefined);
  if (fact !== undefined || summary.pilingUp.length > 0 || summary.leaks.length > 0
    || summary.hydrationChanged.length > 0) {
    return fact;
  }
  const guesses = [
    // Checked to hold now, so it comes first. why on its binding names the hidden setter.
    summary.setBeforeDefine.find(item => item.entity !== undefined)?.entity,
    summary.pageChanged[0],
    summary.noopSets.find(entity => entity.noopAdvice === 'bug'),
    // A reader on another branch, such as a closed panel, is normal, so it is not the lead.
    summary.unread.find(entity => entity.lostReader?.branch !== true),
    summary.asyncRaces[0]?.entity,
    summary.keyMoves[0]?.entity,
    summary.missedValueReads[0]?.entity,
    // The fresh signal a rerun made in place of a set one. why on it names the one thrown away.
    summary.churn.find(item => item.type === 'discarded')?.fresh,
  ];
  return guesses.find(entity => entity !== undefined);
}

// Point at the thing most worth opening. A problem gets inspect.why first, and then the hot list is
// not the lead. The general forms are listed on the first summary of the process only, since they
// never change.
function hintsFor(summary, lead, fallback) {
  const problem = firstProblem(summary);
  const hints = [];
  if (problem !== undefined) {
    hints.push(`inspect.why(${problem.id})`);
  }
  // A piling-up timer or listener, or a possible problem, is a better lead than the hot list, even
  // when it names no entity to open.
  const quiet = summary.pilingUp.length === 0 && summary.possibleProblemCount === 0;
  const target = lead ?? (problem === undefined && quiet ? fallback : undefined);
  if (target !== undefined && target.id !== problem?.id) {
    hints.push(`inspect(${target.id})`);
  }
  if (inspectState.hintsShown !== true) {
    hints.push("inspect('label, path, or value')", "inspect({ sort: 'time' })", "inspect({ group: 'source' })");
    hints.push("inspect({ kind: 'unused' })", 'inspect({ limit: 0 })');
  }
  return hints;
}

// The custom elements whose property set before customElements.define still hides the class
// setter, each with a live binding on it or in it for why to open. See setBeforeDefine.
function setEarlyItems(live, entitiesById) {
  return setBeforeDefine().map(item => {
    const record = live.find(entry => holdsNode(item.element, entry.meta.elementRef?.deref()));
    return { ...item, entity: record === undefined ? undefined : entitiesById.get(record.meta.id) };
  });
}

// Describes each record, except a binding or plumbing entity that did nothing in the window but
// run and has nothing wrong. That one is described only when a section looks it up, so a large
// quiet page stays fast. See quietDelta.
function describeAll(records, baseline) {
  const quiet = new Map();
  const entities = [];
  for (const record of records) {
    const delta = quietDelta(record, baseline);
    if (delta === undefined) {
      entities.push(describe(record, LIST_DEPTH, baseline, { light: true }));
    } else {
      quiet.set(record.meta.id, { record, delta });
    }
  }
  return { entities, quiet };
}

// A signal that something read before, that nothing reads now, and that was set to a new value
// since the baseline while nothing read it.
function unreadSince(liveEntities, records, lookups, sets) {
  const { entitiesById, metaById } = lookups;
  return liveEntities.filter(entity => (
    entity.kind === 'signal' && !entity.internal && !entity.plumbing && entity.everSubscribed
    && entity.subIds.length === 0 && entity.delta.unread > 0
  )).map(entity => {
    const withReader = { ...entity, lostReader: lostReader(entity.id, records, entitiesById, metaById) };
    return withCurrentWriter(withReader, metaById, sets);
  });
}

// An orphan that reads nothing is listed once, under orphaned, which says it never reruns.
function noDependenciesOf(liveEntities, orphaned, entities, lookups, baseline) {
  const { entitiesById, metaById } = lookups;
  return liveEntities.filter(entity => isReadingNothing(entity) && !orphaned.includes(entity))
    .map(entity => withWrites({
      ...entity,
      isNew: touchedInWindow(entity, entitiesById, baseline),
      readWithValue: untrackedEntities(entity, entitiesById),
    }, entitiesById, { stoppedEntities: entities.filter(other => other.stopped), metaById }));
}

// New when its owner stopped in the window, or it was made or ran in it.
function orphanedItems(orphaned, entitiesById, baseline) {
  return orphaned.map(entity => ({
    ...entity,
    isNew: entity.owner.stopSeq > baseline.stopSeq || touchedInWindow(entity, entitiesById, baseline),
    readsNothing: isReadingNothing(entity),
    // The signals it set, whose values it never takes back when its owner stops.
    wrote: signalsWritten(entity, entitiesById),
  }));
}

function summarizeNow(options) {
  const { limit, asJson, baseline = inspectState.baseline, advance = true } = options;
  const records = collect();
  const live = records.filter(record => !isStopped(record.meta));
  const { entities, quiet } = describeAll(records, baseline);
  const entitiesById = lazyEntities(entities, quiet, baseline);
  let everything;
  function allEntities() {
    everything ??= [...entities, ...[...quiet.keys()].map(id => entitiesById.get(id))];
    return everything;
  }
  const metaById = new Map(records.map(record => [record.meta.id, record.meta]));
  const liveEntities = entities.filter(entity => !entity.stopped);
  // Quiet bindings that ran count toward the runs and the hot list, by their counters alone.
  const ranEntities = [...ranInWindow(entities, baseline), ...quietRuns(quiet)];
  const counts = countKinds(records);
  const { activation } = baseline;
  const { pending, pendingRuns } = pendingOf(entitiesById);
  const { leaks: seenTwice, seen } = reportedLeaks(liveEntities, baseline);
  // One that was on the page at the baseline and has left it, still subscribed, needs no second
  // sighting. See leakKind.
  const leaks = [...seenTwice, ...liveEntities.filter(entity => (
    leakKind(entity, baseline) === 'left' && !seenTwice.includes(entity)
  ))].sort((a, b) => a.id - b.id);
  const errors = errorsSince(entities, baseline.eventSeq, metaById, allEntities);
  const hot = hotSince(ranEntities, activation).map(entity => (entity.quiet ? entitiesById.get(entity.id) : entity));
  // A burst is reported in the window it happened in, not forever.
  const windowStart = activation ? 0 : baseline.at;
  const runaway = liveEntities
    .filter(entity => entity.burst !== undefined && entity.burst.at >= windowStart)
    .sort((a, b) => b.burst.perSecond - a.burst.perSecond);
  const sets = setsSince(liveEntities, metaById, baseline);
  const noopSets = liveEntities.filter(entity => !entity.plumbing && entity.delta.noops > 0)
    .map(entity => ({ ...entity, noopAdvice: noopAdvice(entity, metaById.get(entity.id)) }));
  const sites = heldBySite();
  // With the binding's line, which page.js leaves for the summary to fill in.
  const mismatches = pageMismatches(live, pendingRuns)
    .map(item => ({ ...item, source: item.source || (entitiesById.get(item.id)?.source ?? '') }));
  const cycles = findCycles(liveEntities, baseline);
  const repeated = repeatedInTick(sets, cycles, sites);
  const orphaned = liveEntities.filter(entity => entity.owner?.stopped === true);
  const races = racesOf(sets, entitiesById, metaById, baseline);
  const churn = churnSince(liveEntities, baseline, metaById, entitiesById);
  const moves = keyMoves(records, entitiesById, baseline);
  const missed = missedValueReads(liveEntities, metaById, entitiesById, baseline);
  const early = setEarlyItems(live, entitiesById);
  // Hydrations in the window whose client render showed other text than the server's HTML.
  const hydrations = hydrationsSince(baseline);
  const pageChanged = mismatches.filter(item => !item.behind);
  const summary = {
    tick: inspectState.tick,
    activation,
    window: windowLabel(baseline),
    counts,
    previousCounts: activation ? undefined : baseline.counts,
    runsSince: runsSince(ranEntities),
    otherRuntimes: otherRuntimes(),
    limit,
    errors,
    warningLimit: WARNING_LIMIT,
    warnings: warningsSince(entitiesById, baseline.eventSeq, records),
    pending,
    noopSets,
    // What the header counts. A window that only set signals still changed something.
    setsSince: sets.reduce((total, item) => total + item.count, 0),
    noopSetsSince: noopSets.reduce((total, entity) => total + entity.delta.noops, 0),
    sets,
    repeatedInTick: repeated,
    asyncRaces: races,
    churn,
    // Guesses at a cause the code cannot see, listed under one heading, in this order.
    keyMoves: moves,
    missedValueReads: missed,
    hydrationChanged: hydrations,
    setBeforeDefine: early,
    possibleProblemCount: repeated.length + churn.length + pageChanged.length + races.length
      + moves.length + hydrations.length + missed.length + early.length,
    unread: activation ? [] : unreadSince(liveEntities, records, { entitiesById, metaById }, sets),
    stoppedOnPage: stoppedOnPage(records),
    pageMismatches: mismatches.filter(item => item.behind)
      .map(item => ({ ...item, isNew: mismatchIsNew(item, metaById, entitiesById, baseline) })),
    pageChanged,
    pilingUp: pilingUp(sites, baseline),
    noDependencies: noDependenciesOf(liveEntities, orphaned, entities, { entitiesById, metaById }, baseline),
    orphaned: orphanedItems(orphaned, entitiesById, baseline),
    cycles,
    // Sleeping computeds are normal. Only an update that has not run yet can mislead a reader.
    stale: liveEntities.filter(entity => entity.stale === 'pending')
      .map(entity => ({ ...entity, isNew: touchedInWindow(entity, entitiesById, baseline) })),
    leaks: [
      ...growthSince(liveEntities, counts, baseline, metaById),
      ...leaks.map(entity => ({ type: 'detached', entity })),
    ],
    hot,
    hotCount: HOT_COUNT,
    runaway,
  };
  // A stopped entity will never run again, so it is not the thing to open first.
  const lead = runaway[0] ?? errors.find(isCurrentError);
  summary.hints = hintsFor(summary, lead, hot.find(entity => !entity.stopped) ?? pending[0]?.entity);
  const text = asJson ? JSON.stringify(summaryToData(summary)) : formatSummary(summary);
  if (!asJson) {
    inspectState.hintsShown = true;
  }
  if (advance) {
    inspectState.baseline = captureBaseline(live, counts, seen, sites);
    // Errors that are still the current state keep their retired entity. See releaseRetired.
    releaseRetired(new Set(errors.filter(isCurrentError).map(entity => entity.id)));
  }
  return text;
}

/**
 * The possible async problems and the cycles the summary would list, from the given described
 * entities only, so why() can name the ones on a chain it found no break in. The entities must hold
 * the signals set in the window, their readers, and every effect with what it reads.
 * @param {object[]} entities
 * @param {Map<number, object>} metaById
 * @param {object} baseline
 * @returns {{ races: object[], cycles: object[] }}
 */
export function leadsFor(entities, metaById, baseline) {
  const live = entities.filter(entity => !entity.stopped);
  const entitiesById = new Map(live.map(entity => [entity.id, entity]));
  const sets = setsSince(live, metaById, baseline);
  return {
    races: racesOf(sets, entitiesById, metaById, baseline),
    cycles: findCycles(live, baseline),
  };
}

/**
 * The summary, as text or JSON. Moves the rolling baseline unless `advance` is false.
 * @param {{ limit: number, asJson: boolean, baseline?: object, advance?: boolean }} options
 * @returns {string}
 */
export function summarize(options = {}) {
  return withPageRoots(() => summarizeNow(options));
}
