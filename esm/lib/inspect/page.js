// The page against the state, for kensington/inspect. Compares what each binding wrote with the
// state, and what its element reads back now with what it read back after that write. Finds
// bindings that stopped while their element is back in the page, and matches elements to the
// bindings on them. Browser only. In Node every check finds nothing.

import { _peek } from '../reactive/signal.js';
import {
  activeFirst,
  describeElement,
  describeReads,
  isStopped,
  LIST_DEPTH,
  pageRootOf,
  parentAcross,
  shadowHost,
} from './entities.js';
import { formatValue } from './format.js';
import { boundSignalOf, inspectState, platformCall, platformGet, readBack } from './hook.js';
import { sourceOf } from './source.js';

// The active element of a document or shadow root, or undefined when there is none.
function activeElementOf(root) {
  const active = root === null || root === undefined ? undefined : platformGet(root, 'activeElement');
  return active === null ? undefined : active;
}

// True when the element, or something inside it, has focus. The document's active element is the
// shadow host when focus is inside a shadow root, so the walk follows each open shadow root's own
// active element down. A closed shadow root hides it, and :focus-within still sees through one.
// Each read goes through the platform. A read that fails counts as focused, so the check is skipped.
function isFocused(element) {
  try {
    let active = activeElementOf(platformGet(element, 'ownerDocument'));
    while (active !== undefined) {
      if (active === element || platformCall(element, 'contains', active) === true) {
        return true;
      }
      active = activeElementOf(platformGet(active, 'shadowRoot'));
    }
  } catch {
    return true;
  }
  try {
    return platformCall(element, 'matches', ':focus-within') === true;
  } catch {
    return false;
  }
}

function isPrimitive(value) {
  return value === null || (typeof value !== 'object' && typeof value !== 'function');
}

// What the element reads back now, when it differs from what it read back right after the
// binding's last write. Both reads come from the page, so the browser normalizing a value, such as
// a range input clamping it or an email input trimming it, is not a difference. Only targets the
// hook can read back are checked, and a prop on a focused element is skipped while the user may
// be typing in it.
function changedSince(meta, element) {
  const after = meta.readBack;
  if (after === undefined || after.removed === true || (meta.target.startsWith('prop:') && isFocused(element))) {
    return undefined;
  }
  // Content that holds tags holds other bindings too, and their updates change its text.
  const written = meta.lastApplied;
  if (meta.target === '(content)' && typeof written !== 'string' && typeof written !== 'number') {
    return undefined;
  }
  const now = readBack(meta);
  if (now === undefined) {
    return undefined;
  }
  if (now.removed === true) {
    return { removed: true, shown: now.value };
  }
  // A prop that returns a new object on every read cannot be compared.
  if (!isPrimitive(now.value) || !isPrimitive(after.value) || Object.is(now.value, after.value)) {
    return undefined;
  }
  return { shown: now.value, wroteShown: after.value };
}

// True when a content binding's two comments are no longer in one parent in that order. Checked
// without reading the slot's text, which for a long list costs far more than the walk. Each read
// goes through the platform, and a read that fails counts as not moved.
function slotMoved(meta) {
  const first = meta.slot?.[0]?.deref();
  const last = meta.slot?.[1]?.deref();
  if (first === undefined || last === undefined) {
    return false;
  }
  try {
    const parent = platformGet(first, 'parentNode');
    const lastParent = platformGet(last, 'parentNode');
    if (parent === undefined || lastParent === undefined) {
      return false;
    }
    if (parent === null || parent !== lastParent) {
      return true;
    }
    let node = platformGet(first, 'nextSibling');
    while (node !== null && node !== last) {
      if (node === undefined) {
        return false;
      }
      node = platformGet(node, 'nextSibling');
    }
    return node === null;
  } catch {
    return false;
  }
}

// The last run of a binding threw when no later run has started since.
function bindingRunThrew(meta) {
  const error = meta.lastError;
  return error !== undefined && error.run === (meta.runStarts ?? 0) && error.stoppedAfter !== true;
}

// Props whose setter can refuse a value. The element then keeps a value of its own, so the
// read back right after the write differs from what was written.
const VALUE_PROPS = new Set(['value', 'selectedIndex', 'checked']);

function localName(element) {
  const name = platformGet(element, 'localName');
  return typeof name === 'string' ? name : '';
}

function isSelect(element) {
  return localName(element) === 'select';
}

