import { __slim__ } from '../attributes.js';
import { inspectState, noteBindingSlot, noteKeyedPatch, recordTagOrigin, tagOriginOf } from '../lib/inspect/hook.js';
import { isProxyValue } from '../lib/inspect/shared.js';
import { hasLostBrowsingContext, isConnectedToDom, markContentTracked, stopLostBrowsingContext,
  stopRemoved, stopTracked } from '../lib/reactive/dom-tracker.js';
import {
  hasExpectedChildren, keyedElements, removeSlot, updateKeyedChildren,
} from '../lib/reactive/keyed-dom.js';
import { createLifecycle } from '../lib/reactive/lifecycle.js';
import { captureState, restoreState } from '../lib/reactive/preserve-state.js';
import { reconcile } from '../lib/reactive/reconcile.js';
import { withRuntimeValidation } from '../lib/reactive/runtime-guard.js';
import { _bindingEffect, isKensingtonSignal } from '../lib/reactive/signal.js';
import {
  bindAttributeObject, preflightAttributeSnapshots, prepareAttributeBindings, SUBTREE_SIGNAL_KEY,
} from '../lib/render/attributes.js';
import { normalizeBooleanAttribute } from '../lib/render/boolean-attributes.js';
import { deferCustomElementProps, trackCustomElementProps } from '../lib/render/custom-element-props.js';
import {
  HTML_NAMESPACE,
  MATH_NAMESPACE,
  namespaceName,
  removeDomAttribute,
  setDomAttribute,
  SVG_NAMESPACE,
} from '../lib/render/namespaces.js';
import { createPropWriter } from '../lib/render/prop-events.js';
import {
  attributeArray,
  attributeString,
  contentIsShort,
  renderToString,
} from '../lib/render/serialize.js';
import { createStyleWriter } from '../lib/render/style-writer.js';
import {
  attributeIsValid,
  attributeValueIsValid,
  expandedAttributeValidator,
  isValidNamespaceAttribute,
  validate,
  validateAttributeByType,
} from '../lib/render/validate.js';
import showInvalid from '../lib/util/show-invalid.js';
import { camelToKebab, preserveSpaces } from '../lib/util/text-utils.js';

const SVG_HTML_INTEGRATION_POINTS = new Set(['desc', 'foreignObject', 'title']);
const MATH_TEXT_INTEGRATION_POINTS = new Set(['mi', 'mo', 'mn', 'ms', 'mtext']);
const MATH_TEXT_EXCEPTIONS = Object.freeze({
  malignmark: MATH_NAMESPACE,
  mglyph: MATH_NAMESPACE,
});
const ANNOTATION_XML_EXCEPTIONS = Object.freeze({ svg: HTML_NAMESPACE });
let keyedAttributePreparation;
let hasStrictAttributeValidation = false;

function ownEnumerableValue(obj, key) {
  try {
    return Object.prototype.propertyIsEnumerable.call(obj, key) ? obj[key] : undefined;
  } catch {
    return undefined;
  }
}

function isKensingtonTag(c) {
  return c !== null && typeof c === 'object' && c._isKensingtonTag === true;
}

function isValidContentItem(c, contentIsLiteral) {
  if (typeof c === 'string') {
    return true;
  }
  if (typeof c === 'number') {
    return isFinite(c); // NaN/Infinity cannot be rendered as text
  }
  // literal tags (script/style) accept only raw strings, not child tag objects
  return !contentIsLiteral
    && (isKensingtonTag(c) || isKensingtonSignal(c));
}

function isPropWritable(element, propName) {
  let obj = element;
  while (obj !== null) {
    const desc = Object.getOwnPropertyDescriptor(obj, propName);
    if (desc) {
      if (desc.set !== undefined) { return true; }
      if ('writable' in desc) { return desc.writable === true; }
      return false;
    }
    obj = Object.getPrototypeOf(obj);
  }
  return false;
}

