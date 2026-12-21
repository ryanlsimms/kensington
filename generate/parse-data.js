import { kebabToCamel, kebabToPascal } from './utils/text-utils.js';

const tagsToSkip = [
  'autonomous custom elements',
  'h1, h2, h3, h4, h5, h6',
  'MathML math',
  'SVG svg',
];

// SVG element tables repeat these groups on every element that supports them.
// Keep the groups explicit so generated attribute maps and declarations can
// reference them once instead of restating the same validators per element.
const SVG_GLOBAL_ATTRIBUTE_NAMES = [
  'autofocus',
  'class',
  'id',
  'lang',
  'role',
  'style',
  'tabindex',
  'xml:base',
  'xml:lang',
  'xml:space',
];
const SVG_GLOBAL_EVENT_NAMES = ['ondragexit', 'onshow'];
const SVG_CONDITIONAL_ATTRIBUTE_NAMES = ['requiredExtensions', 'systemLanguage'];
const SVG_XLINK_ATTRIBUTE_NAMES = ['xlink:href', 'xlink:title'];

// Named content group references in the HTML spec's children column, resolved to concrete tag names.
// script-supporting elements and the select/optgroup inner content lists are defined as footnotes
// in the spec table; these are the resolved memberships.
const CHILDREN_ALIASES = {
  'script-supporting elements': ['script', 'template'],
  'select element inner content elements': ['option', 'optgroup', 'hr', 'script', 'template', 'noscript', 'div'],
  'optgroup element inner content elements': ['option', 'script', 'template', 'noscript', 'div'],
};

// Category keywords that represent open content models — any element containing one of these
// cannot have its children narrowed to a finite TypeScript union.
const OPEN_CATEGORIES = new Set([
  'flow', 'phrasing', 'heading content', 'metadata content',
  'transparent', 'text', 'per [MATHML]', 'per [SVG]',
  'script, data, or script documentation', 'option element inner content elements',
  'varies', // noscript: content model is context-dependent
]);

// Returns the set of concrete tag names permitted as children, plus a flag indicating whether
// the content model is fully enumerable (no open categories). The * and "one " prefixes used
// in the spec data are stripped; empty/unknown entries are skipped.
function resolveChildren(children) {
  const resolved = [];
  let strict = true;
  for (const raw of children) {
    const norm = raw.replace(/\*$/, '').replace(/^one /, '').trim();
    if (norm === '' || norm === 'empty') { continue; }
    if (OPEN_CATEGORIES.has(norm)) {
      strict = false;
      continue;
    }
    const alias = CHILDREN_ALIASES[norm];
    if (alias) {
      for (const tag of alias) { resolved.push(tag); }
    } else {
      resolved.push(norm);
    }
  }
  return { strict, resolved: [...new Set(resolved)] };
}