// The built-in form controls, whose value, checked, and selectedIndex convert what they are given
// in known ways. A custom element may store what it is given as it is, or convert it its own way.
function isFormControl(element) {
  const name = localName(element);
  return platformGet(element, 'namespaceURI') === 'http://www.w3.org/1999/xhtml'
    && (name === 'input' || name === 'select' || name === 'textarea');
}

// A number or range input reads back empty, or its default, for NaN or an infinity, which is how it
// shows that it holds no number. A binding written from valueAsNumber writes NaN when the field is cleared.
function isNumberField(element) {
  const type = localName(element) === 'input' ? platformGet(element, 'type') : undefined;
  return type === 'number' || type === 'range';
}

// A custom element whose value is not its own property yet reads it through a getter of its class,
// which may answer empty until the element has rendered once, as many do on their first frame.
function mayNotHaveRendered(element) {
  return localName(element).includes('-') && !Object.hasOwn(element, 'value');
}

// Whether a value-like prop read back something other than what the binding wrote, right after it
// wrote it. A select keeps no value that none of its options has. An input that cannot hold the
// value, such as a number input given text, reads back empty. Normalizing, such as a range input
// clamping a number or an email input trimming spaces, still reads back a value and is not counted.
// Nor is a value of only spaces or line breaks that a control reads back empty.
// An element that reads back exactly what was written took it, whatever kind of element it is.
function writeRefused(meta, element, written, after) {
  const prop = meta.target.startsWith('prop:') ? meta.target.slice('prop:'.length) : '';
  if (!VALUE_PROPS.has(prop) || after === undefined || after.removed === true || written === null
    || written === undefined || !isPrimitive(written) || Object.is(after.value, written)) {
    return false;
  }
  const control = isFormControl(element);
  if (prop === 'checked') {
    return control && after.value !== Boolean(written);
  }
  if (prop === 'selectedIndex') {
    return control && after.value !== Number(written);
  }
  if (typeof written === 'number' && !Number.isFinite(written) && isNumberField(element)) {
    return false;
  }
  const text = String(written);
  if (after.value === text) {
    return false;
  }
  // A text input drops line breaks and an email input trims spaces, so a value of only those
  // reads back empty and still took.
  if (control) {
    return isSelect(element) || (after.value === '' && text.trim() !== '');
  }
  return after.value === '' && text !== '' && !mayNotHaveRendered(element);
}

// What a refused select write most likely means, for the hint after it.
function selectHint(meta, element, written) {
  if (!isSelect(element)) {
    return undefined;
  }
  if (meta.target === 'prop:value') {
    return 'value';
  }
  const index = Number(written);
  if (Number.isInteger(index)) {
    return 'index';
  }
  return Number.isFinite(index) ? 'whole' : undefined;
}

/**
 * An active binding on a connected element whose page output disagrees with the state. Either
 * the binding missed a change or the element refused its write (`behind`), which is a fact, or the element no longer reads back
 * what it did right after the binding wrote it (`changed` or `removed`). Something outside the
 * binding did that, and the cause is only a guess.
 * @param {{ handle: object, meta: object }} record
 * @param {Set<object>} pendingRuns Runs the scheduler has queued, which are waiting for the flush.
 * @returns {object | undefined}
 */
export function pageMismatch(record, pendingRuns) {
  const { handle, meta } = record;
  const element = meta.elementRef?.deref();
  const bound = boundSignalOf(meta);
  if (meta.kind !== 'binding' || meta.state !== 'active' || bound === undefined
    || element === undefined || platformGet(element, 'isConnected') !== true || pendingRuns.has(handle)) {
    return undefined;
  }
  const current = _peek(bound).value;
  // Removed markers come first. A run after they were removed cannot write, so whatever else is off
  // follows from that.
  if (meta.target === '(content)' && slotMoved(meta)) {
    const now = readBack(meta);
    if (now?.removed === true) {
      const written = meta.applied === true ? meta.lastApplied : current;
      return { behind: false, changed: false, removed: true, shown: now.value, written };
    }
  }
  if (meta.applied === true && !Object.is(meta.lastApplied, current)) {
    const threw = bindingRunThrew(meta);
    const error = threw ? meta.lastError.message : undefined;
    return { behind: true, threw, error, written: meta.lastApplied, current };
  }
  // The element refused the write, so the page and the state disagree. That is a fact, not a guess.
  // A focused element is skipped, since the user may be typing in it and what it shows is theirs.
  if (meta.applied === true && writeRefused(meta, element, meta.lastApplied, meta.readBack) && !isFocused(element)) {
    const now = readBack(meta);
    if (now !== undefined && writeRefused(meta, element, meta.lastApplied, now)) {
      return {
        behind: true,
        refused: true,
        select: selectHint(meta, element, meta.lastApplied),
        written: meta.lastApplied,
        current,
        shown: now.value,
        wroteShown: meta.readBack.value,
      };
    }
  }
  const other = changedSince(meta, element);
  if (other === undefined) {
    return undefined;
  }
  const written = meta.applied === true ? meta.lastApplied : current;
  return { behind: false, changed: other.removed !== true, ...other, written };
}