function collectInto(items, out, seen) {
  for (let i = 0; i < items.length; i++) {
    const c = items[i];
    // false/true arise from conditional content patterns. someCondition && t.span(...)
    if (c === undefined || c === null || c === '' || c === false || c === true) { continue; }
    if (Array.isArray(c)) {
      // Cycle detection. A content array appearing twice is always circular, not a legitimate
      // reuse. Lazily allocate the Set since nested arrays in content are uncommon.
      if (seen === undefined) { seen = new Set(); }
      if (seen.has(c)) { continue; }
      seen.add(c);
      collectInto(c, out, seen);
      continue;
    }
    out.push(c);
  }
}

// How deep attribute values are searched for a signal, as in { data: { bs: { toggle: signal } } },
// and how many entries of each level. A prop can hold a large array of data, which holds no signal
// an attribute binds.
const SIGNAL_SEARCH_DEPTH = 3;
const SIGNAL_SEARCH_KEYS = 64;

// Whether an attribute value holds a signal, directly or in a nested object or array. Only called
// while kensington/inspect is active. A Proxy, such as another library's reactive object, is not
// searched, since its traps could track reads, where Node can tell one apart.
function holdsSignal(value, depth) {
  if (value === null || typeof value !== 'object' || isProxyValue(value)) {
    return false;
  }
  if (isKensingtonSignal(value)) {
    return true;
  }
  if (depth === 0 || isKensingtonTag(value) || ArrayBuffer.isView(value)) {
    return false;
  }
  if (Array.isArray(value)) {
    const count = Math.min(value.length, SIGNAL_SEARCH_KEYS);
    for (let index = 0; index < count; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, index);
      if (descriptor !== undefined && 'value' in descriptor && holdsSignal(descriptor.value, depth - 1)) {
        return true;
      }
    }
    return false;
  }
  // Reads data properties only. Running an app getter here would change what the tag renders.
  for (const key of Object.keys(value).slice(0, SIGNAL_SEARCH_KEYS)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor !== undefined && 'value' in descriptor && holdsSignal(descriptor.value, depth - 1)) {
      return true;
    }
  }
  return false;
}

// Whether a tag binds a signal in its own attributes or content, so inspect records where it was created.
function hasSignalBinding(attrs, content) {
  for (const item of content) {
    if (isKensingtonSignal(item)) {
      return true;
    }
  }
  try {
    return holdsSignal(attrs, SIGNAL_SEARCH_DEPTH);
  } catch {
    // A Proxy trap that throws. Inspect then names the line from the binding's own stack.
    return false;
  }
}

function collectContent(items, seen) {
  const out = [];
  if (Array.isArray(items)) {
    collectInto(items, out, seen);
  } else if (items !== undefined && items !== null && items !== '' && items !== false && items !== true) {
    out.push(items);
  }
  return out;
}

function compatibleSlots(old, next) {
  if (old === next) { return true; }
  if (isKensingtonSignal(old)) { return isKensingtonSignal(next); }
  if (isKensingtonTag(old)) {
    return old._isKensingtonContentTag && old.tagName === next?.tagName;
  }
  return !isKensingtonTag(next) && !isKensingtonSignal(next);
}

function preflightKeyedAttributes(tag, preparation, subscriptions) {
  if (preparation.has(tag) || tag.getDomElement()?.isConnected) { return; }
  const entry = {};
  preparation.set(tag, entry);
  withRuntimeValidation(tag.validationLevel, tag.logger, () => {
    if (tag.validationLevel === 'error') {
      entry.attributes = tag.attributeArray();
      const validator = expandedAttributeValidator(tag);
      entry.snapshots = preflightAttributeSnapshots(entry.attributes, validator, subscriptions);
    }
    const visit = item => {
      if (isKensingtonTag(item) && typeof item.attributeArray === 'function') {
        preflightKeyedAttributes(item, preparation, subscriptions);
      } else if (Array.isArray(item)) {
        for (const child of item) { visit(child); }
      } else if (isKensingtonSignal(item) && !preparation.has(item)) {
        preparation.set(item, null);
        subscriptions.push(_bindingEffect(item, visit));
      }
    };
    for (const item of tag.content) { visit(item); }
  });
}

