// Public entry for `kensington/inspect`. A read-only, text-first view of the reactive
// graph for AI agents and humans debugging from a terminal or test.
//
// Inspection is observational. It reads stored state through `_peek()` and the snapshot
// accessors on Signal, and never calls `.get()` or `.value`. It cannot subscribe, wake a
// sleeping computed, or run pending work.
//
// This module keeps the call forms, their validation, the lookups, and the global. The work
// lives in esm/lib/inspect/.
// - entities.js walks the registry and describes each entity.
// - baseline.js keeps the baselines and checkpoints that change numbers start from.
// - summary.js builds the summary, and page.js compares the page with the state.
// - why.js explains why something does not update.
// - repeat.js runs an action again and again and looks for growth.
// - format.js turns all of it into text or JSON.

import { createCheckpoint, EXPIRED_CHECKPOINT, leakKind, resolveBaseline } from './lib/inspect/baseline.js';
import { startBridgeClient } from './lib/inspect/bridge-client.js';
import {
  activeFirst,
  collect,
  countKinds,
  describe,
  groupEntities,
  isHiddenId,
  LIST_DEPTH,
  matchesKind,
  placeholderRun,
  recentSetsOf,
  refsFor,
  sortValue,
  windowLabel,
  writersOf,
} from './lib/inspect/entities.js';
import {
  BROWSER_HELP,
  formatDetail,
  formatGroups,
  formatListing,
  formatValue,
  jsonOff,
  NODE_HELP,
  SLIM_HELP,
  USAGE,
} from './lib/inspect/format.js';
import { inspectInBrowser, inspectState, inspectStatus, withoutTracking } from './lib/inspect/hook.js';
import { bindingMatches } from './lib/inspect/page.js';
import { REPEAT_BUSY, repeatProblem, repeatRunning, runRepeat } from './lib/inspect/repeat.js';
import {
  DETAIL_OPTIONS,
  errorParts,
  errorText,
  FORMATS,
  GLOBAL_NAME,
  inspectCombinationProblem,
  inspectFailure,
  isErrorObject,
  isSignal,
  jsonError,
  LIMIT_PROBLEM,
  LIST_OPTIONS,
  MAX_WHY_MATCHES,
  metaOf,
  oneOfProblem,
  QUERY_OPTIONS,
  REPEAT_OPTIONS,
  unknownOptions,
  WHY_LIMIT_PROBLEM,
  WHY_OPTIONS,
} from './lib/inspect/shared.js';
import { sourceOf } from './lib/inspect/source.js';
import { replacedOnLine, summarize } from './lib/inspect/summary.js';
import { explainWhy } from './lib/inspect/why.js';
import { _inspectScheduler, _peek } from './lib/reactive/signal.js';

const DEFAULT_LIMIT = 20;
const DETAIL_DEPTH = 4;
const KINDS = ['signal', 'computed', 'effect', 'binding', 'unused'];
const SORTS = ['time'];
const GROUPS = ['source', 'label'];

// The text for an inspect call that threw, with the message of what made it fail. inspect is a
// debugging aid and must never take down the code that called it. A value an app threw is read
// without running its code.
function failedText(action, err) {
  const message = isErrorObject(err) ? errorParts(err).message : undefined;
  return `inspect: failed to ${action}. ${message ?? errorText(err)}`;
}

function detail(records, record, baseline) {
  const entity = describe(record, DETAIL_DEPTH, baseline);
  if (entity.kind === 'signal') {
    entity.recentSets = recentSetsOf(record.meta);
    entity.writers = writersOf(record.meta);
  }
  // The summary's rule, so detail says leak only when the summary would.
  entity.leaked = leakKind(entity, baseline);
  // The same for a first-run error that a later entity from its line has replaced.
  const { lastError } = entity;
  if (lastError?.stoppedBy === true && lastError.stoppedAfter !== true) {
    lastError.replaced = replacedOnLine(entity, records);
  }
  return formatDetail(entity, refsFor(records), windowLabel(baseline));
}

