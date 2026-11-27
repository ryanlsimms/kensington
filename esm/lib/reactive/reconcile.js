import { stopRangeBetween, stopRemoved } from './dom-tracker.js';
import { keyedElements, moveBefore } from './keyed-dom.js';
import { KENSINGTON_KEY } from './map-with-key.js';
import { captureState, restoreFormState, restoreViewState } from './preserve-state.js';
import { getSharedReactiveState } from './shared-state.js';

// Reconciliation key per DOM node. Populated when reconcile inserts a new node for a keyed
// item. Read on the next render via WeakMap. Keys live in JS land so the rendered DOM stays
// clean of internal bookkeeping.
const sharedState = getSharedReactiveState('reconcile', () => ({
  nodeKeys: new WeakMap(),
}));

function itemKey(item) {
  if (item === null || typeof item !== 'object') { return null; }
  const key = item[KENSINGTON_KEY];
  if (key !== undefined) { return key; }
  // Stable tag instances passed directly (without mapWithKey) get the tag itself as an
  // implicit key. The reconciler can then recognize the same tag across renders without
  // requiring the user to thread an explicit key through.
  if (item._isKensingtonTag === true) { return item; }
  return null;
}

function itemRenderOptions(item, options) {
  return item[KENSINGTON_KEY] === undefined || options?._keyedRow ? options : { ...options, _keyedRow: true };
}

function itemToNode(item, renderOptions) {
  if (item !== null && item !== undefined && typeof item.toElement === 'function') {
    const cached = item.getDomElement?.();
    if (cached && typeof item._resolveNamespace === 'function') {
      const namespace = item._resolveNamespace(renderOptions?._parentContext);
      if (cached.namespaceURI !== namespace) {
        return item.toElement(itemRenderOptions(item, renderOptions));
      }
    }
    return cached ?? item.toElement(itemRenderOptions(item, renderOptions));
  }
  if (item === null || item === undefined || item === false) {
    return document.createTextNode('');
  }
  return document.createTextNode(String(item));
}

// A matched key can produce a new tag when the row renderer runs again.
function tagNeedsUpdate(item, node) {
  if (item === null || typeof item !== 'object') { return false; }
  if (item._isKensingtonTag !== true) { return false; }
  if (typeof item.getDomElement !== 'function') { return false; }
  if (keyedElements.get(node)?.tag === item) { return false; }
  const cached = item.getDomElement();
  return cached !== node && cached !== item; // cached === item shows up for tags that don't render to a single node
}

// Items may themselves be arrays. The common case is a flat array, so detect once and avoid
// a generator allocation. The rare nested case flattens into a temporary buffer.
function flattenInto(items, out) {
  for (let i = 0; i < items.length; i++) {
    const v = items[i];
    if (Array.isArray(v)) { flattenInto(v, out); }
    else { out.push(v); }
  }
}

function flattenIfNeeded(items) {
  for (let i = 0; i < items.length; i++) {
    if (Array.isArray(items[i])) {
      const out = [];
      flattenInto(items, out);
      return out;
    }
  }
  return items;
}

// false/true/'' are common conditional-content patterns (`cond && t.span()`) that resolve to
// nothing. null/undefined likewise. Treat them all as "skip".
function isRenderableItem(item) {
  return item !== null && item !== undefined && item !== false && item !== true && item !== '';
}

// Strip non-renderable items so the bidirectional pass can index by position. The hot path
// (everything renderable) returns the input array directly with no allocation.
function filterRenderable(items) {
  for (let i = 0; i < items.length; i++) {
    if (!isRenderableItem(items[i])) {
      const out = [];
      for (let j = 0; j < items.length; j++) {
        if (isRenderableItem(items[j])) { out.push(items[j]); }
      }
      return out;
    }
  }
  return items;
}

function isTextItem(item) {
  return item === null || typeof item !== 'object' || typeof item.toElement !== 'function';
}

