import Kensington, {
  type ContentMethod,
  type Content,
  type ContentTag,
  type VoidTag,
  type LiteralTag,
  type DivTag,
  type TdTag,
  type TrTag,
  type UlTag,
  type LiTag,
  type TableTag,
  type ImgTag,
} from 'kensington';
import type {
  formAttributes,
  globalAttributes,
  svgConditionalAttributes,
  svgGlobalAttributes,
  svgGlobalEvents,
  svgPresentationAttributes,
  svgXLinkAttributes,
} from 'kensington/attributes';

const ariaTypes = new Kensington();
ariaTypes.button({ ariaPressed: false, 'aria-checked': null, aria: { expanded: true }, draggable: true, translate: false });

// ─── module augmentation ────────────────────────────────────────────────────

declare module 'kensington' {
  interface NameSpaceAttributes {
    [key: `hx${string}`]: string | object;
  }
}

// ─── custom element subclass ────────────────────────────────────────────────

class MyEngine extends Kensington {
  myCard: ContentMethod<{ 'card-type'?: 'primary' | 'secondary' }> =
    this.createCustomTag('my-card', { 'card-type': ['primary', 'secondary'] });

  simpleWidget: ContentMethod = this.createCustomTag('simple-widget');
}

const t = new MyEngine({ validationLevel: 'warn', additionalNamespaces: ['hx'] });

// ─── constructor options ─────────────────────────────────────────────────────

new Kensington();
new Kensington({ validationLevel: 'off' });
new Kensington({ validationLevel: 'warn' });
new Kensington({ validationLevel: 'error' });
new Kensington({ additionalNamespaces: 'hx' });
new Kensington({ additionalNamespaces: ['hx', 'foo'] });
new Kensington({ indentationLevel: 4 });
new Kensington({ logger: (msg) => console.log(msg) });
new Kensington({ logger: console.log });

// @ts-expect-error - 'invalid' is not a valid validationLevel
new Kensington({ validationLevel: 'invalid' });

// ─── return types ────────────────────────────────────────────────────────────

const _div: DivTag = t.div('content');
const _divAsContentTag: ContentTag = t.div('content'); // branded subtype is assignable to ContentTag
const _br: VoidTag = t.br();
const _lit: LiteralTag = t.literal('<p>raw</p>');

// ─── void element — no content argument ─────────────────────────────────────

t.br();
t.br({ class: 'foo' });
t.br({ id: 'x', style: 'display:none' });
t.div({ style: { backgroundColor: 'red', zIndex: 2, display: 'block', color: undefined } });

// @ts-expect-error - false is not a valid style value
t.div({ style: { display: false } });
// @ts-expect-error - null is not a valid style value
t.div({ style: { color: null } });
// @ts-expect-error - true is not a valid style value
t.div({ style: { color: true } });

// @ts-expect-error - br takes no content argument
t.br({ class: 'foo' }, 'some content');

t.input({ type: 'text' });
t.input({ type: 'text', required: true });
t.wbr();

// ─── attribute value types ───────────────────────────────────────────────────

t.input({ type: 'checkbox', checked: true });
t.input({ type: 'checkbox', checked: false });
t.input({ checked: 'checked', disabled: 'DISABLED' });
t.button({ disabled: 'disabled' });
t.div({ inert: 'inert' });
// @ts-expect-error - a boolean attribute accepts only its own name or an empty string
t.input({ checked: 'disabled' });
t.input({ type: 'text', maxlength: 80 });

// @ts-expect-error - checked rejects nonempty strings
t.input({ checked: 'maybe' });

