// Text and JSON output for kensington/inspect. It receives plain snapshot objects built by the
// analysis modules and returns strings, or for JSON the plain data that is serialized. Nothing in
// this module reads a signal, so formatting can never subscribe, wake, or run reactive work. The
// one thing it changes is an entity that describe() built light. elementText reads that entity's
// element text the first time it is printed and keeps it on the entity. See useElementText.

import {
  className,
  collectionSize,
  dataProperty,
  entityName,
  entityRef,
  errorParts,
  isDerived,
  isProxyValue,
  JSON_VERSION,
  MAX_WRITERS_NAMED,
  plural,
} from './shared.js';

const MAX_STRING = 80;
const MAX_ITEMS = 10;
const MAX_INLINE_VALUE = 100;

export const NODE_HELP = `inspect: not activated in this Node process.

Rerun with KENSINGTON_INSPECT=1 set before the process starts, for example
  KENSINGTON_INSPECT=1 node --test tests/foo-test.js

The variable is read once, when kensington is first imported.
Only signals and effects created after activation are tracked.
inspect comes from its own entry, import { inspect } from 'kensington/inspect'.
Once active, inspect(), inspect.why(target), inspect.checkpoint(), and
await inspect.repeat(action) all work, and npx kensington-inspect can reach the
process. For a bridge on another port, also set KENSINGTON_INSPECT_PORT=N.
While off, inspect.checkpoint() returns null, which inspect({ since }) accepts,
and inspect({ format: 'json' }) returns every section as an empty list.`;

export const BROWSER_HELP = `inspect: not activated in this browser tab.

Activate by reloading with ?__kensington_inspect__=1 in the URL.
It stays on for this tab until you reload with ?__kensington_inspect__=0
or close the tab.

The URL param works on a local host only. That is localhost, 127.0.0.1, [::1],
or a name ending in .localhost or .test. On another host, set
globalThis.__kensington_inspect_allow__ = true before kensington loads.

While off, inspect.checkpoint() returns null, which inspect({ since }) accepts.

Once active, call __kensington_inspect__() from the console or Playwright.
Terminal access, for pages on a local host: run \`npx kensington-inspect\`, then
curl http://127.0.0.1:4001/inspect. For a bridge started with --port N, add
&__kensington_inspect_port__=N to the page URL and curl that port instead.`;

export const SLIM_HELP = `inspect: slim build detected. The inspect hook is not included in this bundle.
Load dist/kensington.js instead of dist/kensington.slim.js, or import from kensington
rather than kensington/dist/slim, to enable inspect.`;

export const USAGE = `inspect: unrecognized argument.
Use inspect(), inspect(57), inspect('cart'), inspect(handle), inspect({ kind, sort, group, selector, limit, format, since }), inspect.why(target), inspect.checkpoint(), or await inspect.repeat(action).`;

const WARNING_MEANINGS = {
  'sync-loop': 'an effect was re-queued over 100 times in one flush, because a write feeds its own read or two effects write each other',
  'async-loop': 'an effect re-entered across more than 500 microtask turns, because a write in an async callback feeds its own read',
  'set-in-effect': 'a signal was read with get() and written in the same run, which loops unless a condition stops the write. A guarded reset or clamp that settles is fine',
  'set-in-computed': 'set() was called inside a computed. Computeds must be pure, so move the write into an effect',
  'effect-in-computed': 'an effect was created inside a computed or mapWithKey callback, so a new one starts on every run and none stop',
  'effect-in-effect': 'an effect was created inside an effect, so a new one starts on every run and none stop',
  'computed-in-effect': 'a computed was created inside an effect, so a new one is made on every run',
  'signal-in-effect': 'a signal was created inside an effect, so state is recreated on every run',
  'out-of-scope-reactive-reference': 'something outside a computed subscribed to a signal that computed owns, which it may stop at any time',
  'duplicate-keyed-signal': 'signal() was called twice with the same key in one computed run, so two items share state',
  'duplicate-keyed-computed': 'computed() was called twice with the same key in one computed run, so two items share state',
  'keyed-signal-initial-mismatch': 'a keyed signal was created again with a different initial value, which is ignored, so every caller with that key shares one signal. Give each its own key, such as one that includes an id',
  'mapwithkey-duplicate-key': 'mapWithKey saw two items with the same key, so the second is skipped',
  'computed-returned-promise': 'a computed returned a Promise, so its value is the Promise. An async function cannot be a computed, and reads after an await are not tracked',
  'mapwithkey-in-reactive': 'mapWithKey was called inside an effect, so its row cache is rebuilt on every run',
  'set-during-ssr': 'set() was called while rendering on the server, which leaks state between requests',
  'set-same-reference': 'set() was given the object it already holds, so nothing was notified. If it was changed in place, set a new object or array',
  'set-type-changed': 'a signal changed type, such as a number id set to a string, so === comparisons against the old type fail',
  'computed-mutated-value': 'a computed returned the same array or object as last time with different contents, so nothing updated. Return a new array or object on every run, for example with filter() or [...list].sort(), rather than reusing or mutating one',
  'superseded-async-write': 'a callback from an older run set this after its effect ran again, so the value is for an older input. Ignore results from older runs',
  'live-write-rejected': 'the server refused a live write and put its value back. Local state changed on the assumption that it would succeed is now out of step',
  'dropped-dependency': 'reran after a signal changed but did not read it, so it stopped updating. A value cached outside the callback is the usual cause',
};

function truncate(text, max) {
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

// What may follow a sentence break. That is a capital letter or an entity name such as effect#3.
const SENTENCE_START = /^(?:[A-Z]|[a-z][\w-]*#\d)/;

/**
 * Splits prose into its sentences, so a finding that packs several prints one per line. A break
 * falls at a period and one space before a new sentence, never inside double quotes, so a quoted
 * value stays whole. With more than one sentence, the last one ends with a period too.
 * @param {string} text
 * @returns {string[]}
 */
function sentences(text) {
  const parts = [];
  let start = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"' && text[i - 1] !== '\\') {
      quoted = !quoted;
    } else if (!quoted && text[i] === '.' && text[i + 1] === ' ' && SENTENCE_START.test(text.slice(i + 2, i + 40))) {
      parts.push(text.slice(start, i + 1));
      start = i + 2;
    }
  }
  parts.push(text.slice(start));
  if (parts.length > 1 && !/[.?!]$/.test(parts[parts.length - 1])) {
    parts[parts.length - 1] += '.';
  }
  return parts;
}

// The sentences of prose, the last one ending with a period even when it is the only one.
function fullSentences(text) {
  const said = sentences(text);
  if (!/[.?!]$/.test(said[said.length - 1])) {
    said[said.length - 1] += '.';
  }
  return said;
}

// A finding as lines. The first starts at indent and each later sentence is two spaces further in.
function proseLines(text, indent) {
  return sentences(text).map((part, index) => `${index === 0 ? indent : `${indent}  `}${part}`);
}

// A paragraph as lines, one sentence each, all at the same indent.
function paragraphLines(text, indent) {
  return sentences(text).map(part => `${indent}${part}`);
}

