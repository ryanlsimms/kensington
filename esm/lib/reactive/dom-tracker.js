import { notifyDomTrack, notifyDomUntrack } from './devtools.js';
import { getSharedReactiveState } from './shared-state.js';

// Single per-element record. Any subset of { stop, connect, persist } may be present.
// An entry survives stop or connect cleanup if its other half is still in use (persist=true).
// Entries are held in a WeakMap so an element created with toElement() but never inserted
// (and then dropped by the caller) does not stay pinned by this module.
const state = getSharedReactiveState('dom-tracker', () => ({
  entries: new WeakMap(),
  contentTracked: new WeakSet(),
  hasAnyTracked: false,
  observer: null,
}));

// `hasAnyTracked` gates the MutationObserver callback's per-record work. It's a one-shot
// latch: once anything has ever been tracked, the observer always runs. We don't try to
// decrement it on cleanup because the only saving would be when an app temporarily reaches
// zero tracked elements, which is rare in practice; in exchange we skip a
// FinalizationRegistry.register call per tracked element (measurable in benchmarks that
// create tens of thousands of reactive elements).

// Bitmask for TreeWalker: elements (NodeFilter.SHOW_ELEMENT = 0x1) + comments
// (NodeFilter.SHOW_COMMENT = 0x80). LiteralTag and CommentTag track their anchor comments.
// Text nodes are never tracked, so skip them.
const SHOW_ELEMENT_AND_COMMENT = 129;

function getOrCreate(element) {
  let entry = state.entries.get(element);
  if (entry === undefined) {
    entry = {};
    state.entries.set(element, entry);
    state.hasAnyTracked = true;
    notifyDomTrack();
  }
  return entry;
}

function deleteEntry(element, entry) {
  state.entries.delete(element);
  notifyDomUntrack(entry.bindingDevIds);
}

function clearStop(entry, element) {
  delete entry.stop;
  if (!entry.persist) {
    delete entry.connect;
    delete entry.persist;
  }
  if (entry.connect === undefined && entry.stop === undefined) {
    deleteEntry(element, entry);
  }
}

// Stops the effect registered on `element` if there is one. Shared by every code path
// that drops tracked elements out of the DOM (single removal, range removal, MO observer).
function stopOne(element, entry) {
  if (entry.stop === undefined) { return; }
  const stop = entry.stop;
  clearStop(entry, element);
  stop();
}

function visitShadow(node, fn, walk) {
  const root = state.shadowRoots?.get(node);
  if (root) {
    for (const child of root.childNodes) { walk(child, fn); }
  }
}

// Walks the subtree rooted at `node` (including `node` itself) and invokes `fn(el, entry)`
// for every tracked element or comment found. When `node` is a persist root, descendant
// non-element nodes are skipped so that the comment-anchor entries owned by LiteralTag and
// CommentTag are not collateral damage of a persist parent's pause-on-removal cycle.
function visit(node, fn) {
  const own = state.entries.get(node);
  if (own !== undefined) { fn(node, own); }
  if (node.nodeType !== 1) { return; }
  const skipComments = own?.persist === true;
  visitShadow(node, fn, visit);
  const walker = node.ownerDocument.createTreeWalker(node, SHOW_ELEMENT_AND_COMMENT);
  for (let el = walker.nextNode(); el !== null; el = walker.nextNode()) {
    if (skipComments && el.nodeType !== 1) { continue; }
    const entry = state.entries.get(el);
    if (entry !== undefined) { fn(el, entry); }
    visitShadow(el, fn, visit);
  }
}

// Template contents are owned by a separate DocumentFragment and are not descendants of
// the <template> node for TreeWalker or MutationObserver purposes. When a template leaves
// the live document, explicitly stop bindings in its inert content tree as well.
function visitTemplateContents(node, fn) {
  if (node.nodeType !== 1) { return; }
  if (node.localName === 'template' && node.content !== undefined) {
    for (const child of node.content.childNodes) {
      visit(child, fn);
      visitTemplateContents(child, fn);
    }
  }
  for (const child of node.children) {
    visitTemplateContents(child, fn);
  }
}

// Snapshot stop registrations before invoking user code. Parent cleanup may remove
// descendants or template contents, so a live traversal during teardown can miss them.
function collectStop(stops, element, entry) {
  if (entry.stop !== undefined) { stops.push({ element, entry, stop: entry.stop }); }
}

function stopCollected(stops) {
  const callbacks = [];
  for (const { element, entry, stop } of stops) {
    if (state.entries.get(element) !== entry || entry.stop !== stop) { continue; }
    // Detach all captured registrations first. Reentrant teardown must not run
    // a descendant's cleanup again or consume a newly registered connection.
    clearStop(entry, element);
    callbacks.push(stop);
  }
  for (const stop of callbacks) { stop(); }
}

function collectRemoved(node, stops) {
  const collect = (element, entry) => collectStop(stops, element, entry);
  visit(node, collect);
  visitTemplateContents(node, collect);
}

export function stopRemoved(node) {
  const stops = [];
  collectRemoved(node, stops);
  stopCollected(stops);
}

