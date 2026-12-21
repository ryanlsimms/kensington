import { __slim__ } from '../../attributes.js';
import { _bindingEffect, _internalComputed, isKensingtonSignal } from '../reactive/signal.js';
import he from '../util/he.js';
import showInvalid from '../util/show-invalid.js';
import { styleObjectToCss } from '../util/style-utils.js';
import { getAttrName } from '../util/text-utils.js';
import { isAutocompleteValid, usesBuiltinAutocomplete } from './autocomplete.js';
import { normalizeBooleanAttribute } from './boolean-attributes.js';

// Marker used as the first element of an attribute pair when the value is a
// signal yielding an object. The pair shape is
//   [SUBTREE_SIGNAL_KEY, { signal, prefix, attrsSet, encode, isStyle }]
// Consumed by attributesStringFromObject (toString) and the toElement attribute
// loop in content-tag.js. See "subtree-signal handling" notes below.
export const SUBTREE_SIGNAL_KEY = Symbol('kensington.subtree-signal');

function resolveStyleSignals(obj) {
  const resolved = {};
  for (const k of Object.keys(obj)) {
    let v;
    try { v = obj[k]; } catch { continue; }
    resolved[k] = isKensingtonSignal(v) ? v.get() : v;
  }
  return resolved;
}

// Builds a derived computed signal whose value is the joined class string at any moment.
// Each member of `parts` may be a static string, a number, or a Signal returning a string,
// string-array, or falsy. Empty / falsy entries are skipped. The returned signal feeds
// the normal signal-attribute pipeline, so toString reads it once and toElement subscribes
// to it like any other reactive class.
function deriveClassList(parts) {
  return _internalComputed(() => {
    const out = [];
    for (const p of parts) {
      const val = isKensingtonSignal(p) ? p.get() : p;
      if (val === null || val === undefined || val === false || val === '') {
        continue;
      }
      if (Array.isArray(val)) {
        for (const inner of val) {
          if (inner !== null && inner !== undefined && inner !== false && inner !== '') {
            out.push(String(inner));
          }
        }
      } else {
        out.push(String(val));
      }
    }
    return out.join(' ');
  });
}

function applyAutocomplete(pairs, { index, value }, { tagName, encode, validationLevel, logger }) {
  const type = tagName === 'input' ? pairs.find(([name]) => name === 'type')?.[1] : undefined;
  if (!isKensingtonSignal(value) && !isKensingtonSignal(type)) {
    if (!isAutocompleteValid(tagName, type, value)) { pairs.splice(index, 1); }
    return;
  }
  const resolve = () => {
    const current = isKensingtonSignal(value) ? value.get() : value;
    const inputType = isKensingtonSignal(type) ? type.get() : type;
    if (current === null || current === undefined || isAutocompleteValid(tagName, inputType, current)) {
      return current;
    }
    if (!__slim__ && validationLevel !== 'off') {
      showInvalid(`invalid attribute \`autocomplete\` given for element \`${tagName}\``, validationLevel, logger);
    }
    return null;
  };
  if (encode) {
    const current = resolve();
    if (current === null || current === undefined) { pairs.splice(index, 1); }
    else { pairs[index][1] = he.encode(String(normalizeBooleanAttribute('autocomplete', current))); }
  } else {
    // Validate the initial snapshot before a computed can report later errors asynchronously.
    if (!__slim__ && validationLevel === 'error') { resolve(); }
    pairs[index][1] = _internalComputed(resolve);
  }
}

