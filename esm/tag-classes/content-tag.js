import { isNameOnlyAttribute } from '../attributes.js';
import attributesArrayFromObject, {
  isAutocompleteValid,
  usesBuiltinAutocomplete,
} from '../lib/attributes-array-from-object.js';
import attributesStringFromObject from '../lib/attributes-string-from-object.js';
import { isBooleanAttribute, normalizeBooleanAttribute } from '../lib/boolean-attributes.js';
import he from '../lib/he.js';
import indent from '../lib/indent.js';
import showInvalid from '../lib/show-invalid.js';
import stringifyContentArray from '../lib/stringify-content-array.js';
import { styleObjectToCss } from '../lib/style-utils.js';
import { camelToKebab, LINE_BREAK_TEST_REGEX, preserveSpaces } from '../lib/text-utils.js';

const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
const MATH_NAMESPACE = 'http://www.w3.org/1998/Math/MathML';
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const XLINK_NAMESPACE = 'http://www.w3.org/1999/xlink';
const XML_NAMESPACE = 'http://www.w3.org/XML/1998/namespace';
const XMLNS_NAMESPACE = 'http://www.w3.org/2000/xmlns/';
const SVG_HTML_INTEGRATION_POINTS = new Set(['desc', 'foreignObject', 'title']);
const MATH_TEXT_INTEGRATION_POINTS = new Set(['mi', 'mo', 'mn', 'ms', 'mtext']);
const MATH_TEXT_EXCEPTIONS = Object.freeze({
  malignmark: MATH_NAMESPACE,
  mglyph: MATH_NAMESPACE,
});
const ANNOTATION_XML_EXCEPTIONS = Object.freeze({ svg: HTML_NAMESPACE });

function namespaceName(namespace) {
  if (namespace === HTML_NAMESPACE) { return 'HTML'; }
  if (namespace === SVG_NAMESPACE) { return 'SVG'; }
  if (namespace === MATH_NAMESPACE) { return 'MathML'; }
  return namespace;
}

function attributeNamespace(attrName) {
  if (attrName === 'xmlns' || attrName.startsWith('xmlns:')) { return XMLNS_NAMESPACE; }
  if (attrName.startsWith('xlink:')) { return XLINK_NAMESPACE; }
  if (attrName.startsWith('xml:')) { return XML_NAMESPACE; }
  return null;
}

function ownEnumerableValue(obj, key) {
  try {
    return Object.prototype.propertyIsEnumerable.call(obj, key) ? obj[key] : undefined;
  } catch {
    return undefined;
  }
}