export default class ContentTag {
  #connectedCallbacks = [];
  #disconnectedCallbacks = [];
  #effectCallbacks = [];
  #domElement = null;

  constructor(options) {
    this.tagName = options.tagName;
    const attrs = options.attributes;
    this.attributes = attrs;
    // Most tags pass attributes that don't include any of the meta keys, so derive them
    // all from a single property access rather than three independent `attrs?.x` reads.
    if (attrs === null || attrs === undefined) {
      this.prop = null;
      this.styleProps = null;
      this.persist = false;
    } else {
      this.prop = attrs.prop ?? null;
      this.persist = attrs.persist ?? false;
      const rawStyle = attrs.style ?? null;
      let hasSignalStyleProp = false;
      if (rawStyle !== null && typeof rawStyle === 'object'
        && !isKensingtonSignal(rawStyle) && !Array.isArray(rawStyle)) {
        for (const k of Object.keys(rawStyle)) {
          let v;
          try { v = rawStyle[k]; } catch { continue; }
          if (isKensingtonSignal(v)) { hasSignalStyleProp = true; break; }
        }
      }
      this.styleProps = hasSignalStyleProp ? rawStyle : null;
    }
    this.additionalGlobalAttributes = options.additionalGlobalAttributes ?? {};
    this.allowedAttributeMap = options.allowedAttributeMap ?? new Map();
    this.customAttributeNames = options.customAttributeNames;
    this.skipElementAttributeValidation = options.skipElementAttributeValidation ?? false;
    this.contentIsLiteral = options.contentIsLiteral;
    this.indentationLevel = options.indentationLevel ?? 2;
    this.namespaces = options.namespaces;
    this.validationLevel = options.validationLevel;
    if (!__slim__ && this.validationLevel === 'error') { hasStrictAttributeValidation = true; }
    this.logger = options.logger;
    this.content = collectContent(options.content);
    this.namespacePolicy = options.namespacePolicy ?? {
      defaultNamespace: HTML_NAMESPACE,
      supportedNamespaces: [HTML_NAMESPACE],
    };
    this.encodeContent = options.encodeContent;
    // The slim core records nothing for inspect, so the slim build drops this.
    if (!__slim__ && inspectState.active && hasSignalBinding(attrs, this.content)) {
      recordTagOrigin(this);
    }
  }

  _resolveNamespace(parentContext) {
    const { defaultNamespace, supportedNamespaces } = this.namespacePolicy;
    if (parentContext === undefined) {
      return defaultNamespace;
    }

    const parentNamespace = parentContext.namespaceExceptions?.[this.tagName]
      ?? parentContext.namespace;

    if (supportedNamespaces.length > 1 && supportedNamespaces.includes(parentNamespace)) {
      return parentNamespace;
    }

    const startsForeignNamespaceFromHtml = parentNamespace === HTML_NAMESPACE && (
      (this.tagName === 'svg' && defaultNamespace === SVG_NAMESPACE)
      || (this.tagName === 'math' && defaultNamespace === MATH_NAMESPACE)
    );
    if (parentNamespace === defaultNamespace || startsForeignNamespaceFromHtml) {
      return defaultNamespace;
    }

    showInvalid(
      `namespace mismatch: <${this.tagName}> does not support the ${namespaceName(parentNamespace)} namespace in this tree`,
      this.validationLevel,
      this.logger,
    );
    return defaultNamespace;
  }