function lookupId(id, baseline) {
  const records = collect();
  const record = records.find(candidate => candidate.meta.id === id);
  if (record === undefined && isHiddenId(id)) {
    return inspectFailure(`inspect: entity ${id} is the runtime's own plumbing, such as a mapWithKey row's item signal, `
      + 'and is left out of every listing.', 404);
  }
  if (record === undefined) {
    return inspectFailure(`inspect: no entity with id ${id}. It may have been garbage collected, or the id is from another process.`, 404);
  }
  return detail(records, record, baseline);
}

function valueMatches(record, needle) {
  const { handle } = record;
  if (!isSignal(handle)) {
    return false;
  }
  return formatValue(_peek(handle).value, LIST_DEPTH).toLowerCase().includes(needle);
}

function lookupQuery(query, limit, baseline) {
  const records = collect();
  const needle = query.toLowerCase();
  let title = `matches for ${JSON.stringify(query)}`;
  // Active entities first, so a stopped copy with the same label never hides the live one.
  let matches = activeFirst(records.filter(record => record.meta.label === query));
  if (matches.length === 0) {
    matches = activeFirst(records.filter(record => (
      record.meta.label.toLowerCase().includes(needle) || sourceOf(record.meta).toLowerCase().includes(needle)
    )));
  }
  if (matches.length === 0) {
    matches = records.filter(record => valueMatches(record, needle));
    title = `${title} in values`;
  }
  if (matches.length === 0) {
    return inspectFailure(`inspect: nothing matches ${JSON.stringify(query)}. A query matches an entity label exactly, `
      + 'else any label or source path that contains it, else the printed value of a signal. '
      + "A signal or computed has a label only when you pass a key, as in signal([], 'todos'), "
      + 'or give a computed or effect a named function.', 404);
  }
  if (matches.length === 1) {
    return detail(records, matches[0], baseline);
  }
  const entities = matches.map(record => describe(record, LIST_DEPTH, baseline));
  return formatListing(`${title}, since ${windowLabel(baseline)}`, entities, limit);
}

// An effect handle carries its meta but not its run function. Find the run in the registry.
function findRun(meta) {
  for (const ref of inspectState.registry) {
    const run = ref.deref();
    if (run !== undefined && run._inspect === meta) {
      return run;
    }
  }
  return placeholderRun(meta);
}

// The text for a tag passed to inspect() or inspect.why(). A tag has no bindings until it renders.
const TAG_TEXT = 'inspect: that is a tag. A tag has no bindings until it renders. Render it with toElement(), then '
  + 'pass the element to inspect.why(element) to explain its bindings.';

// An element or a tag is neither a handle nor options. Its bindings are what inspect.why explains.
function whyPointer(target) {
  if (target._isKensingtonTag === true) {
    return TAG_TEXT;
  }
  if (typeof globalThis.Element === 'function' && target instanceof globalThis.Element) {
    return 'inspect: that is an element. Pass it to inspect.why(element) to explain the bindings on it and inside '
      + "it, or list them with inspect({ selector: '#id' }).";
  }
  return undefined;
}

// A signal, a computed, an effect handle, a mapWithKey handle, or an effect run function.
function isHandle(target) {
  if (isSignal(target) || '_inspect' in target) {
    return true;
  }
  return typeof target.pause === 'function' && typeof target.stop === 'function';
}

function lookupHandle(handle, baseline) {
  const meta = metaOf(handle);
  if (meta === undefined) {
    return 'inspect: this object is not tracked. Only signals, computeds, and effects created while inspect '
      + 'is active are tracked, and effects created during a server render are never started.';
  }
  return detail(collect(), { handle: isSignal(handle) ? handle : findRun(meta), meta }, baseline);
}

function isListLimit(limit) {
  return limit === undefined || (Number.isInteger(limit) && limit >= 0);
}