t.form({ method: 'get' });
t.form({ method: 'GET' });
t.form({ method: 'post' });
t.form({ method: 'POST' });
for (const flag of [true, false, null, undefined] as const) {
  t.form({ autocomplete: flag, autocapitalize: flag });
  t.input({ type: 'text', autocomplete: flag });
  t.input({ autocomplete: flag });
  t.select({ autocomplete: flag });
  t.textarea({ autocomplete: flag });
  t.a({ download: flag });
  t.area({ download: flag });
  t.iframe({ sandbox: flag });
}
t.input({ type: 'hidden', autocomplete: 'email' });
t.a({ download: 'data.csv' });
t.iframe({ sandbox: 'allow-forms' });
// @ts-expect-error - hidden inputs only accept autofill detail tokens
t.input({ type: 'hidden', autocomplete: false });
// @ts-expect-error - explicit on/off tokens are invalid on hidden inputs
t.input({ type: 'hidden', autocomplete: 'on' });
// @ts-expect-error - HTML token matching is case-insensitive
t.input({ autocomplete: 'OfF', type: 'hidden' });
t.input({ type: 'text', autocomplete: 'off' });
t.input({ type: 'hidden', autocomplete: 'section-order shipping postal-code' });
t.input({ type: 'hidden', autocomplete: null });
t.input({ type: 'hidden', autocomplete: 'section-Blue SHIPPING\twork email webauthn' });
t.input({ type: 'hidden', autocomplete: '  username  webauthn ' });
t.input({ type: 'hidden', autocomplete: 'billing postal-code' });
t.input({ type: 'password', autocomplete: 'current-password' });
t.input({ autocomplete: 'work email' });
type ForwardedInputOptions = Parameters<typeof t.input>[0];
function forwardInput(options?: ForwardedInputOptions) {
  return t.input(options);
}
forwardInput({ type: 'text', autocomplete: 'email' });
forwardInput({ type: 'checkbox', checked: true });
forwardInput();
declare const dynamicInputOptions: { type: 'text' | 'checkbox'; autocomplete?: string };
t.input(dynamicInputOptions);
// @ts-expect-error - input rejects misspelled attributes
t.input({ type: 'text', autocomplet: 'email' });
// @ts-expect-error - a known unsupported input type rejects dynamic autocomplete too
t.input({ type: 'checkbox', autocomplete: dynamicInputOptions.autocomplete });
t.select({ autocomplete: 'shipping country' }, t.option('US'));
t.textarea({ autocomplete: 'street-address' }, 'Address');
// @ts-expect-error - checkbox inputs do not support autocomplete
t.input({ type: 'checkbox', autocomplete: true });
// @ts-expect-error - postal codes are incompatible with password controls
t.input({ type: 'password', autocomplete: 'postal-code' });
// @ts-expect-error - the credential suffix is only valid on input and textarea
t.select({ autocomplete: 'username webauthn' });
// @ts-expect-error - textareas also require valid detail tokens
t.textarea({ autocomplete: 'home postal-code' });
// @ts-expect-error - forms accept on/off, and field tokens belong to controls
t.form({ autocomplete: 'postal-code' });
for (const token of ['on', 'On', 'oN', 'ON', 'off', 'ofF', 'oFf', 'oFF', 'Off', 'OfF', 'OFf', 'OFF'] as const) {
  t.form({ autocomplete: token });
}
// @ts-expect-error - form keywords do not accept surrounding whitespace
t.form({ autocomplete: ' ON ' });
declare const dynamicDetail: string;
t.input({ type: 'hidden', autocomplete: dynamicDetail });
declare const validDetails: 'email' | 'home tel';
t.input({ type: 'hidden', autocomplete: validDetails });
declare const mixedDetails: 'email' | 'off';
// @ts-expect-error - every literal in a union must be valid
t.input({ type: 'hidden', autocomplete: mixedDetails });
// @ts-expect-error - a field is required
t.input({ type: 'hidden', autocomplete: '' });
// @ts-expect-error - unknown fields are invalid
t.input({ type: 'hidden', autocomplete: 'foo' });
// @ts-expect-error - contact contexts require contact fields
t.input({ type: 'hidden', autocomplete: 'home postal-code' });
// @ts-expect-error - the address context must precede the field
t.input({ type: 'hidden', autocomplete: 'email shipping' });
// @ts-expect-error - webauthn must follow a field
t.input({ type: 'hidden', autocomplete: 'webauthn' });

// @ts-expect-error - 'delete' is not a valid form method
t.form({ method: 'delete' });

t.html({ lang: 'en' });
t.div({ dir: 'ltr' });
t.div({ hidden: 'hidden' });
t.div({ hidden: 'until-found', popover: 'hint' });
for (const flag of [true, false, '', null, undefined] as const) {
  t.input({ checked: flag, disabled: flag, required: flag });
  t.div({ hidden: flag, popover: flag, autocorrect: flag, contenteditable: flag,
    spellcheck: flag, translate: flag, writingsuggestions: flag });
  t.video({ crossorigin: flag, preload: flag });
}
// @ts-expect-error - boolean shorthand does not add string keywords
t.div({ hidden: 'false' });
// @ts-expect-error - draggable requires an explicit state
t.div({ draggable: '' });

