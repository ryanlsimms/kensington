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

export function usesBuiltinAutocomplete(tagName, attrName, custom) {
  return attrName === 'autocomplete' && !custom && ['form', 'input', 'select', 'textarea'].includes(tagName);
}

export function isAutocompleteValid(tagName, type, value) {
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