function validateOptions(options) {
  const { kind, sort, group, selector, format, limit, since } = options;
  // A misspelled or bridge-style key would otherwise fall through to a summary, which also moves
  // the baseline. inspect(57) and inspect('cart') are the in-page forms of id and query.
  const unknown = Object.keys(options).filter(key => !LIST_OPTIONS.includes(key));
  if (unknown.length > 0) {
    const hint = unknown.includes('id') || unknown.includes('query')
      ? '\nPass an id or a query directly, as in inspect(57) or inspect(\'cart\').'
      : '';
    return `inspect: ${unknownOptions(unknown, LIST_OPTIONS)}${hint}`;
  }
  const listProblem = oneOfProblem('format', format, FORMATS)
    ?? oneOfProblem('kind', kind, KINDS)
    ?? oneOfProblem('sort', sort, SORTS)
    ?? oneOfProblem('group', group, GROUPS);
  if (listProblem !== undefined) {
    return `inspect: ${listProblem}`;
  }
  if (!isListLimit(limit)) {
    return `inspect: ${LIMIT_PROBLEM}`;
  }
  if (selector !== undefined) {
    if (typeof selector !== 'string' || selector === '') {
      return 'inspect: selector must be a CSS selector string.';
    }
    if (typeof globalThis.document === 'undefined') {
      return 'inspect: selector needs a browser page. Node has no elements to match.';
    }
  }
  const combination = inspectCombinationProblem({ kind, sort, group, selector, limit, format, since });
  return combination === undefined ? undefined : `inspect: ${combination}`;
}

function listTitle(options, baseline) {
  const { kind, sort, selector } = options;
  let title = kind === undefined ? 'entities' : `${kind}`;
  if (selector !== undefined) {
    title = `bindings matching ${selector}`;
  }
  if (sort !== undefined) {
    title = `${title} by ${sort}`;
  }
  return `${title}, since ${windowLabel(baseline)}`;
}

// A JSON summary call that could not be answered, shaped like a summary with every list empty, as
// while inspect is off, so a check such as data.errors.filter(...) still runs.
function jsonProblem(message) {
  const counts = countKinds(collect());
  const scheduler = _inspectScheduler();
  counts.pending = scheduler.pending.length + scheduler.pendingComputeds.length;
  return jsonOff(message, { tick: inspectState.tick, counts });
}

function list(options) {
  const { since, kind, sort, group, selector, format } = options;
  const problem = validateOptions(options);
  if (problem !== undefined) {
    return inspectFailure(format === 'json' ? jsonProblem(problem) : problem);
  }
  const baseline = resolveBaseline(since);
  if (baseline === undefined) {
    return inspectFailure(format === 'json' ? jsonProblem(EXPIRED_CHECKPOINT) : EXPIRED_CHECKPOINT);
  }
  const limit = options.limit ?? DEFAULT_LIMIT;
  const isSummary = kind === undefined && sort === undefined && group === undefined && selector === undefined;
  if (isSummary) {
    // A summary measured from a checkpoint leaves the rolling baseline where it was.
    return summarize({ limit, asJson: format === 'json', baseline, advance: since === undefined || since === null });
  }
  let records = collect();
  if (selector !== undefined) {
    try {
      records = records.filter(record => record.meta.kind === 'binding' && bindingMatches(record.meta, selector));
    } catch {
      return inspectFailure(`inspect: ${JSON.stringify(selector)} is not a valid CSS selector.`);
    }
  }
  let entities = records
    .map(record => describe(record, LIST_DEPTH, baseline))
    .filter(entity => !entity.stopped && matchesKind(entity, kind));
  if (group !== undefined) {
    return formatGroups(`${kind === undefined ? 'entities' : kind} by ${group}`, groupEntities(entities, group), limit);
  }
  const title = listTitle(options, baseline);
  if (sort !== undefined) {
    entities = entities.filter(entity => entity.kind !== 'signal');
    entities.sort((a, b) => sortValue(b) - sortValue(a));
    if (entities.every(entity => sortValue(entity) === 0)) {
      return `${title}\n  nothing ran in that window.`;
    }
  }
  const note = kind === 'unused'
    ? 'signals that were set but never read, and computeds and effects that read no signals'
    : undefined;
  return formatListing(title, entities, limit, note);
}

