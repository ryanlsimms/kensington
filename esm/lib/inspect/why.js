// inspect.why() for kensington/inspect. Answers "why does this not update". For a binding,
// computed, or effect it walks back to the signals it reads and names the first place a change
// could have stopped. For a signal it walks forward to what reads it.

import { _inspectScheduler, _peek } from '../reactive/signal.js';
import {
  activeFirst,
  collect,
  deltaOf,
  depIdsOf,
  describe,
  isStopped,
  LIST_DEPTH,
  parentAcross,
  readClosure,
  subscriberIds,
  visibleIds,
  windowLabel,
} from './entities.js';
import { DETACHED_TEXT, formatValue, formatWhy, formatWhyVerdict, refusedText, stopSiteText } from './format.js';
import {
  asyncStartedInLatestRun,
  boundSignalOf,
  changedSinceSet,
  clockReadOf,
  eachSlotNode,
  inspectState,
  isThenable,
  otherRuntimes,
  platformGet,
  shadowedAccessors,
  snapshotDiffers,
} from './hook.js';
import {
  bindingMatches,
  elementTargets,
  onPage,
  pageMismatch,
  readBackText,
  selectorTargets,
} from './page.js';
import {
  ELEMENT_NODE,
  entityName,
  inspectFailure,
  isDerived,
  isProxyValue,
  isSignal,
  metaOf,
  metaOfSignal,
  plural,
  pushTo,
  stackOf,
} from './shared.js';
import { parseSource, sourceOf, stopSiteOf } from './source.js';
import { hydrationsSince, leadsFor, VALUE_TARGET } from './summary.js';

// How many steps one walk describes. A walk that stops here says what it did not check.
const WHY_NODES = 40;
// How many other entities one finding names besides its own, such as the other readers of a
// stopped writer, or the other races and writers found along a walk.
const WHY_ALSO = 3;
// How many readers, branches, or quiet ends of a walk one finding lists by name. The rest are
// counted.
const WHY_NAMES = 5;
// How many matches are walked to rank them, when a selector or element matches many bindings.
const WHY_RANKED = 60;
// Steps a round of the writer walk leaves for the next round's writers, so the reads of one wide
// writer do not use up the walk before the writers behind them are reached.
const WRITER_RESERVE = 5;
// Warnings that explain a change that never arrived, as opposed to waste or style.
const BREAKING_WARNINGS = new Set([
  'dropped-dependency',
  'set-type-changed',
  'computed-mutated-value',
  'computed-returned-promise',
  'mapwithkey-duplicate-key',
  'set-same-reference',
  'superseded-async-write',
  'live-write-rejected',
]);
// Targets the user or the browser can change without code, such as a checkbox the user ticks or a
// <details> the user opens.
const NATIVE_PROPS = new Set([
  'checked',
  'value',
  'selected',
  'selectedIndex',
  'indeterminate',
  'open',
  'valueAsNumber',
]);
const NATIVE_ATTRIBUTES = new Set(['open']);
// Warnings about a keyed signal() key, raised on the computed that made the signal.
const KEYED_WARNINGS = new Set(['duplicate-keyed-signal', 'keyed-signal-initial-mismatch']);

// Every signal and computed read from `ids`, however deep, such as what a target reads. A walk that
// stops early must not call a signal outside what it showed "somewhere else".
function readsOf(ids, recordsById, skipped = new Set()) {
  return readClosure(ids.filter(id => !skipped.has(id)), id => {
    const next = recordsById.get(id);
    return next === undefined ? undefined : depIdsOf(next).filter(dep => !skipped.has(dep));
  });
}

// The item signals of a mapWithKey list computed. The list sets them, so a change to the list
// reaches a row through its item signal, which no subscriber list shows.
function rowItemIds(meta) {
  const ids = [];
  for (const row of meta.rows?.values() ?? []) {
    const id = metaOfSignal(row.itemSignal)?.id;
    if (id !== undefined) {
      ids.push(id);
    }
  }
  return ids;
}

// The readers whose latest run read each signal or computed with .value only, by the id read.
// Built once per walk, since each lookup would otherwise scan every record.
const untrackedIndexes = new WeakMap();

function untrackedReadersOf(id, recordsById) {
  let index = untrackedIndexes.get(recordsById);
  if (index === undefined) {
    index = new Map();
    for (const { meta } of recordsById.values()) {
      for (const source of isStopped(meta) ? [] : meta.untrackedFrom ?? []) {
        pushTo(index, source, meta.id);
      }
    }
    untrackedIndexes.set(recordsById, index);
  }
  return (index.get(id) ?? []).filter(reader => {
    const record = recordsById.get(reader);
    // Reading back what the run wrote is how it avoids a loop, not a missed read.
    return record !== undefined && !depIdsOf(record).includes(id) && record.meta.writes?.has(id) !== true;
  });
}

// The effects and computeds that have set each signal in a run, stopped ones too, by the id set.
// Built once per walk, like the .value index above. A writer keeps only its first few writes, so
// the writers each signal keeps are added too, and the index also maps each writer to the signals
// it set, for a forward walk.
const writerIndexes = new WeakMap();

function addTo(map, key, value) {
  if (map.get(key)?.includes(value) !== true) {
    pushTo(map, key, value);
  }
}

function writerIndex(recordsById) {
  let index = writerIndexes.get(recordsById);
  if (index === undefined) {
    index = { writers: new Map(), written: new Map() };
    for (const { meta } of recordsById.values()) {
      for (const written of meta.writes ?? []) {
        addTo(index.writers, written, meta.id);
        addTo(index.written, meta.id, written);
      }
      for (const writer of meta.writtenBy ?? []) {
        addTo(index.writers, meta.id, writer);
        addTo(index.written, writer, meta.id);
      }
    }
    writerIndexes.set(recordsById, index);
  }
  return index;
}

function writersOf(id, recordsById) {
  return writerIndex(recordsById).writers.get(id) ?? [];
}

// True when a writer set the signal only from a callback one of its runs started, such as a
// .then() callback or a timer, and never in a run itself.
function setsLater(writer, signal) {
  return signal.asyncWrittenBy?.has(writer.id) === true && writer.writes?.has(signal.id) !== true;
}

// What a walk visits after a record. On a forward walk, an effect goes on to the signals it sets.
// A transport copy passes its changes on through a hidden mirror to the placeholder the app reads,
// so a forward walk goes on to that placeholder. A mapWithKey list
// goes on to its rows' item signals. A reader that read it with .value only is visited too, since
// that read is the likely reason a change did not reach it.
function nextIds(record, downstream, recordsById) {
  if (!downstream) {
    return depIdsOf(record);
  }
  // An effect passes a change on through the signals it sets, so the walk goes on to them.
  if (!isSignal(record.handle)) {
    const written = writerIndex(recordsById).written.get(record.meta.id) ?? [];
    return visibleIds(written).filter(id => id !== record.meta.id);
  }
  // A Set, since a mapWithKey list adds one item signal per row and a list can hold many thousands.
  const ids = new Set(visibleIds(subscriberIds(record.handle)));
  for (const id of untrackedReadersOf(record.meta.id, recordsById)) {
    ids.add(id);
  }
  const placeholder = record.meta.transportCopy === true ? record.meta.placeholderId : undefined;
  if (placeholder !== undefined) {
    ids.add(placeholder);
  }
  for (const id of rowItemIds(record.meta)) {
    ids.add(id);
  }
  return [...ids];
}

// The elements a mapWithKey row's tag rendered to.
function rowElements(value, out = []) {
  if (Array.isArray(value)) {
    for (const item of value) {
      rowElements(item, out);
    }
  } else if (value !== null && typeof value === 'object' && typeof value.getDomElement === 'function') {
    const element = value.getDomElement();
    if (element !== undefined && element !== null && element !== value) {
      out.push(element);
    }
  }
  return out;
}

// The asked elements and every node that holds one, through shadow roots too, so whether a node
// holds an asked element is one lookup. Built once per call.
function holdersOf(asked) {
  const holders = new Set();
  for (const element of asked) {
    for (let node = element; node !== null && node !== undefined && !holders.has(node); node = parentAcross(node)) {
      holders.add(node);
    }
  }
  return holders;
}

// The row computeds of a mapWithKey list whose rows do not hold the asked element, when one row
// does. A backward walk from the binding that rendered the list skips them, so a break in another
// row is not blamed on the asked one.
function otherRowIds(meta, holders) {
  const others = [];
  let holder = false;
  for (const row of meta.rows?.values() ?? []) {
    const id = metaOfSignal(row.inner)?.id;
    let elements;
    try {
      elements = rowElements(_peek(row.inner).value);
    } catch {
      elements = [];
    }
    if (elements.some(element => holders.has(element))) {
      holder = true;
    } else if (id !== undefined) {
      others.push(id);
    }
  }
  return holder ? others : [];
}

// Everything that reads the target, however deep, for a forward walk.
function readersOf(target, recordsById) {
  return readClosure(nextIds(target, true, recordsById), id => {
    const next = recordsById.get(id);
    return next === undefined ? undefined : nextIds(next, true, recordsById);
  });
}

// The ids of the runs and computeds the scheduler has queued for the next flush.
function pendingIds() {
  const scheduler = _inspectScheduler();
  const ids = new Set();
  for (const item of [...scheduler.pending, ...scheduler.pendingComputeds]) {
    if (item?._inspect?.id !== undefined) {
      ids.add(item._inspect.id);
    }
  }
  return ids;
}

function isIdle(entity) {
  return entity.stopped || entity.state === 'paused' || entity.stale === 'sleeping';
}

// A warning is current only when inspect can check that it still holds now. Each check below asks
// whether a later write or run has replaced what the warning was about. A warning that cannot be
// checked is current only when it was raised in the window.
function warningIsCurrent(warning, record, entity, baseline) {
  const { data } = warning;
  const { meta } = record;
  const since = warning.lastWriteSeq ?? 0;
  switch (warning.code) {
    case 'dropped-dependency':
      if (data?.dropped !== undefined) {
        return !isIdle(entity) && !entity.depIds.includes(data.dropped);
      }
      break;
    case 'set-type-changed':
      if (data?.from !== undefined && meta.valueType !== undefined) {
        return meta.valueType !== data.from;
      }
      break;
    case 'superseded-async-write':
      return (meta.lastWriteSeq ?? 0) <= since;
    case 'computed-returned-promise':
      return isSignal(record.handle) && isThenable(_peek(record.handle).value);
    case 'computed-mutated-value':
      return (meta.lastWriteSeq ?? 0) <= (meta.lastMutatedSeq ?? since);
    case 'live-write-rejected':
      return (meta.lastLocalWriteSeq ?? 0) <= since;
    case 'mapwithkey-duplicate-key':
      // The list's latest run raised it, or a later run found no duplicate.
      if (warning.lastRun !== undefined) {
        return warning.lastRun === (meta.runStarts ?? 0);
      }
      break;
    default:
      break;
  }
  return warning.lastSeq > baseline.eventSeq;
}

// Why a warning that is no longer current is history, said after its meaning.
const HISTORY_REASONS = {
  'superseded-async-write': 'A later write has replaced that value since',
  'computed-returned-promise': 'Its value is no longer a Promise',
  'computed-mutated-value': 'It has returned a new value since',
  'mapwithkey-duplicate-key': 'The list has run again since without that duplicate',
  'live-write-rejected': 'The app has set it again since',
  'set-type-changed': 'It holds the earlier type again',
  'dropped-dependency': 'It reads that signal again, or no longer runs',
};

// The first `cap` readers by name, and how many more there are.
function readerNames(readers, cap = WHY_NAMES, nameOf = entityName) {
  const names = readers.slice(0, cap).map(reader => nameOf(reader)).join(', ');
  return readers.length > cap ? `${names}, and ${readers.length - cap} more` : names;
}

