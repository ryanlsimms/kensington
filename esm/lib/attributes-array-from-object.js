import { normalizeBooleanAttribute } from './boolean-attributes.js';
import he from './he.js';
import { styleObjectToCss } from './style-utils.js';
import { getAttrName } from './text-utils.js';

export default function attributesArrayFromObject(obj, options = {}) {
  const { encode, onAriaAttribute, prefix = '' } = options;
  const inAria = prefix === 'aria' || prefix.startsWith('aria-');
  const attrsSet = options.attrsSet ?? new Map();
  // Defer the WeakSet allocation until an attribute value needs shorthand expansion.
  let seen = options.seen;
  const result = [];

  for (const attr of Object.keys(obj)) {
    if (!attr.trim()) {
      continue;
    }
    if (!inAria && (attr === 'on' || attr === 'prop')) {
      continue;
    }
    let val;
    try {
      val = obj[attr]; // property access can throw if the object has a getter that throws
    } catch {
      continue;
    }
    const attrName = getAttrName(attr, prefix, attrsSet);
    if (inAria && (val === null || typeof val !== 'object' || Array.isArray(val))) {
      onAriaAttribute?.(attrName, val);
    }
    val = normalizeBooleanAttribute(attrName, val);
    if (val === false || val === null || val === undefined
      || (typeof val === 'number' && !isFinite(val))) { // NaN/Infinity treated as absent, same as false/null
      continue;
    }
    if (val === true) {
      result.push([attrName, '']); // empty string signals the string builder to emit a bare attribute name (e.g. disabled, checked)
      continue;
    }
    if (!inAria && attr === 'style' && val !== null && typeof val === 'object' && !Array.isArray(val)) { // !Array.isArray: typeof [] === 'object'
      const css = styleObjectToCss(val);
      if (css) {
        result.push([attrName, css]);
      }
      continue;
    }
    if (!inAria && attr === 'class' && Array.isArray(val)) {
      const classes = val
        .filter(v => (typeof v === 'string' && v !== '') || (typeof v === 'number' && isFinite(v)))
        .join(' ');
      if (classes) {
        result.push([attrName, classes]);
      }
      continue;
    }
    if (Array.isArray(val)) {
      continue; // non-class arrays have no meaningful attribute serialization
    }
    if (!inAria && attr === 'class' && val !== null && typeof val === 'object') {
      continue; // plain objects are not valid class values. No toString fallback
    }
    if (val !== null && typeof val === 'object') {
      if (seen === undefined) { seen = new WeakSet(); }
      if (seen.has(val)) {
        continue;
      }
      seen.add(val);
      result.push(...attributesArrayFromObject(val, { attrsSet, encode, onAriaAttribute, prefix: attrName, seen }));
      seen.delete(val); // delete after recursing so the same object can appear under sibling keys
      continue;
    }
    if (typeof val === 'function') {
      if (/^on[a-z]/.test(attrName)) { // only standard lowercase event handlers. String serialization can't represent functions
        result.push([attrName, val]);
      }
      continue;
    }
    if (encode) {
      result.push([attrName, he.encode(val.toString())]); // val is a string/number primitive at this point. All other types handled above
    } else {
      result.push([attrName, val.toString()]);
    }
  }
  return result;
}