// @ts-expect-error - dir only accepts specific string literals
t.div({ dir: 'sideways' });

// ─── class as string or array ────────────────────────────────────────────────

t.div({ class: 'foo' });
t.div({ class: ['foo', 'bar'] });

// ─── global attributes ───────────────────────────────────────────────────────

t.span({ id: 'my-id', title: 'tooltip', tabindex: 0 });
t.p({ contenteditable: 'true' });
t.p({ contenteditable: 'false' });

// Contextual shared tags accept the union of HTML, SVG, and MathML attributes.
t.title({ fill: 'red', 'xml:space': 'preserve' });
t.a({ href: '#target', requiredExtensions: 'svg' });
t.a({ href: '#math-target', mathcolor: 'red', displaystyle: 'true' }, t.mi('x'));
t.script({ href: '/app.js' });
t.script({ 'xml:space': 'preserve' });
t.style({ type: 'text/css' });
t.title({ prop: { text: 'HTML title' } });
t.title({ prop: { ownerSVGElement: null } });
t.feBlend({ 'xml:space': 'preserve', onshow: () => {} });
t.rect({ requiredExtensions: 'svg', systemLanguage: 'en' });
t.use({ 'xlink:href': '#shape', 'xlink:title': 'Shape' });
t.animate({ fill: 'remove' });
t.animateMotion({ fill: 'freeze' });
t.animateTransform({ fill: 'remove' });
t.set({ fill: 'freeze' });
t.circle({ fill: 'red' });
t.g({ 'xml:space': 'default' });

// @ts-expect-error - SVG script narrows xml:space to preserve
t.script({ 'xml:space': 'default' });

// @ts-expect-error - SVG animation fill only accepts its timing values
t.animate({ fill: 'bogus' });
// @ts-expect-error - SVG animation fill only accepts its timing values
t.animateMotion({ fill: 'red' });
// @ts-expect-error - SVG animation fill only accepts its timing values
t.animateTransform({ fill: 'inherit' });
// @ts-expect-error - SVG animation fill only accepts its timing values
t.set({ fill: 'bogus' });

// @ts-expect-error - contenteditable doesn't accept arbitrary strings
t.p({ contenteditable: 'yes' });

// ─── event handlers accept string or function ────────────────────────────────

t.button({ type: 'button', onclick: 'doSomething()' });
t.button({ type: 'button', onclick: (event: Event) => { event.preventDefault(); } });
t.input({ type: 'text', oninput: (event: Event) => { console.log(event); } });
t.div({ onmouseover: 'highlight(this)' });
t.div({ onmouseover: () => {} });

// element-specific on* attributes (e.g. SVG animation events) accept string or function
t.animate({ onbegin: 'handleBegin()' });
t.animate({ onbegin: (event: Event) => { console.log(event); } });
t.animate({ onend: () => {} });

// @ts-expect-error - number is not a valid event handler type
t.div({ onclick: 42 });

// @ts-expect-error - number is not a valid event handler type for element-specific on* attributes
t.animate({ onbegin: 42 });

// ─── numeric attributes ──────────────────────────────────────────────────────

t.input({ size: 20 });
t.input({ maxlength: 100 });
t.td({ colspan: 3 });
t.td({ rowspan: 2 });

t.input({ size: '-1' }); // numeric string representation is valid
// @ts-expect-error - arbitrary string is not valid where number | `${number}` is expected
t.input({ size: 'big' });

// ─── module augmentation — hx namespace ─────────────────────────────────────

t.div({ hxBoost: 'true' });
t.div({ hxTarget: '#result', hxSwap: 'outerHTML' });
t.button({ type: 'button', hxPost: '/api/submit' });
t.div({ 'aria-label': 'close' });
t.div({ 'data-testid': 'header' });

// ─── content types ───────────────────────────────────────────────────────────

t.div('text content');
t.div(42);
t.div(t.span('nested'));
t.div([t.p('a'), t.p('b')]);
t.div([t.span('x'), 'mixed', 42]);
t.div(t.literal('<hr>'));

const content: Content = [t.p('a'), 'text', 42];
t.section(content);

// conditional content patterns — false/null/undefined are silently dropped at runtime
const show = true;
t.div(show && t.span('visible'));
t.div([show && t.span('a'), 'text']);
t.div(show ? t.span('yes') : null);
t.div([show ? t.p('yes') : null, 'fallback']);