// What a set to the value a signal already held does, and what it most likely means.
const NOOP_TEXT = 'the value it already had, which notifies nothing. If it should have changed, the code that set '
  + 'it computed the same value, often from a value captured earlier';
// What a set to the object a signal already held does, after the object was changed in place.
const SAME_OBJECT_TEXT = 'the object it already held after changing it in place, which notifies nothing';

// True when a signal holds the same container it was last set to, with different contents. Then it
// was changed in place and nothing was told.
function changedInPlace(record) {
  return changedSinceSet(record.meta, _peek(record.handle).value);
}

// The metas of a signal's visible readers that pass a test.
function readersWhere(record, recordsById, test) {
  const found = [];
  for (const id of visibleIds(subscriberIds(record.handle))) {
    const reader = recordsById.get(id)?.meta;
    if (reader !== undefined && test(reader)) {
      found.push(reader);
    }
  }
  return found;
}

// The readers of a signal changed in place that have not shown its current contents. A reader that
// last ran before the change keeps no snapshot, or one that differs from the contents now. A
// reader whose last run came before the last set has bigger problems that its own findings name.
function behindInPlace(record, recordsById) {
  const value = _peek(record.handle).value;
  return readersWhere(record, recordsById, reader => {
    const seen = reader.readContents?.get(record.meta.id);
    return seen === undefined || snapshotDiffers(seen, value);
  });
}

function inPlaceFinding(record, recordsById) {
  const behind = behindInPlace(record, recordsById);
  if (behind.length === 0) {
    const readers = visibleIds(subscriberIds(record.handle)).length;
    const seen = readers === 0 ? 'Nothing reads it now' : 'Every reader ran after that change, so each shows it';
    return {
      level: 'note',
      text: `holds an array or object whose contents were changed in place since it was last set. ${seen}`,
    };
  }
  const names = readerNames(behind);
  if (record.meta.derived === true) {
    return {
      level: 'break',
      text: 'holds an object that was changed in place after mapWithKey last set it. mapWithKey sets a row\'s item '
        + 'only when the list holds a different object for its key, so the row was not told. Replace the item '
        + `with a new object, as in { ...item, done: true }. It has not reached ${names}`,
    };
  }
  return {
    level: 'break',
    text: 'holds an array or object whose contents were changed in place since it was last set, and nothing set '
      + 'a new one, so readers that last ran before the change were not told. Set a new object or array. It has '
      + `not reached ${names}`,
  };
}

// Each finding has a level. A 'break' stops the chain now and can be a verdict. A 'note' is
// history or context, and a 'quiet' says a signal was not set. Neither is ever a verdict.
function whyErrorFinding(entity) {
  const { thrownBy } = entity.lastError;
  // An error a run it made or resumed threw names that run, which is where to look next.
  const through = thrownBy === undefined ? '' : ` (thrown by ${entityName(thrownBy)}, which it let through)`;
  const message = `${JSON.stringify(entity.lastError.message)}${through}`;
  if (entity.lastError.resolved) {
    return { level: 'note', text: `threw ${message} in tick ${entity.lastError.tick}, and has run again since` };
  }
  if (entity.lastError.stoppedBy === true && entity.lastError.stoppedAfter !== true) {
    return { level: 'break', text: `threw ${message} on its first run, so it never ran and is stopped` };
  }
  if (entity.lastError.stoppedAfter === true) {
    return { level: 'note', text: `threw ${message} in tick ${entity.lastError.tick}, and was stopped after that` };
  }
  if (isDerived(entity.kind)) {
    return {
      level: 'break',
      text: `threw ${message} on its latest run, so it kept its previous value and nothing that reads it was told`,
    };
  }
  return {
    level: 'break',
    text: `threw ${message} on its latest run, so that run stopped partway and did not make the writes after the throw`,
  };
}

function detachedFinding(meta, scope) {
  const element = meta.elementRef?.deref();
  if (element !== undefined && element === scope.asked) {
    return {
      level: 'note',
      text: 'is bound to an element that is not on the page yet. That is normal for an element from toElement() '
        + 'before it is appended. Append it to see its changes',
    };
  }
  return { level: 'note', text: `is ${DETACHED_TEXT}` };
}

// The write number of a writer's latest write to a signal, from a run or a callback a run started.
// A writer's latest write overall may have gone to another signal, so the signal's own record
// comes first.
function lastWriteTo(writer, signal) {
  const own = signal.writerSeqs?.get(writer.id);
  if (own !== undefined) {
    return own;
  }
  const later = signal.asyncWrittenBy?.has(writer.id) === true ? signal.lastAsyncSetSeq ?? 0 : 0;
  return Math.max(writer.lastWroteSeq ?? 0, later);
}

// A stopped writer that read no signal ran once to set its signal. Stopping it does not undo that
// write, so when nothing has set the signal since, the value it set is still there, as a row's
// share of a total is after the row was removed.
function orphanWriterFinding(meta, signal) {
  if ((meta.lastDepIds?.length ?? 0) > 0 || (meta.runCount ?? 0) === 0 || meta.writes?.has(signal.id) !== true) {
    return undefined;
  }
  const site = stopSiteText(stopSiteOf(meta));
  if ((signal.lastWriteSeq ?? 0) > lastWriteTo(meta, signal)) {
    return {
      level: 'note',
      text: `stopped${site}. It read no signal, so it set ${entityName(signal)} once, and ${entityName(signal)} was `
        + 'set again after that, which may have undone it',
    };
  }
  return {
    level: 'break',
    text: `stopped${site}. It read no signal, so it ran once to set ${entityName(signal)}, and stopping it did not `
      + `undo that write. Nothing has set ${entityName(signal)} since, so what it set was never undone. Compute `
      + `${entityName(signal)} in one computed from the data each writer came from, rather than setting it from each one`,
  };
}

// A stopped effect that set the signal is the break only when nothing else sets it. A live writer
// from the same line is most likely a newer instance of the same component that took its place.
function stoppedWriterFinding(meta, scope) {
  const signal = scope.writerOf;
  const others = scope.otherWriters ?? [];
  const orphan = orphanWriterFinding(meta, signal);
  if (orphan !== undefined) {
    return orphan;
  }
  const source = sourceOf(meta);
  const twin = others.find(other => other.kind === meta.kind && source !== '' && sourceOf(other) === source);
  if (twin !== undefined) {
    return {
      level: 'note',
      text: `stopped, and ${entityName(twin)} from the same line still sets ${entityName(signal)}, so it likely `
        + 'took its place',
    };
  }
  if (others.length > 0) {
    return {
      level: 'note',
      text: `stopped, but ${others.slice(0, WHY_ALSO).map(other => entityName(other)).join(', ')} still `
        + `${others.length === 1 ? 'sets' : 'set'} ${entityName(signal)}`,
    };
  }
  // A set from outside that came before the writer's last write, such as a first value set at
  // load, did not take its place.
  const site = stopSiteText(stopSiteOf(meta));
  if ((signal.outsideSets ?? 0) > 0 && (signal.lastOutsideSetSeq ?? 0) > lastWriteTo(meta, signal)) {
    return {
      level: 'note',
      text: `stopped${site}, but ${entityName(signal)} was also set after its last write, outside an effect's `
        + 'synchronous run, so that code may be what sets it now',
    };
  }
  return {
    level: 'break',
    text: `stopped${site}, so it never runs again to set ${entityName(signal)}, which an earlier run set. If other `
      + 'code, such as an event handler, should set it now, check that code too. Otherwise check why it was stopped',
  };
}

function whyStateFindings(meta, entity, scope, findings) {
  // A first run that threw stopped it, not its element leaving. The error finding names that.
  if (entity.stopped && meta.keyedPatched === true && scope.writerOf === undefined) {
    findings.push({
      level: 'note',
      text: 'stopped when its keyed row was patched in place, and a new binding on the same element took its place',
    });
  } else if (entity.stopped && entity.kind !== 'signal' && meta.elementRef !== undefined
    && meta.firstRunThrew !== true) {
    findings.push({
      level: 'break',
      text: onPage(meta)
        ? 'stopped, but its element is on the page. Taking an element out of the page stops its bindings, '
          + 'and putting it back does not restart them. Add persist: true to the tag or a parent'
        : 'stopped because its element left the page',
    });
  } else if (entity.stopped && scope.writerOf !== undefined) {
    findings.push(stoppedWriterFinding(meta, scope));
  } else if (entity.stopped) {
    findings.push({ level: 'break', text: 'stopped, so it never runs again' });
  }
  if (entity.detachedButActive) {
    findings.push(detachedFinding(meta, scope));
  }
  if (entity.state === 'paused') {
    const element = meta.elementRef?.deref();
    findings.push({
      level: 'break',
      text: element !== undefined && platformGet(element, 'isConnected') !== true
        ? 'paused because its element left the page with persist: true. It resumes when the element is put back'
        : 'paused, so changes wait until resume()',
    });
  }
  if (!entity.stopped && (scope.pending.has(entity.id) || entity.stale === 'pending')) {
    findings.push({ level: 'note', pending: true, text: 'has an update queued for the next flush' });
  }
}

// The user or the browser can change these without code, so a mismatch may be theirs.
function isNativeTarget(meta) {
  const { target } = meta;
  if (target.startsWith('prop:')) {
    return NATIVE_PROPS.has(target.slice('prop:'.length));
  }
  return NATIVE_ATTRIBUTES.has(target);
}

function pageText(record, mismatch) {
  const { target } = record.meta;
  const written = formatValue(mismatch.written, LIST_DEPTH);
  if (mismatch.behind && mismatch.threw) {
    return `last wrote ${written}, but what it reads now holds ${formatValue(mismatch.current, LIST_DEPTH)}. Its last `
      + 'run threw, so the page still shows the earlier value';
  }
  if (mismatch.refused) {
    return refusedText({
      ...mismatch,
      written,
      shown: readBackText(target, mismatch.shown, false),
      wroteShown: readBackText(target, mismatch.wroteShown, false),
    });
  }
  if (mismatch.behind) {
    return `last wrote ${written}, but what it reads now holds ${formatValue(mismatch.current, LIST_DEPTH)}, and no `
      + 'update is waiting for the flush, so it missed a change';
  }
  const shown = readBackText(target, mismatch.shown, mismatch.removed === true);
  if (mismatch.removed) {
    return 'the comments that mark where this binding writes are gone, so it can no longer update the page. The '
      + `element now reads ${shown}. Code that set textContent or innerHTML on it, or the user editing it, may have `
      + 'removed them';
  }
  const before = readBackText(target, mismatch.wroteShown, false);
  const hint = isNativeTarget(record.meta)
    ? '. If the user changes it, as when someone ticks a checkbox or opens a <details>, listen for that change and '
      + 'set the signal from it, so the state follows the page'
    : '';
  return `shows ${shown}, but showed ${before} right after it wrote ${written}. The user, the browser, or other code `
    + `changed the element after the binding wrote it${hint}`;
}

// The shared page check, so why and the summary agree on what the page shows.
function whyPageFindings(record, scope, findings) {
  const mismatch = pageMismatch(record, scope.pendingRuns);
  if (mismatch !== undefined) {
    findings.push({ level: 'break', text: pageText(record, mismatch) });
  }
}

// A read from a signal of another kensington runtime, such as a CommonJS copy beside the ESM one, is
// not tracked by this one, so a step that reads it reads no signal here.
function otherRuntimeText() {
  const formats = [...new Set(otherRuntimes().map(runtime => runtime.format ?? 'unknown'))];
  if (formats.length === 0) {
    return '';
  }
  return `. Another kensington runtime (${formats.join(', ')}) is loaded here. If it calls .get() on a signal from `
    + 'that runtime, the read is not tracked. Import kensington the same way everywhere';
}