// True when the options ask for JSON. Options can be read through a getter that throws, and the
// answer is then text that says so.
function asksForJson(target) {
  return target !== null && typeof target === 'object' && target.format === 'json';
}

const LOOKUP_USAGE = 'Pass a second argument with an entity ID, query string, or handle.';

const EMPTY_QUERY = 'inspect: query is required. '
  + "Use a label, part of a source path, or text from a value, as in inspect('cart').";

// The checkpoint and query limit for a lookup, or the text that describes an invalid option.
function lookupOptions(target, options) {
  if (options === undefined) {
    return { limit: DEFAULT_LIMIT, baseline: inspectState.baseline };
  }
  const query = typeof target === 'string';
  const detailTarget = typeof target === 'number'
    || (target !== null && typeof target === 'object' && isHandle(target));
  if ((!query && !detailTarget) || options === null || typeof options !== 'object') {
    return `inspect: ${LOOKUP_USAGE}`;
  }
  const allowed = query ? QUERY_OPTIONS : DETAIL_OPTIONS;
  const unknown = Object.keys(options).filter(key => !allowed.includes(key));
  if (unknown.length > 0) {
    return `inspect: ${unknownOptions(unknown, allowed)}`;
  }
  const limit = query ? options.limit : undefined;
  if (!isListLimit(limit)) {
    return `inspect: ${LIMIT_PROBLEM}`;
  }
  const baseline = resolveBaseline(options.since);
  return baseline === undefined ? EXPIRED_CHECKPOINT : { limit: limit ?? DEFAULT_LIMIT, baseline };
}

function inspectNow(target, options) {
  const status = inspectStatus();
  let wantsJson;
  let lookup;
  try {
    wantsJson = asksForJson(target);
    lookup = lookupOptions(target, options);
  } catch (err) {
    return inspectFailure(failedText('read the options', err), 500);
  }
  if (status === 'slim') {
    return inspectFailure(wantsJson ? jsonOff(SLIM_HELP) : SLIM_HELP, 503);
  }
  if (status !== 'active') {
    const help = inspectInBrowser() ? BROWSER_HELP : NODE_HELP;
    return inspectFailure(wantsJson ? jsonOff(help) : help, 503);
  }
  try {
    if (typeof lookup === 'string') {
      return inspectFailure(wantsJson ? jsonProblem(lookup) : lookup);
    }
    if (target === undefined) {
      return summarize({ limit: DEFAULT_LIMIT, asJson: false });
    }
    if (typeof target === 'number') {
      return lookupId(target, lookup.baseline);
    }
    // An empty query is contained in every label, so it would list every unlabeled entity.
    if (target === '') {
      return inspectFailure(EMPTY_QUERY);
    }
    if (typeof target === 'string') {
      return lookupQuery(target, lookup.limit, lookup.baseline);
    }
    if (target === null || typeof target !== 'object') {
      return inspectFailure(USAGE);
    }
    const pointer = whyPointer(target);
    if (pointer !== undefined) {
      return pointer;
    }
    if (isHandle(target)) {
      return lookupHandle(target, lookup.baseline);
    }
    return list(target);
  } catch (err) {
    const message = failedText('build the snapshot', err);
    return inspectFailure(wantsJson ? jsonOff(message) : message, 500);
  }
}

function resultText(result) {
  return typeof result === 'string' ? result : result.text;
}

