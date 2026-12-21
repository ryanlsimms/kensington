import Kensington, {
  type ContentMethod,
  type Content,
  type ContentTag,
  type GlobalEvents,
  type CommentTag,
  type VoidTag,
  type LiteralTag,
  type DivTag,
  type TdTag,
  type TrTag,
  type UlTag,
  type LiTag,
  type TableTag,
  type ImgTag,
  type Reactive,
  type ReadonlySignal,
  applyPendingReactiveUpdates,
  computed,
  effect,
  isBrowser,
  renderForHydration,
  registerComponents,
  signal,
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
import { applyPendingReactiveUpdates as reactiveUpdates } from 'kensington/reactive';

// ─── module augmentation ────────────────────────────────────────────────────

declare module 'kensington' {
  interface NameSpaceAttributes {
    [key: `hx${string}`]: string | object;
  }
}

// ─── custom element subclass ────────────────────────────────────────────────

class MyEngine extends Kensington {
  myCard: ContentMethod<{ 'card-type'?: 'primary' | 'secondary' }, HTMLElement> =
    this.createCustomTag('my-card', { 'card-type': ['primary', 'secondary'] });

  simpleWidget: ContentMethod = this.createCustomTag('simple-widget');
}

const t = new MyEngine({ validationLevel: 'warn', additionalNamespaces: ['hx'] });

// Factories keep the element type through rendering, lookup, and chaining.
const _divElement: HTMLDivElement = t.div().toElement();
const _chainedDiv: HTMLDivElement = t.div().addConnectedCallback(() => {}).toElement();
const _inputElement: HTMLInputElement = t.input().toElement();
const _inputLookup: HTMLInputElement | null = t.input().getDomElement();
const _selectedContentElement: HTMLElement = t.selectedcontent().toElement();
const _circleElement: SVGCircleElement = t.circle().toElement();
const _mathElement: MathMLElement = t.mi('x').toElement();
const _htmlElement: HTMLHtmlElement = t.htmlWithDocType().toElement();
const _customElement: HTMLElement = t.myCard({ 'card-type': 'primary' }).toElement();
const _anchorElement: HTMLAnchorElement | SVGAElement | MathMLElement = t.a().toElement();
const _genericTag: ContentTag = t.div();
const _wrappedTag: ContentMethod = (): ContentTag => t.div();
const _inputOptions: Parameters<typeof t.input>[0] = { type: 'search' };
// @ts-expect-error - shared anchors can also be rendered in SVG or MathML
const _htmlAnchor: HTMLAnchorElement = t.a().toElement();
// @ts-expect-error - an input is not a select
const _selectElement: HTMLSelectElement = t.input().toElement();

t.input({
  onchange(event) {
    event.currentTarget.checked = true;
    // @ts-expect-error - the event target can be a different element
    event.target.checked = true;
  },
  on: {
    input(event) {
      const element: HTMLInputElement = event.currentTarget;
      // @ts-expect-error - input can be a plain Event
      event.inputType;
      if (event instanceof InputEvent) { element.value = event.data ?? ''; }
      // @ts-expect-error - the event target can be a different element
      event.target.value;
    },
    'selection-confirmed': (event: CustomEvent<{ checked: boolean }>) => {
      const checked: boolean = event.detail.checked;
      void checked;
    },
  },
});
t.circle({
  onclick(event) { event.currentTarget.r.baseVal.value = event.clientX; },
  on: {
    keydown(event) {
      const element: SVGCircleElement = event.currentTarget;
      // @ts-expect-error - an SVG circle has no input value
      element.value = event.key;
    },
  },
});
t.mi({ on: { click(event) { const element: MathMLElement = event.currentTarget; void element; } } });
t.img({
  onerror(event) {
    const src: string = event.currentTarget.src;
    // @ts-expect-error - resource errors can be plain events
    console.log(event.message);
    if (event instanceof ErrorEvent) { console.log(src, event.message); }
  },
  on: {
    error(event) {
      const element: HTMLImageElement = event.currentTarget;
      // @ts-expect-error - resource errors can be plain events
      console.log(element, event.message);
    },
  },
});
t.audio({
  onprogress(event) {
    const element: HTMLAudioElement = event.currentTarget;
    // @ts-expect-error - media progress can be a plain Event
    console.log(element, event.total);
  },
  on: {
    progress(event) {
      const element: HTMLAudioElement = event.currentTarget;
      // @ts-expect-error - media progress can be a plain Event
      console.log(element, event.total);
    },
    abort(event) {
      const element: HTMLAudioElement = event.currentTarget;
      // @ts-expect-error - media abort can be a plain Event
      console.log(element, event.view);
    },
  },
});
t.video({
  on: {
    resize(event) {
      const element: HTMLVideoElement = event.currentTarget;
      // @ts-expect-error - video resize can be a plain Event
      console.log(element, event.detail);
    },
  },
});
const picker = t.createCustomTag('my-picker');
const _pickerElement: HTMLElement = picker().toElement();
picker({ on: { click(event) {
  const element: HTMLElement = event.currentTarget;
  void element;
  // @ts-expect-error - known events on inferred custom factories are typed
  event.notAClickEventProperty;
} } });

const onCustomChange = (event: CustomEvent<{ value: string }>) => {
  const value: string = event.detail.value;
  void value;
};
picker({ on: { change: onCustomChange } });
t.div({ on: { change: onCustomChange } });
t.input({ on: { change: onCustomChange } });
const legacyEvents: NonNullable<GlobalEvents['on']> = { change: onCustomChange };
t.simpleWidget({ on: legacyEvents });
const standaloneEvents: GlobalEvents = { onclick: event => { console.log(event.clientX); } };
if (typeof standaloneEvents.onclick === 'function') {
  standaloneEvents.onclick(new MouseEvent('click'));
  document.addEventListener('click', standaloneEvents.onclick);
}

declare const requiresReady: ContentMethod<{ on: { ready: (event: Event) => void } }, HTMLElement>;
requiresReady({ on: { ready: () => {}, change: onCustomChange } });
// @ts-expect-error - the compatibility overload preserves the required on map
requiresReady({ id: 'test' });
// @ts-expect-error - the compatibility overload preserves required entries in on
requiresReady({ on: { change: onCustomChange } });

const _updatesResult: void = applyPendingReactiveUpdates();
const _reactiveUpdatesResult: void = reactiveUpdates();

// @ts-expect-error - this helper does not accept a callback
applyPendingReactiveUpdates(() => 42);
// @ts-expect-error - the reactive subpath exposes the same zero argument API
reactiveUpdates(async () => 'ready');
// @ts-expect-error - processing pending work does not return a Promise
const _updatesPromise: Promise<void> = applyPendingReactiveUpdates();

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
t.input({ type: signal<'text' | 'hidden'>('text'), autocomplete: signal(false) });
t.video({ preload: signal(false) });
t.div({ hidden: signal<'until-found' | ''>('') });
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
t.p({ contenteditable: true, draggable: false, spellcheck: true, translate: false });
const optionalAttributeState = signal<boolean | null | undefined>(false);
t.p({
  'aria-pressed': optionalAttributeState,
  aria: { expanded: optionalAttributeState },
  contenteditable: optionalAttributeState,
  draggable: optionalAttributeState,
  spellcheck: null,
  translate: optionalAttributeState,
  writingsuggestions: optionalAttributeState,
});

// Shared HTML/SVG/MathML tag names accept their merged attribute vocabularies.
t.title({ fill: signal('red'), 'xml:space': 'preserve' });
t.a({ href: '#target', requiredExtensions: 'svg' });
t.a({ href: '#math-target', mathcolor: 'red', displaystyle: 'true' }, t.mi('x'));
t.script({ href: '/app.js', 'xml:space': 'preserve' });
t.style({ type: 'text/css' });
t.title({ prop: { text: 'HTML title' } });
t.title({ prop: { ownerSVGElement: null } });
t.feBlend({ 'xml:space': 'preserve', onshow: () => {} });
t.rect({ requiredExtensions: 'svg', systemLanguage: 'en' });
t.use({ 'xlink:href': signal('#shape'), 'xlink:title': 'Shape' });
t.animate({ fill: 'remove' });
t.animateMotion({ fill: 'freeze' });
t.animateTransform({ fill: 'remove' });
t.set({ fill: 'freeze' });

// @ts-expect-error - SVG script narrows xml:space to preserve
t.script({ 'xml:space': 'default' });
// @ts-expect-error - SVG animation fill only accepts its timing values
t.animate({ fill: 'bogus' });

type ExportedSvgAttributeGroups = [
  typeof svgConditionalAttributes,
  typeof svgGlobalAttributes,
  typeof svgGlobalEvents,
  typeof svgPresentationAttributes,
  typeof svgXLinkAttributes,
];
const exportedSvgAttributeGroups: ExportedSvgAttributeGroups | undefined = undefined;
void exportedSvgAttributeGroups;

// @ts-expect-error - contenteditable doesn't accept arbitrary strings
t.p({ contenteditable: 'yes' });

// @ts-expect-error - unknown attributes are rejected
t.p({ fakeAttribute: 'something' });

// @ts-expect-error - unknown event handlers are rejected
t.p({ onfakeevent: (e: Event) => console.log(e) });

// ─── event handlers accept string or function ────────────────────────────────

t.button({ type: 'button', onclick: 'doSomething()' });
t.button({ type: 'button', onclick: (event: Event) => { event.preventDefault(); } });
t.input({ type: 'text', oninput: (event: Event) => { console.log(event); } });
t.div({ onmouseover: 'highlight(this)' });
t.div({ onmouseover: () => {} });

// specific event types — no cast needed
t.button({ onclick: (e: MouseEvent) => { console.log(e.clientX); } });
t.input({
  dispatchOnPropChange: true,
  prop: { value: signal('') },
  oninput(e) {
    const value: string = e.currentTarget.value;
    // @ts-expect-error - programmatic input can be a plain Event
    e.data;
    if (e instanceof InputEvent) { console.log(value, e.data); }
  },
  onbeforeinput(e) { console.log(e.inputType); },
});
t.div({ onkeydown: (e: KeyboardEvent) => { console.log(e.key); } });
t.div({ onblur: (e: FocusEvent) => { console.log(e.relatedTarget); } });
t.div({ ondragstart: (e: DragEvent) => { console.log(e.dataTransfer); } });
t.form({ onsubmit: (e: SubmitEvent) => { e.preventDefault(); } });
t.div({ onwheel: (e: WheelEvent) => { console.log(e.deltaY); } });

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
t.button({ 'aria-pressed': false }, 'Toggle');
t.button({ ariaPressed: null }, 'Toggle');
t.div({ 'aria-custom': 'example' });
t.div({ 'data-testid': 'header' });

// ─── on key ──────────────────────────────────────────────────────────────────

t.div({ on: { click: (e: Event) => { console.log(e); } } });
t.div({ on: { 'custom-event': (e: Event) => {} } });
t.button({ type: 'button', on: { myCustomEvent: (e: Event) => {} } });

// @ts-expect-error - on handler must be a function
t.div({ on: { click: 42 } });

// @ts-expect-error - on value must be a Record, not a string
t.div({ on: 'not-an-object' });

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

// @ts-expect-error - unknown attributes are rejected on untyped custom elements
t.simpleWidget({ unknownAttr: 'x' });

// @ts-expect-error - unknown event handlers are rejected on untyped custom elements
t.simpleWidget({ oncustomevent: () => {} });

// ─── literal and unsafeLiteral ───────────────────────────────────────────────

const _lit2: LiteralTag = t.unsafeLiteral('<script>alert(1)</script>');
const _litSig: LiteralTag = t.literal(signal('<p>reactive</p>'));
const _unsafeSig: LiteralTag = t.unsafeLiteral(signal('<b>raw</b>'));

// ─── inlineComment ───────────────────────────────────────────────────────────

const _commentStr: CommentTag = t.inlineComment('note');
const _commentNum: CommentTag = t.inlineComment(42);
const _commentSig: CommentTag = t.inlineComment(signal('dynamic'));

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

// ─── hydration ───────────────────────────────────────────────────────────────

const _isBrowser: boolean = isBrowser;

// renderForHydration infers state type from component function — no cast needed
function counter({ count }: { count: number }) { return t.div(String(count)); }
const _rfh: LiteralTag = renderForHydration(counter, { count: 0 });

// component returning null is valid (client-only pattern)
function clientOnly(): null { return null; }
renderForHydration(clientOnly, {});

// component returning an array is valid
function pair(): ContentTag[] { return [t.p('a'), t.p('b')]; }
renderForHydration(pair, {});

// third argument overrides the name
renderForHydration(clientOnly, {}, 'myComp');

// registerComponents accepts a map of name -> component function
const registrationHandle: void = registerComponents({ counter: s => t.div(String(s['count'])) });
// @ts-expect-error registrations have no stop handle
registrationHandle.stop();
registerComponents({ clientOnly: () => null });
registerComponents({ pair: () => [t.p('a'), t.p('b')] });
registerComponents({ secure: () => t.div('secure') }, { nonce: 'request-nonce' });
// @ts-expect-error - CSP nonces are strings
registerComponents({ secure: () => t.div('secure') }, { nonce: 123 });

// effect returns a stop handle
const _e = effect(() => {});
_e.stop();

// signal and computed have stop()
const _s = signal(0);
_s.stop();
const _subscribedNumber: number = _s.subscribe();
const _c: ReadonlySignal<number> = computed(() => _s.get() * 2);
_c.stop();
const _subscribedReadonlyNumber: number = _c.subscribe();

// Reactive<T> accepts a static value, a mutable signal, or a readonly signal
const _r1: Reactive<string> = 'hello';
const _r2: Reactive<string> = signal('world');
const _r3: Reactive<string> = computed(() => 'derived');

// computed and transform results are read-only — .set() is not allowed
// @ts-expect-error — computed result is read-only
_c.set(5);
const _t = _s.transform(n => n + 1);
// @ts-expect-error — transform result is read-only
_t.set(5);

// ReadonlySignal works as content and as an attribute value
const _divWithComputed: ContentTag = t.div(_c);
const _divWithTransform: ContentTag = t.div(_t);

// .value is typed as T on Signal and ReadonlySignal
const _vS: number = _s.value;
const _vC: number = _c.value;
const _vT: number = _t.value;

// .value is read-only — assignment is not allowed
// @ts-expect-error — value is readonly
_s.value = 99;

// Signal constructor is private — use signal() or computed() instead
// @ts-expect-error - cannot construct Signal directly
new Signal(5);

// ─── mapWithKey ─────────────────────────────────────────────────────────────

interface Row { id: number; name: string }
const _rows = signal<Row[]>([{ id: 1, name: 'a' }, { id: 2, name: 'b' }]);

// Function form. Item is inferred. mapFn return type drives the resulting array element type.
const _liByFn: ReadonlySignal<LiTag[]> = _rows.mapWithKey(r => r.id, r => t.li(r.name));

// Property-name string form (`keyof Item`). Restricted to keys of the item.
const _liByProp: ReadonlySignal<LiTag[]> = _rows.mapWithKey('id', r => t.li(r.name));
const _liByName: ReadonlySignal<LiTag[]> = _rows.mapWithKey('name', r => t.li(r.name));

// @ts-expect-error - property name must be a key of Item
_rows.mapWithKey('missing', r => t.li(r.name));

// @ts-expect-error - first argument must be a function or a string
_rows.mapWithKey(42, r => t.li(r.name));

// @ts-expect-error - second argument must be a function
_rows.mapWithKey('id', 'not a function');

// Function form: the key extractor return type must satisfy SignalKey (string | number | symbol | object)
_rows.mapWithKey(r => r.id, r => t.li(r.name));            // number key  — ok
_rows.mapWithKey(r => r.name, r => t.li(r.name));          // string key  — ok
_rows.mapWithKey(r => Symbol(r.name), r => t.li(r.name));  // symbol key  — ok
_rows.mapWithKey(r => r, r => t.li(r.name));               // object key  — ok

// mapFn return type flows through into the ReadonlySignal element type.
const _tdRows: ReadonlySignal<TdTag[]> = _rows.mapWithKey('id', r => t.td(r.name));
const _trRows: ReadonlySignal<TrTag[]> = _rows.mapWithKey('id', r => t.tr(t.td(r.name)));

// The returned signal is a ReadonlySignal. .set() is not allowed.
// @ts-expect-error — mapWithKey result is read-only
_liByFn.set([]);

// The result is valid content for any tag that accepts content (it's a ReadonlySignal).
const _ulFromMap: UlTag = t.ul(_rows.mapWithKey('id', r => t.li(r.name)));

// Available on ReadonlySignal as well as Signal.
const _readOnlyRows: ReadonlySignal<Row[]> = _rows;
const _liFromReadonly: ReadonlySignal<LiTag[]> = _readOnlyRows.mapWithKey('id', r => t.li(r.name));

// mapWithKey on a non-array signal is rejected (this: ReadonlySignal<readonly Item[]>).
const _numSig = signal(42);
// @ts-expect-error - mapWithKey requires an array signal
_numSig.mapWithKey('id', () => t.li(''));

// ─── prop key ───────────────────────────────────────────────────────────────

// prop accepts writable DOM properties for the element's interface
const _inputWithProp: VoidTag = t.input({ prop: { value: 'hello' } });
const _inputCheckedProp: VoidTag = t.input({ prop: { checked: true } });

// prop accepts signal values for each property
const _inputSigProp: VoidTag = t.input({ prop: { value: signal('reactive') } });

// prop on a div accepts writable HTMLDivElement properties
const _divWithProp: ContentTag = t.div({ prop: { hidden: false } });

// prop accepts null (opt-out)
const _nullProp: VoidTag = t.input({ prop: null });

// expando (arbitrary) properties are allowed — unknown keys use the string index signature
t.input({ prop: { _instance: {}, myCustomFlag: true } });

// read-only and non-existent properties are allowed by TypeScript (via string index);
// runtime validates existence and writability via validationLevel

// Automatic DOM notifications are a boolean opt-in.
t.input({ prop: { value: 'hello' }, dispatchOnPropChange: true });
t.select({ prop: { value: 'a' }, dispatchOnPropChange: false });
// @ts-expect-error - no event-name shorthand
t.input({ dispatchOnPropChange: 'input' });
// @ts-expect-error - no per-property event map
t.input({ dispatchOnPropChange: { value: 'input' } });

// Connected callbacks remain chainable; all callback return values are ignored.
const _ownedInput: VoidTag = t.input().addConnectedCallback<HTMLInputElement>(function setup(el) {
  this.value = el.value;
});
const _ownedDiv: ContentTag = t.div().addConnectedCallback(() => {}).addDisconnectedCallback(() => {});
// Incidental returns, including functions and promises, remain accepted.
const _refs: { input?: HTMLInputElement } = {};
t.input().addConnectedCallback<HTMLInputElement>(el => _refs.input = el);
t.div().addConnectedCallback(() => 42);
t.div().addConnectedCallback(() => () => {});
t.div().addConnectedCallback(async () => () => {});
const _callbackResults: HTMLElement[] = [];
t.div().addConnectedCallback(el => _callbackResults.push(el));
// @ts-expect-error - callback element parameters are still checked
t.input().addConnectedCallback<HTMLInputElement>((el: string) => {});

// Tag-owned effects preserve tag types and can access a typed live element.
const _effectInput: VoidTag = t.input().effect<HTMLInputElement>(function update(el) {
  this.value = el.value;
});
const _effectDiv: ContentTag = t.div().effect(() => {}).effect(() => {});
t.circle().effect<SVGCircleElement>(el => { el.r.baseVal.value = 10; });
// @ts-expect-error - effect callback receives an element, not a string
t.div().effect((el: string) => {});

// kensington/inspect
import { inspect as inspectGraph } from 'kensington/inspect';
import type { InspectArgs, InspectFormat, InspectListOptions, InspectOptions } from 'kensington/inspect';
import distInspect, { inspect as inspectDist } from 'kensington/dist/inspect';

const inspectOptions: InspectOptions = { kind: 'unused', sort: 'time', limit: 0 };
const inspectListings: InspectListOptions[] = [
  { kind: 'effect' },
  { sort: 'time' },
  { group: 'source' },
  { selector: '#save' },
  { selector: '#save', sort: 'time' },
  { selector: '#save', group: 'source' },
];
inspectListings.forEach(options => inspectGraph(options));
// @ts-expect-error options without a listing field produce a summary
const inspectLimitOnly: InspectListOptions = { limit: 5 };
inspectGraph({ limit: 5 });
const inspectCheckpoint: string | null = inspectGraph.checkpoint();
inspectGraph.why('#save', { since: inspectCheckpoint });
inspectGraph({ group: 'source' });
inspectGraph({ group: 'label', kind: 'effect' });
inspectGraph({ selector: '#save' });
inspectGraph({ format: 'json' });
function inspectSummary(format?: InspectFormat): string {
  // @ts-expect-error an explicit limit requires a text summary
  inspectGraph({ format, limit: 5 });
  return inspectGraph({ format, since: inspectCheckpoint });
}
inspectSummary('text');
inspectSummary();
const distInspectReport: string = distInspect({ format: 'json' });
inspectDist.why('#save', { limit: 1 });
// @ts-expect-error the dist entry has the same option restrictions
inspectDist(57, { limit: 1 });
const globalInspectReport: string | undefined = globalThis.__kensington_inspect__?.();
globalThis.__kensington_inspect_allow__ = true;
globalThis.__kensington_inspect_quiet__ = true;
// @ts-expect-error browser flags take booleans
globalThis.__kensington_inspect_quiet__ = '1';
// @ts-expect-error the global may be absent while Inspect is off
globalThis.__kensington_inspect__();
// @ts-expect-error unknown format
inspectGraph({ format: 'xml' });
// @ts-expect-error unknown group
inspectGraph({ group: 'nope' });
const inspectText: string = inspectGraph();
inspectGraph(57);
inspectGraph('cart');
inspectGraph(signal(0));
inspectGraph(effect(() => {}));
inspectGraph(inspectOptions);
// @ts-expect-error unknown kind
inspectGraph({ kind: 'nope' });
// @ts-expect-error JSON output goes with a summary only
inspectGraph({ kind: 'effect', format: 'json' });
inspectGraph({ since: inspectCheckpoint, format: 'json' });
inspectGraph({ kind: 'effect', format: 'text' });
// @ts-expect-error JSON summaries do not take a limit
inspectGraph({ since: inspectCheckpoint, limit: 5, format: 'json' });
// @ts-expect-error grouping and sorting are distinct views
inspectGraph({ group: 'source', sort: 'time' });
// @ts-expect-error signals have no run time to sort by
inspectGraph({ kind: 'signal', sort: 'time' });
// @ts-expect-error selectors list bindings
inspectGraph({ kind: 'effect', selector: '#save' });
inspectGraph('cart', { since: inspectCheckpoint, limit: 0 });
inspectGraph(57, { since: inspectCheckpoint });
inspectGraph(signal(0), { since: inspectCheckpoint });
inspectGraph(effect(() => {}), { since: inspectCheckpoint });
function lookupInspectTarget(target: string | number, options?: { since: string | null }): string {
  inspectGraph('cart', options);
  inspectGraph(57, options);
  return inspectGraph(target, options);
}
lookupInspectTarget(57, { since: inspectCheckpoint });
function forwardInspect(...args: InspectArgs): string {
  return inspectGraph(...args);
}
const inspectArgs: Parameters<typeof inspectGraph> = ['cart', { since: inspectCheckpoint, limit: 2 }];
forwardInspect(...inspectArgs);
forwardInspect(57, { since: inspectCheckpoint });
forwardInspect();
// @ts-expect-error forwarding preserves the lookup option restrictions
forwardInspect(57, { limit: 2 });
// @ts-expect-error grouping counts current entities
inspectGraph({ group: 'source', since: inspectCheckpoint });
inspectGraph(t.div());
// @ts-expect-error limit goes with a query string only
inspectGraph(57, { limit: 0 });
const inspectQueryOptions = { since: inspectCheckpoint, limit: 0 };
// @ts-expect-error only string queries accept limit, even in a prebuilt options object
inspectGraph(57, inspectQueryOptions);
// @ts-expect-error a query takes only limit and since
inspectGraph('cart', { kind: 'effect' });
const inspectListingOptions = { kind: 'effect', since: inspectCheckpoint } as const;
// @ts-expect-error stored listing options still cannot be used for an ID lookup
inspectGraph(57, inspectListingOptions);
// @ts-expect-error stored listing options still cannot be used for a handle lookup
inspectGraph(signal(0), inspectListingOptions);
// @ts-expect-error stored listing options still cannot be used for a string query
inspectGraph('cart', inspectListingOptions);
// @ts-expect-error stored listing options still cannot be used for a why call
inspectGraph.why('cart', inspectListingOptions);
inspectGraph.why('#save', { limit: 2 });
// @ts-expect-error why takes limit
inspectGraph.why('#save', { matches: 2 });
const inspectRepeatOptions = { format: 'json', times: 3 } as const;
const inspectSummaryOptions = { format: 'json', since: inspectCheckpoint } as const;
inspectGraph(inspectSummaryOptions);
inspectGraph.repeat(() => {}, inspectRepeatOptions);
// @ts-expect-error repeat-only keys are rejected even in a stored options object
inspectGraph(inspectRepeatOptions);
// @ts-expect-error repeat does not accept a checkpoint
inspectGraph.repeat(() => {}, inspectSummaryOptions);
const inspectListingWithWait = { kind: 'effect', wait: 5 } as const;
// @ts-expect-error listings do not accept repeat-only keys either
inspectGraph(inspectListingWithWait);
const inspectRepeatSync: Promise<string> = inspectGraph.repeat(index => index + 1);
const inspectRepeatAsync: Promise<string> = inspectGraph.repeat(async index => index + 1);
void inspectLimitOnly;
void inspectRepeatSync;
void inspectRepeatAsync;
void distInspectReport;
void globalInspectReport;
void inspectText;