export function attributesArrayFromObject(obj, options = {}) {
  const { customAttributeNames, encode, prefix = '', tagName, validatorForPrefix } = options;
  const validate = !__slim__ && prefix && validatorForPrefix?.(prefix);
  const rawAttributes = !__slim__ && (options.rawAttributes ?? (validate ? [] : undefined));
  const attrsSet = options.attrsSet ?? new Map();
  // Only nested plain objects need cycle detection. Most attributes are primitives or
  // signals, so allocate the WeakSet when the first nested object is expanded.
  let seen = options.seen;
  let autocomplete;
  const result = [];

  for (const attr of Object.keys(obj)) {
    if (!attr.trim()) {
      continue;
    }
    if (attr === 'on' || attr === 'prop' || attr === 'persist' || attr === 'dispatchOnPropChange') {
      continue;
    }
    let val;
    try {
      val = obj[attr]; // property access can throw if the object has a getter that throws
    } catch {
      continue;
    }
    if (val === null || val === undefined) { continue; }
    if (typeof val === 'number' && !isFinite(val)) {
      if (!__slim__ && rawAttributes) { rawAttributes.push([getAttrName(attr, prefix, attrsSet), val]); }
      continue;
    }
    const attrName = getAttrName(attr, prefix, attrsSet);
    if (rawAttributes && (typeof val !== 'object' || Array.isArray(val) || isKensingtonSignal(val))) {
      rawAttributes.push([attrName, val]);
    }
    val = normalizeBooleanAttribute(attrName, val, customAttributeNames);
    if (usesBuiltinAutocomplete(tagName, attrName, customAttributeNames?.has(attrName))) {
      autocomplete = { index: result.length, value: val };
    }

    if (val === false) { continue; }
    if (val === true) {
      result.push([attrName, '']); // empty string signals the string builder to emit a bare attribute name (e.g. disabled, checked)
      continue;
    }
    // Subtree-signal detection. A signal whose current value is a plain object
    // (or any signal at the `style` slot) is treated as a "subtree-signal" that
    // expands at toString/toElement time into the attributes its current value
    // would have produced if it had been inlined here. Updates diff against the
    // previous emission's attribute set so missing keys remove their attributes.
    // Per-leaf signals (signal yielding a string/number/boolean) take the
    // existing leaf-attribute path below.
    if (isKensingtonSignal(val)) {
      let current;
      try { current = val.value; } catch { current = null; }
      const isObjectValued = current && typeof current === 'object' && !Array.isArray(current);
      if (isObjectValued || attrName === 'aria' || attr === 'style') {
        const isStyle = attr === 'style';
        result.push([SUBTREE_SIGNAL_KEY, {
          signal: val, prefix: attrName, attrsSet, customAttributeNames, encode, isStyle,
        }]);
      } else {
        result.push([attrName, val]);
      }
      continue;
    }
    if (attr === 'style' && val !== null && typeof val === 'object' && !Array.isArray(val)) { // !Array.isArray: typeof [] === 'object'
      let hasSignal = false;
      for (const k of Object.keys(val)) {
        let v;
        try { v = val[k]; } catch { continue; }
        if (isKensingtonSignal(v)) { hasSignal = true; break; }
      }
      if (hasSignal) {
        // Resolve signal values for the initial render / toString. Per-property
        // effects in toElement() handle subsequent updates.
        const css = styleObjectToCss(resolveStyleSignals(val));
        if (css) {
          result.push([attrName, css]);
        }
      } else {
        const css = styleObjectToCss(val);
        if (css) {
          result.push([attrName, css]);
        }
      }
      continue;
    }
    if (attr === 'class' && Array.isArray(val)) {
      const hasSignal = val.some(v => isKensingtonSignal(v));
      if (hasSignal) {
        // Mixed-content class array: at least one element is a signal. Wrap into a single
        // derived computed that joins the current values on every read. Both the toString
        // path (attributesStringFromObject) and the toElement path (signalEffect in
        // content-tag) handle a signal value uniformly from here.
        result.push([attrName, deriveClassList(val)]);
      } else {
        const classes = val
          .filter(v => (typeof v === 'string' && v !== '') || (typeof v === 'number' && isFinite(v)))
          .join(' ');
        if (classes) {
          result.push([attrName, classes]);
        }
      }
      continue;
    }
    if (Array.isArray(val)) {
      continue; // non-class arrays have no meaningful attribute serialization
    }
    if (attr === 'class' && val !== null && typeof val === 'object') {
      continue; // plain objects are not valid class values. No toString fallback
    }
    if (val !== null && typeof val === 'object') {
      if (seen === undefined) { seen = new WeakSet(); }
      if (seen.has(val)) {
        continue;
      }
      seen.add(val);
      result.push(...attributesArrayFromObject(val, {
        attrsSet,
        customAttributeNames,
        encode,
        prefix: attrName,
        seen,
        validatorForPrefix: prefix ? undefined : validatorForPrefix,
        ...(!__slim__ && rawAttributes ? { rawAttributes } : {}),
      }));
      seen.delete(val); // delete after recursing so the same object can appear under sibling keys
      continue;
    }
    if (typeof val === 'function') {
      if (/^on[a-z]/.test(attrName)) { // only standard lowercase event handlers. String serialization can't represent functions
        result.push([attrName, val]);
      }
      continue;
    }
    const value = String(val);
    result.push([attrName, encode ? he.encode(value) : value]);
  }
  if (autocomplete && result[autocomplete.index]?.[0] === 'autocomplete') {
    applyAutocomplete(result, autocomplete, options);
  }
  if (validate) { validate(result, rawAttributes); }
  return result;
}