export default function parseData(htmlData, svgData, mathData, {
  booleanAttributeTokens, cssPropertyTypes, cssPropertyNames, idlTypes,
} = {}) {
  const { svgAttributes, svgElements } = svgData;
  const { attributes, globalEvents, htmlElements } = htmlData;

  const headingElement = htmlElements.find(e => e.tag === 'h1, h2, h3, h4, h5, h6');
  ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].forEach(tag => htmlElements.push({
    ...headingElement,
    tag,
  }));

  attributes.push(...svgAttributes);

  htmlElements.forEach(el => {
    el.tagType = el.children[0] === 'empty' ? 'Void' : 'Content';
    el.attributes.splice(el.attributes.indexOf('globals'), 1);
    if (['template', 'iframe'].includes(el.tag)) {
      el.tagType = 'Content';
    }
    if (['script', 'style', 'textarea', 'pre'].includes(el.tag)) {
      el.tagType = 'LiteralContent';
    }
  });

  svgElements.forEach(svgEl => {
    const htmlEl = htmlElements.find(el => el.tag === svgEl.tag);
    if (htmlEl) {
      // A handful of names (currently a, script, style, and title) exist in
      // both HTML and SVG. Their namespace is determined by where they are
      // mounted, rather than by the method name alone. Validation happens
      // when a tag object is constructed, before its parent is known, so use
      // the union of both vocabularies' attributes for these shared names.
      htmlEl.svgContextual = true;
      htmlEl.attributes = [...new Set([...htmlEl.attributes, ...svgEl.attributes])];
    } else if (cssPropertyNames) {
      htmlElements.push({ ...svgEl, tagType: 'SvgContent' });
    } else {
      const presentationAttrNames = new Set(svgData.svgPresentationAttributes ?? []);
      const elAttrSet = new Set(svgEl.attributes);
      const filteredPresentation = [...presentationAttrNames].filter(n => {
        return !elAttrSet.has(n) && !elAttrSet.has(kebabToCamel(n));
      });
      const merged = [...new Set([...svgEl.attributes, ...filteredPresentation])];
      htmlElements.push({ ...svgEl, attributes: merged, tagType: 'SvgContent' });
    }
  });

  const svgPresentationAttrTypes = cssPropertyNames
    ? (svgData.svgPresentationAttributes ?? []).map(name => {
      const cssType = cssPropertyTypes?.get(name);
      return cssType ? { name, ...cssType } : { name, type: 'string', value: 'String' };
    })
    : null;

  mathData.forEach(mathEl => {
    if (mathEl.tag === 'annotation-xml' && !mathEl.attributes.includes('encoding')) {
      // The HTML parser uses this attribute to decide whether annotation-xml
      // is an HTML integration point. The fetched MathML table omits it.
      mathEl.attributes.push('encoding');
    }
    const existingElement = htmlElements.find(el => el.tag === mathEl.tag);
    if (existingElement) {
      // MathML 4's <a> shares its name with both HTML and SVG. Like SVG's shared-name
      // elements, expose one contextual tag and merge the MathML-specific attribute names.
      existingElement.mathContextual = true;
      existingElement.attributes = [...new Set([...existingElement.attributes, ...mathEl.attributes])];
    } else {
      htmlElements.push({ ...mathEl, tagType: 'Math' });
    }
    mathEl.attributes.forEach(mathAttr => {
      if (!attributes.find(attr => attr.attribute === mathAttr)) {
        attributes.push({
          attribute: mathAttr,
          elements: [],
          value: [],
        });
      }
    });
  });

  const elements = htmlElements.filter(e => !tagsToSkip.includes(e.tag)).sort((a, b) => a.tag.localeCompare(b.tag));

  // eslint-disable-next-line no-template-curly-in-string
  const numberTsType = 'number | `${number}`';
  const booleanTsType = 'boolean | null | undefined';

  function getAttributeType(attr) {
    const values = (attr.value ?? []).filter(Boolean)
      .map(value => value === 'the empty string' ? '""' : value);
    if (attr.booleanPresence) {
      return ['[String, Boolean]', `string | ${booleanTsType}`];
    }
    if (attr.attribute === 'value') {
      return ['[Number,String]', 'number | string'];
    }
    if (values[0]?.toLowerCase?.() === 'boolean attribute') {
      const name = attr.attribute;
      return [`[Boolean, '', '${name}']`, `${booleanTsType} | "" | "${name}" | "${name.toUpperCase()}"`];
    }
    if ([
      'Valid non-negative integer greater than zero',
      'Valid non-negative integer',
      'Valid non-negative integer between 0 and 8',
      'Valid integer',
    ].includes(values[0])) {
      return ['Number', numberTsType];
    }
    if (values[0] === '<boolean>') {
      return [
        `[true,false]`,
        '"true" | "false"',
      ];
    }
    if (values[0] === '<number>') {
      return ['Number', numberTsType];
    }
    if (['<length>', '<coordinate>', '<integer>', '<long>', '<length-percentage>'].includes(values[0])) {
      return ['[Number,String]', 'number | string'];
    }
    if (
      values[0] === 'Valid floating-point number' ||
      values[0] === 'Valid floating-point number*' ||
      values[0] === 'Valid floating-point number greater than zero, or "any"'
    ) {
      return ['[Number,String]', 'number | string'];
    }
    if (values.length && values.every(value => /^".*"$/.test(value))) {
      if (attr.attribute === 'autocomplete' && attr.elements.includes('form')) {
        // The form's on/off keywords are ASCII case-insensitive.
        const spellings = values.flatMap(value => Array.from(value).reduce(
          (prefixes, character) => prefixes.flatMap(prefix =>
            [...new Set([character.toLowerCase(), character.toUpperCase()])].map(letter => prefix + letter)),
          [''],
        ));
        values.splice(0, values.length, ...spellings);
      }
      const validators = values.map(value => `'${value.slice(1, -1)}'`);
      if (values.includes('""') && !booleanAttributeTokens?.has(attr.attribute)) {
        // The renderer uses a bare attribute for true and omits false.
        validators.push('Boolean');
        values.push(booleanTsType);
      }
      return [`[${validators.join(', ')}]`, values.join(' | ')];
    }
    if (attr.attribute.startsWith('on')) {
      return ['[String, Function]', 'string | ((event: Event) => void)'];
    }
    return ['String', 'string'];
  }

  function mapAttr(attr) {
    const [value, type] = getAttributeType(attr);
    return {
      name: attr.attribute,
      type: booleanAttributeTokens?.has(attr.attribute) ? `${type} | ${booleanTsType}` : type,
      value,
    };
  }

  function attrFallback(name) {
    const idlResult = idlTypes?.get(name);
    if (idlResult) {
      return { name, ...idlResult };
    }
    if (name.startsWith('on')) {
      return { name, type: 'string | ((event: Event) => void)', value: '[String, Function]' };
    }
    return { name, type: 'string', value: 'String' };
  }

  const globalAttributes = attributes
    .filter(a => a.elements.includes('HTML elements'))
    .concat({ attribute: 'role' })
    .sort((a, b) => a.attribute.localeCompare(b.attribute))
    .map(mapAttr);

  function sharedAttributes(names) {
    return names.map(name => {
      const match = attributes.find(a => a.attribute === name);
      return match ? mapAttr(match) : attrFallback(name);
    });
  }

  const svgGlobalAttributes = sharedAttributes(SVG_GLOBAL_ATTRIBUTE_NAMES);
  const svgGlobalEvents = sharedAttributes(SVG_GLOBAL_EVENT_NAMES);
  const svgConditionalAttributes = sharedAttributes(SVG_CONDITIONAL_ATTRIBUTE_NAMES);
  const svgXLinkAttributes = sharedAttributes(SVG_XLINK_ATTRIBUTE_NAMES);
  const globalAttributeNames = new Set(globalAttributes.map(a => a.name));
  const globalEventNames = new Set(globalEvents);
  const svgGlobalAttributeNames = new Set(SVG_GLOBAL_ATTRIBUTE_NAMES);
  const svgGlobalEventNames = new Set(SVG_GLOBAL_EVENT_NAMES);
  const svgConditionalAttributeNames = new Set(SVG_CONDITIONAL_ATTRIBUTE_NAMES);
  const svgXLinkAttributeNames = new Set(SVG_XLINK_ATTRIBUTE_NAMES);
  const svgPresentationAttributeNames = new Set(svgPresentationAttrTypes?.map(a => a.name) ?? []);
  const sharedSvgAttributeDefinitions = new Map([
    ...globalAttributes,
    ...svgGlobalAttributes,
    ...svgGlobalEvents,
    ...svgConditionalAttributes,
    ...svgXLinkAttributes,
    ...(svgPresentationAttrTypes ?? []),
  ].map(attr => [attr.name, attr]));
  for (const event of globalEvents) {
    sharedSvgAttributeDefinitions.set(event, {
      name: event,
      type: 'string | ((event: Event) => void)',
      value: '[String, Function]',
    });
  }

  function getGlobalsByTagType(tagType, svgContextual) {
    if (svgContextual) {
      return [
        'NameSpaceAttributes',
        'GlobalAttributes',
        'SvgGlobalAttributes',
        'GlobalEvents',
        'SvgGlobalEvents',
      ];
    }
    switch (tagType) {
      case 'SvgContent':
        return ['NameSpaceAttributes', 'SvgGlobalAttributes', 'GlobalEvents', 'SvgGlobalEvents'];
      case 'Math':
        return ['NameSpaceAttributes', 'GlobalEvents'];
      default:
        return ['NameSpaceAttributes', 'GlobalAttributes', 'GlobalEvents'];
    }
  }

  elements.forEach(el => {
    const svgCapable = el.tagType === 'SvgContent' || el.svgContextual;
    const normalizedAttributes = el.attributes
      .filter(a => !['any*'].includes(a))
      .map(attr => attr.replace(/\*/g, ''));
    const elementSpecificAttributes = new Map();
    for (const attr of normalizedAttributes) {
      const match = attributes.find(a => {
        return a.attribute === attr && a.elements.some(e => e.trim().split(/\s+/).includes(el.tag));
      });
      if (match) {
        elementSpecificAttributes.set(attr, mapAttr(match));
      }
    }
    el.includeSvgConditionalAttributes = svgCapable
      && normalizedAttributes.some(attr => svgConditionalAttributeNames.has(attr));
    el.includeSvgXLinkAttributes = svgCapable
      && normalizedAttributes.some(attr => svgXLinkAttributeNames.has(attr));
    el.attributes = normalizedAttributes
      .filter(attr => {
        if (!svgCapable) { return true; }
        const elementSpecificValidator = elementSpecificAttributes.get(attr);
        const sharedValidator = sharedSvgAttributeDefinitions.get(attr);
        const hasElementSpecificOverride = elementSpecificValidator !== undefined
          && sharedValidator !== undefined
          && (
            elementSpecificValidator.type !== sharedValidator.type ||
            elementSpecificValidator.value !== sharedValidator.value
          );
        if (
          svgGlobalAttributeNames.has(attr) ||
          svgGlobalEventNames.has(attr) ||
          globalEventNames.has(attr) ||
          svgPresentationAttributeNames.has(attr)
        ) {
          return hasElementSpecificOverride;
        }
        if (el.includeSvgConditionalAttributes && svgConditionalAttributeNames.has(attr)) {
          return hasElementSpecificOverride;
        }
        if (el.includeSvgXLinkAttributes && svgXLinkAttributeNames.has(attr)) {
          return hasElementSpecificOverride;
        }
        return !el.svgContextual || !globalAttributeNames.has(attr) || hasElementSpecificOverride;
      })
      .sort()
      .map(attr => {
        const match = elementSpecificAttributes.get(attr);
        if (match) {
          return match;
        }
        const globalMatch = attributes.find(a => a.attribute === attr && a.elements.includes('HTML elements'));
        if (globalMatch) {
          return mapAttr(globalMatch);
        }
        const cssType = cssPropertyTypes?.get(attr);
        if (cssType) {
          return { name: attr, ...cssType };
        }
        const anyMatch = attributes.find(a => a.attribute === attr);
        if (anyMatch) {
          return mapAttr(anyMatch);
        }
        return attrFallback(attr);
      });
    el.methodName = kebabToCamel(el.tag);
    el.pascalTag = kebabToPascal(el.tag);
    el.attributesName = `${el.methodName}Attributes`;
    el.attributesTypeName = `${el.pascalTag}Attributes`;
    el.returnTagType = el.tagType === 'Void' ? el.tagType : 'Content';
    el.globalTypes = getGlobalsByTagType(el.tagType, el.svgContextual);
    if (el.children && el.tagType !== 'Void') {
      const { strict, resolved } = resolveChildren(el.children);
      if (strict && resolved.length > 0) {
        el.strictChildren = resolved;
      }
    }
  });

  // Mark elements that need a branded TypeScript return type: either they are a strict container
  // (their own children are narrowed) or they appear as a named child in one.
  const brandedTags = new Set(elements.flatMap(el => el.strictChildren ?? []));
  elements.forEach(el => {
    el.branded = brandedTags.has(el.tag) || el.strictChildren !== undefined;
  });

  return {
    attributes,
    elements,
    globalAttributes,
    globalEvents,
    svgConditionalAttributes,
    svgGlobalAttributes,
    svgGlobalEvents,
    svgPresentationAttrTypes,
    svgXLinkAttributes,
  };
}