  _childRenderContext(namespace) {
    if (namespace === SVG_NAMESPACE && SVG_HTML_INTEGRATION_POINTS.has(this.tagName)) {
      return { namespace: HTML_NAMESPACE };
    }
    if (namespace === MATH_NAMESPACE && MATH_TEXT_INTEGRATION_POINTS.has(this.tagName)) {
      return { namespace: HTML_NAMESPACE, namespaceExceptions: MATH_TEXT_EXCEPTIONS };
    }
    if (namespace === MATH_NAMESPACE && this.tagName === 'annotation-xml') {
      const encoding = ownEnumerableValue(this.attributes, 'encoding');
      if (
        typeof encoding === 'string'
        && ['application/xhtml+xml', 'text/html'].includes(encoding.toLowerCase())
      ) {
        return { namespace: HTML_NAMESPACE };
      }
      return { namespace: MATH_NAMESPACE, namespaceExceptions: ANNOTATION_XML_EXCEPTIONS };
    }
    return { namespace };
  }

  effect(fn) {
    this.#effectCallbacks.push(fn);
    // A tag effect takes its line from the tag, like a binding. A tag with no binding has none yet.
    if (!__slim__ && inspectState.active && tagOriginOf(this) === undefined) {
      recordTagOrigin(this);
    }
    return this;
  }

  addConnectedCallback(fn) {
    this.#connectedCallbacks.push(fn);
    return this;
  }

  addDisconnectedCallback(fn) {
    this.#disconnectedCallbacks.push(fn);
    return this;
  }

  validate() { return validate(this); }

  isValidNamespaceAttribute(attr) { return isValidNamespaceAttribute(this, attr); }

  attributeIsValid(attr) { return attributeIsValid(this, attr); }

  attributeValueIsValid(attr, value) { return attributeValueIsValid(this, attr, value); }

  validateAttributeByType(type, value) { return validateAttributeByType(type, value); }

  validateContent() {
    // The common case is "everything valid"; scan once and only allocate a filtered array
    // when there's actually something to drop. For lists of thousands of tags this avoids
    // a per-render .filter() allocation that the simpler implementation would do.
    const items = this.content;
    for (let i = 0; i < items.length; i++) {
      if (!isValidContentItem(items[i], this.contentIsLiteral)) {
        showInvalid(`Invalid content passed to element \`${this.tagName}\``, this.validationLevel, this.logger);
        this.content = items.filter(c => isValidContentItem(c, this.contentIsLiteral));
        return;
      }
    }
  }

  contentIsShort() { return contentIsShort(this); }

  attributeString() { return attributeString(this); }

  attributeArray() { return attributeArray(this); }

  toString() { return this._toString(); }

  _toString(parentContext) {
    return withRuntimeValidation(this.validationLevel, this.logger, () => renderToString(this, parentContext));
  }

  mount(target) {
    if (typeof document === 'undefined') {
      throw new Error('mount() only supported in browser');
    }
    const el = typeof target === 'string' ? document.querySelector(target) : target;
    if (!el) {
      throw new Error(`mount(): no element found for "${target}"`);
    }
    el.replaceWith(this.toElement());
  }

  toElement(options = {}) {
    return withRuntimeValidation(this.validationLevel, this.logger, () => this.#toElement(options));
  }

  _canPatchKeyedElement(element, options = {}) {
    const previous = keyedElements.get(element);
    if (!previous || !(previous.tag instanceof ContentTag) || this.#domElement
      || !this.#canReuseElement(options)
      || !previous.tag.#canReuseElement(options)
      || element.localName !== this.tagName
      || element.namespaceURI !== this._resolveNamespace(options._parentContext)
      || !hasExpectedChildren(element, previous.children)) {
      return false;
    }
    // Replacing the element is the only general way to reset an omitted DOM
    // property, which may be an expando or have a native setter.
    return [...previous.props.keys()].every(name => this.prop && Object.hasOwn(this.prop, name));
  }

  #canReuseElement({ _inheritPersist }) {
    return this.toElement === ContentTag.prototype.toElement
      && !(_inheritPersist || this.persist || this.#connectedCallbacks.length
      || this.#disconnectedCallbacks.length || this.#effectCallbacks.length
      || (this.contentIsLiteral && this.tagName !== 'textarea')
      || this.tagName === 'template' || this.tagName.includes('-')
      || this.attributes?.is || this.styleProps || isKensingtonSignal(this.attributes?.style)
      || (this.prop && Object.hasOwn(this.prop, 'outerHTML')));
  }