// A value the element reads back, as the page check prints it. An attribute that is present with
// an empty value, as a boolean attribute is, reads as "present".
export function readBackText(target, value, removed) {
  if (!removed && target !== '(content)' && !target.startsWith('prop:')) {
    if (value === null) {
      return 'no attribute';
    }
    if (value === '') {
      return 'present';
    }
  }
  return formatValue(value, LIST_DEPTH);
}

export function pageMismatches(records, pendingRuns) {
  if (typeof globalThis.document === 'undefined') {
    return [];
  }
  const found = [];
  for (const record of records) {
    const mismatch = pageMismatch(record, pendingRuns);
    if (mismatch !== undefined) {
      const { target } = record.meta;
      found.push({
        id: record.meta.id,
        kind: record.meta.kind,
        label: record.meta.label,
        source: '',
        element: describeElement(record.meta),
        reads: describeReads(record.meta),
        ...mismatch,
        written: formatValue(mismatch.written, LIST_DEPTH),
        current: mismatch.current === undefined ? undefined : formatValue(mismatch.current, LIST_DEPTH),
        shown: mismatch.behind && mismatch.refused !== true
          ? undefined
          : readBackText(target, mismatch.shown, mismatch.removed === true),
        wroteShown: mismatch.wroteShown === undefined ? undefined : readBackText(target, mismatch.wroteShown, false),
      });
    }
  }
  return found;
}

// Bindings and tag effects that stopped when their element left the page, where the same
// element is back in the page now. Moving an element out and in again stops its bindings
// unless the tag, or a parent, has persist: true.
export function stoppedOnPage(records) {
  const stopped = inspectState.stoppedWithElement;
  const activeTargets = new Map();
  for (const { meta } of records) {
    const element = isStopped(meta) ? undefined : meta.elementRef?.deref();
    if (element !== undefined) {
      if (!activeTargets.has(element)) {
        activeTargets.set(element, new Set());
      }
      activeTargets.get(element).add(meta.target);
    }
  }
  const found = [];
  for (let i = stopped.length - 1; i >= 0; i--) {
    const { meta, tick } = stopped[i];
    const element = meta.elementRef.deref();
    if (element === undefined || meta.state !== 'stopped') {
      stopped.splice(i, 1);
      continue;
    }
    // A rerender that bound the same element again has replaced this binding.
    if (platformGet(element, 'isConnected') === true && activeTargets.get(element)?.has(meta.target) !== true) {
      found.push({
        id: meta.id,
        kind: meta.kind,
        label: meta.label,
        source: meta.kind === 'binding' ? '' : sourceOf(meta),
        element: describeElement(meta),
        reads: describeReads(meta),
        tick,
      });
    }
  }
  return found.reverse();
}

// A binding whose element is not in the document is normal for a moment, between
// toElement() and insertion. It is only reported as a leak once two summaries in a row
// have seen it detached while still subscribed.
export function reportedLeaks(liveEntities, baseline) {
  const detached = liveEntities.filter(entity => entity.detachedButActive);
  const seen = new Set(detached.map(entity => entity.id));
  const leaks = detached.filter(entity => baseline.detached.has(entity.id));
  return { leaks, seen };
}

// The root of a node. `known` holds the roots found so far in one search, by node, so many bound
// elements under one parent walk up from it once. Each parent is read through the platform.
function rootOf(node, known) {
  const path = [];
  let current = node;
  let root;
  while (root === undefined) {
    if (known.has(current)) {
      root = known.get(current);
      continue;
    }
    const parent = platformGet(current, 'parentNode');
    if (parent === null || parent === undefined) {
      root = current;
    } else {
      path.push(current);
      current = parent;
    }
  }
  for (const step of path) {
    known.set(step, root);
  }
  known.set(current, root);
  return root;
}

