import {
  addressContexts,
  contactContexts,
  contactFields,
  credentialSuffix,
  fieldGroups,
  groupControls,
  inputControls,
  sectionPrefix,
} from './autofill-tokens.js';
import { normalizeBooleanAttribute } from './boolean-attributes.js';
import he from './he.js';
import { styleObjectToCss } from './style-utils.js';
import { camelToKebab, getAttrName } from './text-utils.js';

export function usesBuiltinAutocomplete(tagName, attrName, custom) {
  return attrName === 'autocomplete' && !custom && ['form', 'input', 'select', 'textarea'].includes(tagName);
}

export function isAutocompleteValid(tagName, attributes, value) {
  const type = attributes.find(([name]) => camelToKebab(name) === 'type')?.[1];
  let control = tagName;
  if (tagName === 'input') {
    const keyword = typeof type === 'string' ? type.toLowerCase() : undefined;
    control = inputControls.get(keyword) ?? 'text';
    if (control === false) { return false; }
  }
  if (typeof value === 'boolean') { return control !== 'hidden'; }
  if (typeof value !== 'string') { return false; }
  const lower = value.replace(/[A-Z]/g, letter => letter.toLowerCase());
  if (tagName === 'form') { return lower === 'on' || lower === 'off'; }
  const words = lower.match(/[^\t\n\f\r ]+/g);
  if (!words || words.length > 5) { return false; }
  if (words.length === 1 && ['on', 'off'].includes(words[0])) { return control !== 'hidden'; }
  let index = words[0].startsWith(sectionPrefix) ? 1 : 0;
  if (addressContexts.has(words[index])) { index++; }
  const contact = contactContexts.has(words[index]);
  if (contact) { index++; }
  const field = words[index];
  if ((contact && !contactFields.has(field)) || !groupControls[fieldGroups[field]]?.includes(control)) {
    return false;
  }
  index++;
  if (words[index] === credentialSuffix && tagName !== 'select') { index++; }
  return index === words.length;
}

export default function attributesArrayFromObject(obj, options = {}) {
  const { customAttributeNames, encode, onAriaAttribute, prefix = '' } = options;
  const inAria = prefix === 'aria' || prefix.startsWith('aria-');
  const attrsSet = options.attrsSet ?? new Map();
  // Defer the WeakSet allocation until an attribute value needs shorthand expansion.
  let seen = options.seen;
  let autocompleteIndex;
  let autocompleteValue;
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
    const custom = customAttributeNames?.has(attrName);
    if (!custom) { val = normalizeBooleanAttribute(attrName, val); }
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
      result.push(...attributesArrayFromObject(val, {
        attrsSet, customAttributeNames, encode, onAriaAttribute, prefix: attrName, seen,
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
    if (usesBuiltinAutocomplete(options.tagName, attrName, custom)) {
      autocompleteIndex = result.length;
      autocompleteValue = val;
    }
    if (encode) {
      result.push([attrName, he.encode(val.toString())]); // val is a string/number primitive at this point. All other types handled above
    } else {
      result.push([attrName, val.toString()]);
    }
  }
  // Type may follow autocomplete. Check the rendered value without re-reading getters.
  if (autocompleteIndex !== undefined && !isAutocompleteValid(options.tagName, result, autocompleteValue)) {
    result.splice(autocompleteIndex, 1);
  }
  return result;
}