// ─── method signatures ───────────────────────────────────────────────────────

t.a({ href: '/path' }, 'link text');
t.a({ href: '/path' });
t.a('link text');
t.a();

t.htmlWithDocType({ lang: 'en' }, t.body('hello'));
t.htmlWithDocType(t.body('hello'));
t.htmlWithDocType();

// @ts-expect-error - too many arguments when first arg is content
t.a('link text', 'extra arg');

// ─── custom element attributes ───────────────────────────────────────────────

t.myCard({ 'card-type': 'primary' }, 'content');
t.myCard({ 'card-type': 'secondary' });
t.myCard('just content');
t.myCard();

// @ts-expect-error - 'danger' is not a valid card-type
t.myCard({ 'card-type': 'danger' });

// camelCase keys also accept their kebab-case equivalent
class HyphenEngine extends Kensington {
  el = this.createCustomTag('x-el', { hyphenatedAttribute: String });
}
const ht = new HyphenEngine();
ht.el({ hyphenatedAttribute: 'a' });
ht.el({ 'hyphenated-attribute': 'a' });

t.simpleWidget();
t.simpleWidget('content');
t.simpleWidget({ class: 'foo' }, 'content');

// ─── literal and unsafeLiteral ───────────────────────────────────────────────

const _lit2: LiteralTag = t.unsafeLiteral('<script>alert(1)</script>');

// ─── SVG CSS presentation attributes ────────────────────────────────────────

t.circle({ fill: 'red', stroke: 'blue', opacity: '0.5' });
t.rect({ 'font-size': '14px', fontWeight: '700' });
t.path({ display: 'none', visibility: 'hidden' });
t.g({ transform: 'translate(10,20)' });

// ─── content model — strict containers ──────────────────────────────────────

// branded return types are subtypes of ContentTag
const _tr: ContentTag = t.tr(t.td('cell'));
const _trBranded: TrTag = t.tr(t.td('cell'));
const _ul: ContentTag = t.ul(t.li('item'));
const _ulBranded: UlTag = t.ul(t.li('item'));
const _table: TableTag = t.table(t.tbody(t.tr(t.td('cell'))));
const _tdBranded: TdTag = t.td('cell');
const _img: ImgTag = t.img({ src: 'photo.jpg', alt: '' });

// valid strict container usage
t.table([t.thead(t.tr(t.th('header'))), t.tbody(t.tr(t.td('cell')))]);
t.tr([t.td('cell'), t.th('header')]);
t.ul(t.li('item'));
t.ol([t.li('first'), t.li('second')]);
t.dl([t.dt('term'), t.dd('definition')]);
t.select(t.option('choice'));
t.optgroup({ label: 'group' }, [t.option('a'), t.option('b')]);
t.picture([t.source({ srcset: 'img.webp', type: 'image/webp' }), t.img({ src: 'img.jpg', alt: '' })]);
t.hgroup([t.h2('title'), t.p('subtitle')]);

// conditional patterns and escape hatches still work inside strict containers
t.tr(show && t.td('maybe'));
t.ul(show ? t.li('yes') : null);
t.tr(t.literal('<td>raw</td>'));
t.ul([t.inlineComment('list comment'), t.li('item')]);

// @ts-expect-error - div is not valid content for tr
t.tr(t.div('invalid'));

// @ts-expect-error - p is not valid content for ul
t.ul(t.p('invalid'));

// @ts-expect-error - span is not valid content for select
t.select(t.span('invalid'));

// @ts-expect-error - td is not valid content for table (must be wrapped in tr/tbody/etc.)
t.table(t.td('cell'));

// ─── on key ──────────────────────────────────────────────────────────────────

t.div({ on: { click: (e: Event) => { console.log(e); } } });
t.div({ on: { 'custom-event': (e: Event) => {} } });
t.button({ type: 'button', on: { myCustomEvent: (e: Event) => {} } });

// @ts-expect-error - on handler must be a function
t.div({ on: { click: 42 } });

// @ts-expect-error - on value must be a Record, not a string
t.div({ on: 'not-an-object' });

// ─── prop key ──────────────────────────────────────────────────────────────

t.input({ prop: { value: 'hello' } });
t.input({ prop: { checked: true } });
t.input({ prop: null });
t.input({ prop: { _instance: {}, myCustomFlag: true } }); // expandos accepted via string index

// @ts-expect-error - value must be a string on input
t.input({ prop: { value: 42 } });