// A run that reads only signals inspect does not track, such as one from an older runtime copy of
// kensington that has no inspect meta. The read still subscribes, so it reruns, but inspect cannot
// follow the chain past it.
function untrackedSourceFinding(entity) {
  const what = entity.kind === 'binding' ? 'is bound to a signal' : `reads ${plural(entity.untrackedDeps, 'signal')}`;
  return {
    level: 'note',
    text: `${what} that inspect does not track, such as one from another kensington runtime with no inspect `
      + 'metadata. Changes to it still update this, but inspect cannot follow them. Import kensington the same way '
      + 'everywhere to see the whole chain',
  };
}

// An effect or computed that reads no signal never runs again. A writer that read nothing with
// .value set its signal once on purpose, unless the computed that created it has stopped without
// stopping it. Then what it set is never undone.
function readsNothingFinding(entity, scope) {
  const signal = scope.writerOf;
  if (signal !== undefined && entity.owner?.stopped === true) {
    return {
      level: 'break',
      text: `was created inside ${entityName(entity.owner)}, which has stopped, and was not stopped with it. It `
        + `reads no signal, so it never runs again, and what it set in ${entityName(signal)} was never undone. `
        + `Compute ${entityName(signal)} in one computed, outside ${entityName(entity.owner)}, from the data it `
        + 'rendered, rather than setting it from each one',
    };
  }
  if (signal !== undefined && entity.untrackedReads === 0) {
    return {
      level: 'note',
      text: `reads no signal, so it ran once to set ${entityName(signal)} and never runs again. That is fine for a `
        + 'value set once',
    };
  }
  const untracked = entity.untrackedReads > 0
    ? `. It read ${plural(entity.untrackedReads, 'time')} with .value, which does not subscribe. Use .get()`
    : '';
  return { level: 'break', text: `reads no signal, so nothing makes it run again${untracked}${otherRuntimeText()}` };
}

function whyReadFindings(meta, entity, scope, path, findings) {
  const { recordsById } = scope;
  const writes = meta.writes ?? new Set();
  const asleep = entity.stale === 'sleeping';
  const idle = isIdle(entity);
  for (const id of idle ? [] : meta.untrackedFrom ?? []) {
    const source = recordsById.get(id)?.meta;
    // Only a missed change matters. A .value read of a signal that does not change after the run
    // is a fine way to read a constant, and reading what the run writes is how it avoids a loop.
    const missed = source !== undefined && (source.lastWriteSeq ?? 0) > (meta.lastRunWriteSeq ?? 0);
    if (missed && !entity.depIds.includes(id) && !writes.has(id)) {
      // On a forward walk, a missed read of a signal the asked change does not reach, even through
      // an effect's writes, does not stop it.
      findings.push({
        level: scope.downstream && !path.includes(id) && !scope.forwardReach().has(id) ? 'note' : 'break',
        text: `read ${entityName(source)} with .value on its latest run, which does not subscribe, and that `
          + `${source.kind === 'signal' ? 'signal' : 'computed'} changed after the run, so this missed it. Use .get() `
          + 'to rerun when it changes',
      });
    }
  }
  const readsNothing = entity.depIds.length === 0 && entity.hiddenDeps === 0;
  if (entity.kind !== 'signal' && !idle && readsNothing && entity.runCount > 0) {
    findings.push(readsNothingFinding(entity, scope));
  }
  if (entity.untrackedDeps > 0 && entity.depIds.length === 0) {
    findings.push(untrackedSourceFinding(entity));
  }
  if (asleep && scope.writerOf !== undefined) {
    findings.push({
      level: 'break',
      text: `is asleep because nothing reads it now, so it does not run to set ${entityName(scope.writerOf)}. A `
        + 'computed runs only while something reads it, so move the write into an effect',
    });
  } else if (asleep) {
    findings.push({ level: 'note', text: 'is asleep because nothing reads it now. It recomputes on its next read' });
  }
}

// Sets of the object a signal already held after it was changed in place, counted in the window.
// Before the hook counted them, the one-time warning was the only sign.
function mutatedNoopsOf(meta, entity, baseline) {
  if (meta.mutatedNoops === undefined) {
    const warned = inspectState.warnings.some(warning => (
      warning.entityId === entity.id && warning.code === 'set-same-reference' && warning.lastSeq > baseline.eventSeq
    ));
    return warned ? entity.delta.noops : 0;
  }
  return entity.delta.mutated ?? 0;
}

// The readers of a signal that have not run since a point in run order.
function readersBefore(record, runOrder, recordsById) {
  return readersWhere(record, recordsById, reader => (reader.lastRunOrder ?? 0) <= runOrder);
}

// Sets in the window of the object a signal already held after it was changed in place. Each
// reader that ran since then read the new contents, so the set stopped nothing for it.
function mutatedNoopFinding(record, count, recordsById) {
  const { meta } = record;
  const runOrder = meta.lastMutatedNoopRunSeq ?? meta.lastNoopRunSeq;
  const said = `was set ${plural(count, 'time')} to ${SAME_OBJECT_TEXT}`;
  if (runOrder === undefined) {
    return { level: 'break', text: `${said}. Set a new object or array` };
  }
  const behind = readersBefore(record, runOrder, recordsById);
  if (behind.length === 0 && visibleIds(subscriberIds(record.handle)).length > 0) {
    return {
      level: 'note',
      text: `${said}. Every reader has run since for another reason, so each shows its new contents. Set a new `
        + 'object or array so the next change in place is not missed',
    };
  }
  const missed = behind.length === 0 ? '' : `, so ${readerNames(behind)} did not run with its new contents`;
  return { level: 'break', text: `${said}${missed}. Set a new object or array` };
}

// A no-op set from before the window, which is still the last thing that happened to the signal
// for a reader that has not run since. The window moving does not make it history.
function earlierNoopFinding(record, recordsById) {
  const { meta } = record;
  const count = meta.noopsAfterChange ?? 0;
  if (count === 0 || meta.lastNoopRunSeq === undefined) {
    return undefined;
  }
  // The latest no-op that followed a change in place, when no later set changed the value.
  if (meta.lastMutatedNoopWriteSeq !== undefined && meta.lastMutatedNoopWriteSeq === (meta.lastWriteSeq ?? 0)) {
    const behind = readersBefore(record, meta.lastMutatedNoopRunSeq ?? meta.lastNoopRunSeq, recordsById);
    if (behind.length > 0) {
      return {
        level: 'break',
        text: `was set in tick ${meta.lastMutatedNoopTick ?? meta.lastNoopTick} to ${SAME_OBJECT_TEXT}, so `
          + `${readerNames(behind)} did not run with its new contents. Set a new object or array`,
      };
    }
  }
  const behind = readersBefore(record, meta.lastNoopRunSeq, recordsById);
  if (behind.length === 0) {
    return undefined;
  }
  return {
    level: 'note',
    noops: count,
    when: `since it last changed, the latest in tick ${meta.lastNoopTick},`,
    text: `was set ${plural(count, 'time')} since it last changed, the latest in tick ${meta.lastNoopTick}, to ${NOOP_TEXT}`,
  };
}

// How a reader whose latest run stopped reading a signal dropped it. A branch is one cause, and a
// value cached outside the callback is another, so the text names both rather than assert one.
function branchText(reader, source, recordsById, options = {}) {
  const cause = recordsById.get(reader.lastDropped?.causeId)?.meta;
  const after = cause === undefined ? '' : `, after ${entityName(cause)} changed`;
  const who = options.named === false ? '' : `${entityName(reader)} `;
  const since = options.changed === true ? `, and ${entityName(source)} has changed since` : '';
  return `${who}stopped reading ${entityName(source)} on its latest run${after}${since}. A branch, or a value `
    + 'cached outside the callback, can cause this';
}

// The readers whose latest run dropped each signal, by the id dropped. Built once per walk, since
// each lookup would otherwise scan every record.
const droppedIndexes = new WeakMap();

// The readers whose latest run dropped a signal that an earlier run read.
function droppedBy(source, recordsById) {
  let index = droppedIndexes.get(recordsById);
  if (index === undefined) {
    index = new Map();
    for (const { meta } of recordsById.values()) {
      for (const id of isStopped(meta) ? [] : meta.lastDropped?.ids ?? []) {
        pushTo(index, id, meta);
      }
    }
    droppedIndexes.set(recordsById, index);
  }
  return (index.get(source.id) ?? []).slice(0, WHY_NAMES).map(meta => branchText(meta, source, recordsById));
}

// A signal the latest run of a backward walk's step dropped, which changed after that run. The
// step reads it again only when the branch that dropped it flips.
function whyBranchFindings(meta, scope, findings) {
  if (scope.downstream) {
    return;
  }
  for (const id of meta.lastDropped?.ids ?? []) {
    const source = scope.recordsById.get(id)?.meta;
    if (source !== undefined && (source.lastWriteSeq ?? 0) > (meta.lastRunWriteSeq ?? 0)) {
      findings.push({
        level: 'note',
        branch: branchText(meta, source, scope.recordsById),
        text: branchText(meta, source, scope.recordsById, { named: false, changed: true }),
      });
    }
  }
}

// The stopped effects, computeds, and bindings that read a signal when they stopped, so a signal
// nothing reads now names the reader it lost and the line that stopped it.
function stoppedReadersText(signal, recordsById) {
  const readers = [];
  for (const { meta } of recordsById.values()) {
    const read = meta.lastDepIds?.includes(signal.id) === true
      || (meta.kind === 'binding' && metaOfSignal(boundSignalOf(meta))?.id === signal.id);
    if (read && isStopped(meta)) {
      readers.push(meta);
    }
  }
  if (readers.length === 0) {
    return undefined;
  }
  // The latest stop first, since that is the one that left it unread.
  readers.sort((a, b) => (stopSiteOf(b)?.seq ?? 0) - (stopSiteOf(a)?.seq ?? 0));
  const named = readerNames(readers, WHY_ALSO, reader => `${entityName(reader)}${stopSiteText(stopSiteOf(reader))}`);
  const was = readers.length === 1 ? 'was' : 'were';
  return `has no subscribers now. What read it ${was} stopped, ${named}, so setting it updates `
    + 'nothing. If it should still follow it, check why that was stopped';
}

const KEY_DOC = 'agent-docs/reactive/lists.md#reactive-primitives-inside-a-computed-need-a-key-to-persist';

// The latest signal from the same line and the same maker that the app had set, and that a rerun
// of the maker dropped before this fresh one took its place. An unkeyed signal() inside a computed
// is new on every run, so the state the app set is gone.
function droppedSibling(meta) {
  if (meta.madeBy === undefined || meta.keyed === true || meta.setCount !== 0 || isStopped(meta)) {
    return undefined;
  }
  const source = sourceOf(meta);
  const dropped = inspectState.discarded ?? [];
  for (let index = dropped.length - 1; index >= 0; index--) {
    const old = dropped[index];
    if (old.madeBy === meta.madeBy && old.id < meta.id && old.discardedBy !== undefined && source !== ''
      && sourceOf(old) === source) {
      return old;
    }
  }
  return undefined;
}

function lastSetText(old) {
  const brief = old.recentSets?.at(-1)?.value;
  if (brief === undefined) {
    return '';
  }
  return `, and last held ${brief.primitive ? formatValue(brief.value, LIST_DEPTH) : brief.text}`;
}

// Only a drop inside the window counts. A per-item reset that happened before the checkpoint, such
// as a draft cleared on purpose when the user switched items, is not why something looks wrong now.
function droppedSiblingFinding(meta, scope) {
  const { recordsById, baseline } = scope;
  const old = droppedSibling(meta);
  if (old === undefined || (old.discardedBy.seq ?? 0) <= baseline.writeSeq) {
    return undefined;
  }
  const maker = recordsById.get(old.discardedBy.id)?.meta;
  const name = entityName(maker ?? old.discardedBy);
  return {
    level: 'break',
    text: `is a fresh signal made by a rerun of ${name}. Its rerun in tick ${old.discardedBy.tick} dropped `
      + `${entityName(old)} from the same line, which the app had set ${plural(old.setCount, 'time')}`
      + `${lastSetText(old)}, so that state is gone. A signal() made inside a computed without a key is new on `
      + 'every run. If it should keep that state across reruns, give it a key, as in signal(initial, \'name\'), '
      + 'or for a list render the rows with mapWithKey, whose row callback keeps its state. '
      + `See ${KEY_DOC}`,
  };
}

