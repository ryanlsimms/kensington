function attributesObject(attributes) {
  return `{
  ${attributes.map(a => `'${a.name}': ${a.value},`).join('\n  ')}
}`;
}

function svgElementObject(el, hasSvgPresentation) {
  // Per-element maps are public API and are documented for use with object
  // spread/createCustomTag. Keep them complete while referencing the shared
  // groups here so their generated source is not duplicated for every tag.
  const spreads = [
    'svgGlobalAttributes',
    'globalEvents',
    'svgGlobalEvents',
  ];
  if (hasSvgPresentation) {
    spreads.push('svgPresentationAttributes');
  }
  if (el.includeSvgConditionalAttributes) {
    spreads.push('svgConditionalAttributes');
  }
  if (el.includeSvgXLinkAttributes) {
    spreads.push('svgXLinkAttributes');
  }
  if (!spreads.length && !el.attributes.length) {
    return '{}';
  }
  const clonedSpreads = `...cloneAttributeValidators(
    ${spreads.join(',\n    ')},
  ),`;
  const lines = [
    clonedSpreads,
    ...el.attributes.map(a => `'${a.name}': ${a.value},`),
  ];
  return `{
  ${lines.join('\n  ')}
}`;
}

export default function buildAttributes({
  elements,
  globalAttributes,
  globalEvents,
  nameOnlyAttributes,
  svgConditionalAttributes,
  svgGlobalAttributes,
  svgGlobalEvents,
  svgPresentationAttrTypes,
  svgXLinkAttributes,
}) {
  const hasSvgPresentation = svgPresentationAttrTypes?.length > 0;
  const names = [...nameOnlyAttributes].sort().map(name => {
    if (!/^[a-z][a-z0-9-]*$/.test(name)) { throw new Error(`Invalid attribute name: ${name}`); }
    return `  '${name}',`;
  });

  return `function cloneAttributeValidators(...attributeMaps) {
  const cloned = {};
  for (const attributeMap of attributeMaps) {
    for (const [name, validator] of Object.entries(attributeMap)) {
      cloned[name] = Array.isArray(validator) ? [...validator] : validator;
    }
  }
  return cloned;
}

const nameOnlyAttributes = new Set([
${names.join('\n')}
]);

export function isNameOnlyAttribute(name) {
  return nameOnlyAttributes.has(name);
}

export const globalAttributes = {
  ${globalAttributes.map(a => `'${a.name}': ${a.value},`).join('\n  ')}
};

export const globalEvents = {
  ${globalEvents.map(a => `'${a}': [String, Function],`).join('\n  ')}
};
export const svgGlobalAttributes = ${attributesObject(svgGlobalAttributes)};
export const svgGlobalEvents = ${attributesObject(svgGlobalEvents)};
export const svgConditionalAttributes = ${attributesObject(svgConditionalAttributes)};
export const svgXLinkAttributes = ${attributesObject(svgXLinkAttributes)};
${hasSvgPresentation ? `
export const svgPresentationAttributes = ${attributesObject(svgPresentationAttrTypes)};
` : ''}
${elements.map(el => {
  if (el.tagType === 'SvgContent' || el.svgContextual) {
    return `export const ${el.attributesName} = ${svgElementObject(el, hasSvgPresentation)};`;
  }
  return `export const ${el.attributesName} = ${el.attributes.length ? attributesObject(el.attributes) : '{}'};`;
}).join('\n')}
`;
}