/**
 * Returns a plain-text view of the reactive graph. Always returns a string and never throws.
 *
 * - `inspect()` returns a summary and saves the baseline that later deltas are measured from.
 *   Facts read from the state come first, then a `possible problems` section of heuristic
 *   findings, where each line says what was seen and what may cause it.
 * - `inspect(57)` returns the entity with that id.
 * - `inspect('cart')` returns the entity whose label is exactly `cart`, or else every
 *   entity whose label or source path contains it, or else every signal whose printed
 *   value contains it. `inspect('cart', { limit: 0 })` lists every match.
 * - `inspect(entity)` accepts a signal, computed, effect handle, or mapWithKey handle.
 *   Each lookup accepts `{ since }` as a second argument.
 * - `inspect(element)` and `inspect(tag)` return a note that points to `inspect.why(element)`.
 * - `inspect({ kind, sort, limit })` lists entities. `kind` is `signal`, `computed`,
 *   `effect`, `binding`, or `unused`. `sort` is `time`. `limit`
 *   defaults to 20 and `0` means no limit. Omit it for a JSON summary.
 * - `inspect({ group: 'source' })` counts entities by creation site, or by `'label'`.
 * - `inspect({ selector: '#save' })` lists the bindings whose element matches a CSS
 *   selector. Browser only.
 * - `inspect.why('#total')` walks from an element, computed, or effect back to its
 *   signals and names the first place a change could have stopped.
 * - `inspect({ format: 'json' })` returns the summary as a JSON string.
 *
 * When inspect is not active the return value explains how to turn it on.
 * @param {number | string | object} [target]
 * @param {{ since?: string | null, limit?: number }} [options] For lookups. Only string queries take limit.
 * @returns {string}
 */
export function inspect(target, options) {
  return resultText(withoutTracking(() => inspectNow(target, options)));
}

const WHY_USAGE = 'inspect.why(target, { limit, since }) takes an id, a label, a signal or effect handle, a DOM '
  + `element, or in a browser a CSS selector. limit is how many matches to explain, from 1 to ${MAX_WHY_MATCHES}.`;

// The limit and since of a why call, or the text that says what is wrong with them.
function whyRequest(target, options) {
  if (target._isKensingtonTag === true) {
    return TAG_TEXT;
  }
  const unknown = Object.keys(options).filter(key => !WHY_OPTIONS.includes(key));
  if (unknown.length > 0) {
    return `inspect: ${unknownOptions(unknown, WHY_OPTIONS)}\n${WHY_USAGE}`;
  }
  const { limit = MAX_WHY_MATCHES, since } = options;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_WHY_MATCHES) {
    return `inspect: ${WHY_LIMIT_PROBLEM}\n${WHY_USAGE}`;
  }
  return { limit, since };
}

function whyNow(target, options) {
  if (inspectStatus() !== 'active') {
    return inspectNow();
  }
  if (target === undefined || target === null || target === '') {
    return inspectFailure(`inspect: target is required.\n${WHY_USAGE}`);
  }
  if (options === null || typeof options !== 'object') {
    return inspectFailure(`inspect: options must be an object.\n${WHY_USAGE}`);
  }
  // The target and options can be read through getters, and one that throws is answered as text.
  let request;
  try {
    request = whyRequest(target, options);
  } catch (err) {
    return inspectFailure(failedText('read the options', err), 500);
  }
  if (typeof request === 'string') {
    return inspectFailure(request);
  }
  const baseline = resolveBaseline(request.since);
  if (baseline === undefined) {
    return inspectFailure(EXPIRED_CHECKPOINT);
  }
  try {
    return explainWhy(target, request.limit, baseline);
  } catch (err) {
    return inspectFailure(failedText('explain', err), 500);
  }
}

/**
 * Explains why something does not update. Walks from a binding, computed, or effect back to the
 * signals it reads, or from a signal forward to what reads it, and names the first place a change
 * could have stopped. With no break it says whether the target is asleep, waiting for the next
 * flush, or reads nothing that changed. A walk describes at most 40 steps and says how many it
 * checked when it stops early. `limit` is how many matches to explain, from 1 to 5. When more
 * match, chains with a break come first.
 * @param {number | string | object} target
 * @param {{ limit?: number, since?: string | null }} [options]
 * @returns {string}
 */