// True when something that reads this signal also reads the live signal, so it shows both together.
function readTogether(record, live, recordsById) {
  return subscriberIds(record.handle).some(id => {
    const reader = recordsById.get(id);
    return reader !== undefined && depIdsOf(reader).includes(live.meta.id);
  });
}

// A refused live write whose action also set this signal, when nothing has set it since the refusal.
// Local state set alongside an optimistic live write, such as a list of picked seats, may still
// assume the write went through. The same action can set unrelated state too, such as closing a
// menu, so it is a break only when a reader of this signal also reads the live signal.
function refusedAlongside(record, scope) {
  const { meta } = record;
  if (meta.transportCopy === true || meta.derived === true || (meta.recentSets?.length ?? 0) === 0) {
    return undefined;
  }
  for (let index = inspectState.warnings.length - 1; index >= 0; index--) {
    const warning = inspectState.warnings[index];
    const live = warning.code === 'live-write-rejected' ? scope.recordsById.get(warning.entityId) : undefined;
    const tick = warning.data?.setTick;
    if (live !== undefined && live.meta !== meta && tick !== undefined
      && (meta.lastWriteSeq ?? 0) <= warning.lastWriteSeq && meta.recentSets.some(entry => entry.tick === tick)
      && warningIsCurrent(warning, live, {}, scope.baseline)) {
      const reason = warning.data.reason === undefined ? '' : ` as ${warning.data.reason}`;
      const together = readTogether(record, live, scope.recordsById);
      const fix = 'undo it when set() rejects, as in set(...).catch(() => undo()), or derive it from the live signal';
      const advice = together
        ? `it still assumes that write went through. Something reads both, so ${fix}`
        : `it may still assume that write went through. If it depends on that write, ${fix}`;
      return {
        level: together ? 'break' : 'note',
        refused: true,
        text: `was set in tick ${tick} in the same action as a set() of live signal ${entityName(live.meta)} that `
          + `the server refused${reason} and put back, and nothing has set it since, so ${advice}`,
      };
    }
  }
  return undefined;
}

// A transport copy's readers include the hidden mirror that copies it into the placeholder.
function subscriberCount(record, entity) {
  return record.meta.transportCopy === true ? subscriberIds(record.handle).length : entity.subIds.length;
}

function whySignalFindings(record, entity, scope, path, findings) {
  const { meta } = record;
  const { baseline, recordsById } = scope;
  const since = windowLabel(baseline);
  // noopsAfterChange counts no-op sets since the last set that changed the value, so a no-op that a
  // later change replaced is not blamed.
  const noops = Math.min(meta.noopsAfterChange ?? 0, entity.delta.noops);
  const mutated = Math.min(mutatedNoopsOf(meta, entity, baseline), Math.max(noops, 0));
  if (mutated > 0) {
    findings.push(mutatedNoopFinding(record, mutated, recordsById));
  } else if (noops > 0) {
    findings.push({
      level: 'note',
      noops,
      text: `was set ${plural(noops, 'time')} since ${since} to ${NOOP_TEXT}`,
    });
  } else if (changedInPlace(record)) {
    findings.push(inPlaceFinding(record, recordsById));
  } else {
    const earlier = earlierNoopFinding(record, recordsById);
    if (earlier !== undefined) {
      findings.push(earlier);
    }
  }
  // Sets in a run that kept the value, counted since the window started.
  if (entity.delta.guard > 0) {
    const writer = recordsById.get(meta.guardNoopBy)?.meta;
    const updater = meta.guardNoopUpdater === true;
    const name = writer === undefined ? 'an effect' : entityName(writer);
    findings.push({
      level: 'note',
      guard: { writer: name, writerId: meta.guardNoopBy, tick: meta.guardNoopTick, updater },
      text: updater
        ? `an updater, as in set(fn), in tick ${meta.guardNoopTick} returned the value it already had, `
          + 'such as a clamp at its limit'
        : `${name} ran in tick ${meta.guardNoopTick} and set it to the value it already had`,
    });
  }
  if (entity.delta.sets === 0) {
    findings.push({ level: 'quiet', text: `not set since ${since}` });
  }
  const dropped = droppedSiblingFinding(meta, scope);
  if (dropped !== undefined) {
    findings.push(dropped);
  }
  const refused = scope.downstream ? undefined : refusedAlongside(record, scope);
  if (refused !== undefined) {
    findings.push(refused);
  }
  const valueOnly = untrackedReadersOf(meta.id, recordsById).length > 0;
  const branch = scope.downstream ? droppedBy(meta, recordsById) : [];
  if (scope.downstream && subscriberCount(record, entity) === 0 && (entity.setCount ?? 0) > 0 && !valueOnly) {
    let text = entity.everSubscribed
      ? stoppedReadersText(meta, recordsById) ?? 'has no subscribers now. Whatever read it has stopped, paused, or '
        + 'gone to sleep, so setting it updates nothing'
      : 'has never been read inside an effect, computed, or binding. A .get() outside one does not '
        + 'subscribe, so setting it updates nothing';
    if (branch.length > 0) {
      text = `has no subscribers now. ${branch.join('. ')}. Until it reads it again, setting it updates nothing`;
    }
    // A signal an effect on the walk sets may be one nothing is meant to read, such as a log.
    const viaWrite = path.length > 1 && !isSignal(recordsById.get(path[path.length - 2])?.handle);
    findings.push({ level: viaWrite ? 'note' : 'break', text });
  } else {
    // A reader that dropped it on a branch while others still read it misses its changes too.
    for (const text of branch) {
      findings.push({ level: 'note', dropped: text, text });
    }
  }
}

// A computed on a forward walk that nothing reads with .get() passes the change on to nothing. One
// read with .value only is followed to that reader instead, which names the .value read.
function unreadComputedFinding(record, entity, scope, findings) {
  if (!scope.downstream || record === scope.root || entity.stopped || !isSignal(record.handle)) {
    return;
  }
  if (nextIds(record, true, scope.recordsById).length > 0) {
    return;
  }
  findings.push({
    level: 'break',
    text: 'has no subscribers now, so its changes reach nothing. Whatever read it has stopped, paused, or gone to '
      + 'sleep, or read it outside an effect, computed, or binding',
  });
}

// True when something the root of a backward walk reads changed after the root last ran.
function rootIsBehind(root, recordsById) {
  if (isSignal(root.handle) && root.meta.kind === 'signal') {
    return false;
  }
  const ranAt = root.meta.lastRunWriteSeq ?? 0;
  for (const id of readsOf(depIdsOf(root), recordsById)) {
    const meta = recordsById.get(id)?.meta;
    if (meta?.kind === 'signal' && (meta.lastWriteSeq ?? 0) > ranAt) {
      return true;
    }
  }
  return false;
}

// A computed that reran and kept its value told nothing after it, which is how a computed saves
// work, as a clock formatted to the second does for most ticks. That stops a change only when the
// root is behind, the computed kept its value after the root last ran, and something it reads
// changed after its own last run, so the kept value may be out of date now. A mapWithKey list keeps
// its value whenever only items changed, so it is never one.
function sameValueFinding(record, entity, scope) {
  const { meta } = record;
  const root = scope.root.meta;
  const keptAfterRoot = (meta.lastSameSeq ?? 0) > (root.lastRunWriteSeq ?? 0)
    && (meta.lastSameSeq ?? 0) >= (meta.lastWriteSeq ?? 0);
  if (!scope.downstream && meta.rows === undefined && root !== meta && keptAfterRoot && scope.rootBehind()
    && rootIsBehind(record, scope.recordsById)) {
    return {
      level: 'break',
      text: 'reran after what it reads changed and returned the value it already had, so nothing after it was told',
    };
  }
  if (entity.delta.same > 0) {
    return {
      level: 'note',
      kept: true,
      text: `reran ${plural(entity.delta.same, 'time')} since ${windowLabel(scope.baseline)} returning the value it `
        + 'already had, so those runs told nothing after it. That is expected when what it reads changed in a way '
        + 'that does not change its result',
    };
  }
  return undefined;
}

// A reader that stopped reading some other signal does not stop a change from the asked signal.
function droppedOffPath(warning, scope, path) {
  return scope.downstream && warning.code === 'dropped-dependency' && warning.data?.dropped !== undefined
    && !path.includes(warning.data.dropped);
}

function warningFinding(warning, record, entity, scope, path) {
  const current = warningIsCurrent(warning, record, entity, scope.baseline);
  if (current && droppedOffPath(warning, scope, path)) {
    return {
      level: 'note',
      code: warning.code,
      warning,
      text: `has warning ${warning.code} for a signal that is not on this path`,
    };
  }
  if (current) {
    const level = BREAKING_WARNINGS.has(warning.code) ? 'break' : 'note';
    return { level, code: warning.code, warning, text: `has warning ${warning.code}` };
  }
  return {
    level: 'note',
    code: warning.code,
    warning,
    text: `had warning ${warning.code} in tick ${warning.lastTick}`,
    history: HISTORY_REASONS[warning.code],
  };
}

function mutatedNow(record, entity, scope) {
  return inspectState.warnings.some(warning => (
    warning.code === 'computed-mutated-value' && warning.entityId === entity.id
    && warningIsCurrent(warning, record, entity, scope.baseline)
  ));
}

// True when a keyed-signal warning is about this signal. The warning is raised on the computed that
// made the signal, so only a signal that computed made with that key matches. A signal elsewhere
// that only shares the label is not it. A warning raised outside any computed, as in a hydration
// scope, names no maker, so it can only be matched by its key.
function keyedWarningFor(warning, meta) {
  if (!KEYED_WARNINGS.has(warning.code) || warning.data?.key !== meta.label) {
    return false;
  }
  if (warning.entityId === undefined) {
    return true;
  }
  return (meta.madeBy ?? meta.created?.creator) === warning.entityId;
}

// A warning about a keyed signal's key is raised on the computed that made it, which the chain
// may not pass through. A keyed signal that several readers share is the break it warned about,
// when the maker's latest run raised it. One with no maker to check is context only.
function keyedFinding(warning, entity, scope) {
  const maker = scope.recordsById.get(warning.entityId)?.meta;
  const by = maker === undefined ? '' : ` from ${entityName(maker)}`;
  const current = maker !== undefined && warning.lastRun !== undefined && warning.lastRun === (maker.runStarts ?? 0);
  const text = current
    ? `was made with key ${JSON.stringify(warning.data.key)}, which has warning ${warning.code}${by}`
    : `was made with key ${JSON.stringify(warning.data.key)}, which had warning ${warning.code}${by} in tick `
      + `${warning.lastTick}`;
  return {
    level: current && entity.subIds.length > 1 ? 'break' : 'note',
    code: warning.code,
    warning,
    text,
  };
}

function elementName(element) {
  const name = platformGet(element, 'id');
  const id = typeof name === 'string' && name !== '' ? `#${name}` : '';
  return `<${platformGet(element, 'localName')}${id}>`;
}

// The custom element with an own property that hides its class setter, that is the bound element
// or holds it. Setting that property, as product data that arrived before the module did, stores it
// on the element and never reaches the class, so the state the class renders from never changes.
// Each element is checked once per call.
function shadowedHolder(meta, scope) {
  scope.shadowChecked ??= new Map();
  for (let node = meta.elementRef?.deref(); node !== null && node !== undefined; node = parentAcross(node)) {
    if (platformGet(node, 'nodeType') === ELEMENT_NODE && platformGet(node, 'localName')?.includes('-') === true) {
      if (!scope.shadowChecked.has(node)) {
        scope.shadowChecked.set(node, shadowedAccessors(node));
      }
      const found = scope.shadowChecked.get(node);
      if (found !== undefined) {
        return { node, found };
      }
    }
  }
  return undefined;
}

