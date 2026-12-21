import fetchAsDom from '../utils/fetch-as-dom.js';
import parseTable from '../utils/parse-table.js';

export async function fetchAutofillTokens() {
  const page = await fetchAsDom('https://html.spec.whatwg.org/multipage/form-control-infrastructure.html');
  const steps = page.querySelector('#autofill-detail-tokens')?.closest('p').nextElementSibling;
  if (steps?.tagName !== 'OL' || steps.children.length !== 4) {
    throw new Error('Unexpected WHATWG autofill detail grammar');
  }
  const [section, address, field, credential] = steps.children;
  const [general, contact] = field.querySelector('ul').children;
  const [context, contactField] = contact.querySelector('ol').children;

  function keywords(step) {
    const items = step.querySelector('ul').children;
    return Array.from(items, item => item.firstElementChild?.textContent.trim());
  }

  const tokens = {
    sectionPrefix: section.querySelector('dfn')?.textContent.trim(),
    addressContexts: keywords(address),
    fields: keywords(general),
    contactContexts: keywords(context),
    contactFields: keywords(contactField),
    credentialSuffix: credential.querySelector('dfn')?.textContent.trim(),
  };
  for (const [group, values] of Object.entries(tokens)) {
    const names = [values].flat();
    if (!names.length || names.some(name => !name || !/^[a-z0-9-]+$/.test(name))) {
      throw new Error(`Invalid WHATWG autofill tokens for ${group}`);
    }
  }
  const table = [...page.querySelectorAll('table')].find(candidate =>
    candidate.rows[0]?.lastElementChild.textContent.trim() === 'Control group');
  const controlsByGroup = {};
  let group;
  for (const entry of table.nextElementSibling.nextElementSibling.children) {
    if (entry.tagName === 'DT') {
      group = entry.textContent.trim();
      controlsByGroup[group] = [];
    } else {
      const links = [...entry.querySelectorAll('a')];
      const control = links[0].textContent.trim();
      controlsByGroup[group].push(control === 'input' ? links.at(-1).textContent.trim() : control);
    }
  }
  const fieldsByGroup = {};
  for (const row of [...table.rows].slice(1)) {
    const controlGroup = row.lastElementChild.textContent.trim();
    const fieldCell = [...row.cells].find(cell => /^"[a-z0-9-]+"$/.test(cell.textContent.trim()));
    const fieldName = fieldCell.textContent.trim().slice(1, -1);
    (fieldsByGroup[controlGroup] ??= []).push(fieldName);
  }
  const listedFields = [...tokens.fields, ...tokens.contactFields].sort();
  if (Object.values(fieldsByGroup).flat().sort().join() !== listedFields.join()
    || Object.keys(fieldsByGroup).some(name => !controlsByGroup[name])) {
    throw new Error('Unexpected WHATWG autofill control groups');
  }
  return { ...tokens, controlsByGroup, fieldsByGroup };
}

export default async function fetchHtmlData() {
  const dom = await fetchAsDom('https://html.spec.whatwg.org/multipage/indices.html');
  const elements = parseTable(dom.querySelector('table:has(caption)'), 'tag', [
    ['children', 5], ['attributes', 6], ['interfaces', 7],
  ]);
  const attributes = parseTable(dom.querySelector('#attributes-1'), 'attribute', [
    ['elements', 2], ['description', 3], ['value', 4],
  ]);
  const events = parseTable(dom.querySelector('#ix-event-handlers'), 'event', [['elements', 2]]);
  const globalEvents = events.filter(e => e.elements[0] === 'HTML elements').map(e => e.event);

  const attributeSemanticsPage = await fetchAsDom('https://html.spec.whatwg.org/multipage/semantics-other.html');
  const caseInsensitiveAttrElements = attributeSemanticsPage.querySelectorAll('ul.brief code');
  const caseInsensitiveAttrList = [...caseInsensitiveAttrElements].map(el => el.textContent).concat('formmethod');

  const inputPage = await fetchAsDom('https://html.spec.whatwg.org/multipage/input.html');
  const inputTypeKeywords = parseTable(inputPage.querySelector('#attr-input-type-keywords'), 'keyword', [])
    .map(d => `"${d.keyword}"`);
  const inputStates = [...inputPage.querySelector('#attr-input-type-keywords').rows].slice(1);
  const keywordsByState = new Map();
  for (const { cells } of inputStates) {
    const state = cells[1].textContent.trim();
    keywordsByState.set(state, [...(keywordsByState.get(state) ?? []), cells[0].textContent.trim()]);
  }
  const summary = inputPage.querySelector('#input-type-attr-summary');
  const autocompleteRow = [...summary.rows].find(row => row.cells[0].textContent.trim() === 'autocomplete');
  const autocompleteInputTypes = [...summary.rows[0].cells].slice(1).flatMap((cell, index) =>
    autocompleteRow.cells[index + 1].textContent.trim() === 'Yes'
      ? cell.textContent.split(',').flatMap(state => keywordsByState.get(state.trim()))
      : []);
  const autofill = await fetchAutofillTokens();
  autofill.controlsByGroup = Object.fromEntries(Object.entries(autofill.controlsByGroup).map(([name, controls]) =>
    [name, controls.flatMap(control => keywordsByState.get(control) ?? control)]));
  if (autocompleteInputTypes.includes(undefined)) { throw new Error('Unexpected WHATWG autocomplete input states'); }
  autofill.inputTypes = autocompleteInputTypes;

  attributes.forEach(attr => {
    // A text-valued switch can carry optional text. A permission list with
    // only allow-* tokens applies all restrictions when present and empty.
    const textSwitch = attr.value.includes('Text') && /^Whether\b/i.test(attr.description[0]);
    const permissions = [...attr.value.join(' ').matchAll(/"([^"]+)"/g)];
    if (textSwitch || (attr.value[0].startsWith('Unordered set of unique space-separated tokens')
      && permissions.length && permissions.every(match => match[1].startsWith('allow-')))) {
      attr.booleanPresence = true;
    }
    delete attr.description;
    if (caseInsensitiveAttrList.includes(attr.attribute)) {
      attr.value = [...new Set(attr.value.flatMap(v => [v.toLowerCase(), v.toUpperCase()]))];
    }
    if (attr.attribute === 'type' && attr.elements.includes('input')) {
      attr.value = inputTypeKeywords;
    }
  });

  return { attributes, globalEvents, htmlElements: elements, autofill };
}