function expandAttributeSnapshot(value, { prefix, attrsSet, customAttributeNames }, validate) {
  const rawAttributes = !__slim__ && validate ? [] : undefined;
  const pairs = value && typeof value === 'object' && !Array.isArray(value)
    ? attributesArrayFromObject(value, {
      prefix, attrsSet, customAttributeNames, encode: false, ...(!__slim__ && rawAttributes ? { rawAttributes } : {}),
    })
    : [];
  if (!__slim__) { validate?.(pairs, rawAttributes); }
  return pairs;
}

export function bindAttributeObject(details, lifecycle, apply, validate, preparedSnapshot) {
  const { signal, prefix } = details;
  lifecycle.signalEffect(signal, (el, value) => {
    const pairs = !__slim__ && preparedSnapshot && Object.is(preparedSnapshot.value, value)
      ? preparedSnapshot.pairs
      : expandAttributeSnapshot(value, details, validate);
    if (!__slim__) { preparedSnapshot = undefined; }
    apply(el, pairs);
  }, `${prefix}(signal)`);
}

function* attributeSignalsToValidate(attributes, validatorForPrefix) {
  for (const [name, details] of attributes) {
    if (name !== SUBTREE_SIGNAL_KEY || details.isStyle) { continue; }
    const validate = validatorForPrefix(details.prefix);
    if (validate) { yield [details, validate]; }
  }
}

// Validate the first emission before changing the element or stopping the previous
// row's bindings. Subscribing can wake a computed and change that first value.
// Keep a subscription until the render takes over so a sleeping computed's
// validated value survives the handoff to the DOM binding.
export function preflightAttributeSnapshots(attributes, validatorForPrefix, subscriptions) {
  if (!validatorForPrefix) { return undefined; }
  let snapshots;
  for (const [details, validate] of attributeSignalsToValidate(attributes, validatorForPrefix)) {
    const snapshot = {};
    subscriptions.push(_bindingEffect(details.signal, value => {
      snapshot.pairs = expandAttributeSnapshot(value, details, validate);
      snapshot.value = value;
    }));
    (snapshots ??= new Map()).set(details, snapshot);
  }
  return snapshots;
}

export function prepareAttributeBindings(attributes, ensureLifecycle, validatorForPrefix, snapshots) {
  if (__slim__ || !validatorForPrefix) { return undefined; }
  let lifecycle;
  let bindings;
  try {
    for (const [details, validate] of attributeSignalsToValidate(attributes, validatorForPrefix)) {
      let apply;
      let initial;
      lifecycle ??= ensureLifecycle();
      bindAttributeObject(details, lifecycle, (el, pairs) => {
        if (apply) { apply(el, pairs); }
        else { initial = [el, pairs]; }
      }, validate, snapshots?.get(details));
      (bindings ??= new Map()).set(details, writer => {
        apply = writer;
        if (initial) {
          apply(...initial);
          initial = undefined;
        }
      });
    }
  } catch (error) {
    lifecycle?.stopBindings();
    throw error;
  }
  return bindings;
}

export function attributesStringFromObject(obj, options = {}) {
  const { customAttributeNames, onFunction, encode, validatorForPrefix } = options;
  let result = '';
  const subtreeSignalToString = rawVal => {
    const { signal, prefix, attrsSet, isStyle } = rawVal;
    let snapshot;
    try { snapshot = signal.value; } catch { return ''; }
    if (snapshot === null || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
      return '';
    }
    if (isStyle) {
      const css = styleObjectToCss(resolveStyleSignals(snapshot));
      return css ? `${prefix}="${encode ? he.encode(css) : css}"` : '';
    }
    return attributesStringFromObject(snapshot, {
      onFunction, encode, attrsSet, customAttributeNames, prefix, validatorForPrefix,
    });
  };
  for (const [name, rawVal] of attributesArrayFromObject(obj, options)) {
    if (name === SUBTREE_SIGNAL_KEY) {
      const sub = subtreeSignalToString(rawVal);
      if (sub) {
        if (result) { result += ' '; }
        result += sub;
      }
      continue;
    }
    let val = rawVal;
    if (isKensingtonSignal(val)) {
      val = normalizeBooleanAttribute(name, val.get(), customAttributeNames);
      if (val === false || val === null || val === undefined) {
        continue;
      }
      if (result) {
        result += ' ';
      }
      if (val === true) {
        result += name;
      } else {
        result += `${name}="${encode ? he.encode(String(val)) : String(val)}"`;
      }
      continue;
    }
    if (typeof val === 'function') {
      if (onFunction) {
        onFunction(name);
      }
      continue;
    }
    if (result) {
      result += ' ';
    }
    result += val === '' ? name : `${name}="${val}"`; // '' encodes a boolean attribute (true → '' in array builder)
  }
  return result;
}