function reconcileChildren(parent, endAnchor, items, oldChildren, renderOptions, updateNode) {
  let oldStart = 0;
  let oldEnd = oldChildren.length - 1;
  let newStart = 0;
  let newEnd = items.length - 1;
  let trailingFence = endAnchor;

  while (oldStart <= oldEnd && newStart <= newEnd) {
    const oldStartNode = oldChildren[oldStart];
    const oldEndNode = oldChildren[oldEnd];
    const oldStartKey = sharedState.nodeKeys.get(oldStartNode);
    const oldEndKey = sharedState.nodeKeys.get(oldEndNode);
    const newStartKey = itemKey(items[newStart]);
    const newEndKey = itemKey(items[newEnd]);

    if (oldStartNode.nodeType === 3 && isTextItem(items[newStart])) {
      const text = String(items[newStart]);
      if (oldStartNode.nodeValue !== text) { oldStartNode.nodeValue = text; }
      oldStart++;
      newStart++;
    } else if (oldStartKey === newStartKey && oldStartKey !== undefined) {
      if (tagNeedsUpdate(items[newStart], oldStartNode)) {
        oldChildren[oldStart] = updateNode(oldStartNode, items[newStart], oldStartKey);
      }
      oldStart++;
      newStart++;
    } else if (oldEndKey === newEndKey && oldEndKey !== undefined) {
      // Suffix match.
      if (tagNeedsUpdate(items[newEnd], oldEndNode)) {
        oldChildren[oldEnd] = updateNode(oldEndNode, items[newEnd], oldEndKey);
      }
      trailingFence = oldChildren[oldEnd];
      oldEnd--;
      newEnd--;
    } else if (oldStartKey === newEndKey && oldStartKey !== undefined) {
      // Head moved to tail.
      let node = oldStartNode;
      if (tagNeedsUpdate(items[newEnd], oldStartNode)) {
        node = updateNode(oldStartNode, items[newEnd], oldStartKey);
        oldChildren[oldStart] = node;
      }
      moveBefore(parent, node, oldEndNode.nextSibling);
      trailingFence = node;
      oldStart++;
      newEnd--;
    } else if (oldEndKey === newStartKey && oldEndKey !== undefined) {
      // Tail moved to head. The js-framework-benchmark swap test lives here.
      let node = oldEndNode;
      if (tagNeedsUpdate(items[newStart], oldEndNode)) {
        node = updateNode(oldEndNode, items[newStart], oldEndKey);
        oldChildren[oldEnd] = node;
      }
      moveBefore(parent, node, oldStartNode);
      oldEnd--;
      newStart++;
    } else {
      break; // Fall through to the keymap path.
    }
  }

  // Track the first already-positioned node after the remaining range as branches run.
  // Moves change live DOM order without changing oldChildren's snapshot order, so deriving
  // this fence from oldChildren after the loop can point at the wrong node.

  if (oldStart > oldEnd) {
    // Pure inserts. Append every remaining new item before the trailing fence.
    while (newStart <= newEnd) {
      const item = items[newStart++];
      const node = itemToNode(item, renderOptions);
      const key = itemKey(item);
      if (key !== null) { sharedState.nodeKeys.set(node, key); }
      parent.insertBefore(node, trailingFence);
    }
    return;
  }

  if (newStart > newEnd) {
    // Pure removals. Drop every remaining old child.
    while (oldStart <= oldEnd) {
      const node = oldChildren[oldStart++];
      node.remove();
      stopRemoved(node);
    }
    return;
  }

  // Mixed middle. Build a keymap from the remaining old range and walk the new range from
  // right to left so the insert-before reference is always the previous iteration's node.
  // Real-world workloads (sorts, filters, single edits) finish above.
  const keymap = new Map();
  for (let i = oldStart; i <= oldEnd; i++) {
    const node = oldChildren[i];
    const key = sharedState.nodeKeys.get(node);
    if (key !== undefined) { keymap.set(key, i); }
  }

  let insertRef = trailingFence;
  for (let i = newEnd; i >= newStart; i--) {
    const item = items[i];
    const key = itemKey(item);
    const oldIndex = key === null ? undefined : keymap.get(key);
    let node;
    if (oldIndex === undefined) {
      node = itemToNode(item, renderOptions);
      if (key !== null) { sharedState.nodeKeys.set(node, key); }
      parent.insertBefore(node, insertRef);
    } else {
      node = oldChildren[oldIndex];
      oldChildren[oldIndex] = null;
      keymap.delete(key);
      if (tagNeedsUpdate(item, node)) {
        node = updateNode(node, item, key);
      }
      moveBefore(parent, node, insertRef);
    }
    insertRef = node;
  }

  // Remove any old middle nodes that no new item claimed.
  for (let i = oldStart; i <= oldEnd; i++) {
    const node = oldChildren[i];
    if (node !== null) {
      node.remove();
      stopRemoved(node);
    }
  }
}