// True when a node sits inside an element, also through shadow roots, so a custom element holds
// the bindings its shadow root renders. contains() stops at a shadow root. Inspect holds the
// bound element, so it can reach the host of a closed shadow root too.
export function holdsNode(ancestor, node) {
  let current = node;
  while (current !== null && current !== undefined) {
    if (current === ancestor) {
      return true;
    }
    current = parentAcross(current);
  }
  return false;
}

// The elements a CSS selector matches in the document. When none does, or when `shadow` is true,
// the shadow roots that hold a bound element are searched too, since querySelectorAll() does not
// reach into them. Throws for an invalid selector, which the caller reports.
function queryTargets(records, selector, options = {}) {
  const matched = [...globalThis.document.querySelectorAll(selector)];
  if (matched.length > 0 && options.shadow !== true) {
    return matched;
  }
  const roots = new Set();
  const known = new Map();
  for (const record of records) {
    const element = record.meta.elementRef?.deref();
    for (let node = element; node !== undefined && node !== null; node = shadowHost(rootOf(node, known))) {
      const root = rootOf(node, known);
      if (shadowHost(root) === null || roots.has(root)) {
        break;
      }
      roots.add(root);
    }
  }
  const found = new Set(matched);
  // A shadow root with no platform querySelectorAll is left out, since what it holds is unknown.
  for (const root of roots) {
    for (const element of platformCall(root, 'querySelectorAll', selector) ?? []) {
      if (!found.has(element)) {
        found.add(element);
        matched.push(element);
      }
    }
  }
  return matched;
}

// The records whose element is one of `elements`, or sits inside one, also through shadow roots.
// Each record walks up from its element once, so many matches cost no more than one.
function recordsInside(records, elements) {
  const wanted = new Set(elements);
  const known = new Map();
  function inside(node) {
    const path = [];
    let answer = false;
    let current = node;
    while (current !== null && current !== undefined) {
      if (wanted.has(current)) {
        answer = true;
        break;
      }
      if (known.has(current)) {
        answer = known.get(current);
        break;
      }
      path.push(current);
      current = parentAcross(current);
    }
    for (const step of path) {
      known.set(step, answer);
    }
    return answer;
  }
  return records.filter(record => {
    const element = record.meta.elementRef?.deref();
    return element !== undefined && inside(element);
  });
}

// The records whose element matches a CSS selector, or sits inside an element that does. When
// the light DOM matches only elements with no bindings, the shadow roots are searched too.
// `elements` is what the selector matched, for the caller to reuse.
export function selectorTargets(records, target) {
  if (typeof globalThis.document === 'undefined') {
    return { matched: 0, records: [], elements: [] };
  }
  let matched;
  try {
    matched = queryTargets(records, target);
    let inside = recordsInside(records, matched);
    if (inside.length === 0 && matched.length > 0) {
      const deep = queryTargets(records, target, { shadow: true });
      if (deep.length > matched.length) {
        matched = deep;
        inside = recordsInside(records, matched);
      }
    }
    return { matched: matched.length, records: activeFirst(inside), elements: matched };
  } catch {
    return { matched: 0, records: [], elements: [] };
  }
}

// The records on an element from toElement(), or inside it, like a selector would find.
export function elementTargets(records, target) {
  const inside = records.filter(record => {
    const element = record.meta.elementRef?.deref();
    return element !== undefined && holdsNode(target, element);
  });
  return activeFirst(inside);
}

// Throws for an invalid selector, which the caller reports.
export function bindingMatches(meta, selector) {
  const element = meta.elementRef?.deref();
  if (element === undefined) {
    return false;
  }
  // The platform's matches, so an element that overrides it never runs app code. One with no
  // platform matches does not match.
  return platformCall(element, 'matches', selector) === true;
}

/**
 * True when an element is on the page. One in the content of a <template> on the page counts, since
 * its bindings keep updating there and leave with the template. A read that fails counts as on the
 * page, so the element is never reported as a leak. See pageRootOf.
 * @param {object} element
 * @returns {boolean}
 */
export function isOnPage(element) {
  return pageRootOf(element) !== undefined;
}

/**
 * True when the element of a binding or tag effect is on the page now. See isOnPage.
 * @param {object | undefined} meta
 * @returns {boolean}
 */
export function onPage(meta) {
  const element = meta?.elementRef?.deref();
  return element !== undefined && isOnPage(element);
}