// True when a signal the record reads, however deep, was set in the window.
function readSetInWindow(record, scope) {
  for (const id of readsOf(depIdsOf(record), scope.recordsById)) {
    const read = scope.recordsById.get(id);
    if (read !== undefined && read.meta.kind === 'signal' && deltaOf(read.meta, scope.baseline).sets > 0) {
      return true;
    }
  }
  return false;
}

// A shadowed property on the bound element breaks a binding that sets that property. Any other
// binding on it or in it breaks only when nothing the binding reads was set in the window, as when
// the class renders from state the hidden setter never reached. A binding whose own signals
// changed, such as a title attribute next to the shadowed property, is fed by something else, so
// then it is a note.
function shadowFinding(record, scope) {
  const { meta } = record;
  const holder = shadowedHolder(meta, scope);
  if (holder === undefined) {
    return undefined;
  }
  const { node, found } = holder;
  const onIt = node === meta.elementRef.deref();
  const setsIt = onIt && found.props.some(prop => meta.target === `prop:${prop}`);
  const names = found.props.map(prop => `'${prop}'`).join(', ');
  const own = found.props.length === 1 ? 'an own property' : 'own properties';
  const hides = found.props.length === 1 ? 'hides' : 'hide';
  let cause;
  if (found.beforeDefine === true) {
    cause = `${own} ${names}, set before customElements.define, that ${hides} the class setter, so setting it never `
      + 'reaches the class. Define the element before anything sets its properties, or re-apply own properties in '
      + 'connectedCallback';
  } else if (found.beforeDefine === false) {
    cause = `${own} ${names} that ${hides} the class setter, made by a class field or constructor assignment of that `
      + 'name after define, so setting it never reaches the class. Declare the field without an initializer, or '
      + 'assign it through the setter in connectedCallback';
  } else {
    cause = `${own} ${names} that ${hides} the class setter, so setting it never reaches the class. A class field or `
      + 'constructor assignment of that name makes one, so does a property set before customElements.define. Declare '
      + 'the field without an initializer, or define the element before anything sets its properties';
  }
  return {
    level: setsIt || !readSetInWindow(record, scope) ? 'break' : 'note',
    text: `${onIt ? 'is on' : 'is in'} ${elementName(node)}, which has ${cause}`,
  };
}

// A computed or binding whose latest run read the clock. Time is not a signal, so it never reruns
// as time passes. It breaks the chain when nothing it reads was set in the window, so nothing else
// made it rerun either. See clockReadOf.
function clockFinding(record, entity, scope) {
  const clock = entity.kind === 'effect' ? undefined : clockReadOf(record.meta);
  if (clock === undefined) {
    return undefined;
  }
  return {
    level: readSetInWindow(record, scope) ? 'note' : 'break',
    text: `called ${clock} during its latest run. Time is not a signal, so it never reruns as time passes. Keep `
      + 'the time in a signal set by a timer, and read that',
  };
}

// The app signals set in the window whose value is an array, worked out once per call.
function setArrays(scope) {
  if (scope.setArrays === undefined) {
    scope.setArrays = [];
    for (const record of scope.records) {
      const { meta } = record;
      if (meta.kind === 'signal' && meta.derived !== true && meta.transportCopy !== true
        && (meta.lastWriteSeq ?? 0) > scope.baseline.writeSeq && isSignal(record.handle)) {
        const value = _peek(record.handle).value;
        if (!isProxyValue(value) && Array.isArray(value)) {
          scope.setArrays.push({ record, value });
        }
      }
    }
  }
  return scope.setArrays;
}

// True when a value holds the item, as the item itself or an array element.
function holdsItem(value, item) {
  if (value === item) { return true; }
  if (!isProxyValue(value) && Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) {
      if (Object.getOwnPropertyDescriptor(value, index)?.value === item) { return true; }
    }
  }
  return false;
}

// A computed whose result held an item of a signal's array that it does not read, while that signal
// was set in the window. It filters or maps a copy of the array captured earlier, such as
// const all = products.value outside the callback, so it never sees the new array. An item that
// came through something it does read, such as a selection signal, is left out.
function staleItemsFindingOf(record, scope) {
  const item = record.meta.lastItemRef?.deref();
  if (item === undefined) {
    return undefined;
  }
  const reads = readsOf(depIdsOf(record), scope.recordsById);
  for (const id of reads) {
    const read = scope.recordsById.get(id);
    if (read !== undefined && holdsItem(_peek(read.handle).value, item)) {
      return undefined;
    }
  }
  const source = setArrays(scope).find(entry => !reads.has(entry.record.meta.id) && holdsItem(entry.value, item));
  if (source === undefined) {
    return undefined;
  }
  const name = entityName(source.record.meta);
  const label = /^[A-Za-z_$][\w$]*$/.test(source.record.meta.label ?? '') ? source.record.meta.label : 'list';
  return {
    level: 'break',
    text: `returned items from ${name}, but does not read it, and it was set since ${windowLabel(scope.baseline)}. It `
      + `may use a copy captured earlier, such as const all = ${label}.value outside the callback. Read `
      + `${label}.get() inside it`,
  };
}

function staleItemsFinding(record, scope) {
  try {
    return staleItemsFindingOf(record, scope);
  } catch {
    // A value inspect cannot read names no copy.
    return undefined;
  }
}

// What could stop a change from reaching or leaving this entity. A finding that breaks the chain
// now can be a verdict. A note is history or context and never is. `path` holds the ids from the
// root of the walk down to this entity.
function whyFindings(record, entity, scope, path) {
  const { meta } = record;
  const findings = [];
  if (entity.lastError !== undefined) {
    findings.push(whyErrorFinding(entity));
  }
  whyStateFindings(meta, entity, scope, findings);
  if (meta.kind === 'binding') {
    whyPageFindings(record, scope, findings);
  }
  const shadowed = meta.elementRef === undefined || entity.stopped ? undefined : shadowFinding(record, scope);
  if (shadowed !== undefined) {
    findings.push(shadowed);
  }
  whyReadFindings(meta, entity, scope, path, findings);
  whyBranchFindings(meta, scope, findings);
  if (isDerived(entity.kind)) {
    const same = sameValueFinding(record, entity, scope);
    // A computed that changed its value in place and returned it kept the same object, so the
    // mutation is the break, and its warning says how to fix it.
    if (same !== undefined && !(same.level === 'break' && mutatedNow(record, entity, scope))) {
      findings.push(same);
    }
    unreadComputedFinding(record, entity, scope, findings);
    const copied = staleItemsFinding(record, scope);
    if (copied !== undefined) {
      findings.push(copied);
    }
  }
  const clock = clockFinding(record, entity, scope);
  if (clock !== undefined) {
    findings.push(clock);
  }
  if (entity.kind === 'signal') {
    whySignalFindings(record, entity, scope, path, findings);
  }
  for (const warning of inspectState.warnings) {
    // A same-reference set is covered above, with the window and whether the object changed.
    const mine = warning.entityId === entity.id || warning.entityIds?.includes(entity.id);
    if (mine && warning.code !== 'set-same-reference') {
      findings.push(warningFinding(warning, record, entity, scope, path));
    } else if (entity.kind === 'signal' && keyedWarningFor(warning, meta)) {
      findings.push(keyedFinding(warning, entity, scope));
    }
  }
  return findings;
}

// Describes a record once per why call. A signal many bindings read is on the chain of every
// target, and listing its subscribers each time costs as much as the walk.
function describeOnce(record, scope) {
  let entity = scope.described.get(record.meta.id);
  if (entity === undefined) {
    entity = describe(record, LIST_DEPTH, scope.baseline);
    scope.described.set(record.meta.id, entity);
  }
  return entity;
}

function walkNode(record, depth, scope, path) {
  const entity = describeOnce(record, scope);
  return { entity, meta: record.meta, depth, path, findings: whyFindings(record, entity, scope, path) };
}

// The nodes in depth-first preorder, each child right after its parent, for printing. The walk
// itself goes breadth-first, so the verdict names the nearest break.
function printOrder(nodes) {
  const children = new Map();
  for (const node of nodes) {
    const parent = node.path.length > 1 ? node.path[node.path.length - 2] : undefined;
    if (parent !== undefined) {
      pushTo(children, parent, node);
    }
  }
  const order = [];
  const stack = [nodes[0]];
  while (stack.length > 0) {
    const node = stack.pop();
    order.push(node);
    const below = children.get(node.meta.id) ?? [];
    for (let index = below.length - 1; index >= 0; index--) {
      stack.push(below[index]);
    }
  }
  return order;
}

function isQuiet(node) {
  return node.findings.some(finding => finding.level === 'quiet');
}

function hasBreak(node) {
  return node.findings.some(finding => finding.level === 'break');
}

// A signal nothing set in the window may be one an effect sets. When the walk found no break and
// every signal it reached is quiet, it goes on to the effects that have set them, stopped ones
// too, so a writer that stopped, threw, dropped a read, or missed a .value change is named rather
// than a guess at another signal. A mapWithKey item signal is set by its list, never by a writer.
// `leaves` are the signals to look behind, the ones the target reads on the first round and then
// the quiet ones a writer reads, so a chain of writers is followed as far as the walk allows.
function writerNodes(nodes, leaves, seen, scope) {
  const blocked = nodes.some(node => hasBreak(node) || node.findings.some(finding => finding.pending));
  if (blocked || leaves.length === 0 || !leaves.every(isQuiet)) {
    return [];
  }
  const found = [];
  for (const leaf of leaves.filter(node => node.meta.derived !== true)) {
    const ids = writersOf(leaf.meta.id, scope.recordsById).filter(id => scope.recordsById.has(id));
    const active = ids.filter(id => !isStopped(scope.recordsById.get(id).meta));
    for (const id of ids.filter(writer => !seen.has(writer))) {
      if (nodes.length + found.length < WHY_NODES) {
        seen.add(id);
        // Another writer still sets it, or code outside any run does, so a stopped one may be an old
        // instance or a one-time setup rather than the break.
        const others = active.filter(other => other !== id).map(other => scope.recordsById.get(other).meta);
        const writerScope = { ...scope, writerOf: leaf.meta, otherWriters: others };
        const node = walkNode(scope.recordsById.get(id), leaf.depth + 1, writerScope, [...leaf.path, id]);
        found.push({ ...node, writer: leaf.entity, writerMeta: leaf.meta, viaWriter: true });
      } else {
        scope.cut.writers = true;
      }
    }
  }
  return found;
}

// Queues each of `ids` not seen yet as a step one deeper than `from`, with its id added to the path.
function enqueueChildren(queue, ids, from, seen, recordsById) {
  for (const id of ids) {
    const child = recordsById.get(id);
    if (child !== undefined && !seen.has(id)) {
      queue.push({ record: child, depth: from.depth + 1, path: [...from.path, id] });
    }
  }
}

// Walks a queue breadth-first into `nodes`, until it is empty or the walk has `limit` steps.
// Returns true when it stopped with steps left that it did not walk.
function walkQueue(queue, nodes, seen, scope, options = {}) {
  const { recordsById, downstream } = scope;
  const limit = options.limit ?? WHY_NODES;
  while (queue.length > 0 && nodes.length < limit) {
    const { record, depth, path } = queue.shift();
    if (!seen.has(record.meta.id)) {
      seen.add(record.meta.id);
      const node = walkNode(record, depth, scope, path);
      if (options.viaWriter === true) {
        node.viaWriter = true;
      }
      nodes.push(node);
      const skip = downstream || scope.askedElements === undefined || record.meta.rows === undefined
        ? []
        : otherRowIds(record.meta, scope.askedHolders());
      for (const id of skip) {
        scope.skipped.add(id);
      }
      const ids = nextIds(record, downstream, recordsById).filter(next => !skip.includes(next));
      enqueueChildren(queue, ids, { depth, path }, seen, recordsById);
    }
  }
  return queue.some(item => !seen.has(item.record.meta.id));
}