// Reconciliation against signal-content. Items produced by `signal.mapWithKey` carry their
// reconciliation key on a Kensington-internal property, which is stamped onto the live DOM
// node via the nodeKeys WeakMap. The rendered DOM is left clean of bookkeeping.
//
// Algorithm. Vue 2 / Inferno style bidirectional reconciliation. Four cheap cases handle the
// common shapes with at most one DOM mutation each. Anything that falls through hits the
// keymap path at the bottom. Hot paths (no change, swap, contiguous insert, contiguous
// remove, head-to-tail move) finish without building the keymap.
export function reconcile(parent, startAnchor, endAnchor, newItems, renderOptions) {
  // Code that set textContent or innerHTML on the parent removed the anchors. The slot is gone, so
  // there is nowhere to write, and walking from a detached anchor would throw.
  if (startAnchor.parentNode !== parent || endAnchor.parentNode !== parent) {
    return;
  }
  const items = filterRenderable(flattenIfNeeded(newItems));

  // Clear fast path. One TreeWalker plus Range.deleteContents beats a per-row remove loop
  // because each individual removal goes through its own DOM mutation and observer record.
  if (items.length === 0 && startAnchor.nextSibling !== endAnchor) {
    stopRangeBetween(startAnchor.nextSibling, endAnchor);
    const range = document.createRange();
    range.setStartAfter(startAnchor);
    range.setEndBefore(endAnchor);
    range.deleteContents();
    return;
  }

  // Snapshot the current children. Array index access is faster than Map.get on the slow
  // path and lets the bidirectional pass advance and retreat from both ends in O(1).
  const oldChildren = [];
  for (let node = startAnchor.nextSibling; node !== endAnchor; node = node.nextSibling) {
    oldChildren.push(node);
  }

  // Batch layout reads for rows that need replacement. In-place updates do not
  // need to capture browser state.
  const oldByKey = new Map(oldChildren.map(node => [sharedState.nodeKeys.get(node), node]));
  const states = new Map();
  for (const item of items) {
    const old = oldByKey.get(itemKey(item));
    if (old && tagNeedsUpdate(item, old)
      && !item._canPatchKeyedElement?.(old, itemRenderOptions(item, renderOptions))) {
      states.set(old, captureState(old));
    }
  }
  const restored = [];
  function updateNode(oldNode, item, key) {
    const options = itemRenderOptions(item, renderOptions);
    const saved = states.get(oldNode);
    if (!saved) {
      const updated = item._patchKeyedElement?.(oldNode, options);
      if (updated) { return updated; }
    }
    const state = saved ?? captureState(oldNode);
    const fresh = item.toElement(options);
    sharedState.nodeKeys.set(fresh, key);
    parent.insertBefore(fresh, oldNode);
    oldNode.remove();
    stopRemoved(oldNode);
    restored.push([fresh, state]);
    return fresh;
  }
  try {
    reconcileChildren(parent, endAnchor, items, oldChildren, renderOptions, updateNode);
  } finally {
    for (const [node, state] of restored) { restoreFormState(node, state); }
    for (const [node, state] of restored) { restoreViewState(node, state); }
  }
}