inspect.why = function why(target, options = {}) {
  return resultText(withoutTracking(() => whyNow(target, options)));
};

/**
 * Saves the current state and returns a token. Pass it as `since` to measure from this point
 * without moving the rolling baseline. Returns null while inspect is off or when the checkpoint
 * cannot be created. `since` accepts null, so a test that keeps the token still runs.
 * @returns {string | null}
 */
inspect.checkpoint = function checkpoint() {
  if (inspectStatus() !== 'active') {
    return null;
  }
  try {
    return withoutTracking(createCheckpoint);
  } catch {
    return null;
  }
};

// The repeat options as a plain object, each read once, so a getter cannot answer one value to the
// check and another to the run. An unknown key is kept by name, for the check to report.
function repeatSettings(options) {
  const settings = {};
  for (const name of REPEAT_OPTIONS) {
    const value = options[name];
    if (value !== undefined) {
      settings[name] = value;
    }
  }
  for (const key of Object.keys(options)) {
    if (!REPEAT_OPTIONS.includes(key)) {
      settings[key] = true;
    }
  }
  return settings;
}

/**
 * Runs an action once to warm up and then several times, and reports counts that grew on every
 * repeat or in some runs without going down, such as effects, bindings, intervals, or listeners
 * that are added and never removed. Only what something from before the repeat or an element in
 * the page still holds is counted, since plain JS references are invisible to inspect. Only what
 * the action created counts, including callbacks, timers, and effect runs it started. What other
 * code creates during the repeat is listed apart. Only one repeat runs at a time, and a run that
 * never settles ends it after a time limit. Never moves the baseline.
 * @param {function(number): unknown} action
 * @param {{ times?: number, wait?: number, format?: 'text' | 'json' }} [options]
 * @returns {Promise<string>}
 */
inspect.repeat = async function repeat(action, options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    return 'inspect: options must be an object. Use inspect.repeat(action, { times, wait, format }).';
  }
  let settings;
  try {
    settings = repeatSettings(options);
  } catch (err) {
    return failedText('read the options', err);
  }
  const wantsJson = settings.format === 'json';
  if (inspectStatus() !== 'active') {
    const help = inspect();
    return wantsJson ? jsonError(help) : help;
  }
  const problem = repeatRunning() ? REPEAT_BUSY : repeatProblem(action, settings);
  if (problem !== undefined) {
    return wantsJson ? jsonError(`inspect: ${problem}`) : `inspect: ${problem}`;
  }
  try {
    return await runRepeat(action, settings);
  } catch (err) {
    const message = failedText('repeat the action', err);
    return wantsJson ? jsonError(message) : message;
  }
};

export default inspect;

// While active, expose inspect as a global so Playwright, CDP, a browser automation tool,
// or a person at the devtools console can call it without importing anything. It is
// absent when inspect is off. esm/inspect-register.js, the kensington/inspect entry, calls it when
// it loads, so an import kept only for its side effects registers.
export function installInspect() {
  // When inspect was turned on beside the slim build, the global answers with the slim help, so a
  // caller learns why there is nothing to see.
  const status = inspectStatus();
  const wanted = status === 'active' || (status === 'slim' && inspectState.active);
  if (wanted && !Object.hasOwn(globalThis, GLOBAL_NAME)) {
    try {
      Object.defineProperty(globalThis, GLOBAL_NAME, { value: inspect, configurable: true, writable: true });
    } catch {
      // A frozen or proxied global. Importing inspect still works.
    }
  }
  startBridgeClient({
    inspect: (...args) => withoutTracking(() => inspectNow(...args)),
    why: (target, options = {}) => withoutTracking(() => whyNow(target, options)),
    checkpoint: inspect.checkpoint,
  });
}