// 1 for a step a writer walk can go on from, an effect, a computed, or a signal something sets in
// a run, and 0 for a signal nothing does.
function leadsOn(item, recordsById) {
  const { meta } = item.record;
  return meta.kind !== 'signal' || writersOf(meta.id, recordsById).length > 0 ? 1 : 0;
}

// The writers of the quiet signals a backward walk reached, then what those writers read, round
// after round, so a writer that did not run is traced to its own stop, throw, or sleep. Each round
// walks the reads that lead on to more writers first, and leaves a few steps for the next round's
// writers. A walk that stops with writers left unchecked says so.
function walkWriters(nodes, seen, scope) {
  const { recordsById } = scope;
  let leaves = nodes.filter(node => node.entity.kind === 'signal');
  while (leaves.length > 0) {
    if (nodes.length >= WHY_NODES) {
      const unchecked = leaves.some(leaf => writersOf(leaf.meta.id, recordsById).some(id => !seen.has(id)));
      if (unchecked && leaves.every(isQuiet)) {
        scope.cut.writers = true;
      }
      return;
    }
    const writers = writerNodes(nodes, leaves, seen, scope);
    if (writers.length === 0) {
      return;
    }
    nodes.push(...writers);
    const before = nodes.length;
    const queue = [];
    for (const writer of writers) {
      enqueueChildren(queue, nextIds(recordsById.get(writer.meta.id), false, recordsById), writer, seen, recordsById);
    }
    queue.sort((a, b) => leadsOn(b, recordsById) - leadsOn(a, recordsById));
    // The reserve is for the next round's writers, so a round whose reads lead on to none uses it.
    const leads = queue.length > 0 && leadsOn(queue[0], recordsById) === 1;
    walkQueue(queue, nodes, seen, scope, { viaWriter: true, limit: leads ? WHY_NODES - WRITER_RESERVE : WHY_NODES });
    // Only a step left unwalked that leads on to a writer can hide one. A quiet signal nothing sets
    // in a run cannot.
    if (queue.some(item => !seen.has(item.record.meta.id) && leadsOn(item, recordsById) === 1)) {
      scope.cut.writers = true;
    }
    leaves = nodes.slice(before).filter(node => node.entity.kind === 'signal' && isQuiet(node));
  }
}

// The content bindings by each node that sits directly between a binding's two comments. Built
// once per call, so finding the binding that rendered an element walks up from it rather than
// scanning every slot for every element.
const slotIndexes = new WeakMap();

function addSlot(index, record) {
  const { meta } = record;
  // A binding a keyed patch replaced shares its slot comments with the one that took its place.
  if (meta.keyedPatched === true && isStopped(meta)) {
    return;
  }
  const first = meta.target === '(content)' ? meta.slot?.[0]?.deref() : undefined;
  const last = first === undefined ? undefined : meta.slot?.[1]?.deref();
  if (last === undefined) {
    return;
  }
  function add(node) {
    pushTo(index, node, record);
    return true;
  }
  // A read that fails leaves the rest of the slot out, since what it holds is unknown.
  try {
    eachSlotNode(first, last, add);
  } catch {
    // The nodes read so far stay in the index.
  }
}

// True when the second slot sits between the first slot's comments. A read that fails counts as
// not between.
function innerSlot(outer, inner) {
  const first = outer.meta.slot[0].deref();
  const end = outer.meta.slot[1].deref();
  const start = inner.meta.slot[0].deref();
  if (first === undefined || end === undefined) {
    return false;
  }
  let inside = false;
  function find(node) {
    inside = node === start;
    return !inside;
  }
  try {
    eachSlotNode(first, end, find);
  } catch {
    return false;
  }
  return inside;
}

function slotIndex(records) {
  let index = slotIndexes.get(records);
  if (index === undefined) {
    index = new Map();
    for (const record of records) {
      addSlot(index, record);
    }
    slotIndexes.set(records, index);
  }
  return index;
}

// The content binding whose slot holds an element, for an element a computed or a list rendered.
// The nearest slot up from the element is the innermost one, so it is the one that rendered it.
// Two slots between the same pair of siblings nest, and the inner one is the later of them.
function renderedBy(records, element) {
  const index = slotIndex(records);
  for (let node = element; node !== null && node !== undefined; node = parentAcross(node)) {
    const found = index.get(node);
    if (found !== undefined) {
      // A live slot rendered what the page shows now, so a stopped one is a fallback only.
      const active = found.filter(record => !isStopped(record.meta));
      return (active.length > 0 ? active : found).reduce((best, record) => (innerSlot(best, record) ? record : best));
    }
  }
  return undefined;
}

// A binding or effect made after the window began, as a parent's rerender makes one. Its first run
// read the values its sources hold now, so a quiet chain is not a missed change.
// A binding a list rendered has no run as its creator, so the content binding that holds its element
// stands in, and what that reads is not a signal it should have read either.
function createdInWindow(meta, scope) {
  const { baseline } = scope;
  if (meta.created === undefined || baseline.activation || meta.id <= baseline.lastId) {
    return undefined;
  }
  const creator = scope.recordsById.get(meta.created.creator)?.meta;
  const element = creator === undefined ? meta.elementRef?.deref() : undefined;
  const renderer = element === undefined ? undefined : renderedBy(scope.records, element)?.meta;
  return { tick: meta.created.tick ?? meta.lastRunTick, creator, renderer };
}

// The ids of every entity a warning names, so a scan of many readers looks each one up once.
function warnedIds() {
  const ids = new Set();
  for (const warning of inspectState.warnings) {
    ids.add(warning.entityId);
    for (const id of warning.entityIds ?? []) {
      ids.add(id);
    }
  }
  return ids;
}

// True when a direct reader on a forward walk may hold a break, from what its record says alone.
// Describing a reader parses the line that made it, which costs too much for thousands of them, so
// only these are described. Each test is looser than the finding it stands for.
function mayBreak(record, scope) {
  const { meta, handle } = record;
  if (meta.lastError !== undefined || isStopped(meta) || meta.state === 'paused' || meta.sleeping === true
    || meta.kind === 'signal' || scope.pending.has(meta.id) || (meta.untrackedFrom?.size ?? 0) > 0) {
    return true;
  }
  scope.warned ??= warnedIds();
  if (scope.warned.has(meta.id)) {
    return true;
  }
  if (isSignal(handle)) {
    return _peek(handle).stale !== false || nextIds(record, true, scope.recordsById).length === 0;
  }
  if (depIdsOf(record).length === 0) {
    return true;
  }
  if (meta.elementRef !== undefined && shadowedHolder(meta, scope) !== undefined) {
    return true;
  }
  return meta.kind === 'binding' && pageMismatch(record, scope.pendingRuns) !== undefined;
}

// How many of the readers a change reaches ran after it, however deep, counted from their records,
// since a walk describes only a few of them.
function ranAfterChange(signal, ids, scope) {
  const changeSeq = signal.lastWriteSeq ?? 0;
  let count = 0;
  for (const id of ids) {
    const meta = scope.recordsById.get(id)?.meta;
    if (meta !== undefined && meta.kind !== 'signal' && (meta.runCount ?? 0) > 0 && !scope.pending.has(id)
      && (meta.lastRunWriteSeq ?? 0) >= changeSeq) {
      count++;
    }
  }
  return count;
}

// Walks from the target toward its sources, or for a signal toward what reads it. The walk stops
// after WHY_NODES steps and then says how many of the rest it left unchecked. A forward walk checks
// every direct reader for breaks first, so one that threw is never cut off.
function whyChain(target, scope) {
  const { recordsById } = scope;
  const downstream = isSignal(target.handle) && target.meta.kind === 'signal';
  let behind;
  function rootBehind() {
    behind ??= rootIsBehind(target, recordsById);
    return behind;
  }
  // Everything a forward walk's change reaches, through effects' writes too.
  let reached;
  function forwardReach() {
    reached ??= readersOf(target, recordsById);
    return reached;
  }
  // Rows of a list the walk left out, since they do not hold the asked element.
  const skipped = new Set();
  const cut = { writers: false };
  const chainScope = { ...scope, downstream, root: target, rootBehind, forwardReach, skipped, cut };
  const nodes = [];
  const seen = new Set();
  walkQueue([{ record: target, depth: 0, path: [target.meta.id] }], nodes, seen, chainScope);
  if (downstream) {
    for (const id of nextIds(target, true, recordsById)) {
      const child = recordsById.get(id);
      if (child !== undefined && !seen.has(id)) {
        seen.add(id);
        const node = mayBreak(child, chainScope) ? walkNode(child, 1, chainScope, [target.meta.id, id]) : undefined;
        if (node !== undefined && hasBreak(node)) {
          nodes.push(node);
        }
      }
    }
  } else {
    walkWriters(nodes, seen, chainScope);
  }
  const reach = new Set(downstream ? forwardReach() : readsOf(depIdsOf(target), recordsById, skipped));
  reach.delete(target.meta.id);
  const known = [...reach].filter(id => recordsById.has(id));
  const reachedCount = downstream ? ranAfterChange(target.meta, known, chainScope) : undefined;
  const checked = known.filter(id => seen.has(id)).length;
  let truncated;
  if (cut.writers) {
    truncated = { checked, total: known.length, writers: true };
  } else if (checked < known.length) {
    truncated = { checked, total: known.length };
  }
  const created = downstream ? undefined : createdInWindow(target.meta, scope);
  return { downstream, nodes, printed: printOrder(nodes), truncated, created, reachedCount };
}

function breaksOf(nodes) {
  const breaks = [];
  for (const node of nodes) {
    for (const finding of node.findings) {
      if (finding.level === 'break') {
        breaks.push({ entity: node.entity, ...finding });
      }
    }
  }
  return breaks;
}

// True for a live signal that only the server has set.
function onlyServerSets(meta) {
  return (meta.remoteSets ?? 0) > 0 && meta.setCount === meta.remoteSets;
}

// The verdict of a forward walk that found no break.
function forwardVerdict(chain) {
  const { nodes, truncated } = chain;
  const target = nodes[0].entity;
  const dropped = nodes.flatMap(node => node.findings.filter(finding => finding.dropped !== undefined))
    .map(finding => finding.dropped);
  if (target.delta.sets === 0) {
    const { meta } = nodes[0];
    const remote = onlyServerSets(meta);
    return { notSet: target, noop: nodes[0].findings.find(finding => finding.noops !== undefined), dropped, remote };
  }
  // Only readers that ran after the signal last changed got that change. Write numbers order every
  // write and run, so a reader that ran earlier in the same tick is not counted.
  const changeSeq = nodes[0].meta.lastWriteSeq ?? 0;
  const readers = nodes.filter(node => node.depth > 0);
  const pending = readers.filter(node => node.findings.some(finding => finding.pending));
  const reached = readers.filter(node => (
    !pending.includes(node) && node.entity.runCount > 0 && (node.meta.lastRunWriteSeq ?? 0) >= changeSeq
  ));
  return {
    reached: reached.map(node => node.entity),
    reachedCount: Math.max(chain.reachedCount ?? 0, reached.length),
    pending: pending.map(node => node.entity),
    target,
    truncated,
    dropped,
  };
}