function isValidStyleValue(v) {
  return [null, undefined, false].includes(v) || ['string', 'number'].includes(typeof v); // null/undefined/false are valid. They're silently omitted at render time, not errors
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
  return !contentIsLiteral && isKensingtonTag(c); // literal tags (script/style) accept only raw strings, not child tag objects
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

function collectContent(items, seen) {
  const out = [];
  if (Array.isArray(items)) {
    collectInto(items, out, seen);
  } else if (items !== undefined && items !== null && items !== '' && items !== false && items !== true) {
    out.push(items);
  }
  return out;
}

export default class ContentTag {
  constructor(options) {
    this.tagName = options.tagName;
    this.attributes = options.attributes;
    this.prop = options.attributes?.prop ?? null;
    this.additionalGlobalAttributes = options.additionalGlobalAttributes ?? {};
    this.allowedAttributeMap = options.allowedAttributeMap ?? new Map();
    this.customAttributeNames = options.customAttributeNames;
    this.contentIsLiteral = options.contentIsLiteral;
    this.indentationLevel = options.indentationLevel ?? 2;
    this.namespaces = options.namespaces;
    this.validationLevel = options.validationLevel;
    this.logger = options.logger;
    this.content = collectContent(options.content);
    this.namespacePolicy = options.namespacePolicy ?? {
      defaultNamespace: HTML_NAMESPACE,
      supportedNamespaces: [HTML_NAMESPACE],
    };
    this.encodeContent = options.encodeContent;
  }

  _resolveNamespace(parentContext) {
    const { defaultNamespace, supportedNamespaces } = this.namespacePolicy;
    if (parentContext === undefined) {
      return defaultNamespace;
    }

    const parentNamespace = parentContext.namespaceExceptions?.[this.tagName]
      ?? parentContext.namespace;

    // Only names shared by HTML and SVG inherit their effective parent namespace.
    if (supportedNamespaces.length > 1 && supportedNamespaces.includes(parentNamespace)) {
      return parentNamespace;
    }

    // Non-contextual methods always retain their intrinsic namespace. HTML parsing
    // permits <svg> and <math> to enter foreign content from an effective HTML context.
    const startsForeignNamespaceFromHtml = parentNamespace === HTML_NAMESPACE && (
      (this.tagName === 'svg' && defaultNamespace === SVG_NAMESPACE) ||
      (this.tagName === 'math' && defaultNamespace === MATH_NAMESPACE)
    );
    if (parentNamespace === defaultNamespace || startsForeignNamespaceFromHtml) {
      return defaultNamespace;
    }

    showInvalid(
      `namespace mismatch: <${this.tagName}> does not support the ${namespaceName(parentNamespace)} namespace in this tree`,
      this.validationLevel,
      this.logger,
    );
    // Malformed foreign-content markup may be repaired and reparented by an HTML
    // parser. Kensington preserves the namespace represented by the called method
    // instead of attempting to reproduce that parser repair in the live DOM path.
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
        typeof encoding === 'string' &&
        ['application/xhtml+xml', 'text/html'].includes(encoding.toLowerCase())
      ) {
        return { namespace: HTML_NAMESPACE };
      }
      // The HTML parser permits an SVG start tag directly inside annotation-xml
      // even when the element is not otherwise an HTML integration point.
      return { namespace: MATH_NAMESPACE, namespaceExceptions: ANNOTATION_XML_EXCEPTIONS };
    }
    return { namespace };
  }

  validate() {
    this.validateAttributes(Object.entries(this.attributes));
  }

  validateAttributes(attributes) {
    const unallowedAttributes = attributes.map(([attr]) => attr).filter(attr => !this.attributeIsValid(attr));
    if (unallowedAttributes.length) {
      showInvalid(`attribute(s): ${unallowedAttributes.join(', ')} not allowed for ${this.tagName}`, this.validationLevel, this.logger);
    }

    const invalidAttributeValues = attributes.filter(([attr, value]) => {
      const name = camelToKebab(attr);
      if (value !== null && value !== undefined
        && usesBuiltinAutocomplete(this.tagName, name, this.customAttributeNames?.has(name))) {
        return !isAutocompleteValid(this.tagName, attributes, value);
      }
      return !unallowedAttributes.includes(attr) && !this.attributeValueIsValid(attr, value); // skip value check for already-flagged attrs to avoid double-reporting
    });
    if (invalidAttributeValues.length) {
      const attrString = invalidAttributeValues.map(([attr, value]) => {
        if (attr === 'style' && value !== null && typeof value === 'object' && !Array.isArray(value)) { // !Array.isArray: typeof [] === 'object'
          return `style="${styleObjectToCss(value, (_, v) => !isValidStyleValue(v))}"`;
        }
        if (Array.isArray(value)) {
          // JSON.stringify(Symbol) returns undefined, which JSON array serialization renders as null. String() gives 'Symbol(x)'
          const parts = value.map(v => (typeof v === 'symbol' ? String(v) : JSON.stringify(v)));
          return `${attr}=[${parts.join(',')}]`;
        }
        try {
          return `${attr}="${String(value)}"`;
        } catch {
          // null-proto objects and others with no toString throw when coerced to string
          return `${attr}=[non-serializable]`;
        }
      }).join(', ');
      const message = `invalid attribute \`${attrString}\` given for element \`${this.tagName}\``;
      showInvalid(message, this.validationLevel, this.logger);
    }
  }

  isValidNamespaceAttribute(attr) {
    const match = attr.match(/[^A-Z|-]+/u); // characters before first uppercase or hyphen
    return match !== null && this.namespaces.includes(match[0]); // null when attr starts with a hyphen or is all-uppercase
  }

  attributeIsValid(attr) {
    if (attr === 'aria' || attr === 'on' || attr === 'prop') { return true; }
    const kebab = camelToKebab(attr);
    return this.allowedAttributeMap.has(attr) ||
      this.allowedAttributeMap.has(kebab) ||
      isNameOnlyAttribute(kebab) ||
      this.isValidNamespaceAttribute(attr) ||
      Object.hasOwn(this.additionalGlobalAttributes, kebab);
  }

  attributeValueIsValid(attr, value) {
    if (attr === 'aria' || attr === 'on' || attr === 'prop') {
      if (value === null || value === undefined) { return true; }
      return typeof value === 'object' && !Array.isArray(value);
    }
    if ([undefined, null].includes(value)) {
      return true;
    }
    if (typeof value === 'symbol') {
      return false;
    }
    if (typeof value === 'number' && !isFinite(value)) { // NaN/Infinity are not valid attribute values
      return false;
    }
    if (this.isValidNamespaceAttribute(attr)) {
      return true; // Open prefixes have no value validator.
    }
    if (attr === 'id' && typeof value === 'string' && /^\d/.test(value)) {
      return false;
    }
    if (attr === 'class' && Array.isArray(value)) {
      return true; // must return early: the type spec for class is String, so validateAttributeByType would reject arrays
    }
    if (attr === 'style' && value !== null && typeof value === 'object' && !Array.isArray(value)) { // !Array.isArray: typeof [] === 'object'
      for (const k of Object.keys(value)) {
        let v;
        try {
          v = value[k];
        } catch {
          continue;
        }
        if (!isValidStyleValue(v)) {
          return false;
        }
      }
      return true;
    }
    const kebab = camelToKebab(attr);
    const type = this.allowedAttributeMap.get(attr)
      ?? this.allowedAttributeMap.get(kebab)
      ?? this.additionalGlobalAttributes[kebab];
    if (type === undefined && isNameOnlyAttribute(kebab)) { return true; }
    // HTML boolean attributes also accept their own name in any ASCII case.
    if (typeof value === 'string' && Array.isArray(type) && isBooleanAttribute(kebab, type)
      && /^[a-z0-9-]+$/i.test(value) && value.toLowerCase() === kebab) {
      return true;
    }
    const normalized = this.customAttributeNames?.has(kebab) ? value : normalizeBooleanAttribute(kebab, value);
    return this.validateAttributeByType(type, value)
      || (normalized !== value && this.validateAttributeByType(type, normalized));
  }

  validateAttributeByType(type, value) {
    if (['number', 'string'].includes(typeof type)) {
      return value === type; // literal enum spec: type: 'submit', type: 'ltr', etc.
    }
    if (type === Function) {
      return typeof value === 'function';
    }
    if (type === Boolean) {
      return [true, false, undefined, null].includes(value);
    }
    if (type === String) {
      return ['number', 'string'].includes(typeof value);
    }
    if (type === Number) {
      if (typeof value === 'number') { return isFinite(value); }
      if (typeof value !== 'string') { return false; } // Number(Symbol) throws. Only attempt coercion on strings
      const n = Number(value);
      return isFinite(n) && n.toString() === value; // round-trip rejects non-canonical ('042', ' 1') and NaN/Infinity strings
    }
    if (typeof type === 'function') {
      return type(value); // custom validator: type spec can be an arbitrary predicate function
    }

    if (Array.isArray(type)) {
      return type.some(typeItem => this.validateAttributeByType(typeItem, value));
    }
    return false; // type is undefined (attr not in the spec map). Treat as invalid
  }

  validateContent() {
    if (!this.content.every(c => isValidContentItem(c, this.contentIsLiteral))) {
      throw new Error(`Invalid content passed to element \`${this.tagName}\``); // always throws, regardless of validationLevel: wrong content types can't be gracefully skipped
    }
  }

  contentIsShort() { // fast path: avoids the heavier stringifyContentArray+indent pipeline for simple single-string content
    if (!this.content.length) {
      return true;
    }

    if (this.content.length > 1) {
      return false;
    }

    const [content] = this.content;

    if (!['string', 'number'].includes(typeof content)) {
      return false;
    }

    if (content.length > 100) { // numbers have no .length (undefined). undefined > 100 is false, so a single number always passes
      return false;
    }

    return !LINE_BREAK_TEST_REGEX.test(content);
  }

  attributeOptions(encode) {
    return {
      tagName: this.tagName,
      attrsSet: this.allowedAttributeMap,
      customAttributeNames: this.customAttributeNames,
      encode,
      onAriaAttribute: this.validationLevel === 'off'
        ? undefined
        : (name, value) => this.validateAttributes([[name, value]]),
    };
  }

  attributeString() {
    const onFunction = this.validationLevel === 'off'
      ? undefined
      : attrName => showInvalid(`function value for attribute \`${attrName}\` is not supported in toString()`, this.validationLevel, this.logger);
    const attrString = attributesStringFromObject(
      this.attributes,
      { ...this.attributeOptions(true), onFunction },
    );
    return attrString ? ` ${attrString}` : '';
  }

  attributeArray() {
    return attributesArrayFromObject(this.attributes, this.attributeOptions(false)); // encode: false — setAttribute handles its own encoding. encode: true is only needed for toString()
  }

  toString() {
    return this._toString();
  }

  _toString(parentContext) {
    if (this.validationLevel !== 'off') {
      this.validateContent();
    }
    const namespace = this._resolveNamespace(parentContext);
    const childContext = this._childRenderContext(namespace);

    let str = '<'; // chained += instead of a template literal: V8 rope optimization makes many short += faster than one large interpolation
    str += this.tagName;
    str += this.attributeString();
    str += '>';

    if (this.contentIsLiteral) {
      let literalStr = '';
      for (const c of this.content) {
        if (literalStr) { literalStr += '\n'; }
        literalStr += (typeof c === 'string' && this.encodeContent) ? he.encode(c) : String(c); // String(): he.encode requires a string. Literal content can include numbers
      }
      str += literalStr;
    } else if (this.contentIsShort()) {
      for (const c of this.content) {
        if (typeof c === 'string' && this.encodeContent) {
          str += he.encode(preserveSpaces(c));
        } else {
          str += c;
        }
      }
    } else {
      let content = stringifyContentArray(this.content, node => {
        if (isKensingtonTag(node) && typeof node._toString === 'function') {
          return node._toString(childContext);
        }
        return String(node);
      });

      if (this.indentationLevel) { // falsy (0) means no indentation. Skip the pass entirely rather than calling indent with level 0
        content = indent(content, this.indentationLevel);
      }
      str += '\n';
      str += content;
      str += '\n';
    }

    str += '</';
    str += this.tagName;
    str += '>';

    return str;
  }

  toElement() {
    return this._toElement();
  }

  _toElement(parentContext) {
    if (typeof document === 'undefined') {
      throw new Error('toElement only supported in browser');
    }
    const namespace = this._resolveNamespace(parentContext);
    let element;
    if (namespace === HTML_NAMESPACE) {
      element = document.createElement(this.tagName);
    } else {
      element = document.createElementNS(namespace, this.tagName);
    }

    for (const [attrName, attrValue] of this.attributeArray()) {
      if (/^on[a-z]/.test(attrName) && typeof attrValue === 'function') {
        element.addEventListener(attrName.slice(2), attrValue);
      } else {
        const attrNamespace = attributeNamespace(attrName);
        if (attrNamespace === null) {
          element.setAttribute(attrName, attrValue);
        } else {
          element.setAttributeNS(attrNamespace, attrName, attrValue);
        }
      }
    }

    const events = this.attributes?.on;
    if (events !== null && typeof events === 'object' && !Array.isArray(events)) {
      for (const [eventName, handler] of Object.entries(events)) {
        if (typeof handler === 'function') {
          element.addEventListener(eventName, handler);
        }
      }
    }

    if (this.prop) {
      for (const [propName, propValue] of Object.entries(this.prop)) {
        if (propName in element && !isPropWritable(element, propName)) {
          showInvalid(`prop key \`${propName}\` is read-only on <${this.tagName}>`, this.validationLevel, this.logger);
          continue;
        }
        element[propName] = propValue;
      }
    }

    const childContext = this._childRenderContext(namespace);
    for (let node of this.content) { // let, not const: node is reassigned to preserveSpaces(node) below
      if (isKensingtonTag(node)) {
        const child = typeof node._toElement === 'function'
          ? node._toElement(childContext, element)
          : node.toElement();
        element.append(child);
        continue;
      }
      if (!this.contentIsLiteral && typeof node === 'string') { // literal tags (script/style) need exact spacing preserved. Only convert for regular tags
        node = preserveSpaces(node);
      }
      element.append(document.createTextNode(String(node))); // String() handles Symbols. + or template literals would throw
    }

    return element;
  }
}
ContentTag.prototype._isKensingtonTag = true;