// Text with its first letter capitalized, for a sentence that now starts a line. A first word that
// names code, such as mapWithKey or set(), keeps its case.
function capitalized(text) {
  return /^[a-z]+\b(?![(#])/.test(text) ? `${text.charAt(0).toUpperCase()}${text.slice(1)}` : text;
}

// How a prose sentence names a tick. JSON text fields keep the form they were published with.
function inTick(tick, json) {
  return json ? `(tick ${tick})` : `in tick ${tick}`;
}

// The getter a built-in class defines on its prototype, or undefined when the class is missing or is
// a shim that defines the property some other way. Read once at load, so the app cannot replace it.
function builtInGetter(Klass, key) {
  try {
    return Object.getOwnPropertyDescriptor(Klass.prototype, key)?.get;
  } catch {
    return undefined;
  }
}

// Built-in methods and accessors, captured at load, so a subclass or an own property that
// overrides one never runs while inspect reads a value.
const dateTime = Date.prototype.getTime;
const dateText = Date.prototype.toISOString;
const typedArrayProto = Object.getPrototypeOf(Uint8Array.prototype);
const typedByteLength = Object.getOwnPropertyDescriptor(typedArrayProto, 'byteLength').get;
const typedTag = Object.getOwnPropertyDescriptor(typedArrayProto, Symbol.toStringTag).get;
const viewByteLength = Object.getOwnPropertyDescriptor(DataView.prototype, 'byteLength').get;
const bufferByteLength = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength').get;
// A shim for Blob, as some test setups install, may define size on each instance or have no
// prototype at all. Such a Blob is then shown as a plain object.
const blobSize = builtInGetter(globalThis.Blob, 'size');

// Calls a captured built-in on a value. An object that only borrows the prototype makes it throw,
// so that gives undefined.
function builtIn(method, value) {
  try {
    return method.call(value);
  } catch {
    return undefined;
  }
}

function describeDate(value) {
  const time = builtIn(dateTime, value);
  if (time === undefined) {
    return `[${className(value) ?? 'Date'}]`;
  }
  return Number.isNaN(time) ? '[Date invalid]' : builtIn(dateText, value);
}

function describeError(value) {
  const { name, message } = errorParts(value);
  return message === undefined ? `[${name}]` : `[${name}: ${truncate(message, MAX_STRING)}]`;
}

// A typed array, DataView, ArrayBuffer, or Blob as its class and its size in bytes.
function describeBytes(value, name, sizeOf) {
  const size = builtIn(sizeOf, value);
  return size === undefined ? `[${name}]` : `[${name}(${size})]`;
}

function describeObjectTag(value) {
  if (dataProperty(value, '_isKensingtonSignal') === true) {
    const meta = dataProperty(value, '_inspectMeta');
    const id = typeof meta === 'function' ? meta.call(value)?.id : undefined;
    return id === undefined ? '[Signal]' : `[Signal#${id}]`;
  }
  if (dataProperty(value, '_isKensingtonTag') === true) {
    return '[Tag]';
  }
  if (value instanceof Date) {
    return describeDate(value);
  }
  if (value instanceof Error) {
    return describeError(value);
  }
  if (ArrayBuffer.isView(value)) {
    if (value instanceof DataView) {
      return describeBytes(value, className(value) ?? 'DataView', viewByteLength);
    }
    return describeBytes(value, className(value) ?? builtIn(typedTag, value) ?? 'TypedArray', typedByteLength);
  }
  if (value instanceof ArrayBuffer) {
    return describeBytes(value, 'ArrayBuffer', bufferByteLength);
  }
  if (blobSize !== undefined && value instanceof Blob) {
    return describeBytes(value, className(value) ?? 'Blob', blobSize);
  }
  const nodeName = typeof Node !== 'undefined' && value instanceof Node
    ? Object.getOwnPropertyDescriptor(Node.prototype, 'nodeName')?.get?.call(value)
    : dataProperty(value, 'nodeName');
  if (typeof nodeName === 'string'
    && (typeof Node !== 'undefined' && value instanceof Node || typeof dataProperty(value, 'nodeType') === 'number')) {
    return `[Node ${nodeName.toLowerCase()}]`;
  }
  if (value instanceof WeakMap) {
    return `[${className(value) ?? 'WeakMap'}]`;
  }
  if (value instanceof WeakSet) {
    return `[${className(value) ?? 'WeakSet'}]`;
  }
  if (value instanceof Promise) {
    return `[${className(value) ?? 'Promise'}]`;
  }
  return null;
}

// formatArray, formatObject, and formatNested recurse into each other.
/* eslint-disable no-use-before-define */
function formatArray(value, depth, seen) {
  if (depth <= 0) {
    return `[Array(${value.length})]`;
  }
  const parts = [];
  const shown = Math.min(value.length, MAX_ITEMS);
  for (let i = 0; i < shown; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, i);
    parts.push(descriptor?.get === undefined ? formatNested(descriptor?.value, depth - 1, seen) : '[getter]');
  }
  if (value.length > shown) {
    parts.push(`...${value.length - shown} more`);
  }
  return `[${parts.join(', ')}]`;
}

function formatCollection(value, depth, seen) {
  const size = collectionSize(value);
  const name = `${value instanceof Map ? 'Map' : 'Set'}(${size})`;
  if (depth <= 0) {
    return `[${name}]`;
  }
  const parts = [];
  const entries = value instanceof Map ? Map.prototype.entries.call(value) : Set.prototype.values.call(value);
  for (const entry of entries) {
    if (parts.length === MAX_ITEMS) {
      break;
    }
    parts.push(value instanceof Map
      ? `${formatNested(entry[0], depth - 1, seen)} => ${formatNested(entry[1], depth - 1, seen)}`
      : formatNested(entry, depth - 1, seen));
  }
  if (size > parts.length) {
    parts.push(`...${size - parts.length} more`);
  }
  return `${name} { ${parts.join(', ')} }`;
}

function formatObject(value, depth, seen) {
  if (depth <= 0) {
    return '{...}';
  }
  const keys = Object.keys(value);
  const parts = [];
  let shown = 0;
  for (const key of keys) {
    if (shown === MAX_ITEMS) {
      break;
    }
    // Getters can run arbitrary code, including reactive reads. Never invoke one.
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || descriptor.get !== undefined) {
      continue;
    }
    parts.push(`${key}: ${formatNested(descriptor.value, depth - 1, seen)}`);
    shown++;
  }
  if (keys.length > shown) {
    parts.push(`...${keys.length - shown} more`);
  }
  return `{ ${parts.join(', ')} }`;
}
/* eslint-enable no-use-before-define */

function formatNested(value, depth, seen) {
  if (value === null || value === undefined || typeof value === 'boolean' || typeof value === 'number') {
    return String(value);
  }
  if (typeof value === 'string') {
    return JSON.stringify(truncate(value, MAX_STRING));
  }
  if (typeof value === 'bigint') {
    return `${value}n`;
  }
  if (typeof value === 'symbol') {
    return value.toString();
  }
  // Every read of a Proxy can run app code or throw, so it is named only.
  if (isProxyValue(value)) {
    return '[Proxy]';
  }
  if (typeof value === 'function') {
    return `[Function ${dataProperty(value, 'name') || 'anonymous'}]`;
  }
  const tagged = describeObjectTag(value);
  if (tagged !== null) {
    return tagged;
  }
  if (seen.has(value)) {
    return '[Cycle]';
  }
  seen.add(value);
  let text;
  if (Array.isArray(value)) {
    text = formatArray(value, depth, seen);
  } else if (value instanceof Set || value instanceof Map) {
    text = formatCollection(value, depth, seen);
  } else {
    text = formatObject(value, depth, seen);
  }
  seen.delete(value);
  return text;
}

/**
 * Renders a value as bounded text. Never calls toJSON, getters, or signal reads.
 * @param {unknown} value
 * @param {number} depth How many levels of arrays and objects to expand.
 * @returns {string}
 */
export function formatValue(value, depth) {
  try {
    return formatNested(value, depth, new Set());
  } catch {
    return '[Unreadable]';
  }
}

function formatMs(ms) {
  if (ms >= 10) {
    return `${Math.round(ms)}ms`;
  }
  return `${Math.round(ms * 100) / 100}ms`;
}

function withDelta(total, delta) {
  return delta === undefined || delta === 0 ? String(total) : `${total}(+${delta})`;
}

function withTimeDelta(total, delta) {
  const base = formatMs(total);
  return delta === undefined || delta < 0.005 ? base : `${base}(+${formatMs(delta)})`;
}

// How an element is described, from entities.js, which imports this module, so the two do not
// import each other. See useElementText.
let describeElementOf;

/**
 * Sets how elementText describes an element that describe() left for later.
 * @param {(meta: object) => string | undefined} describeElement
 */
export function useElementText(describeElement) {
  describeElementOf = describeElement;
}

// The element text of an entity, read the first time it is asked for when describe() left it out.
function elementText(entity) {
  if (entity.element === undefined && entity.elementMeta !== undefined && describeElementOf !== undefined) {
    entity.element = describeElementOf(entity.elementMeta);
    entity.elementMeta = undefined;
  }
  return entity.element;
}

function heading(entity) {
  const parts = [entityRef(entity)];
  if (entity.label !== '') {
    parts.push(`"${entity.label}"`);
  }
  const element = elementText(entity);
  if (element !== undefined) {
    parts.push(element);
  }
  if (entity.source !== '') {
    parts.push(entity.source);
  }
  return parts.join(' ');
}

function runFields(entity) {
  const fields = [`runs=${withDelta(entity.runCount, entity.delta.runs)}`];
  fields.push(`time=${withTimeDelta(entity.timeTotal, entity.delta.time)}`, `maxRun=${formatMs(entity.timeMax)}`);
  return fields;
}

function isSignalLike(entity) {
  return entity.kind === 'signal' || isDerived(entity.kind);
}

function listingFields(entity) {
  const fields = [];
  if (isSignalLike(entity)) {
    fields.push(`value=${truncate(entity.value, MAX_INLINE_VALUE)}`);
    if (entity.stale !== false) {
      fields.push(`stale=${entity.stale}`);
    }
    fields.push(`subs=${entity.subIds.length}`);
  }
  if (entity.kind === 'signal') {
    fields.push(`sets=${withDelta(entity.setCount, entity.delta.sets)}`);
    if (entity.remoteSets > 0) {
      fields.push(`remote=${entity.remoteSets}`);
    }
    if (entity.noopSets > 0) {
      fields.push(`noopSets=${entity.noopSets}`);
    }
    if (entity.fanout > 0) {
      fields.push(`fanout=${entity.fanout}`);
    }
  } else {
    if (!isDerived(entity.kind)) {
      fields.push(`state=${entity.state}`);
    }
    fields.push(`deps=${entity.depIds.length}`, ...runFields(entity));
    if (isDerived(entity.kind) && entity.runCount > 1) {
      fields.push(`wastedReruns=${entity.sameValueRuns}/${entity.runCount - 1}`);
    }
  }
  if (entity.stopped && !entity.collected) {
    fields.push('stopped');
  }
  if (entity.internal) {
    fields.push('internal');
  }
  if (entity.untrackedReads > 0) {
    fields.push(`untrackedReads=${entity.untrackedReads}`);
  }
  if (entity.reads !== undefined) {
    fields.push(`reads=${entity.reads.ref}(deps=${entity.reads.deps}${entity.reads.source === '' ? '' : `, ${entity.reads.source}`})`);
  }
  if (entity.burst !== undefined) {
    fields.push('runaway');
  }
  if (entity.lastError !== undefined) {
    const name = entity.lastError.resolved ? 'resolvedError' : 'error';
    fields.push(`${name}=${JSON.stringify(truncate(entity.lastError.message, MAX_STRING))}`);
  }
  return fields;
}

function formatLine(entity) {
  return `${heading(entity)}  ${listingFields(entity).join(' ')}`;
}

const MAX_SET_VALUE = 40;

// One write. The number orders writes across every signal, so it shows which came last.
function setEntryText(entry) {
  const where = entry.source === '' ? '' : ` by ${entry.source}`;
  return `write ${entry.seq} ${truncate(entry.value, MAX_SET_VALUE)}${where}`;
}

const MAX_REFS = 20;
// How deep a why chain indents. A deeper step is printed at this depth with its depth named.
const WHY_INDENT = 8;
// How many entities the why also line names.
const MAX_ALSO = 3;

// An entity id as its name, or as `entity <id>` when the refs do not hold it.
function refOf(id, refs) {
  return refs.get(id) ?? `entity ${id}`;
}

// A hot signal can have thousands of subscribers. Past the cap the list says how many it left out.
function refList(ids, refs) {
  if (ids.length === 0) {
    return 'none';
  }
  const shown = ids.slice(0, MAX_REFS).map(id => refOf(id, refs)).join(', ');
  return ids.length > MAX_REFS ? `${shown}, and ${ids.length - MAX_REFS} more` : shown;
}

function burstText(burst) {
  const verb = burst.kind === 'sets' ? 'was set' : 'ran';
  return `${verb} in bursts of ${burst.batch} or more per second, about ${burst.perSecond} per second, ${burst.secondsAgo}s ago`;
}

const WRITER_KIND_TEXT = {
  event: 'from listeners',
  untied: 'after an await or in a timer',
  async: 'from callbacks a run started',
  run: 'from effects or computeds',
  remote: 'from the server',
};

// Every kind of writer and its lines, as "n8.js:16:5 from listeners (11 writes)". Counts are for
// the signal's life.
function writersText(writers) {
  return writers.map(writer => {
    const lines = writer.sources.length === 0 ? '' : `${writer.sources.join(', ')} `;
    return `${lines}${WRITER_KIND_TEXT[writer.kind]} (${plural(writer.count, 'write')})`;
  }).join(', ');
}

// What a binding on an element that is not on the page means, as why says it. A summary calls it a
// leak at once when it was on the page at the last summary, and otherwise once two summaries in a row
// saw it off the page.
export const DETACHED_TEXT = 'bound to an element that is not on the page. That is normal for an element from '
  + 'toElement() before it is appended. If the element you are looking at is on the page, it may be a different '
  + 'one, such as one from a later render';

// When and where an effect or computed was stopped, as a clause after "stopped".
export function stopSiteText(stop) {
  if (stop === undefined) {
    return '';
  }
  const where = stop.source === '' ? '' : `, from ${stop.source}`;
  return ` in tick ${stop.tick}${where}`;
}

// Who stopped reading a set-but-unread signal, when the summary can tell.
const HIDDEN_VIEW_TEXT = 'That is normal for data that only a hidden view, such as a closed tab or panel, reads';

function lostReaderText(lost) {
  if (lost?.type === 'dropped' && lost.branch === true) {
    return `${entityName(lost.reader)} stopped reading it on its latest run, after ${entityName(lost.cause)} changed, `
      + `and still reads that signal, so it took another branch. ${HIDDEN_VIEW_TEXT}`;
  }
  if (lost?.type === 'dropped' && lost.stillReads === true) {
    return `${entityName(lost.reader)} stopped reading it on its latest run, after ${entityName(lost.cause)} changed, `
      + 'and still reads that signal. If it reads this one only on some branches, such as for one step or mode, '
      + 'this is expected. Otherwise a value cached outside the callback, such as in a module variable, never '
      + 'updates. Read the signal with .get() on every run rather than caching it';
  }
  if (lost?.type === 'dropped') {
    const after = lost.cause === undefined ? '' : `, after ${entityName(lost.cause)} changed`;
    return `${entityName(lost.reader)} stopped reading it on its latest run${after}, and has not run since. `
      + 'A branch can cause this, or a value cached outside the callback, such as in a module variable, which '
      + 'then never updates. Read the signal with .get() on every run rather than caching it';
  }
  if (lost?.type === 'stopped' && lost.reader.lastError?.stoppedBy === true) {
    return `${entityName(lost.reader)}, which read it, was stopped when its first run threw. That error is listed `
      + 'under errors. A stopped effect never reads it again, so fix that error first';
  }
  if (lost?.type === 'stopped') {
    return `${entityName(lost.reader)}, which read it, was stopped${stopSiteText(lost.reader.stop)}. If it should `
      + 'still follow this signal, check why it was stopped';
  }
  return `What read it was stopped, paused, or reads it only on another branch. ${HIDDEN_VIEW_TEXT}`;
}

// A signal still written after the binding that showed it left the page, with its copies from the
// same line and writer folded into one line, since one loop per mount makes one each.
function stillWrittenText(entity, copies) {
  const { writer, rate } = entity.lostReader;
  const often = rate === undefined || rate < 1 ? '' : ` about ${Math.round(rate)} per second`;
  const by = writer === '' ? '' : ` by ${writer}`;
  const folded = copies > 1 ? ` (${copies} copies from one line)` : '';
  return `${heading(entity)}  still set${often}${by} after ${entityName(entity.lostReader.reader)}, which showed it, `
    + `stopped when its element left the page${folded}. A requestAnimationFrame or timer loop keeps running. `
    + 'Stop it in addDisconnectedCallback, with cancelAnimationFrame or clearInterval.';
}

function unreadLines(unread, window) {
  const groups = new Map();
  const lines = [];
  for (const entity of unread) {
    if (entity.lostReader?.type !== 'leftPage') {
      lines.push(`${heading(entity)}  set ${plural(entity.delta.unread, 'time')} since ${window} while nothing was `
        + `subscribed to it. ${lostReaderText(entity.lostReader)}`);
      continue;
    }
    const key = `${entity.source} ${entity.lostReader.writer}`;
    const group = groups.get(key);
    if (group === undefined) {
      const entry = { entity, copies: 1 };
      groups.set(key, entry);
      lines.push(entry);
    } else {
      group.copies++;
    }
  }
  return lines.map(line => (typeof line === 'string' ? line : stillWrittenText(line.entity, line.copies)));
}

/**
 * Multi-line snapshot of one entity.
 * @param {object} entity Snapshot built by entities.js.
 * @param {Map<number, string>} refs Entity id to its name.
 * @param {string} windowLabel Names the baseline the change lines are measured from.
 * @returns {string}
 */
export function formatDetail(entity, refs, windowLabel) {
  const lines = [heading(entity)];
  if (isSignalLike(entity)) {
    lines.push(`  value  ${entity.value}`);
    if (entity.stale === 'sleeping') {
      lines.push('  stale  sleeping, value may be out of date');
    } else if (entity.stale === 'pending') {
      lines.push('  stale  update pending, value may be out of date');
    }
    lines.push(`  subscribers (${entity.subIds.length})  ${refList(entity.subIds, refs)}`);
  }
  if (entity.kind === 'signal') {
    const remote = entity.remoteSets > 0 ? ` remote=${entity.remoteSets}` : '';
    lines.push(`  sets=${entity.setCount}${remote} everSubscribed=${entity.everSubscribed}`);
    if (entity.noopSets > 0) {
      lines.push(`  noopSets=${entity.noopSets} (set() was called with the value it already held, so nothing ran)`);
    }
    if (entity.writers !== undefined && entity.writers.length > 0) {
      lines.push(`  writers  ${writersText(entity.writers)}`);
    }
    if (entity.recentSets !== undefined && entity.recentSets.length > 0) {
      lines.push('  recent sets, oldest first');
      for (const entry of entity.recentSets) {
        lines.push(`    ${setEntryText(entry)}  tick=${entry.tick}`);
      }
    }
  } else {
    if (!isDerived(entity.kind)) {
      lines.push(`  state  ${entity.state}`);
    }
    lines.push(`  deps (${entity.depIds.length})  ${refList(entity.depIds, refs)}`);
    const stats = [`runs=${entity.runCount}`, `time=${formatMs(entity.timeTotal)}`, `maxRun=${formatMs(entity.timeMax)}`];
    if (isDerived(entity.kind) && entity.runCount > 1) {
      stats.push(`wastedReruns=${entity.sameValueRuns}/${entity.runCount - 1}`);
    }
    lines.push(`  ${stats.join(' ')}`);
  }
  const since = entity.kind === 'signal'
    ? `sets=+${entity.delta.sets} fanout=${entity.fanout}`
    : `runs=+${entity.delta.runs} time=+${formatMs(entity.delta.time)}`;
  lines.push(`  since ${windowLabel}  ${since}`);
  if (entity.burst !== undefined) {
    lines.push(`  runaway  ${burstText(entity.burst)}`);
    if (entity.burst.frames.length > 0) {
      lines.push('  latest setter, captured during the burst');
      for (const frame of entity.burst.frames) {
        lines.push(`    ${frame}`);
      }
    }
  }
  if (entity.stopped) {
    lines.push(`  stopped${stopSiteText(entity.stop)}`);
    if ((entity.stopReads?.length ?? 0) > 0) {
      lines.push(`  read before it stopped  ${refList(entity.stopReads, refs)}`);
    }
  }
  if (entity.internal && entity.element !== undefined) {
    lines.push('  internal  owned by its element, and stopped when the element leaves the page');
  } else if (entity.internal) {
    lines.push('  internal  created by the kensington runtime');
  }
  if (entity.detachedButActive) {
    if (entity.leaked === 'detached') {
      lines.push('  leak  its element is not on the page, and the last summary saw it off the page and still '
        + 'subscribed too');
    } else if (entity.leaked === 'left') {
      lines.push('  leak  its element was on the page at the last summary, has left it, and it is still subscribed');
    } else {
      lines.push(...proseLines(`detached  ${DETACHED_TEXT}`, '  '));
    }
  }
  if (entity.owner !== undefined) {
    const stopped = entity.owner.stopped ? ', which has stopped' : '';
    lines.push(`  created inside ${entityName(entity.owner)}${stopped}`);
  }
  if (entity.writes !== undefined && entity.writes.length > 0) {
    lines.push(`  writes  ${entity.writes.map(id => refOf(id, refs)).join(', ')}`);
  }
  if (entity.untrackedReads > 0) {
    lines.push(`  untrackedReads=${entity.untrackedReads} (.value inside this run does not subscribe to what it reads)`);
  }
  if (entity.reads !== undefined) {
    lines.push(`  reads  ${entity.reads.ref}${entity.reads.source === '' ? '' : ` ${entity.reads.source}`} (deps=${entity.reads.deps})`);
  }
  if (entity.lastError !== undefined) {
    // An error from a run that is no longer the latest is history.
    let old = entity.lastError.resolved ? ', it has run again since, so this is not the current state' : '';
    if (entity.lastError.replaced === true) {
      old = `, its first run threw, but a later ${entity.kind} from the same line has run cleanly, so this is history`;
    } else if (entity.lastError.stoppedBy === true && entity.lastError.stoppedAfter !== true) {
      old = ', its first run threw, so it never ran and is stopped';
    }
    lines.push(`  last error  ${entity.lastError.message}  tick=${entity.lastError.tick}`);
    if (old !== '') {
      lines.push(`    ${capitalized(old.slice(2))}.`);
    }
    for (const frame of (entity.lastError.stack ?? '').split('\n').slice(1, 6)) {
      lines.push(`    ${frame.trim()}`);
    }
    if (entity.lastError.thrownBy !== undefined) {
      const { thrownBy } = entity.lastError;
      const thrower = refs.get(thrownBy.id) ?? entityName(thrownBy);
      lines.push(`  thrown by ${thrower}, which this let through`);
    }
  }
  if (entity.rows !== undefined) {
    lines.push(`  mapWithKey rows (${entity.rows.length})`);

    for (const row of entity.rows) {
      lines.push(`    key=${row.key} mapFnRunCount=${row.mapFnRunCount} lastRunTick=${row.lastRunTick} `
        + `innerDeps=[${row.innerDepIds.map(id => refOf(id, refs)).join(', ')}]`);
    }
  }
  return lines.join('\n');
}

function limited(items, limit) {
  if (limit === 0 || items.length <= limit) {
    return { shown: items, omitted: 0 };
  }
  return { shown: items.slice(0, limit), omitted: items.length - limit };
}

function omittedLine(omitted) {
  return `  ${omitted} more omitted. Pass { limit: 0 } for all.`;
}

/**
 * One entity per line under a title.
 * @param {string} title
 * @param {object[]} entities
 * @param {number} limit 0 means no limit.
 * @param {string} [note] One line that explains what the listing selects.
 * @returns {string}
 */
export function formatListing(title, entities, limit, note) {
  const { shown, omitted } = limited(entities, limit);
  const lines = [`${title} (${entities.length})`];
  if (note !== undefined) {
    lines.push(`  ${note}`);
  }
  for (const entity of shown) {
    lines.push(`  ${formatLine(entity)}`);
  }
  if (omitted > 0) {
    lines.push(omittedLine(omitted));
  }
  return lines.join('\n');
}

// One group of entities as its count, its mix of kinds, and its key.
function groupLine(group) {
  return `${String(group.count).padStart(5)}  ${group.mix}  ${group.key}`;
}

/**
 * Entity counts grouped by source location or label.
 * @param {string} title
 * @param {{ key: string, count: number, mix: string }[]} groups
 * @param {number} limit 0 means no limit.
 * @returns {string}
 */
export function formatGroups(title, groups, limit) {
  const { shown, omitted } = limited(groups, limit);
  const lines = [`${title} (${groups.length})`];
  for (const group of shown) {
    lines.push(`  ${groupLine(group)}`);
  }
  if (omitted > 0) {
    lines.push(omittedLine(omitted));
  }
  return lines.join('\n');
}

// A section of the summary. A row is a string, whose sentences go on lines of their own, or a list
// of lines already split, whose first line holds the heading and the rest are indented under it.
function section(lines, title, rows, limit) {
  if (rows.length === 0) {
    return;
  }
  const { shown, omitted } = limited(rows, limit);
  lines.push('', title);
  for (const row of shown) {
    if (Array.isArray(row)) {
      lines.push(...row.map((line, index) => (index === 0 ? `  ${line}` : `    ${line}`)));
    } else {
      lines.push(...proseLines(row, '  '));
    }
  }
  if (omitted > 0) {
    lines.push(omittedLine(omitted));
  }
}

function sinceLine(summary) {
  const parts = [];
  for (const kind of Object.keys(summary.counts)) {
    const before = summary.previousCounts[kind];
    const now = summary.counts[kind];
    if (before !== now) {
      const diff = now - before;
      parts.push(`${kind}=${now}(${diff > 0 ? '+' : ''}${diff})`);
    }
  }
  if (summary.runsSince > 0) {
    parts.push(`runs=+${summary.runsSince}`);
  }
  if (summary.setsSince > 0) {
    parts.push(`sets=+${summary.setsSince}`);
  }
  if (summary.noopSetsSince > 0) {
    parts.push(`noopSets=+${summary.noopSetsSince}`);
  }
  return `since ${summary.window}  ${parts.length === 0 ? 'no changes' : parts.join(' ')}`;
}

// Every number on a hot line covers the same window, so runs and wasted agree. Hot lists only
// effects and computeds.
function hotLine(entity) {
  const fields = [`runs=${entity.delta.runs}`, `time=${formatMs(entity.delta.time)}`];
  if (isDerived(entity.kind) && entity.delta.runs > 1) {
    fields.push(`wastedReruns=${entity.delta.same}/${entity.delta.runs}`);
  }
  // One that ran in the window and then stopped still took that time.
  const stopped = entity.stopped ? '  now stopped' : '';
  return `${heading(entity)}  ${fields.join(' ')}${stopped}`;
}

function formatRate(rate) {
  return rate >= 10 ? String(Math.round(rate)) : String(Math.round(rate * 10) / 10);
}

// The writes in the window, then any kept from before it, marked as earlier, each list on a line.
function setsLine(item, window) {
  const times = plural(item.count, 'time');
  const rate = item.rate === undefined || item.count < 2 ? '' : ` (about ${formatRate(item.rate)} per second)`;
  const inWindow = item.recent.filter(entry => !entry.earlier);
  const earlier = item.recent.filter(entry => entry.earlier);
  const lines = [`${heading(item.entity)}  set ${times}${rate}`];
  if (inWindow.length > 0) {
    lines.push(`last ${inWindow.length}  ${inWindow.map(setEntryText).join(', ')}`);
  }
  if (earlier.length > 0) {
    lines.push(`earlier, before ${window}  ${earlier.map(setEntryText).join(', ')}`);
  }
  if ((item.writers ?? []).length > 0) {
    lines.push(`writers since load  ${writersText(item.writers)}`);
  }
  return lines;
}

function sourcesText(sources) {
  return sources.length === 0 ? '' : `, by ${sources.join(', ')}`;
}

// The part of a warning's own text that the short meaning leaves out, such as the key that collided.
// The details come from fields recorded with the warning, never from parsing its message, so a
// key or value with quotes or parentheses cannot cut them short.
function warningDetail(warning) {
  const { data } = warning;
  if (warning.settled && warning.code === 'live-write-rejected') {
    return ' (settled, the other state that action set was set again after the refusal)';
  }
  if (warning.settled) {
    return warning.entity?.lastRunWrote === false
      ? ' (settled, its last run changed nothing)'
      : ' (settled, its last run changed none of the signals it reads)';
  }
  if (data === undefined) {
    return '';
  }
  if (warning.code === 'mapwithkey-duplicate-key') {
    return ` (key ${data.key})`;
  }
  if (warning.code === 'dropped-dependency') {
    return ` (dropped ${entityRef({ kind: data.kind, id: data.dropped })})`;
  }
  if (warning.code === 'superseded-async-write') {
    return ` (set from a callback of an older run of ${data.byName})`;
  }
  if (warning.code === 'live-write-rejected') {
    const at = data.at === undefined || data.at === '' ? '' : `, set() at ${data.at}`;
    return ` (${JSON.stringify(data.name)}, ${data.attempted} refused as ${data.reason}, put back ${data.restored}${at}). `
      + 'Undo it when set() rejects, or derive it from the live signal';
  }
  if (warning.code === 'keyed-signal-initial-mismatch') {
    return ` (key ${JSON.stringify(data.key)}, first ${data.first}, then ${data.then})`;
  }
  if (warning.code === 'set-type-changed') {
    return ` (${data.from} to ${data.to}${data.value === '' ? '' : ` (${data.value})`})`;
  }
  return '';
}

// How many entries arrived since the last summary. The first summary covers everything since
// load, where every entry is new, so it says nothing.
function newCount(items, summary) {
  if (summary.activation) {
    return '';
  }
  const fresh = items.filter(item => item.isNew).length;
  return fresh === 0 ? '' : `, ${fresh} new`;
}

function newMarker(isNew, summary) {
  return isNew && !summary.activation ? 'new  ' : '';
}

const SETTLED_LINES = [
  'A step\'s last run did not change the signal that carries the loop on, so it is not looping.',
  'A guarded reset or clamp is fine.',
];

function cycleLine(cycle, summary) {
  const steps = cycle.steps.map(step => `${heading(step.effect)} writes ${entityName(step.via)}`);
  const line = `${newMarker(cycle.isNew, summary)}${steps.join(', read by ')}, read by ${entityRef(cycle.steps[0].effect)}`;
  return cycle.settled ? [`${line}  settled`, ...SETTLED_LINES] : [line];
}

// The writes a run that threw did not reach, while its error is still the current state.
function skippedWrites(error) {
  if (error.resolved || error.stopped || error.stoppedBy || error.replaced) {
    return [];
  }
  return error.skipped ?? [];
}

function errorLine(entity, summary) {
  const error = entity.lastError;
  const { at, resolved, stopped, stoppedBy, replaced, laterClean, isNew, message, tick, thrownBy } = error;
  const skipped = skippedWrites(error);
  const notes = [];
  const thrower = summary.errors.find(other => other.id === thrownBy?.id);
  if (thrownBy !== undefined) {
    notes.push(`Thrown by ${entityName(thrower ?? thrownBy)}, which this let through.`);
  }
  if (skipped.length > 0) {
    notes.push(`It did not reach its writes to ${skipped.map(entityName).join(', ')}, which may be stale.`);
  }
  if (stoppedBy) {
    notes.push(`Its first run threw, so the ${entity.kind} never ran and is stopped.`);
    if (laterClean) {
      notes.push(`A later ${entity.kind} from the same line has run cleanly, but nothing shows it took this one's place.`);
    }
  } else if (replaced) {
    notes.push(`Its first run threw, but a later ${entity.kind} from the same line has run cleanly, so this is history.`);
  } else if (stopped && entity.collected) {
    notes.push(`The ${entity.kind} was garbage collected after this error, so it is history and not the current state.`);
  } else if (stopped) {
    notes.push('It stopped after this error, so it is history and not the current state.');
  } else if (resolved) {
    notes.push('It has run again since, so this is not the current state.');
  }
  const where = at === '' ? '' : `  thrown at ${at}`;
  return [`${newMarker(isNew, summary)}${heading(entity)}  ${message}${where}  tick=${tick}`, ...notes];
}

// The short meaning of a warning's code. A refused live write the app has undone has nothing out
// of step, so it keeps only the first sentence.
function warningMeaning(warning) {
  if (warning.code === 'live-write-rejected' && warning.settled) {
    return 'the server refused a live write and put its value back';
  }
  return WARNING_MEANINGS[warning.code];
}

// The fields of a warning on its first line, then its meaning, one sentence per line.
function warningLine(warning, summary) {
  const parts = [`${newMarker(warning.isNew, summary)}${warning.code}`];
  if (warning.entity !== undefined) {
    parts.push(heading(warning.entity));
  }
  // A known code gets its short meaning. Anything else gets the runtime's own text.
  const meaning = warningMeaning(warning);
  const text = meaning === undefined ? truncate(warning.message, MAX_STRING * 2) : `${meaning}${warningDetail(warning)}`;
  if (warning.source !== '' && warning.source !== undefined && warning.source !== warning.entity?.source) {
    parts.push(`at ${warning.source}`);
  }
  if (warning.count > 1) {
    parts.push(`count=${warning.count}`);
  }
  if (warning.entityCount > 1) {
    // When the latest entity is gone, the newest one still live is named instead.
    let shown = '';
    if (warning.entity !== undefined) {
      shown = warning.entity.id === warning.entityId ? ', latest shown' : ', newest still live shown';
    }
    parts.push(`from ${warning.entityCount} entities made at one line${shown}`);
  }
  parts.push(warning.lastTick > warning.tick ? `tick=${warning.tick}-${warning.lastTick}` : `tick=${warning.tick}`);
  return [parts.join('  '), ...fullSentences(capitalized(text))];
}

function briefShown(value) {
  return value.primitive ? JSON.stringify(value.value) ?? String(value.value) : value.text;
}

function describeControl(control) {
  const element = elementText(control);
  return element === undefined ? entityRef(control) : `${element.replace(/ \[[^\]]*\]$/, '')}'s value`;
}

// A write outside any run and listener that put back an older value, without the heading. See
// writeBacks and staleCopies in summary.js.
function asyncValueBody(item) {
  if (item.type === 'writeBack') {
    const by = item.source === '' ? '' : ` (${item.source})`;
    const listener = item.eventSource === '' ? 'a listener' : `the listener at ${item.eventSource}`;
    const how = item.throughRun
      ? `was written by an effect that copied what an async callback${by} set`
      : `was written from an async callback${by}`;
    return `bound to ${describeControl(item.control)}, ${how} `
      + `with ${briefShown(item.value)}, a value it held before ${listener} last wrote ${briefShown(item.eventValue)}, `
      + 'so it overwrote what the user typed, unless it restores a value after a failed save. Write the response to '
      + 'another signal, or drop it when the field has changed since';
  }
  const by = item.source === '' ? '' : ` by ${item.source}`;
  const from = entityName(item.from);
  return `was set to ${item.value}${by}, in a callback a listener scheduled while ${from} held `
    + `that value. A listener wrote ${from} again before it ran, write ${item.latest.seq} ${item.latest.value}, so the `
    + `callback may have copied a value read before the latest change. If ${entityName(item.entity)} records an earlier `
    + 'value on purpose, such as what was last saved or the previous value, this is expected. Otherwise read the '
    + 'current value when the callback runs, or pass it in';
}

// A possible async problem, without the heading the summary starts its line with.
function asyncRaceBody(item) {
  if (item.type === 'writeBack' || item.type === 'staleCopy') {
    return asyncValueBody(item);
  }
  return `written ${item.count} times by ${item.source} after the last write to `
    + `${entityName(item.input)}, outside any run, while ${entityName(item.reader)} ran for each change to it. `
    + 'At most one of those writes may be for the latest input, so a slow response may have landed after a newer '
    + 'one. If these writes do not answer requests that effect started, such as a poll, this is expected. Otherwise '
    + 'check that a response still '
    + 'matches the current input before setting it';
}

// A possible async problem, as the summary lists it and as JSON carries it.
function asyncRaceText(item) {
  return `${heading(item.entity)}  ${asyncRaceBody(item)}`;
}

// A hydration whose client render showed other text than the server's HTML. See noteHydrated.
// `json` keeps the tick in the form the JSON text field was published with.
function hydrationText(item, json = false) {
  return `hydration of ${JSON.stringify(item.name)} replaced ${item.element} ${briefShown(item.from)} with `
    + `${briefShown(item.to)} ${inTick(item.tick, json)}. The client render differs from the server's, usually because `
    + 'state or context differs between them, such as a value read from a cookie on the server and from storage in '
    + 'the browser. Pass the value in state, or build the same context on both sides. If the page is meant to '
    + 'change once it loads, such as a local time, this is expected';
}

// A custom element whose property set before customElements.define hides the class setter. See
// setBeforeDefine.
function setEarlyText(item, json = false) {
  const names = item.props.map(prop => `'${prop}'`).join(', ');
  const one = item.props.length === 1;
  const binding = item.entity === undefined ? '' : ` Bindings in it, such as ${entityName(item.entity)}, show the class's own state.`;
  return `<${item.name}> has ${one ? 'an own property' : 'own properties'} ${names}, set before customElements.define `
    + `${inTick(item.tick, json)}, that ${one ? 'hides' : 'hide'} the class setter, so setting ${one ? 'it' : 'them'} never `
    + `reaches the class.${binding} Define the element before anything sets its properties, or re-apply own `
    + 'properties in connectedCallback';
}

// A mapWithKey key as bounded text. Keys are app values, so an object key may hold a cycle, a
// getter, or a toJSON that throws. formatValue reads none of those. Strings come out quoted.
function keyText(key) {
  return truncate(formatValue(key, 1), MAX_INLINE_VALUE);
}

// A key for the JSON summary. Strings, finite numbers, and booleans stay as they are, since
// JSON holds them. Any other key is its text, so a BigInt or a cyclic object cannot break the output.
function keyData(key) {
  if (typeof key === 'string' || typeof key === 'boolean' || (typeof key === 'number' && Number.isFinite(key))) {
    return key;
  }
  return key === null || key === undefined ? null : keyText(key);
}

// A mapWithKey key that now holds another record, with state its row made. See keyMoves.
function keyMoveText(item, json = false) {
  const where = item.owner === undefined || item.owner.source === '' ? 'mapWithKey' : `mapWithKey at ${item.owner.source}`;
  return `${where} kept key ${keyText(item.key)} while its item changed from ${item.from} `
    + `to ${item.to} ${inTick(item.tick, json)}. State made in the row, ${entityName(item.entity)}, stays with the key, so it `
    + `moved to the other item.${Number.isInteger(item.key) ? ' The key looks like a position.' : ''} Key the rows `
    + 'by a stable id. If the key is meant to name a slot rather than an item, this is expected';
}

// A reader that read something with .value, which changed after its last run. See missedValueReads.
function missedValueText(item) {
  const source = entityName(item.source);
  return `${heading(item.entity)}  read ${source} with .value on its last run, which does not subscribe, and ${source} `
    + `changed after that run (write ${item.seq}). It reruns only when another of its dependencies changes, and until `
    + `then it holds a result from the older value. If it should follow ${source}, read it with .get()`;
}

// The initial value for the keyed signal() example, or a placeholder when it is not a short primitive.
function keyedInitial(initial) {
  return initial === undefined || initial.length > MAX_STRING || initial.includes('\\u0000') ? 'initial' : initial;
}

// A set signal a rerun threw away, with a fresh unset one in its place. See discardedState.
function discardedText(item, json) {
  const { lost } = item;
  const name = entityName(lost);
  const value = lost.value === undefined ? '' : `, last ${lost.value}`;
  const more = item.count > 1 ? ` It is one of ${item.count} set signals from that line thrown away like this.` : '';
  return `${name} ${item.site}  set ${plural(lost.sets, 'time')}${value}, was thrown away when ${entityName(item.owner)} `
    + `reran ${json ? 'at' : 'in'} tick ${item.tick}, and a fresh unset one from the same line, ${entityRef(item.fresh)}, took its place, so `
    + `what was set on it is lost.${more} If the rerun is meant to start fresh state, as for another record or page, `
    + 'this is expected. Otherwise state made inside a computed or transform is rebuilt on every run. Give it a key, '
    + `as signal(${keyedInitial(lost.initial)}, '${lost.label === '' ? 'name' : lost.label}'), or render rows with `
    + 'mapWithKey. See agent-docs/reactive/lists.md#reactive-primitives-inside-a-computed-need-a-key-to-persist';
}

function churnText(item, window, json = false) {
  if (item.type === 'discarded') {
    return discardedText(item, json);
  }
  const kept = item.kept > 0
    ? ` ${item.kept} of those are still in memory. Garbage not yet collected looks the same, but so does a cache `
      + 'keyed by an object made fresh each time, such as a Map keyed by each response\'s objects, which keeps one '
      + 'per object. Key such a cache by a stable id, or delete entries when their rows go away.'
    : '';
  return `${item.count} signals created at ${item.site} since ${window}, none set yet, while ${item.replaced} `
    + 'made there earlier went away or lost their readers. State made inside a transform, computed, or '
    + `per-request render is rebuilt with it, which may be the cause.${kept}`;
}

// The growth, then how it splits into new ones and stopped ones, then where the new ones came from.
function summaryGrowthText(item, window) {
  const parts = [`${item.kind} grew by ${item.by} since ${window}`];
  if (item.stopped > 0) {
    parts.push(`. ${plural(item.created, 'new one')} active, ${plural(item.stopped, 'older one')} stopped`);
  }
  const sites = (item.sites ?? [item.site]).filter(site => site !== undefined && site !== '(runtime)');
  if (sites.length === 1) {
    const share = item.siteCount === item.created ? `all ${item.created}` : `${item.siteCount} of the ${item.created}`;
    parts.push(`. ${sites[0]} made ${share} new ones`);
  } else if (sites.length > 1) {
    parts.push(`. ${sites.join(', ')} each made ${item.siteCount} of the ${item.created} new ones`);
  }
  return parts.join('');
}

function leakLine(item, window) {
  if (item.type === 'detached') {
    return `${heading(item.entity)}  element not connected, still subscribed`;
  }
  return summaryGrowthText(item, window);
}

// Why an entity with no dependencies never reruns, naming the signals it read with .value.
function readsNothingText(entity) {
  const names = (entity.readWithValue ?? []).map(entityName);
  if (names.length > 0) {
    return `read ${names.join(', ')} with .value, which does not subscribe, so it never reruns. Use .get() to subscribe`;
  }
  const n = entity.untrackedReads;
  if (n > 0) {
    return `read ${plural(n, 'signal')} with .value, which does not subscribe, so it never reruns. Use .get() to subscribe`;
  }
  if (entity.wroteOnce === true && entity.stoppedSibling !== undefined) {
    const { signal, entity: sibling } = entity.stoppedSibling;
    return `read no signals, so it ran once to set ${entity.wrote.map(entityName).join(', ')} and never reruns. `
      + `${entityName(sibling)}, from the same line, was stopped, and what it set in ${entityName(signal)} was never `
      + `undone, so ${entityName(signal)} still holds its share. Compute ${entityName(signal)} in one computed from the `
      + 'data each one came from, rather than setting it from each';
  }
  if (entity.wroteOnce === true) {
    return `read no signals, so it ran once to set ${entity.wrote.map(entityName).join(', ')} and never reruns. `
      + 'That is fine for a value set once';
  }
  return 'read no signals, so it never reruns';
}

// With another runtime loaded, a .get() on one of its signals is a read this runtime cannot track.
function otherRuntimeReadText(entity, runtimes) {
  if (runtimes === undefined || runtimes.length === 0 || entity.wroteOnce === true
    || (entity.untrackedReads ?? 0) > 0) {
    return '';
  }
  const formats = [...new Set(runtimes.map(runtime => runtime.format ?? 'unknown'))].join(', ');
  return `. If it calls .get() on a signal from the other kensington runtime (here ${formats}), the read is not `
    + 'tracked. Import kensington the same way everywhere';
}

function noDependenciesLine(entity, summary) {
  return `${newMarker(entity.isNew, summary)}${heading(entity)}  ${readsNothingText(entity)}${
    otherRuntimeReadText(entity, summary.otherRuntimes)}`;
}

// An orphan that reads nothing never runs again, so stopping it changes nothing. What it set stays
// set, so the fix is to derive that value, not to stop the orphan.
function orphanedLine(entity, summary) {
  const owner = entityName(entity.owner);
  const wrote = entity.wrote ?? [];
  let after;
  if (entity.readsNothing && wrote.length > 0) {
    const names = wrote.map(entityName).join(', ');
    after = `, and was not stopped with it. It reads no signal, so it never runs again, and what it set in ${names} `
      + `was never undone. Compute ${names} in one computed, outside ${owner}, from the data it rendered, `
      + 'rather than setting it from each one';
  } else if (entity.readsNothing) {
    after = ', and was not stopped with it. It reads no signal, so it never runs again. Create it outside '
      + `${owner}, or stop it when ${owner} stops`;
  } else {
    after = ', and is still active, so it reruns when what it reads changes. Stop it when its owner stops';
  }
  return `${newMarker(entity.isNew, summary)}${heading(entity)}  created inside ${owner}, which has stopped${after}`;
}

// The event types of listeners from one line, the first few.
const TYPES_NAMED = 3;

function typesText(types) {
  const shown = types.slice(0, TYPES_NAMED).join(', ');
  return types.length > TYPES_NAMED ? `${shown}, ...` : shown;
}

// A no-op set, the line that made it, and the usual cause.
function noopLine(entity, window) {
  const by = entity.noopSource === '' || entity.noopSource === undefined ? '' : `, by ${entity.noopSource}`;
  let hint = 'Setting a value it already holds, such as a tab clicked again or a server echo of the same value, '
    + 'is harmless';
  if (entity.delta.mutated > 0) {
    hint = 'The object was changed in place. Set a new object or array instead';
  } else if (entity.noopAdvice === 'bug') {
    hint = 'If it was meant to change, it may be a value captured before an await or in a closure. Use an updater, '
      + 'as in set(n => n + 1)';
  }
  return `${heading(entity)}  set() ${plural(entity.delta.noops, 'time')} since ${window} with the value it already held, `
    + `so nothing ran${by}. ${hint}`;
}

function runawayLine(entity) {
  const { burst } = entity;
  const verb = burst.kind === 'sets' ? 'set' : 'ran';
  const parts = [`${heading(entity)}  ${verb} about ${burst.perSecond} per second, ${burst.secondsAgo}s ago`];
  const driver = burst.source === '' ? burst.frames[0] : burst.source;
  if (burst.kind === 'sets' && driver !== undefined) {
    parts.push(`setter ${driver}`);
  }
  return parts.join('  ');
}

function otherRuntimesLine(runtimes) {
  const formats = runtimes.map(runtime => runtime.format ?? 'unknown');
  return `Another kensington runtime (${formats.join(', ')}) is loaded here with its own registry. `
    + 'Its entities are not visible in this summary.';
}

// A value-like prop that read back something else right after the binding wrote it.
// `select` says which hint fits a select. See selectHint in page.js.
const SELECT_HINTS = {
  value: '. For a select, that usually means no option with that value existed yet, so add the options before '
    + 'setting the value, or set it again once they exist',
  index: '. For a select, that usually means no option at that index existed yet, so add the options before '
    + 'setting the index, or set it again once they exist',
  whole: '. selectedIndex takes a whole number, and the select drops the fraction, so the value may have come from '
    + 'arithmetic that was meant to round',
};

export function refusedText(item) {
  const select = SELECT_HINTS[item.select] ?? '';
  return `wrote ${item.written}, but the element read back ${item.wroteShown} right after, so the write did not take. `
    + `It shows ${item.shown} now${select}`;
}

// What a binding reads, as a clause after its heading.
function readingText(item) {
  return item.reads === undefined ? '' : ` reading ${item.reads.ref}`;
}

// A binding that missed a change. That is a fact read from the state, not a guess.
function behindLine(item) {
  const reads = readingText(item);
  if (item.refused) {
    return `${heading(item)}${reads}  ${refusedText(item)}`;
  }
  if (item.threw) {
    return `${heading(item)}${reads}  last wrote ${item.written}, but it now holds ${item.current}. Its last run threw `
      + `${truncate(item.error ?? '', MAX_STRING)}, so the page still shows the earlier value`;
  }
  return `${heading(item)}${reads}  last wrote ${item.written}, but it now holds ${item.current} and no update is `
    + 'waiting for the flush, so the binding missed a change';
}

// An element that no longer reads back what it did right after its binding wrote it.
function pageChangedLine(item) {
  const reads = readingText(item);
  if (item.removed) {
    return `${heading(item)}${reads}  the comments that mark where this binding writes are gone, so it can no longer `
      + `update the page. The element now reads ${item.shown}. Code that set textContent or innerHTML on it, or the `
      + 'user editing it, may have removed them';
  }
  return `${heading(item)}${reads}  shows ${item.shown}, but showed ${item.wroteShown} right after the binding wrote `
    + `${item.written}. The user, the browser, or other code changed the element after the binding wrote it`;
}

// Guesses at a cause the code cannot see. Each line says what was seen and what may cause it.
function possibleProblemLines(summary) {
  const lines = [];
  for (const item of summary.repeatedInTick) {
    if (item.cycle !== undefined) {
      const turns = item.cycle.settled
        ? 'That cycle has settled, so these writes were its last turns and it is not looping now'
        : 'Each turn of the loop writes it again, so fix the cycle';
      lines.push(`${heading(item.entity)}  written ${item.count} times in one task, in tick ${item.tick}, by the effects of `
        + `the cycle through ${entityRef(item.cycle.steps[0].effect)}, listed under cycles. ${turns}`);
      continue;
    }
    // Only the last few writes keep their line, so later writes may have pushed the peak task's out.
    const by = item.sources.length === 0 ? ', by lines no longer kept' : sourcesText(item.sources);
    const listeners = item.listeners ?? [];
    const cause = listeners.length === 0
      ? 'Several handlers for one action, such as listeners added again, is a common cause. '
        + 'Separate network or I/O callbacks that land in one task can also do this'
      : `Several listeners from one line are still active, ${listeners.map(site => (
        `${site.what} by ${site.source} (${site.active} active)`)).join(', ')}. Each one runs on every event, so one action `
        + 'can write it once per listener. Remove the old listener before adding another, or add it once';
    lines.push(`${heading(item.entity)}  written ${item.count} times in one task, in tick ${item.tick}${by}. ${cause}`);
  }
  for (const item of summary.asyncRaces) {
    lines.push(asyncRaceText(item));
  }
  for (const item of summary.churn) {
    lines.push(churnText(item, summary.window));
  }
  for (const item of summary.keyMoves) {
    lines.push(keyMoveText(item));
  }
  for (const item of summary.missedValueReads) {
    lines.push(missedValueText(item));
  }
  for (const item of summary.hydrationChanged) {
    lines.push(hydrationText(item));
  }
  for (const item of summary.setBeforeDefine) {
    lines.push(setEarlyText(item));
  }
  for (const item of summary.pageChanged) {
    lines.push(pageChangedLine(item));
  }
  return lines;
}

/**
 * The no-argument summary. Counts first, then only the sections that have something
 * to report, then a drill-down hint.
 * @param {object} summary Built by summary.js.
 * @returns {string}
 */
export function formatSummary(summary) {
  const { counts, limit, window } = summary;
  const lines = [`kensington inspect  tick=${summary.tick}`];
  lines.push(`${Object.keys(counts).map(kind => `${kind}=${counts[kind]}`).join(' ')} pending=${summary.pending.length}`);
  if (summary.previousCounts !== undefined) {
    lines.push(sinceLine(summary));
  }
  if (summary.otherRuntimes.length > 0) {
    lines.push(...paragraphLines(otherRuntimesLine(summary.otherRuntimes), ''));
  }

  section(lines, `runaway (${summary.runaway.length})`, summary.runaway.map(runawayLine), limit);

  const cyclesTitle = `cycles (${summary.cycles.length}${newCount(summary.cycles, summary)})`;
  section(lines, cyclesTitle, summary.cycles.map(cycle => cycleLine(cycle, summary)), limit);

  const errorsTitle = `errors (${summary.errors.length}${newCount(summary.errors.map(entity => entity.lastError), summary)})`;
  section(lines, errorsTitle, summary.errors.map(entity => errorLine(entity, summary)), limit);

  const warningsTitle = `warnings (${summary.warnings.length}${newCount(summary.warnings, summary)}, last ${summary.warningLimit} kept)`;
  section(lines, warningsTitle, summary.warnings.map(warning => warningLine(warning, summary)), limit);

  // A harmless no-op set, such as a tab clicked again, shows in the counts and in listings, not as a section.
  const noops = summary.noopSets.filter(entity => entity.noopAdvice !== 'harmless');
  section(lines, `noop sets (${noops.length})`, noops.map(entity => noopLine(entity, window)), limit);

  section(lines, `stopped but back on the page (${summary.stoppedOnPage.length})`, summary.stoppedOnPage.map(item => {
    return `${heading(item)}${readingText(item)}  stopped in tick ${item.tick} when its element left the page, and the element is back. `
      + 'Add persist: true to the tag, or a parent, so bindings pause and resume when it moves';
  }), limit);

  const mismatchTitle = `page differs from state (${summary.pageMismatches.length}${newCount(summary.pageMismatches, summary)})`;
  section(lines, mismatchTitle, summary.pageMismatches.map(item => `${newMarker(item.isNew, summary)}${behindLine(item)}`), limit);

  section(lines, `timers and listeners piling up (${summary.pilingUp.length})`, summary.pilingUp.map(item => {
    const fix = item.kind === 'interval'
      ? 'Each one is still running. Clear the old one in addDisconnectedCallback or a cleanup before starting another'
      : 'Each one still runs on every event. Remove the old one before adding another, '
        + 'or add it once outside the effect';
    const types = item.types ?? [];
    const named = types.length > 1 ? ` (${typesText(types)})` : '';
    // Listeners added under a new event name each time were never removed under the old one.
    const renamed = types.length > 1
      ? '. Each was added under another event name, so check that removeEventListener gets the name the old one '
        + 'was added with, not the new one'
      : '';
    return `${item.what} by ${item.source}  ${item.active} active${named}, up from ${item.previous} at ${window}`
      + `${renamed}. ${fix}`;
  }), limit);

  const unread = unreadLines(summary.unread, window);
  section(lines, `set but unread (${unread.length})`, unread, limit);

  section(lines, `pending (${summary.pending.length})`, summary.pending.map(item => (
    `${item.group} ${heading(item.entity)}`
  )), limit);

  section(lines, `orphaned (${summary.orphaned.length}${newCount(summary.orphaned, summary)})`,
    summary.orphaned.map(entity => orphanedLine(entity, summary)), limit);

  section(lines, `no dependencies (${summary.noDependencies.length}${newCount(summary.noDependencies, summary)})`,
    summary.noDependencies.map(entity => noDependenciesLine(entity, summary)), limit);

  section(lines, `stale (${summary.stale.length}${newCount(summary.stale, summary)})`, summary.stale.map(entity => (
    `${newMarker(entity.isNew, summary)}${heading(entity)}  update pending, value may be out of date`
  )), limit);

  section(lines, `leaks (${summary.leaks.length})`, summary.leaks.map(item => leakLine(item, window)), limit);

  section(lines, `possible problems (${summary.possibleProblemCount})`, possibleProblemLines(summary), limit);

  section(lines, `sets since ${window} (${summary.sets.length}, newest first)`, summary.sets.map(item => setsLine(item, window)), limit);

  section(lines, `hot since ${window} (top ${summary.hotCount} by time)`, summary.hot.map(hotLine), 0);

  if (summary.hints.length > 0) {
    lines.push('', `drill down  ${summary.hints.join('  ')}`);
  }
  return lines.join('\n');
}

// The list sections of a JSON summary. See summaryToData.
const JSON_LISTS = [
  'countsSince',
  'otherRuntimes',
  'runaway',
  'cycles',
  'errors',
  'warnings',
  'noopSets',
  'noDependencies',
  'stoppedOnPage',
  'unread',
  'pageMismatches',
  'pageChanged',
  'churn',
  'possibleProblems',
  'pilingUp',
  'repeatedInTick',
  'asyncRaces',
  'keyMoves',
  'missedValueReads',
  'hydrationChanged',
  'setBeforeDefine',
  'sets',
  'orphaned',
  'stale',
  'pendingEntities',
  'leaks',
  'hot',
];

// The JSON summary while inspect is off, or for a call it could not answer, such as one measured
// from an expired checkpoint or with options that do not combine. It has every field a summary
// has, and every list is empty, so a check such as data.errors.filter(...) still runs, and
// `error` says what to do. `now` gives the tick and counts when inspect is on.
export function jsonOff(message, now = {}) {
  const data = {
    version: JSON_VERSION,
    type: 'summary',
    error: message,
    tick: now.tick ?? 0,
    window: null,
    counts: { signals: 0, computeds: 0, effects: 0, bindings: 0, pending: 0, ...now.counts },
    runsSince: 0,
    setsSince: 0,
    noopSetsSince: 0,
  };
  for (const key of JSON_LISTS) {
    data[key] = [];
  }
  return JSON.stringify(data);
}

// An entity as JSON. Every entity in the data has this shape, and a label or source it lacks is null.
function brief(entity) {
  return {
    ref: entityRef(entity),
    id: entity.id,
    kind: entity.kind,
    label: entity.label === undefined || entity.label === '' ? null : entity.label,
    source: entity.source === undefined || entity.source === '' ? null : entity.source,
  };
}

function briefOrNull(entity) {
  return entity === undefined || entity === null ? null : brief(entity);
}

// The lines that wrote something, as a list that is empty when no line is known.
function linesOf(source) {
  return source === undefined || source === null || source === '' ? [] : [source];
}

function leakToData(item) {
  if (item.type === 'detached') {
    return { type: 'detached', ...brief(item.entity) };
  }
  return {
    type: 'growth',
    kind: item.kind,
    grewBy: item.by,
    created: item.created,
    stopped: item.stopped,
    source: item.site ?? null,
    sourceCount: item.siteCount ?? null,
    sources: item.sites ?? [],
  };
}

// The possible problems section in its order, each entry naming the list that holds its details.
function possibleProblemsToData(summary) {
  return [
    ...summary.repeatedInTick.map(item => ({ type: 'repeatedInTick', entity: brief(item.entity) })),
    ...summary.asyncRaces.map(item => ({ type: 'asyncRaces', entity: brief(item.entity) })),
    ...summary.churn.map(item => ({ type: 'churn', source: item.site })),
    ...summary.keyMoves.map(item => ({ type: 'keyMoves', entity: brief(item.entity) })),
    ...summary.missedValueReads.map(item => ({ type: 'missedValueReads', entity: brief(item.entity) })),
    ...summary.hydrationChanged.map(item => ({ type: 'hydrationChanged', name: item.name })),
    ...summary.setBeforeDefine.map(item => ({ type: 'setBeforeDefine', name: item.name })),
    ...summary.pageChanged.map(item => ({ type: 'pageChanged', entity: brief(item) })),
  ];
}

/**
 * The same summary as plain data, for tests and tooling. A projection of the object that
 * formatSummary reads, so the two never disagree. Bump JSON_VERSION when a field changes meaning.
 * @param {object} summary Built by summary.js.
 * @returns {object}
 */
function runawayToData(entity) {
  return {
    ...brief(entity),
    burst: {
      kind: entity.burst.kind,
      perSecond: entity.burst.perSecond,
      secondsAgo: entity.burst.secondsAgo,
      source: entity.burst.source || null,
    },
  };
}

function cycleToData(cycle) {
  return {
    settled: cycle.settled,
    new: cycle.isNew === true,
    steps: cycle.steps.map(step => ({ effect: brief(step.effect), writes: brief(step.via) })),
  };
}

function errorToData(entity) {
  return {
    ...brief(entity),
    message: entity.lastError.message,
    tick: entity.lastError.tick,
    new: entity.lastError.isNew,
    at: entity.lastError.at || null,
    skippedWrites: skippedWrites(entity.lastError).map(brief),
    resolved: entity.lastError.resolved === true,
    stopped: entity.lastError.stopped === true,
    stoppedByError: entity.lastError.stoppedBy === true,
    replacedByLater: entity.lastError.replaced === true,
    laterCleanOnLine: entity.lastError.laterClean === true,
    // The run that threw the error first, when this one only let it through.
    thrownBy: briefOrNull(entity.lastError.thrownBy),
  };
}

function warningToData(warning) {
  return {
    code: warning.code,
    // A settled warning's runtime text describes the loop it did not become, so it gets the meaning.
    message: warning.settled ? `${warningMeaning(warning)}${warningDetail(warning)}` : warning.message,
    count: warning.count,
    tick: warning.tick,
    lastTick: warning.lastTick,
    new: warning.isNew,
    settled: warning.settled === true,
    entity: briefOrNull(warning.entity),
    source: warning.source || null,
    // A warning kept once per line counts the entities from that line, and keeps the first few.
    entityCount: warning.entityCount ?? (warning.entityId === undefined ? 0 : 1),
    entityIds: warning.entityIds ?? (warning.entityId === undefined ? [] : [warning.entityId]),
  };
}

function noopSetToData(entity) {
  return {
    ...brief(entity),
    count: entity.delta.noops,
    by: linesOf(entity.noopSource),
    // mutated, bug for a number that may have been captured before a change, or harmless.
    advice: entity.noopAdvice ?? null,
  };
}

function noDependencyToData(entity) {
  return {
    ...brief(entity),
    new: entity.isNew === true,
    readWithValue: (entity.readWithValue ?? []).map(brief),
    wrote: (entity.wrote ?? []).map(brief),
    wroteOnce: entity.wroteOnce === true,
    // A stopped effect from the same line whose write to the same signal was never undone.
    stoppedSibling: entity.stoppedSibling === undefined ? null : brief(entity.stoppedSibling.entity),
  };
}

function stoppedOnPageToData(item) {
  return {
    ...brief(item),
    element: item.element ?? null,
    reads: briefOrNull(item.reads),
    tick: item.tick,
  };
}

function unreadToData(entity) {
  return {
    ...brief(entity),
    sets: entity.delta.unread,
    // The reader it lost, when inspect can tell. `dropped` stopped reading it, and `stopped` was stopped.
    // `leftPage` is a binding stopped when its element left the page, and the signal is still written.
    // `branch` is true when the reader still reads the signal whose change dropped it.
    lostReader: entity.lostReader === undefined
      ? null
      : {
        type: entity.lostReader.type,
        ...brief(entity.lostReader.reader),
        branch: entity.lostReader.branch === true,
        // For leftPage, the line that still writes it and the writes per second, when measured.
        writer: entity.lostReader.writer || null,
        perSecond: entity.lostReader.rate ?? null,
      },
  };
}

function mismatchToData(item) {
  return {
    ...brief(item),
    new: item.isNew === true,
    element: item.element ?? null,
    reads: briefOrNull(item.reads),
    behind: item.behind ?? null,
    threw: item.threw === true,
    error: item.error ?? null,
    written: item.written ?? null,
    current: item.current ?? null,
    writeRefused: item.refused === true,
    shown: item.refused === true ? item.shown : null,
    shownAfterWrite: item.refused === true ? item.wroteShown : null,
  };
}

function pageChangedToData(item) {
  return {
    ...brief(item),
    element: item.element ?? null,
    reads: briefOrNull(item.reads),
    removed: item.removed === true,
    written: item.written ?? null,
    shown: item.shown ?? null,
    shownAfterWrite: item.wroteShown ?? null,
  };
}

function churnToData(item, windowText) {
  return {
    type: item.type,
    source: item.site,
    count: item.count,
    replaced: item.replaced ?? null,
    // How many of the replaced ones are still in memory.
    kept: item.kept ?? null,
    // For a discarded one, the set signal the rerun threw away, the computed that reran, and the
    // fresh one in its place.
    lost: item.lost === undefined
      ? null
      : { ...brief(item.lost), sets: item.lost.sets, value: item.lost.value ?? null },
    owner: briefOrNull(item.owner),
    fresh: briefOrNull(item.fresh),
    tick: item.tick ?? null,
    text: churnText(item, windowText, true),
  };
}

function pilingUpToData(item) {
  return {
    kind: item.kind,
    what: item.what,
    source: item.source || null,
    active: item.active,
    previous: item.previous,
    // The event types of a listener line, which differ when it adds one under a new name each time.
    types: item.types ?? [],
  };
}

function repeatedToData(item) {
  return {
    ...brief(item.entity),
    count: item.count,
    tick: item.tick,
    by: item.sources,
    cycle: item.cycle === undefined ? null : brief(item.cycle.steps[0].effect),
    activeListeners: (item.listeners ?? []).map(site => ({
      what: site.what,
      source: site.source || null,
      active: site.active,
    })),
  };
}

// Hydrations whose client render showed other text than the server's HTML.
function hydrationToData(item) {
  return {
    name: item.name,
    element: item.element ?? null,
    from: briefShown(item.from),
    to: briefShown(item.to),
    tick: item.tick,
    text: hydrationText(item, true),
  };
}

// Custom elements whose property set before define hides the class setter, with a binding in it.
function setEarlyToData(item) {
  return {
    name: item.name,
    props: item.props,
    tick: item.tick,
    binding: item.entity === undefined ? null : brief(item.entity),
    text: setEarlyText(item, true),
  };
}

// mapWithKey keys that now hold another record, with the state their row made.
function keyMoveToData(item) {
  return {
    ...brief(item.entity),
    key: keyData(item.key),
    from: item.from,
    to: item.to,
    tick: item.tick,
    owner: item.owner === undefined ? null : brief(item.owner),
    text: keyMoveText(item, true),

  };
}

// Readers that read a signal with .value, which changed after their last run.
function missedValueToData(item) {
  return {
    ...brief(item.entity),
    read: brief(item.source),
    write: item.seq,
    text: missedValueText(item),
  };
}

// `type` is race for writes landing after a newer input, writeBack for an older value written
// into a form control's signal, and staleCopy for a value copied before another signal changed.
function asyncRaceToData(item) {
  return {
    ...brief(item.entity),
    type: item.type,
    count: item.count ?? null,
    by: linesOf(item.source),
    input: item.input === undefined ? null : brief(item.input),
    reader: item.reader === undefined ? null : brief(item.reader),
    from: item.from === undefined ? null : brief(item.from),
    control: item.control === undefined ? null : brief(item.control),
    text: asyncRaceText(item),
  };
}

function setToData(item) {
  return {
    ...brief(item.entity),
    count: item.count,
    // The text shows a rate only from two writes up, so the data does too.
    perSecond: item.count < 2 ? null : (item.rate ?? null),
    recent: item.recent.map(entry => ({
      write: entry.seq,
      tick: entry.tick,
      value: entry.value,
      by: linesOf(entry.source),
      earlier: entry.earlier === true,
    })),
  };
}

function orphanedToData(entity) {
  return {
    ...brief(entity),
    new: entity.isNew === true,
    readsNothing: entity.readsNothing,
    wrote: (entity.wrote ?? []).map(brief),
  };
}

function hotToData(entity) {
  return {
    ...brief(entity),
    runs: entity.delta.runs,
    timeMs: entity.delta.time,
    wasted: entity.delta.same,
    stopped: entity.stopped,
  };
}

export function summaryToData(summary) {
  const since = [];
  if (summary.previousCounts !== undefined) {
    for (const kind of Object.keys(summary.counts)) {
      since.push({ kind, before: summary.previousCounts[kind], now: summary.counts[kind] });
    }
  }
  return {
    version: JSON_VERSION,
    type: 'summary',
    tick: summary.tick,
    window: summary.window,
    counts: { ...summary.counts, pending: summary.pending.length },
    runsSince: summary.runsSince,
    setsSince: summary.setsSince,
    noopSetsSince: summary.noopSetsSince,
    countsSince: since.filter(item => item.before !== item.now),
    otherRuntimes: summary.otherRuntimes.map(runtime => ({ format: runtime.format ?? null })),
    runaway: summary.runaway.map(runawayToData),
    cycles: summary.cycles.map(cycleToData),
    errors: summary.errors.map(errorToData),
    warnings: summary.warnings.map(warningToData),
    noopSets: summary.noopSets.map(noopSetToData),
    noDependencies: summary.noDependencies.map(noDependencyToData),
    stoppedOnPage: summary.stoppedOnPage.map(stoppedOnPageToData),
    unread: summary.unread.map(unreadToData),
    pageMismatches: summary.pageMismatches.map(mismatchToData),
    pageChanged: summary.pageChanged.map(pageChangedToData),
    churn: summary.churn.map(item => churnToData(item, summary.window)),
    possibleProblems: possibleProblemsToData(summary),
    pilingUp: summary.pilingUp.map(pilingUpToData),
    repeatedInTick: summary.repeatedInTick.map(repeatedToData),
    hydrationChanged: summary.hydrationChanged.map(hydrationToData),
    setBeforeDefine: summary.setBeforeDefine.map(setEarlyToData),
    keyMoves: summary.keyMoves.map(keyMoveToData),
    missedValueReads: summary.missedValueReads.map(missedValueToData),
    asyncRaces: summary.asyncRaces.map(asyncRaceToData),
    sets: summary.sets.map(setToData),
    orphaned: summary.orphaned.map(orphanedToData),
    stale: summary.stale.map(entity => ({ ...brief(entity), new: entity.isNew === true })),
    pendingEntities: summary.pending.map(item => ({ group: item.group, entity: brief(item.entity) })),
    leaks: summary.leaks.map(leakToData),
    hot: summary.hot.map(hotToData),
  };
}

function tickText(entity, now) {
  const tick = entity.kind === 'signal' || isDerived(entity.kind) ? entity.lastChangeTick : entity.lastRunTick;
  if (tick === undefined || entity.runCount === 0 && entity.kind !== 'signal') {
    return '';
  }
  if (entity.kind === 'signal' && (entity.setCount ?? 0) === 0) {
    return '';
  }
  const what = entity.kind === 'signal' ? 'last set' : isDerived(entity.kind) ? 'last changed' : 'last ran';
  const ago = now - tick;
  return `  ${what} tick=${tick} (${ago === 0 ? 'this tick' : `${plural(ago, 'tick')} ago`})`;
}

function findingText(finding) {
  const meaning = finding.code === undefined ? undefined : WARNING_MEANINGS[finding.code];
  const detail = finding.warning === undefined ? '' : warningDetail(finding.warning);
  const history = finding.history === undefined ? '' : `. ${finding.history}`;
  return meaning === undefined ? `${finding.text}${detail}${history}` : `${finding.text}, ${meaning}${detail}${history}`;
}

// The quiet signals that code outside any run, such as an event handler or a timer, has set.
function outsideText(verdict, one) {
  const outside = verdict.outside ?? [];
  if (outside.length === 0) {
    return '';
  }
  const sets = outside.slice(0, 3).map(item => {
    const where = item.source === undefined || item.source === '' ? '' : `, from ${item.source}`;
    const what = one ? 'It' : heading(item.entity);
    return `${what} was also set outside an effect's synchronous run ${plural(item.count, 'time')}, last in tick `
      + `${item.tick}${where}`;
  });
  return ` ${sets.join('. ')}. That is code such as an event handler, a timer, or code after an await, so check that `
    + 'it still runs.';
}

// A live signal only the server sets, which the server has not updated in the window.
function remoteText(what, since) {
  return `Only the server sets ${what}, and it sent no update since ${since}. Check that the server sent one, and `
    + 'the live connection status signal, since a dropped connection delivers nothing.';
}

// The effects that set a quiet signal, whether they ran in the window, and where to look next.
function writerText(verdict, since) {
  const writers = verdict.writers.slice(0, MAX_WRITERS_NAMED).map(item => {
    const runs = item.entity.delta.runs;
    let ran = runs > 0
      ? `ran ${plural(runs, 'time')} since ${since} without setting it`
      : `did not run since ${since}`;
    if (item.entity.stopped) {
      ran = `is stopped${stopSiteText(item.stop)}`;
    } else if (item.later) {
      // A writer that sets it from a .then() callback or a timer it started, not in the run.
      const tick = item.entity.lastRunTick === undefined ? '' : ` in tick ${item.entity.lastRunTick}`;
      return `${heading(item.entity)} sets ${entityRef(item.signal)} from a callback it started, ran${tick}, and `
        + 'that callback has not set it since';
    }
    return `${heading(item.entity)} sets ${entityRef(item.signal)}, and ${ran}`;
  });
  const more = verdict.writers.length > MAX_WRITERS_NAMED
    ? `, and ${verdict.writers.length - MAX_WRITERS_NAMED} more writers`
    : '';
  const them = verdict.writers.length === 1 ? 'it' : 'them';
  let check = `Check what should make ${them} run and set it.`;
  if (verdict.writers.every(item => item.entity.stopped)) {
    const which = verdict.writers.length === 1 ? 'it' : 'they';
    // Code outside any run may have taken over, so stopping may be on purpose.
    check = (verdict.outside?.length ?? 0) > 0
      ? `If ${which} should still set it, check why ${which} stopped.`
      : `Check why ${which} stopped.`;
  } else if (verdict.writers.every(item => item.later && !item.entity.stopped)) {
    check = 'Check that the callback runs, such as that its request settles or its timer fires, and that it sets it.';
  } else if (verdict.writers.every(item => item.entity.delta.runs > 0)) {
    check = `Check the condition in ${them} that should set it.`;
  }
  return `${writers.join('. ')}${more}. ${check}`;
}

// When a no-op set came. One from before the window says when it came.
function noopWhen(item, since) {
  return item.when ?? `since ${since}`;
}

// What a guard set, as "it" when the one quiet signal is already named.
function guardTarget(item, one) {
  return one ? 'it' : heading(item.entity);
}

// Why the leaves of a quiet chain did not change, as far as inspect saw.
function quietCause(verdict, since) {
  // One quiet signal is already named, so the cause calls it "it".
  const one = verdict.quiet.length === 1 && verdict.quietMore === 0;
  if (verdict.noops.length > 0) {
    const sets = one
      ? `It was set ${plural(verdict.noops[0].count, 'time')} ${noopWhen(verdict.noops[0], since)}`
      : verdict.noops.map(item => `${heading(item.entity)} was set ${plural(item.count, 'time')} ${noopWhen(item, since)}`)
        .join(', ');
    return `${sets} to the value it already had, which notifies nothing. If it should have changed, `
      + 'the code that set it computed the same value, often from a value captured earlier, such as a .value read '
      + 'once outside the handler.';
  }
  if (verdict.guards.length > 0) {
    const runs = verdict.guards.map(item => (
      item.updater
        ? `an updater, as in set(fn), in tick ${item.tick} returned the value ${guardTarget(item, one)} already had`
        : `${item.writer} ran in tick ${item.tick} and set ${guardTarget(item, one)} to the value it already had`
    )).join(', and ');
    if (verdict.guards.every(item => item.updater)) {
      return `${runs.charAt(0).toUpperCase()}${runs.slice(1)}. A guard such as a clamp at its limit keeps the value `
        + 'on purpose. If it should have changed, check what the updater computes.';
    }
    const effects = verdict.guards.length === 1 ? 'that effect' : 'those effects';
    return `${runs}. Either ${effects} computed the same value, or the code meant to change it did not run.`;
  }
  if (verdict.branches?.length > 0) {
    return `${verdict.branches.join('. ')}.`;
  }
  if (verdict.writers?.length > 0) {
    return `${writerText(verdict, since)}${outsideText(verdict, one)}`;
  }
  if (verdict.derived) {
    return `${one ? 'It is a mapWithKey item signal' : 'These are mapWithKey item signals'}. A row updates only when `
      + 'the list holds a different object for its key, and the list did not.';
  }
  if (verdict.remote) {
    return remoteText(one ? 'it' : 'them', since);
  }
  return `Either the code that should set ${one ? 'it' : 'them'} did not run, or it set a different signal.`
    + `${outsideText(verdict, one)}`;
}

// A binding made in the window, as a parent's rerender makes one, rendered from current values.
function createdText(verdict, since) {
  const { tick, creator } = verdict.created;
  const by = creator === undefined ? '' : `, by a run of ${entityName(creator)}`;
  return `  verdict  No break found. It was created in tick ${tick}, after ${since} began${by}, so it rendered from `
    + 'the current values, and nothing it reads was set since. If it shows the wrong thing, the value is wrong, not '
    + 'stale. Check the values along the chain.';
}

function quietLines(verdict, since) {
  const more = verdict.quietMore > 0 ? `, and ${verdict.quietMore} more,` : '';
  const names = `${verdict.quiet.map(entity => heading(entity)).join(', ')}${more}`;
  // A no-op set or a guard did set a leaf, just not to a new value.
  const moved = verdict.noops.length > 0 || verdict.guards.length > 0;
  const plain = !moved && verdict.writers.length === 0 && verdict.branches.length === 0 && !verdict.remote;
  const lines = [
    verdict.created !== undefined && plain
      ? createdText(verdict, since)
      : `  verdict  Nothing it reads ${moved ? 'changed' : 'was set'} since ${since}. ${names} did not change, so it `
        + `had nothing to update with. ${quietCause(verdict, since)}`,
  ];
  const { listed, beforeWindow, copy } = verdict.elsewhere;
  if (copy !== undefined) {
    lines.push(
      `  likely  ${heading(copy)} was set instead. It was made on the same line as a signal this reads, by a copy `
      + 'of the module loaded a second time, such as after a hot reload. Keep shared signals in a module that is '
      + 'loaded once.',
    );
  } else if (listed.length > 0) {
    const set = listed.map(entity => (
      `${heading(entity)} value=${truncate(entity.value, MAX_SET_VALUE)} tick=${entity.lastChangeTick}`
    ));
    const when = beforeWindow ? `Nothing else was set since ${since} either. Set before that,` : `Set since ${since},`;
    lines.push(
      `  elsewhere  ${when} ${set.join(', ')}. If one of these should drive it, this may read a different `
      + 'signal, such as a fallback made because the one it expected did not exist yet.',
    );
  }
  return lines;
}

// Names the first few entities. `total` counts the ones not passed in too.
function refNames(entities, total = entities.length) {
  const shown = entities.slice(0, MAX_REFS);
  const names = shown.map(entity => entityRef(entity)).join(', ');
  return total > shown.length ? `${names}, and ${total - shown.length} more` : names;
}

// What a walk that stopped early did not look at. A backward walk that stopped before it checked
// every effect that sets what it reads says so.
function checkedText(truncated, what) {
  if (truncated.writers === true && truncated.checked === truncated.total) {
    return 'It stopped before it checked every effect that sets what it reads, so one of those may hold a break.';
  }
  const writers = truncated.writers === true ? ', and not every effect that sets them' : '';
  return `It checked ${truncated.checked} of the ${truncated.total} ${what}${writers}, so the rest may hold a break too.`;
}

// A signal an effect's run set last, which the same effect also sets from a callback it started,
// such as a loading flag cleared in a .then() that never came.
function waitingOnText(item) {
  const { signal, writer } = item;
  return `  callback  ${heading(signal)} was last set by a run of ${entityName(writer)} in tick ${item.tick}. It also `
    + `sets it from a callback it started, which last did so in tick ${item.laterTick} and has not set it since. If `
    + 'that request never settled or failed, nothing sets it back. Set it in a finally() callback, or check why the '
    + 'request did not finish.';
}

function reachedLines(verdict) {
  const lines = [];
  const { reached, pending, truncated } = verdict;
  if (reached.length === 0 && pending.length === 0) {
    lines.push(
      '  verdict  No break found, but nothing that reads it ran after its last change. Set it, then ask again.',
    );
  } else if (reached.length === 0) {
    lines.push(
      `  verdict  No break found. ${plural(pending.length, 'reader')} ${pending.length === 1 ? 'has' : 'have'} an `
      + `update queued for its last change and will get it on the next flush, ${refNames(pending)}.`,
    );
  } else {
    // The walk describes only some of the readers, and counts the rest.
    const total = Math.max(verdict.reachedCount ?? 0, reached.length);
    lines.push(
      `  verdict  No break found. Its last change reached ${plural(total, 'reader')} that ran after it, `
      + `${refNames(reached, total)}.`,
    );
    if (pending.length > 0) {
      lines.push(`  pending  ${refNames(pending)} will get it on the next flush.`);
    }
  }
  if (truncated !== undefined) {
    lines.push(`  partial  ${checkedText(truncated, 'readers')}`);
  }
  return lines;
}

// The readers a forward walk found that dropped the signal on a branch, which miss its changes
// although others still get them.
function droppedLines(verdict) {
  if ((verdict.dropped?.length ?? 0) === 0) {
    return [];
  }
  return [`  branch  ${verdict.dropped.join('. ')}.`];
}

// Every other break is a ! line in the chain below, so the verdict only counts them.
// The line counts the other entities with a break and names the first few. A second break on the
// verdict's own entity is marked ! under it and is not counted again.
function alsoLine(also, first) {
  const entities = [...new Set(also.filter(item => item.entity.id !== first?.id).map(item => entityRef(item.entity)))];
  if (entities.length === 0) {
    return [];
  }
  const names = entities.slice(0, MAX_ALSO).join(', ');
  const more = entities.length > MAX_ALSO ? `, and ${entities.length - MAX_ALSO} more` : '';
  return [`  also  ${plural(entities.length, 'more break')} in the chain, marked !, at ${names}${more}.`];
}

function breakLines(verdict, result) {
  const lines = [`  verdict  ${heading(verdict.first.entity)} ${findingText(verdict.first)}.`];
  lines.push(...alsoLine(verdict.also, verdict.first.entity));
  if (verdict.truncated !== undefined) {
    lines.push(`  partial  ${checkedText(verdict.truncated, result.downstream ? 'readers' : 'entities it reads')}`);
  }
  return lines;
}

function asleepLines(verdict) {
  const lines = [
    '  verdict  It is asleep because nothing reads it now. A sleeping computed does not follow its sources, so its '
    + 'value may be out of date. It updates on its next read.',
  ];
  lines.push(...alsoLine(verdict.also));
  return lines;
}

// What a lead from the summary says, without the heading the summary starts its line with.
function leadText(lead) {
  if (lead.refused !== undefined) {
    return `It ${lead.refused.text}.`;
  }
  if (lead.keyMove !== undefined) {
    return `${capitalized(keyMoveText(lead.keyMove))}.`;
  }
  if (lead.hydration !== undefined) {
    return `The ${hydrationText(lead.hydration)}.`;
  }
  if (lead.race !== undefined) {
    return `${entityName(lead.race.entity)} ${asyncRaceBody(lead.race)}.`;
  }
  const { steps, settled } = lead.cycle;
  const loop = steps.map(step => `${entityName(step.effect)} writes ${entityName(step.via)}`).join(', read by ');
  const state = settled
    ? ' A step\'s last run did not change the signal that carries the loop on, so it is not looping now.'
    : ' Each write makes the next effect run again, so updates can loop until the runtime stops them.';
  return `It is in a cycle of effects that feed each other, ${loop}, read by ${entityName(steps[0].effect)}.${state}`;
}

// A chain with no break whose entities the summary lists a possible problem or a cycle for. The
// updates arrived, so the verdict names the lead first and keeps what it found as the updates line.
function withLeads(lines, leads) {
  if ((leads?.length ?? 0) === 0 || lines.length === 0) {
    return lines;
  }
  const [first, ...more] = leads;
  return [
    `  verdict  No break in the updates, but ${heading(first.entity)} has a possible problem. ${leadText(first)}`,
    ...more.map(lead => `  also  ${heading(lead.entity)} has a possible problem. ${leadText(lead)}`),
    lines[0].replace(/^ {2}verdict {2}/, '  updates  '),
    ...lines.slice(1),
  ];
}

// The verdict lines for one chain before any lead from the summary.
function plainVerdictLines(result, context) {
  const { verdict } = result;
  const since = context.window;
  if (verdict.asleep !== undefined) {
    return asleepLines(verdict);
  }
  if (verdict.first !== undefined) {
    return breakLines(verdict, result);
  }
  if (verdict.waiting !== undefined) {
    return [
      `  verdict  No break found. ${refNames(verdict.waiting)} ${verdict.waiting.length === 1 ? 'has' : 'have'} an `
      + 'update queued, so it is waiting for the next flush. Ask again after the flush, for example after an await.',
    ];
  }
  if (verdict.quiet !== undefined) {
    return quietLines(verdict, since);
  }
  if (verdict.truncated === true) {
    return [
      `  verdict  None found so far. ${checkedText(verdict, 'entities it reads')} Ask about a step further down the `
      + 'chain by id to keep looking.',
    ];
  }
  if (verdict.notSet !== undefined && verdict.noop !== undefined) {
    return [`  verdict  It was not set to a new value since ${since}. It ${verdict.noop.text}.`, ...droppedLines(verdict)];
  }
  if (verdict.notSet !== undefined && verdict.remote) {
    return [`  verdict  It was not set since ${since}. ${remoteText('it', since)}`, ...droppedLines(verdict)];
  }
  if (verdict.notSet !== undefined) {
    return [
      `  verdict  It was not set since ${since}, so nothing after it had a change to receive. Set it, then ask again.`,
      ...droppedLines(verdict),
    ];
  }
  if (verdict.reached !== undefined) {
    return [...reachedLines(verdict), ...droppedLines(verdict)];
  }
  const target = verdict.ran;
  if (target.delta.runs === 0 && verdict.kept !== undefined) {
    return [
      `  verdict  No break found, and it has not run since ${since}. ${entityName(verdict.kept)} reran and returned the `
      + 'value it already had, so it had no change to pass on. That is expected when what it reads changed in a way '
      + 'that does not change its result.',
    ];
  }
  if (target.delta.runs === 0) {
    return [
      `  verdict  No break found, and it has not run since ${since}. Its sources changed before the window started, `
      + 'or it has nothing queued and they did not change.',
    ];
  }
  const lines = [
    `  verdict  No break found. It ran ${plural(target.delta.runs, 'time')} since ${since}, so changes reach it. If it shows the wrong `
    + 'thing, the value is wrong, not stale. Check the values along the chain.',
  ];
  for (const item of verdict.waitingOn ?? []) {
    lines.push(waitingOnText(item));
  }
  return lines;
}

// The verdict lines for one chain. Exported so why() can tell chains that would say the same thing.
export function formatWhyVerdict(result, context) {
  return withLeads(plainVerdictLines(result, context), result.verdict.leads);
}

// What the target was read as, when that is not plain from the call.
function readAsLines(context, results) {
  // Only a bare word like "header" could have been meant as a label. "#total" is plainly a selector.
  if (context.as === 'selector' && /^[a-z][\w-]*$/i.test(context.target)) {
    return [`why read ${JSON.stringify(context.target)} as a CSS selector, because no entity has that label.`, ''];
  }
  if (context.partial) {
    return [`why found no entity labeled exactly ${JSON.stringify(context.target)}, so it explains the ones whose label contains it.`, ''];
  }
  if (context.rendered) {
    const binding = results[0].nodes[0].entity;
    return [
      `why found no binding on that element. It was rendered by the content of ${entityRef(binding)}, so it explains `
      + 'that binding.',
      '',
    ];
  }
  return [];
}

// A finding of why as full sentences, each on its own line under the first.
function findingLines(text, indent) {
  return fullSentences(text).map((part, index) => `${index === 0 ? indent : `${indent}  `}${part}`);
}

export function formatWhy(results, context) {
  const lines = readAsLines(context, results);
  for (const result of results) {
    const target = result.nodes[0].entity;
    if (lines.length > 0 && lines[lines.length - 1] !== '') {
      lines.push('');
    }
    lines.push(`why ${heading(target)}`);
    for (const line of formatWhyVerdict(result, context)) {
      lines.push(...proseLines(line.slice(2), '  '));
    }
    if (result.alike.length > 0) {
      lines.push(`  same chain and verdict for ${result.alike.length} more, ${refNames(result.alike)}.`);
    }
    lines.push(result.downstream
      ? `  chain, from the signal forward to what reads it  now tick=${context.tick}`
      : `  chain, from it back to the signals it reads  now tick=${context.tick}`);
    // Each step is printed right after the step it was reached from, so the indent shows the tree.
    for (const node of result.printed ?? result.nodes) {
      // A long chain stops indenting at WHY_INDENT and names the depth instead.
      const indent = '  '.repeat(Math.min(node.depth, WHY_INDENT) + 2);
      const deep = node.depth > WHY_INDENT ? `[depth ${node.depth}] ` : '';
      // A writer is reached from the signal it sets, not from one it reads.
      const via = `${deep}${node.writer === undefined ? '' : 'set by '}`;
      lines.push(`${indent}${via}${formatLine(node.entity)}${tickText(node.entity, context.tick)}`);
      // A quiet finding only feeds the verdict and is not listed.
      const first = result.verdict.first;
      for (const finding of node.findings) {
        if (finding.level === 'break' && first?.entity.id === node.entity.id && first.text === finding.text) {
          // The verdict already says it in full.
          lines.push(`${indent}  ! the break named in the verdict`);
        } else if (finding.level === 'break') {
          lines.push(...findingLines(`! ${findingText(finding)}`, `${indent}  `));
        } else if (finding.level === 'note') {
          lines.push(...findingLines(`- ${findingText(finding)}`, `${indent}  `));
        }
      }
    }
    if (result.truncated !== undefined && result.truncated.checked < result.truncated.total) {
      lines.push(`    and more, not shown. The walk checked ${result.truncated.checked} of ${result.truncated.total}.`);
    } else if (result.truncated !== undefined) {
      lines.push('    and more, not shown. The walk stopped before every effect that sets what it reads.');
    }
  }
  if (context.omitted > 0) {
    const named = context.omittedRefs.length > 0 ? `, ${refNames(context.omittedRefs, context.omitted)}` : '';
    lines.push('', `${context.omitted} more matched${named}. Pass an id to ask about one of them.`);
  }
  return lines.join('\n');
}

// What a count from inspect.repeat() counts, from the structured item growthSample recorded.
function growthText(item) {
  if (item.kind === 'binding') {
    const where = item.onPage === false ? ' not on the page' : '';
    return `bindings on <${item.tag}> elements${where}${item.site ? `, made at ${item.site}` : ''}`;
  }
  if (item.kind === 'rows') {
    return `cached rows in mapWithKey ${entityName({ kind: item.entityKind, id: item.id, label: item.label })}`;
  }
  if (item.kind === 'rowSignal') {
    const list = entityName({ kind: item.entityKind, id: item.id, label: item.label });
    if (item.unread === true) {
      return `row item signals that nothing reads, from rows that mapWithKey ${list} dropped`;
    }
    return `row item signals with subscribers in mapWithKey ${list}`;
  }
  const site = item.site || 'an unknown line';
  if (item.kind === 'held') {
    const types = item.types ?? [];
    const listed = types.length > 1 ? ` (${typesText(types)})` : '';
    return `${item.name} added at ${site}${listed}`;
  }
  if (item.unread === true) {
    return `${item.kind}s that nothing reads, created at ${site}`;
  }
  return item.kind === 'effect' ? `effects created at ${site}` : `${item.kind}s with subscribers, created at ${site}`;
}

// What to check for a signal that lost its readers but stays alive, and for a listener added
// under a new event name on every run.
const CACHE_HINT = 'A cache keyed by an object made fresh each time, such as a Map keyed by each poll\'s message '
  + 'objects, keeps one per object. Key the cache by a stable id, or delete entries when their rows go away.';
const RENAMED_LISTENER_HINT = 'A listener added under a new event name on every run is not removed by a '
  + 'removeEventListener() call that uses the new name. Remove it with the name it was added with.';

// The one line a report with nothing grown ends with, so a reader knows where to find what counts.
const REPEAT_DOC = 'What counts is in agent-docs/inspect/repeat.md.';

// How a fake clock changes what the action's timers do, for the lines that would otherwise say to
// raise wait.
const FAKE_CLOCK_TIMERS = 'The action\'s timers run on a fake clock, so they fire only if the action advances it, for '
  + 'example with vi.advanceTimersByTime(), jest.advanceTimersByTime(), or mock.timers.tick(), or if the repeat runs '
  + 'with real timers. A page under Playwright\'s page.clock runs them after page.clock.resume().';

// Each item with `what`, the text the report prints, and its line as `source`. A rows or row item
// signal item names its mapWithKey list as `list`.
function withWhat(items) {
  return (items ?? []).map(item => {
    const { site, id, entityKind, label, ...fields } = item;
    const data = { what: growthText(item), ...fields, source: site ?? null };
    if (entityKind !== undefined) {
      data.list = brief({ kind: entityKind, id, label: label ?? '' });
    }
    return data;
  });
}

/**
 * The result of inspect.repeat() as plain data. Each grown item keeps its structured fields and
 * adds `what`, the same text the report prints.
 * @param {object} result Built by repeat.js.
 * @returns {object}
 */
export function repeatToData(result) {
  const background = result.background ?? { count: 0, items: [] };
  return {
    version: JSON_VERSION,
    type: 'repeat',
    ...result,
    times: Math.max(0, result.times),
    errors: result.errors.map(error => ({ entity: brief(error.entity), message: error.message })),
    warnings: result.warnings.map(warning => ({ ...warning, entity: briefOrNull(warning.entity) })),
    failed: result.failed ?? null,
    grown: withWhat(result.grown),
    partial: withWhat(result.partial),
    late: withWhat(result.late),
    background: { count: background.count, items: withWhat(background.items), more: background.more ?? 0 },
    aliveUnseen: result.aliveUnseen === undefined ? null : withWhat(result.aliveUnseen),
    stillWritten: result.stillWritten === undefined ? null : withWhat(result.stillWritten),
  };
}

function perRepeatText(value) {
  return Number.isInteger(value) ? value : Math.round(value * 10) / 10;
}

function repeatGrowthLines(lines, result) {
  const { partial, late } = result;
  if (result.grown.length === 0 && partial.length === 0 && late.length === 0) {
    lines.push('  Nothing kept growing in what was counted.');
    return;
  }
  if (result.grown.length > 0) {
    lines.push('', `grew on every repeat (${result.grown.length})`);
    for (const item of result.grown) {
      lines.push(`  ${growthText(item)}  ${item.first} -> ${item.last}, about ${perRepeatText(item.perRepeat)} per repeat`);
    }
  }
  if (partial.length > 0) {
    lines.push('', `grew in some runs (${partial.length})`);
    for (const item of partial) {
      lines.push(`  ${growthText(item)}  ${item.first} -> ${item.last}, grew in ${item.rose} of ${item.runs} runs and never went down`);
    }
  }
  if (late.length > 0) {
    lines.push('', `grew after the action returned (${late.length})`);
    for (const item of late) {
      lines.push(`  ${growthText(item)}  ${item.first} -> ${item.last}, grew in ${item.rose} of ${item.runs} runs`);
    }
    lines.push(...paragraphLines(
      'A callback the action started, such as a timer or a promise callback, made these after the action had '
      + 'settled. They are still the action\'s.',
      '  ',
    ));
  }
  const items = [...result.grown, ...partial, ...late];
  // Under a fake clock, what grew may be what the action's timers would have cleaned up.
  if (result.fakeClock && result.pendingTimers > 0 && items.some(item => item.kind !== 'rows')) {
    lines.push(...paragraphLines(
      `${capitalized(plural(result.pendingTimers, 'timer'))} the action started had not fired on the fake clock, so a fake clock `
      + 'that never advanced is the likely cause. What those timers would stop or remove stays alive and is counted. '
      + 'If the action cleans up in a timer, advance the clock in the action or repeat with real timers before '
      + 'treating this as a leak.',
      '  ',
    ));
  } else if (items.some(item => item.kind !== 'rows')) {
    lines.push(...paragraphLines(
      'Something the action adds is never removed. Stop effects and clear timers and listeners when what they '
      + 'belong to goes away, as in addDisconnectedCallback.',
      '  ',
    ));
  }
  if (items.some(item => (item.types?.length ?? 0) > 1)) {
    lines.push(...paragraphLines(RENAMED_LISTENER_HINT, '  '));
  }
  if (items.some(item => item.kind === 'rows')) {
    lines.push(...paragraphLines(
      'The action adds rows to a mapWithKey list and never removes them from the list. That is expected for a '
      + 'list that grows on purpose. Otherwise check whether the list should be trimmed or replaced rather than '
      + 'appended to.',
      '  ',
    ));
  }
}

// What other code made during the repeat, which is never counted as the action's.
function backgroundLines(lines, result) {
  const background = result.background;
  if (background === undefined || background.count === 0) {
    return;
  }
  lines.push(
    '',
    `created during the repeat by code outside the action, or by work the action started that inspect cannot follow `
    + `(${background.count}, not counted as the action's)`,
  );
  for (const item of background.items) {
    lines.push(`  ${growthText(item)}  ${item.count} still alive${item.everyRun ? ', one made in every run' : ''}`);
  }
  if (background.more > 0) {
    lines.push(`  and ${background.more} more lines`);
  }
  if (background.items.some(item => item.everyRun)) {
    lines.push(...paragraphLines(
      'One made in every run moved in step with the action. The action may have started it through a timer or '
      + 'channel inspect cannot follow, such as a setTimeout a library took from node:timers before the repeat began.',
      '  ',
    ));
  }
}

function aliveUnseenLines(lines, result) {
  if (result.aliveUnseen === undefined || result.aliveUnseen === null || result.aliveUnseen.length === 0) {
    return;
  }
  lines.push('', `alive, held by app objects inspect cannot see (${result.aliveUnseen.length})`);
  for (const item of result.aliveUnseen) {
    lines.push(`  ${growthText(item)}  ${item.count} new ones still alive after garbage collection`);
  }
  lines.push(...paragraphLines(
    'Nothing inspect follows holds these, yet they survived garbage collection, so an array, a map, a closure, or '
    + 'another plain reference keeps them. That may be a cache on purpose, or a leak.',
    '  ',
  ));
  if (result.aliveUnseen.some(item => item.unread === true)) {
    lines.push(...paragraphLines(CACHE_HINT, '  '));
  }
}

// The signals the action made that nothing reads and that something kept setting after their run.
function stillWrittenLines(lines, result) {
  if (!Array.isArray(result.stillWritten) || result.stillWritten.length === 0) {
    return;
  }
  lines.push('', `made by the action, read by nothing, and still being set after it settled (${result.stillWritten.length})`);
  for (const item of result.stillWritten) {
    lines.push(`  ${growthText(item)}  ${item.count} still set, about ${item.perSecond} times per second each`);
  }
  lines.push(...paragraphLines(
    'A requestAnimationFrame loop, an interval, or a timer chain the action started keeps setting these after '
    + 'whatever read them stopped, such as a binding whose element left the page. It keeps running for as long as the '
    + 'page does. Stop it where the view goes away, for example with cancelAnimationFrame() or clearInterval() in '
    + 'addDisconnectedCallback.',
    '  ',
  ));
}

// Why counting stopped before every run finished, as one paragraph.
function failedText(failed, fakeClock) {
  const where = failed.index === 0 ? 'in the warm-up run' : `on run ${failed.index}`;
  if (failed.stopped === true) {
    return `The action had not settled ${where} and every timer is stopped, as Bun's fake timers or a paused Playwright page.clock stop them, so a `
      + 'timer the action awaits never fires. The repeat gave up there. Advance the clock in the action, or repeat '
      + 'with real timers. Work the action still does later is not counted.';
  }
  if (failed.timedOut === true && fakeClock) {
    return `The action had not settled after ${failed.limit} ms ${where}, so the repeat gave up there and restored `
      + `setTimeout. ${FAKE_CLOCK_TIMERS} A timer the action awaits on it never fires otherwise. Work the action still `
      + 'does later is not counted.';
  }
  if (failed.timedOut === true) {
    return `The action had not settled after ${failed.limit} ms ${where}, so the repeat gave up there `
      + 'and restored setTimeout. The limit is the larger of 5000 ms and 20 times wait, so a larger wait raises it. '
      + 'Work the action still does later is not counted.';
  }
  if (failed.index === 0) {
    return `The warm-up run threw, so nothing was counted. ${failed.message}`;
  }
  return `The action threw on run ${failed.index}, so counting stopped there. ${failed.message}`;
}

function pendingTimersLine(result) {
  if (result.fakeClock) {
    return `${plural(result.pendingTimers, 'timer')} the action started, directly or from a callback it started, had `
      + `not fired at the last count. ${FAKE_CLOCK_TIMERS} What they do is not counted.`;
  }
  const climb = result.pendingTimers > result.pendingFirst
    ? ` The number rose from ${result.pendingFirst} after the warm-up. If it still rises with a longer wait, a `
      + 'setTimeout chain the action starts may never stop.'
    : '';
  return `${plural(result.pendingTimers, 'timer')} the action started, directly or from a callback it started, had `
    + 'not fired at the last count. What they do after that count is not counted. '
    + `Raise wait.${climb}`;
}

// The result of inspect.repeat().
export function formatRepeat(result) {
  const times = Math.max(0, result.times);
  const header = result.failed?.index === 0 ? 'repeat, stopped in the warm-up run' : `repeat, ${plural(times, 'time')} after 1 warm-up`;
  const lines = [header];
  if (result.failed !== undefined) {
    lines.push(...paragraphLines(failedText(result.failed, result.fakeClock), '  '));
  }
  if (result.enough === false) {
    lines.push(...paragraphLines(
      'Not enough completed runs to compare. A count needs the warm-up and at least 2 more runs that finish, '
      + 'so nothing was checked.',
      '  ',
    ));
  } else {
    repeatGrowthLines(lines, result);
  }
  aliveUnseenLines(lines, result);
  stillWrittenLines(lines, result);
  backgroundLines(lines, result);
  if (result.errors.length > 0 || result.warnings.length > 0) {
    lines.push('', `new during the repeats (${result.errors.length + result.warnings.length})`);
    for (const error of result.errors) {
      lines.push(`  error  ${entityName(error.entity)}  ${error.message}`);
    }
    for (const warning of result.warnings) {
      lines.push(`  warning  ${warning.code}${warning.entity === null ? '' : `  ${entityName(warning.entity)}`}  count=${warning.count}`);
    }
  }
  if (result.pendingTimers > 0) {
    lines.push('', ...paragraphLines(pendingTimersLine(result), ''));
  }
  if (result.timersMocked === true) {
    lines.push('', ...paragraphLines(
      'setTimeout, clearTimeout, or clearInterval is a test\'s mock or spy here. The repeat left it alone, so it '
      + 'records only the action\'s calls, and timers the action left pending were not counted.',
      '',
    ));
  }
  if (result.ranPastTurns > 0) {
    lines.push('', ...paragraphLines(
      `The action ran past ${result.ranPastTurns} microtask turns without waiting for a task. What it made after `
      + 'that is listed as other code\'s.',
      '',
    ));
  }
  if (result.otherRuntimes?.length > 0) {
    const formats = [...new Set(result.otherRuntimes.map(runtime => runtime.format))].join(', ');
    lines.push('', ...paragraphLines(
      `Another kensington runtime (${formats}) is loaded here with its own registry. Its entities are not counted.`,
      '',
    ));
  }

  const grew = result.grown.length + result.partial.length + result.late.length > 0;
  if (!grew && result.enough !== false) {
    lines.push('', REPEAT_DOC);
  }
  return lines.join('\n');
}