// The quiet verdict, with what the leaves say about why nothing changed.
function quietVerdict(nodes, leaves) {
  const noops = [];
  const guards = [];
  const branches = nodes.flatMap(node => node.findings.filter(finding => finding.branch !== undefined))
    .map(finding => finding.branch);
  for (const node of leaves) {
    for (const finding of node.findings) {
      if (finding.noops !== undefined) {
        noops.push({ entity: node.entity, count: finding.noops, when: finding.when });
      }
      if (finding.guard !== undefined) {
        guards.push({ entity: node.entity, ...finding.guard });
      }
    }
  }
  // The effects that set a quiet signal, other than one a guard already names. A stopped one is
  // left out when a live one sets the same signal, since the live one is where to look.
  const setters = nodes.filter(node => node.writer !== undefined);
  const writers = setters.filter(node => (
    !guards.some(guard => guard.writerId === node.entity.id)
    && !(node.entity.stopped && setters.some(other => other.writer.id === node.writer.id && !other.entity.stopped))
  )).map(node => ({
    entity: node.entity,
    signal: node.writer,
    later: setsLater(node.meta, node.writerMeta),
    stop: node.entity.stopped ? stopSiteOf(node.meta) : undefined,
  }));
  // Code outside any run, such as an event handler or a timer, that has set a quiet signal.
  const outside = leaves.filter(node => (node.meta.outsideSets ?? 0) > 0).map(node => {
    const { meta } = node;
    if (meta.lastOutsideOrigin !== undefined) {
      meta.lastOutsideSource = parseSource(stackOf(meta.lastOutsideOrigin));
      meta.lastOutsideOrigin = undefined;
    }
    const { outsideSets: count, lastOutsideSetTick: tick, lastOutsideSource: source } = meta;
    return { entity: node.entity, count, tick, source };
  });
  // A live signal only the server sets waits on the server, not on app code.
  const remote = leaves.every(node => onlyServerSets(node.meta));
  return {
    remote,
    quiet: leaves.slice(0, WHY_NAMES).map(node => node.entity),
    quietMore: Math.max(0, leaves.length - WHY_NAMES),
    derived: leaves.every(node => node.meta.derived === true),
    noops,
    guards,
    branches,
    writers,
    outside,
  };
}

function whyVerdict(chain) {
  const { nodes, downstream, truncated } = chain;
  const breaks = breaksOf(nodes);
  const target = nodes[0].entity;
  // A computed that lost its last reader is asleep, and anything it read before is history until then.
  if (!downstream && target.stale === 'sleeping') {
    return { asleep: target, also: breaks };
  }
  if (breaks.length > 0) {
    return { first: breaks[0], also: breaks.slice(1), truncated };
  }
  if (downstream) {
    return forwardVerdict(chain);
  }
  const pending = nodes.filter(node => node.findings.some(finding => finding.pending));
  if (pending.length > 0) {
    return { waiting: pending.map(node => node.entity), target };
  }
  // A walk cut short cannot say that nothing it reads changed.
  if (truncated !== undefined) {
    return { truncated: true, target, checked: truncated.checked, total: truncated.total, writers: truncated.writers };
  }
  const leaves = nodes.filter(node => node.entity.kind === 'signal' && node.viaWriter !== true);
  if (leaves.length > 0 && leaves.every(isQuiet)) {
    return { ...quietVerdict(nodes, leaves), created: chain.created };
  }
  // A computed on the chain that kept its value, which says why the target had no change to run for.
  const kept = nodes.find(node => node.findings.some(finding => finding.kept === true))?.entity;
  return { ran: target, kept };
}

// The content bindings that rendered the elements a selector matched, when none has a binding.
function renderedByAny(records, elements) {
  const found = new Set();
  for (const element of elements) {
    const record = renderedBy(records, element);
    if (record !== undefined) {
      found.add(record);
    }
  }
  return activeFirst([...found]);
}

// True for a binding on the element that was asked about, as opposed to one inside it.
function isOwnBinding(record, target, as) {
  const element = record.meta.elementRef?.deref();
  if (element === undefined) {
    return false;
  }
  if (as === 'element') {
    return element === target;
  }
  try {
    return as === 'selector' && bindingMatches(record.meta, target);
  } catch {
    return false;
  }
}

function labelTargets(records, target) {
  const exact = records.filter(record => record.meta.label === target);
  if (exact.length > 0) {
    return { as: 'label', records: activeFirst(exact) };
  }
  const selected = selectorTargets(records, target);
  if (selected.records.length > 0) {
    // Bindings only inside the matched elements may have nothing to do with the asked element, so
    // the content binding that rendered it is a candidate too, and ranking puts a break first.
    if (!selected.records.some(record => isOwnBinding(record, target, 'selector'))) {
      const known = new Set(selected.records);
      const rendered = renderedByAny(records, selected.elements).filter(record => !known.has(record));
      if (rendered.length > 0) {
        return { as: 'selector', records: [...rendered, ...selected.records], elements: selected.elements };
      }
    }
    return { as: 'selector', records: selected.records, elements: selected.elements };
  }
  if (selected.matched > 0) {
    const rendered = renderedByAny(records, selected.elements);
    if (rendered.length > 0) {
      return { as: 'selector', records: rendered, rendered: true, elements: selected.elements };
    }
  }
  const needle = target.toLowerCase();
  const partial = records.filter(record => record.meta.label.toLowerCase().includes(needle));
  return { as: 'label', partial: partial.length > 0, records: activeFirst(partial), matchedElements: selected.matched };
}

// A string is a label before it is a selector, so a signal labeled "title" is not mistaken for the
// page's <title> element. Active entities come before stopped ones with the same name.
function whyTargets(all, target) {
  if (typeof target === 'number') {
    return { as: 'id', records: all.filter(candidate => candidate.meta.id === target) };
  }
  // A binding a keyed patch replaced is named only when asked for by id or handle. Its element and
  // its slot now belong to the binding that took its place.
  const records = all.filter(record => !(record.meta.keyedPatched === true && isStopped(record.meta)));
  if (typeof target === 'string') {
    return labelTargets(records, target);
  }
  // An element from toElement() names the bindings on it and inside it, like a selector would.
  if (typeof globalThis.Element === 'function' && target instanceof globalThis.Element) {
    const inside = elementTargets(records, target);
    if (inside.length > 0) {
      const own = inside.some(record => isOwnBinding(record, target, 'element'));
      const rendered = own ? undefined : renderedBy(records, target);
      if (rendered !== undefined && !inside.includes(rendered)) {
        return { as: 'element', records: [rendered, ...inside] };
      }
      return { as: 'element', records: inside };
    }
    const rendered = renderedBy(records, target);
    return { as: 'element', records: rendered === undefined ? [] : [rendered], rendered: rendered !== undefined };
  }
  const meta = metaOf(target);
  return { as: 'handle', records: meta === undefined ? [] : all.filter(record => record.meta === meta) };
}

// Two signals from one line whose modules were loaded with different queries, as a hot reload
// does, are two copies of one module's state. Signals made per row share a query.
function loadedTwice(a, b) {
  return a.sourceQuery !== undefined && b.sourceQuery !== undefined && a.sourceQuery !== b.sourceQuery;
}

// The signals each mapWithKey list reads, by the id of each of its item signals. Only signals are
// kept, since only a signal can be named as set somewhere else, and a list reads every row's
// computed too. Built once per call.
const listIndexes = new WeakMap();

function listSignalsOfItems(records, recordsById) {
  let index = listIndexes.get(records);
  if (index === undefined) {
    index = new Map();
    for (const record of records) {
      const items = record.meta.rows === undefined ? [] : rowItemIds(record.meta);
      if (items.length > 0) {
        const signals = depIdsOf(record).filter(id => recordsById.get(id)?.meta.kind === 'signal');
        for (const id of items) {
          index.set(id, signals);
        }
      }
    }
    listIndexes.set(records, index);
  }
  return index;
}

// The list signals that feed the mapWithKey item signals in a chain. Setting the list is how an item
// changes, so the list is never a signal "set somewhere else".
function listSourcesOf(nodes, scope) {
  const items = nodes.filter(node => node.meta.derived === true).map(node => node.entity.id);
  const sources = new Set();
  if (items.length === 0) {
    return sources;
  }
  const lists = listSignalsOfItems(scope.records, scope.recordsById);
  for (const item of items) {
    for (const id of lists.get(item) ?? []) {
      sources.add(id);
    }
  }
  return sources;
}

// Signals set where this chain does not read, for a chain where nothing changed.
function elsewhereFor(verdict, closure, signals) {
  const outside = signals.filter(entity => !closure.has(entity.id));
  const inWindow = outside.filter(entity => entity.delta.sets > 0);
  const copy = inWindow.find(entity => verdict.quiet.some(leaf => (
    leaf.source !== '' && leaf.source === entity.source && loadedTwice(leaf, entity)
  )));
  // A no-op set explains the quiet chain, an item signal changes only through its list, and a live
  // signal only the server sets waits on the server, so none needs a guess at another signal.
  if (verdict.noops.length > 0 || verdict.derived || verdict.branches.length > 0 || verdict.remote) {
    return { listed: [], beforeWindow: false, copy };
  }
  // A guard explains why its signal kept its value, so only a signal set in the window is worth naming.
  // A writer named in the verdict is where to look, so neither needs a guess at a signal set earlier.
  // A binding made in the window rendered from current values, so a signal set earlier is no lead.
  const named = verdict.guards.length > 0 || verdict.writers.length > 0 || verdict.created !== undefined;
  const fallback = named ? [] : outside;
  const listed = (inWindow.length > 0 ? inWindow : fallback).slice(0, WHY_ALSO);
  return { listed, beforeWindow: inWindow.length === 0, copy };
}