// Stop tracked effects across an entire sibling range in a single TreeWalker pass.
// Capture the full half-open range before any cleanup can mutate its live nodes.
export function stopRangeBetween(firstNode, endAnchor) {
  if (firstNode === null || firstNode === endAnchor) { return; }
  if (!state.hasAnyTracked) { return; }
  const parent = firstNode.parentNode;
  if (parent === null) { return; }
  const stops = [];
  const collect = (element, entry) => collectStop(stops, element, entry);
  const walker = (parent.ownerDocument ?? document).createTreeWalker(parent, SHOW_ELEMENT_AND_COMMENT);
  walker.currentNode = firstNode;
  for (let node = firstNode; node !== null && node !== endAnchor; node = walker.nextNode()) {
    const entry = state.entries.get(node);
    if (entry !== undefined) { collect(node, entry); }
    visitShadow(node, collect, visit);
    if (node.nodeType === 1 && node.localName === 'template') {
      visitTemplateContents(node, collect);
    }
  }
  stopCollected(stops);
}

function fireConnected(node) {
  visit(node, (_, entry) => {
    if (entry.connect !== undefined) { entry.connect(); }
  });
}

function observeRoot(root) {
  // An older bundle may have initialized the shared tracker first.
  state.observedRoots ??= new WeakSet();
  const { observedRoots } = state;
  if (observedRoots.has(root)) { return; }
  observedRoots.add(root);
  state.observer.observe(root, { childList: true, subtree: true });
}

function buildObserver() {
  if (state.observer !== null) { return; }
  state.observer = new MutationObserver(records => {
    if (!state.hasAnyTracked) { return; }
    for (const record of records) {
      for (const node of record.removedNodes) {
        if (!node.isConnected) { stopRemoved(node); }
      }
      for (const node of record.addedNodes) {
        fireConnected(node);
      }
    }
  });
  observeRoot(document);
}

// A pending custom element can be inserted into a shadow tree or another document.
export function observeDomRoot(element) {
  buildObserver();
  for (let root = element.getRootNode(); root.host; root = root.host.getRootNode()) {
    (state.shadowRoots ??= new WeakMap()).set(root.host, root);
    observeRoot(root);
  }
  if (element.ownerDocument.defaultView) { observeRoot(element.ownerDocument); }
}

export function hasLostBrowsingContext(element) {
  const doc = element.ownerDocument;
  // An unobserved iframe can disappear after upgrading a pending element. A
  // windowless staging document can also contain elements that were already defined.
  if (doc.defaultView !== null) { return false; }
  if (state.discardedDocuments?.has(doc) || state.observedRoots?.has(doc)) { return true; }
  for (let node = element; node; node = node.parentNode ?? node.host) {
    const pendingUpgrade = state.entries.get(node)?.pendingUpgrade;
    if (typeof pendingUpgrade === 'function' && pendingUpgrade()) { return true; }
  }
  return false;
}

export function stopLostBrowsingContext(element) {
  const doc = element.ownerDocument;
  state.discardedDocuments ??= new WeakSet();
  const discarded = state.discardedDocuments;
  const stops = [];
  if (!discarded.has(doc)) {
    discarded.add(doc);
    if (doc.documentElement) { collectRemoved(doc.documentElement, stops); }
  }
  // The triggering element may already have left the discarded document's tree.
  collectRemoved(element, stops);
  stopCollected(stops);
}

export function isConnectedToDom(element) {
  return element.isConnected && !hasLostBrowsingContext(element);
}

export function connectTracked(element) {
  state.entries.get(element)?.connect?.();
}

export function trackForStop(element, stop, devIds = []) {
  buildObserver();
  const entry = getOrCreate(element);
  entry.stop = stop;
  if (devIds.length > 0) { entry.bindingDevIds = devIds; }
}

export function untrackForStop(element, stop) {
  const entry = state.entries.get(element);
  if (entry?.stop === stop) { clearStop(entry, element); }
}

export function trackForConnect(element, fn, persist = false, pendingUpgrade) {
  buildObserver();
  const entry = getOrCreate(element);
  entry.connect = fn;
  entry.persist = persist;
  if (pendingUpgrade) { entry.pendingUpgrade = pendingUpgrade; }
}

export function clearPendingUpgrade(element) {
  const entry = state.entries.get(element);
  if (entry?.pendingUpgrade) { delete entry.pendingUpgrade; }
}

export function addOnStop(element, fn) {
  const entry = state.entries.get(element);
  if (entry === undefined || entry.stop === undefined) { return; }
  const existing = entry.stop;
  entry.stop = () => { existing(); fn(); };
}

export function markContentTracked(element) {
  state.contentTracked.add(element);
}

export function isTracked(element) {
  return state.entries.get(element)?.stop !== undefined;
}

export function isContentTracked(element) {
  return state.contentTracked.has(element);
}

export function stopTracked(element) {
  const entry = state.entries.get(element);
  if (entry !== undefined) { stopOne(element, entry); }
}