  _patchKeyedElement(element, options = {}) {
    if (!this._canPatchKeyedElement(element, options)) { return null; }
    const previous = keyedElements.get(element);
    return withRuntimeValidation(this.validationLevel, this.logger, () => {
      if (__slim__ || !hasStrictAttributeValidation || keyedAttributePreparation) {
        return this.#toElement(options, element, previous);
      }
      const preparation = new Map();
      const subscriptions = [];
      try {
        preflightKeyedAttributes(this, preparation, subscriptions);
        keyedAttributePreparation = preparation;
        return this.#toElement(options, element, previous);
      } finally {
        keyedAttributePreparation = undefined;
        for (const subscription of subscriptions.reverse()) {
          try { subscription.stop(); } catch (error) { queueMicrotask(() => { throw error; }); }
        }
      }
    });
  }

  #toElement({ _inheritPersist = false, _parentContext, _parentElement, _keyedRow = false },
    existingElement, previous) {
    const persist = this.persist || _inheritPersist;
    const namespace = this._resolveNamespace(_parentContext);
    if (this.#domElement && hasLostBrowsingContext(this.#domElement)) { stopLostBrowsingContext(this.#domElement); }
    if (this.#domElement && this.#domElement.namespaceURI !== namespace) {
      this.#domElement = null;
    }
    if (this.#domElement) {
      if (this.#domElement.isConnected) {
        showInvalid(`toElement() called on a tag instance already in the DOM. The same node will be moved. Call the tag as a function to create a new independent node.`, this.validationLevel, this.logger);
        return this.#domElement;
      }
      if (persist) {
        return this.#domElement;
      }
      if (this.#hasStaleDescendantBindings()) {
        this.#domElement = null;
      } else {
        if (this.#domElement.parentNode !== null) {
          showInvalid(`toElement() called on a tag instance already in the DOM. The same node will be moved. Call the tag as a function to create a new independent node.`, this.validationLevel, this.logger);
        }
        return this.#domElement;
      }
    }
    if (typeof document === 'undefined') {
      throw new Error('toElement only supported in browser');
    }
    this.validateContent();
    const ownerDocument = _parentElement?.ownerDocument ?? document;
    const element = existingElement ?? (namespace === HTML_NAMESPACE
      ? ownerDocument.createElement(this.tagName)
      : ownerDocument.createElementNS(namespace, this.tagName));
    // A template's children live in its inert DocumentFragment, not in the element's
    // ordinary child list. Appending to the element directly produces invisible light-DOM
    // children that are omitted from template.innerHTML/outerHTML and cloning.
    const contentParent = namespace === HTML_NAMESPACE && this.tagName === 'template'
      ? element.content
      : element;

    // Lifecycle is built lazily on first signal binding (or finalize, if persist or a
    // connect/disconnect callback forces it). Most tags in a typical tree are static and
    // never need one, so this avoids the WeakRef + helper closures + return object that
    // createLifecycle allocates.
    let lifecycle = null;
    const origin = !__slim__ && inspectState.active ? tagOriginOf(this) : undefined;
    const ensureLifecycle = () => (lifecycle ??= createLifecycle({ element, persist, origin }));
    let hasSignalContent = false;
    const rendered = _keyedRow ? { tag: this, attrs: new Map(), events: [], props: new Map(), children: [] } : null;
    const writeAttribute = (el, name, value) => {
      if (previous?.attrs.get(name) !== value) { setDomAttribute(el, name, value); }
      rendered?.attrs.set(name, value);
    };
    const removeAttribute = (el, name) => {
      removeDomAttribute(el, name);
      rendered?.attrs.delete(name);
    };
    const listen = (name, handler) => {
      element.addEventListener(name, handler);
      rendered?.events.push([name, handler]);
    };
    const preparation = __slim__ ? undefined : keyedAttributePreparation?.get(this);
    const attributes = __slim__ ? this.attributeArray() : (preparation?.attributes ?? this.attributeArray());
    const preparedBindings = __slim__ ? undefined : prepareAttributeBindings(
      attributes, ensureLifecycle, expandedAttributeValidator(this), preparation?.snapshots,
    );
    if (previous) {
      // The row is patched in place, so inspect does not list its old bindings as stopped on the page.
      noteKeyedPatch(true);
      try {
        stopTracked(element);
      } finally {
        noteKeyedPatch(false);
      }
      previous.tag.#domElement = null;
      for (const [name, handler] of previous.events) {
        element.removeEventListener(name, handler);
      }
    }

    const { customAttributeNames } = this;
    for (const [attrName, attrValue] of attributes) {
      if (attrName === SUBTREE_SIGNAL_KEY) {
        const { signal, prefix, isStyle } = attrValue;
        if (isStyle) {
          // style: signal-yielding-object. On each emission, diff per-property
          // against the previous emission. New/changed: setProperty. Missing: removeProperty.
          const prevProps = new Set();
          const writeStyle = createStyleWriter();
          ensureLifecycle().signalEffect(signal, (el, val) => {
            const next = new Set();
            if (val !== null && typeof val === 'object' && !Array.isArray(val)) {
              for (const propKey of Object.keys(val)) {
                let v;
                try { v = val[propKey]; } catch { continue; }
                if (isKensingtonSignal(v)) {
                  try { v = v.value; } catch { v = null; }
                }
                const cssProp = camelToKebab(propKey);
                next.add(cssProp);
                writeStyle(el, cssProp, v);
              }
            }
            for (const old of prevProps) {
              if (!next.has(old)) {
                writeStyle(el, old, null);
              }
            }
            prevProps.clear();
            for (const p of next) { prevProps.add(p); }
          }, `${prefix}(signal)`);
        } else {
          // Expand each object snapshot into prefixed attribute pairs and diff them
          // against the previous set.
          const prevAttrs = new Map();
          const apply = (el, pairs) => {
            const next = new Map();
            for (const [n, v] of pairs) {
              if (n === SUBTREE_SIGNAL_KEY) { continue; }
              let resolved = v;
              if (isKensingtonSignal(resolved)) {
                try { resolved = resolved.value; } catch { resolved = null; }
              }
              resolved = normalizeBooleanAttribute(n, resolved, customAttributeNames);
              if (resolved === false || resolved === null || resolved === undefined) { continue; }
              next.set(n, resolved === true ? '' : String(resolved));
            }
            for (const [n, v] of next) {
              if (prevAttrs.get(n) !== v) {
                writeAttribute(el, n, v);
              }
            }
            for (const old of prevAttrs.keys()) {
              if (!next.has(old)) {
                removeAttribute(el, old);
              }
            }
            prevAttrs.clear();
            for (const [n, v] of next) { prevAttrs.set(n, v); }
          };
          const prepared = preparedBindings?.get(attrValue);
          if (prepared) {
            prepared(apply);
          } else {
            bindAttributeObject(attrValue, ensureLifecycle(), apply);
          }
        }
      } else if (/^on[a-z]/.test(attrName) && typeof attrValue === 'function') {
        listen(attrName.slice(2), attrValue);
      } else if (isKensingtonSignal(attrValue)) {
        ensureLifecycle().signalEffect(attrValue, (el, value) => {
          const val = normalizeBooleanAttribute(attrName, value, customAttributeNames);
          if (val === false || val === null || val === undefined) {
            removeAttribute(el, attrName);
          } else if (val === true) {
            writeAttribute(el, attrName, '');
          } else {
            writeAttribute(el, attrName, String(val));
          }
        }, attrName);
      } else {
        writeAttribute(element, attrName, attrValue);
      }
    }
    if (previous) {
      for (const name of previous.attrs.keys()) {
        if (!rendered.attrs.has(name)) { removeDomAttribute(element, name); }
      }
    }

    const events = this.attributes?.on;
    if (events !== null && typeof events === 'object' && !Array.isArray(events)) {
      for (const [eventName, handler] of Object.entries(events)) {
        if (typeof handler === 'function') {
          listen(eventName, handler);
        }
      }
    }

    if (this.styleProps) {
      for (const [propName, propValue] of Object.entries(this.styleProps)) {
        if (!isKensingtonSignal(propValue)) {
          continue; // static values are already set via the initial style attribute
        }
        const cssProp = camelToKebab(propName);
        const writeStyle = createStyleWriter();
        ensureLifecycle().signalEffect(propValue, (el, val) => {
          writeStyle(el, cssProp, val);
        }, `style:${propName}`);
      }
    }

    const childContext = this._childRenderContext(namespace);
    const childOpts = {
      _inheritPersist: persist,
      _parentContext: childContext,
      _parentElement: contentParent,
      _keyedRow,
    };
    const renderChild = (item, old, before) => {
      let first;
      let last;
      let state;
      if (isKensingtonSignal(item)) {
        hasSignalContent = true;
        if (old && isKensingtonSignal(old.item)) {
          ({ first, last } = old);
          old = null;
        } else {
          first = contentParent.insertBefore(ownerDocument.createComment(''), before);
          last = contentParent.insertBefore(ownerDocument.createComment(''), before);
        }
        const binding = ensureLifecycle().signalEffect(item, (_el, val) => {
          reconcile(contentParent, first, last, Array.isArray(val) ? val : [val], childOpts);
        }, '(content)');
        noteBindingSlot(binding, first, last);
      } else if (isKensingtonTag(item)) {
        if (old?.item === item) { return old; }
        const updated = old && item._patchKeyedElement?.(old.first, childOpts);
        if (updated) { return { item, first: updated, last: updated }; }
        if (old?.first.nodeType === 1 && old.first === old.last && compatibleSlots(old.item, item)) {
          state = captureState(old.first);
        }
        const node = item.toElement(childOpts);
        first = node.nodeType === 11 ? node.firstChild : node;
        last = node.nodeType === 11 ? node.lastChild : node;
        contentParent.insertBefore(node, before);
      } else {
        const text = !this.contentIsLiteral && typeof item === 'string' ? preserveSpaces(item) : String(item);
        if (old?.first.nodeType === 3 && old.first === old.last && !isKensingtonTag(old.item)) {
          if (old.first.data !== text) { old.first.data = text; }
          return { item, first: old.first, last: old.last };
        }
        first = contentParent.insertBefore(ownerDocument.createTextNode(text), before);
        last = first;
      }
      if (old) { removeSlot(old); }
      if (state && first?.nodeType === 1 && first === last) { restoreState(first, state); }
      return rendered && { item, first, last };
    };
    if (previous) {
      rendered.children = updateKeyedChildren(this.content, previous.children, compatibleSlots, renderChild);
    } else {
      try {
        for (const item of this.content) {
          const child = renderChild(item, null, null);
          if (rendered) { rendered.children.push(child); }
        }
      } catch (error) {
        // The parent has not registered its bindings yet, and detached children
        // will not trigger removal observation.
        lifecycle?.stopBindings();
        stopRemoved(contentParent);
        throw error;
      }
    }

    // `prop` is applied AFTER children. Several DOM properties depend on the live child set
    // (e.g. <select>.value needs its <option> children present, <textarea>.value can be
    // overridden by the text node child if applied first). Setting prop after content avoids
    // these race-on-mount issues without changing the API.
    const preserveProp = (name, value) => previous?.props.has(name)
      && Object.is(previous.props.get(name), value)
      && (this.tagName !== 'select' || name !== 'value');
    const properties = this.prop && Object.entries(this.prop);
    const customProps = properties?.length && namespace === HTML_NAMESPACE && this.tagName.includes('-');
    let pending;
    if (properties?.length) {
      let index = 0;
      const bindProps = () => {
        while (index < properties.length) {
          if (pending && !lifecycle.isActive()) { return false; }
          const [propName, propValue] = properties[index++];
          if (propName in element && !isPropWritable(element, propName)) {
            showInvalid(`prop key \`${propName}\` is read-only on <${this.tagName}>`, this.validationLevel, this.logger);
            continue;
          }
          const wasConnected = pending && isConnectedToDom(element);
          if (isKensingtonSignal(propValue)) {
            const writeProperty = createPropWriter(element, propName, this.attributes.dispatchOnPropChange === true);
            ensureLifecycle().signalEffect(propValue, (el, value) => {
              writeProperty(el, value, preserveProp(propName, value));
              rendered?.props.set(propName, value);
            }, `prop:${propName}`);
          } else {
            if (!preserveProp(propName, propValue)) { element[propName] = propValue; }
            rendered?.props.set(propName, propValue);
          }
          if (wasConnected && lifecycle.isActive()) {
            if (hasLostBrowsingContext(element)) { stopLostBrowsingContext(element); }
            else if (!element.isConnected) { stopTracked(element); }
          }
        }
        return true;
      };
      pending = customProps && deferCustomElementProps(element, () =>
        withRuntimeValidation(this.validationLevel, this.logger, bindProps), ensureLifecycle);
      if (pending) {
        ensureLifecycle().ownBinding(pending);
      } else {
        bindProps();
      }
    }

    // Finalize only when there's something to register. A null lifecycle here means no
    // signal binding fired, so unless the user added connect/disconnect callbacks (or this
    // is a persist branch that needs the resume hooks) we can skip the call entirely.
    const needsFinalize = lifecycle !== null
      || persist
      || this.#effectCallbacks.length > 0
      || this.#connectedCallbacks.length > 0
      || this.#disconnectedCallbacks.length > 0;
    if (needsFinalize) {
      const owner = ensureLifecycle();
      const tracking = pending || (customProps && trackCustomElementProps(element, owner));
      if (tracking && !pending) { owner.ownBinding(tracking); }
      owner.finalize({
        effectCallbacks: this.#effectCallbacks,
        connectCallbacks: this.#connectedCallbacks,
        disconnectCallbacks: this.#disconnectedCallbacks,
        pendingUpgrade: pending?.lostUnobservedContext,
        onConnect: tracking?.connect,
        onCleared: () => { if (this.#domElement === element) { this.#domElement = null; } },
        onReconnect: () => { this.#domElement = element; },
      });
    }

    if (hasSignalContent) {
      markContentTracked(element);
    }

    if (rendered) { keyedElements.set(element, rendered); }
    previous = undefined;
    this.#domElement = element;
    return element;
  }

  getDomElement() {
    const element = this.#domElement;
    return element && isConnectedToDom(element) ? element : null;
  }

  // Walks the static content tree asking each descendant tag whether its bindings
  // were stopped by dom-tracker on removal. A null #domElement on a tag we already
  // rendered (or a tracked anchor whose effect was stopped, in LiteralTag's case)
  // is a reliable signal that the subtree's effects are dead and the cached parent
  // element must be rebuilt.
  #hasStaleDescendantBindings() {
    for (const node of this.content) {
      if (node === null || typeof node !== 'object') { continue; }
      if (typeof node._isStaleAfterRemoval === 'function' && node._isStaleAfterRemoval()) {
        return true;
      }
    }
    return false;
  }

  _isStaleAfterRemoval() {
    if (this.#domElement === null) { return true; }
    return this.#hasStaleDescendantBindings();
  }
}
ContentTag.prototype._isKensingtonTag = true;
ContentTag.prototype._isKensingtonContentTag = true;