// Many elements from one component share a chain and a verdict. They are told apart by the shape
// of the chain and the verdict text with ids left out. The text is compared rather than the
// verdict object, because the verdict prints values, elements, and warning meanings that only the
// formatter knows how to render.
function chainSignature(result, context) {
  const shape = result.nodes.map(node => `${node.depth}:${node.entity.kind}:${node.entity.source}`).join('|');
  const said = formatWhyVerdict(result, context).join('\n').replace(/#\d+/g, '#');
  return `${shape}|${said}`;
}

// 0 for a chain with a break, 1 for one where something it reads was set or is queued, else 2.
function rankOf(result) {
  const { verdict } = result;
  if (verdict.first !== undefined) {
    return 0;
  }
  const moved = result.nodes.some(node => (
    node.entity.kind === 'signal' && (node.entity.delta.sets > 0 || node.entity.delta.noops > 0)
  ));
  const queued = (verdict.pending?.length ?? 0) > 0 || verdict.waiting !== undefined;
  return moved || queued ? 1 : 2;
}

// Every signal and computed a writer reads, however deep, and what a stopped one read when it
// stopped.
function writerReads(writer, recordsById) {
  if (writer === undefined) {
    return new Set();
  }
  return readsOf([...depIdsOf(writer), ...writer.meta.lastDepIds ?? []], recordsById);
}

// Signals in the chain that an effect's run set last, where the same effect also sets them from a
// callback a run started, and no callback has set them since that run. A loading flag set in the
// run and cleared in a .then() that never came stays set, and every step of the chain ran. The
// latest run must have started async work again, from the same line when known, or nothing is
// pending.
function waitingOnCallback(nodes, recordsById) {
  const found = [];
  for (const node of nodes) {
    const signal = node.meta;
    const tried = node.entity.kind === 'signal' && node.viaWriter !== true ? signal.asyncWrittenBy ?? [] : [];
    for (const writerId of tried) {
      const writer = recordsById.get(writerId)?.meta;
      const runSeq = signal.writerSeqs?.get(writerId);
      const later = signal.asyncWriterSeqs?.get(writerId);
      if (writer !== undefined && !isStopped(writer) && runSeq !== undefined && later !== undefined
        && runSeq > later.writeSeq && (signal.lastWriteSeq ?? 0) === runSeq && found.length < WHY_ALSO
        && asyncStartedInLatestRun(writer, later.origin)) {
        found.push({ signal: node.entity, writer, tick: signal.lastChangeTick, laterTick: later.tick });
      }
    }
  }
  return found;
}

function explainOne(record, scope, signals) {
  const chain = whyChain(record, scope);
  const verdict = whyVerdict(chain);
  if (verdict.ran !== undefined) {
    verdict.waitingOn = waitingOnCallback(chain.nodes, scope.recordsById);
  }
  if (verdict.quiet !== undefined) {
    const skip = listSourcesOf(chain.nodes, scope);
    // What made a guard effect run is why it ran, not a signal this should have read.
    // What a writer reads is what makes it run, so it is not another signal this should have read either.
    // A binding a rerender made in the window rendered from current values, so what made its
    // creator rerender is not one either. A stopped writer reads nothing now, so what it read when
    // it stopped counts.
    const writerIds = [
      ...verdict.guards.map(guard => guard.writerId),
      ...verdict.writers.map(item => item.entity.id),
      ...verdict.created?.creator === undefined ? [] : [verdict.created.creator.id],
      ...verdict.created?.renderer === undefined ? [] : [verdict.created.renderer.id],
    ];
    for (const writerId of writerIds) {
      for (const id of writerReads(scope.recordsById.get(writerId), scope.recordsById)) {
        skip.add(id);
      }
    }
    const candidates = signals.filter(entity => !skip.has(entity.id));
    verdict.elsewhere = elsewhereFor(verdict, readsOf(depIdsOf(record), scope.recordsById), candidates);
  }
  return { ...chain, verdict, alike: [], own: isOwnBinding(record, scope.asked, scope.as) };
}

// A binding to a form control's value, which the summary's write-back check looks for.
function valueBinding(meta) {
  return meta.kind === 'binding' && VALUE_TARGET.test(meta.target ?? '');
}

// True when a signal set in the window has the writes one of the summary's possible async problems
// starts from. Those are two or more untied writes and no other, a write back over a listener's
// value, and a copy in a callback a listener scheduled. A page with none has no race to find, so its
// sets and readers are not described.
function mayRace(meta, after) {
  const held = meta.heldValues?.at(-1);
  const inWindow = (meta.recentSets ?? []).filter(entry => entry.seq > after);
  return (meta.writeBack?.seq ?? 0) > after
    || (held !== undefined && held.writeSeq > after && held.scheduled?.inEvent === true
      && (held.kind === 'untied' || held.kind === 'async'))
    || (inWindow.length >= 2 && inWindow.every(entry => entry.untied === true));
}

// True when an effect writes a signal something reads, so it can be a step of a cycle. Every step of
// a cycle writes what the next step reads.
function mayLoop(meta, recordsById) {
  for (const id of meta.writes ?? []) {
    const written = recordsById.get(id);
    if (written !== undefined && subscriberIds(written.handle).length > 0) {
      return true;
    }
  }
  return false;
}

// The summary's possible async problems and cycles, worked out once per call from the entities they
// need. Those are the signals set in the window, the effects and value bindings that read them, and
// every effect that may loop with what it reads. Sets are left out when none may race.
function summaryLeads(scope) {
  if (scope.leads !== undefined) {
    return scope.leads;
  }
  const { records, recordsById, baseline } = scope;
  const after = baseline.writeSeq;
  const picked = new Map();
  function add(record) {
    if (record !== undefined && !picked.has(record.meta.id)) {
      picked.set(record.meta.id, describeOnce(record, scope));
    }
  }
  const sets = records.filter(({ meta }) => (
    meta.kind === 'signal' && meta.derived !== true && (meta.lastWriteSeq ?? 0) > after
  ));
  const racing = sets.some(({ meta }) => mayRace(meta, after));
  const effects = [];
  for (const record of records) {
    const { meta } = record;
    if (meta.kind === 'effect' && !isStopped(meta) && mayLoop(meta, recordsById)) {
      add(record);
      effects.push(record);
    }
  }
  for (const record of racing ? sets : []) {
    if (deltaOf(record.meta, baseline).sets > 0) {
      add(record);
      for (const id of subscriberIds(record.handle)) {
        const reader = recordsById.get(id);
        if (reader !== undefined && (reader.meta.kind === 'effect' || valueBinding(reader.meta))) {
          add(reader);
        }
      }
    }
  }
  for (const record of effects) {
    for (const id of readsOf(depIdsOf(record), recordsById)) {
      add(recordsById.get(id));
    }
  }
  const metaById = new Map([...picked.keys()].map(id => [id, recordsById.get(id).meta]));
  try {
    scope.leads = leadsFor([...picked.values()], metaById, baseline);
  } catch {
    scope.leads = { races: [], cycles: [] };
  }
  return scope.leads;
}

// The mapWithKey row each row computed belongs to, by the computed's id, as { list, key, item }.
// Built once per call.
const rowIndexes = new WeakMap();

function rowOfInner(id, scope) {
  let index = rowIndexes.get(scope.records);
  if (index === undefined) {
    index = new Map();
    for (const record of scope.records) {
      for (const [key, entry] of record.meta.rows ?? []) {
        const inner = metaOfSignal(entry.inner)?.id;
        if (inner !== undefined) {
          index.set(inner, { list: record, key, item: metaOfSignal(entry.itemSignal) });
        }
      }
    }
    rowIndexes.set(scope.records, index);
  }
  return index.get(id);
}

// A signal on the chain that a mapWithKey row made, where the key of that row now holds another
// record. The state stays with the key, so it moved to the other record. See noteItemIdentity.
function keyMoveOnChain(result, scope) {
  for (const node of result.nodes) {
    const row = node.entity.kind === 'signal' && node.meta.madeBy !== undefined
      ? rowOfInner(node.meta.madeBy, scope)
      : undefined;
    const change = row?.item?.identityChange;
    if (change !== undefined && change.seq > scope.baseline.writeSeq) {
      const owner = describeOnce(row.list, scope);
      return { keyMove: { entity: node.entity, owner, key: row.key, ...change }, entity: node.entity };
    }
  }
  return undefined;
}

// A binding on the chain made by a hydration in the window, on the element whose text the client
// render changed from the server's HTML. See noteHydrated. The element itself is matched, so a
// binding on another element with the same tag is never blamed.
function hydrationOnChain(result, scope) {
  const hydrations = hydrationsSince(scope.baseline);
  if (hydrations.length === 0) {
    return undefined;
  }
  for (const node of result.nodes) {
    const element = node.meta.kind === 'binding' ? node.meta.elementRef?.deref() : undefined;
    const made = node.meta.created?.tick;
    const item = element === undefined
      ? undefined
      : hydrations.findLast(entry => (
        entry.elementRef?.deref() === element && (made === undefined || made >= entry.tick)
      ));
    if (item !== undefined) {
      return { hydration: item, entity: node.entity };
    }
  }
  return undefined;
}

// A signal on the chain set in the same action as a live write the server refused. Its finding is a
// note, so the verdict names it rather than saying all is well. See refusedAlongside.
function refusedOnChain(result) {
  for (const node of result.nodes) {
    const finding = node.findings.find(item => item.refused === true);
    if (finding !== undefined) {
      return { refused: finding, entity: node.entity };
    }
  }
  return undefined;
}

// The summary's possible problems and cycles that involve an entity on a chain with no break, so the
// verdict does not say all is well while the summary lists a lead on the same chain.
function leadsOnChain(result, scope) {
  const ids = new Set(result.nodes.map(node => node.entity.id));
  const { races, cycles } = summaryLeads(scope);
  const found = [keyMoveOnChain(result, scope), hydrationOnChain(result, scope), refusedOnChain(result)]
    .filter(lead => lead !== undefined);
  for (const item of races) {
    const involved = [item.entity, item.from, item.input, item.reader, item.control]
      .filter(entity => entity !== undefined);
    if (involved.some(entity => ids.has(entity.id)) && found.length < WHY_ALSO) {
      found.push({ race: item, entity: involved.find(entity => ids.has(entity.id)) ?? item.entity });
    }
  }
  // One cycle is enough to point at the loop. The summary lists every one.
  for (const cycle of cycles) {
    const step = cycle.steps.find(item => ids.has(item.effect.id) || ids.has(item.via?.id));
    if (step !== undefined && found.length < WHY_ALSO) {
      found.push({ cycle, entity: ids.has(step.via?.id) ? step.via : step.effect });
      break;
    }
  }
  return found;
}

// The signals an app sets. Runtime plumbing, such as list item signals and transport copies, is
// never a candidate for "set somewhere else".
function appSignals(records, scope) {
  return records
    .filter(record => (
      isSignal(record.handle) && record.meta.kind === 'signal' && !isStopped(record.meta)
      && record.meta.derived !== true && record.meta.transportCopy !== true && (record.meta.setCount ?? 0) > 0
    ))
    .map(record => describeOnce(record, scope))
    .filter(entity => !entity.internal && entity.setCount > 0)
    .sort((a, b) => b.lastWriteSeq - a.lastWriteSeq);
}

function notFoundText(target, found) {
  let elements = '';
  if (found.matchedElements === 1) {
    elements = ' It matches 1 element, but it has no binding, and no binding rendered it.';
  } else if (found.matchedElements > 1) {
    elements = ` It matches ${found.matchedElements} elements, but none has a binding, and none was rendered by one.`;
  }
  let named = JSON.stringify(target);
  if (typeof target === 'function') {
    named = 'that function';
  } else if (typeof target === 'object') {
    named = 'that object';
  }
  return `inspect: why found nothing for ${named}.${elements} `
    + 'Pass an id, a label, a signal or effect handle, or in a browser a CSS selector for an element with bindings.';
}

/**
 * Explains up to `matches` targets that match, each as a chain and a verdict. When more match, the
 * ones with a break or a recent change come first.
 * @param {unknown} target An id, a label, a selector, an element, or a handle.
 * @param {number} matches
 * @param {object} baseline
 * @returns {string | { text: string, status: number }}
 */
export function explainWhy(target, matches, baseline) {
  const records = collect();
  const found = whyTargets(records, target);
  const targets = found.records;
  if (targets.length === 0) {
    return inspectFailure(notFoundText(target, found), 404);
  }
  const recordsById = new Map(records.map(record => [record.meta.id, record]));
  const scheduler = _inspectScheduler();
  const scope = {
    baseline,
    recordsById,
    pending: pendingIds(),
    pendingRuns: new Set(scheduler.pending),
    records,
    described: new Map(),
    asked: typeof globalThis.Element === 'function' && target instanceof globalThis.Element ? target : undefined,
    as: found.as,
  };
  // The elements asked about, so a walk through a list goes only into the row that holds them.
  if (found.as === 'selector') {
    scope.asked = target;
    scope.askedElements = found.elements ?? [];
  } else if (found.as === 'element') {
    scope.askedElements = [target];
  }
  let holders;
  scope.askedHolders = function askedHolders() {
    holders ??= holdersOf(scope.askedElements ?? []);
    return holders;
  };
  const signals = appSignals(records, scope);
  const ranked = targets.slice(0, Math.max(matches, WHY_RANKED))
    .map((record, index) => ({ index, result: explainOne(record, scope, signals) }));
  // A chain with a break comes first, then one where something changed, however few matched.
  ranked.sort((a, b) => (
    rankOf(a.result) - rankOf(b.result) || Number(b.result.own) - Number(a.result.own) || a.index - b.index
  ));
  const shown = ranked.slice(0, matches).map(item => item.result);
  for (const result of shown) {
    const { verdict } = result;
    if (verdict.first === undefined && verdict.asleep === undefined && verdict.waiting === undefined) {
      verdict.leads = leadsOnChain(result, scope);
    }
  }
  const context = {
    tick: inspectState.tick,
    window: windowLabel(baseline),
    omitted: targets.length - shown.length,
    // Only the ranked matches are walked, so the rest are counted but not named.
    omittedRefs: ranked.slice(matches).map(item => item.result.nodes[0].entity),
    as: found.as,
    partial: found.partial === true,
    rendered: found.rendered === true,
    target,
  };
  const results = [];
  const bySignature = new Map();
  for (const result of shown) {
    // Print a chain once and name the targets that share it.
    const signature = chainSignature(result, context);
    const earlier = bySignature.get(signature);
    if (earlier === undefined) {
      bySignature.set(signature, result);
      results.push(result);
    } else {
      earlier.alike.push(result.nodes[0].entity);
    }
  }
  return formatWhy(results, context);
}
