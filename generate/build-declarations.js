import { kebabToCamel } from './utils/text-utils.js';

const EVENT_TYPES = {
  onauxclick: 'MouseEvent',
  onclick: 'MouseEvent',
  ondblclick: 'MouseEvent',
  oncontextmenu: 'MouseEvent',
  onmousedown: 'MouseEvent',
  onmouseenter: 'MouseEvent',
  onmouseleave: 'MouseEvent',
  onmousemove: 'MouseEvent',
  onmouseout: 'MouseEvent',
  onmouseover: 'MouseEvent',
  onmouseup: 'MouseEvent',
  onkeydown: 'KeyboardEvent',
  onkeypress: 'KeyboardEvent',
  onkeyup: 'KeyboardEvent',
  onbeforeinput: 'InputEvent',
  onblur: 'FocusEvent',
  onfocus: 'FocusEvent',
  ondrag: 'DragEvent',
  ondragend: 'DragEvent',
  ondragenter: 'DragEvent',
  ondragleave: 'DragEvent',
  ondragover: 'DragEvent',
  ondragstart: 'DragEvent',
  ondrop: 'DragEvent',
  onwheel: 'WheelEvent',
  onsubmit: 'SubmitEvent',
  oncopy: 'ClipboardEvent',
  oncut: 'ClipboardEvent',
  onpaste: 'ClipboardEvent',
  onformdata: 'FormDataEvent',
  onsecuritypolicyviolation: 'SecurityPolicyViolationEvent',
};

function attrType(name, type) {
  if (name === 'style') {
    return 'Reactive<string | (csstype.Properties<string | number> '
      + '& csstype.PropertiesHyphen<string | number> & CustomCSSProperties)> | ReactiveStyleProperties';
  }
  if (name === 'class') { return 'Reactive<string | ClassValue[]>'; }
  return `Reactive<${type}>`;
}

function attributesType({ attributes = [], globalTypes, tag }) {
  const tagOptions = `TagOptions<PropFor<'${tag}'>>`;
  if (!attributes.length) {
    return [tagOptions, ...globalTypes].join(' & ');
  }

  return [`{
  ${attributes.flatMap(a => {
    const lines = [`'${a.name}'?: ${attrType(a.name, a.type)};`];
    const camelName = kebabToCamel(a.name);
    if (a.name !== camelName) {
      lines.push(`'${camelName}'?: ${attrType(a.name, a.type)};`);
    }
    return lines;
  }).join('\n  ')}
}`, tagOptions, ...globalTypes].join(' & ');
}

function sharedAttributesType(attributes) {
  return attributes.flatMap(a => {
    const type = attrType(a.name, a.type);
    const lines = [`'${a.name}'?: ${type};`];
    const camelName = kebabToCamel(a.name);
    if (a.name !== camelName) {
      lines.push(`'${camelName}'?: ${type};`);
    }
    return lines;
  }).join('\n  ');
}

function svgAttributesType({
  attributes = [],
  globalTypes,
  includeSvgConditionalAttributes,
  includeSvgXLinkAttributes,
  svgContextual,
  tag,
}) {
  const propType = svgContextual ? 'ContextualPropFor' : 'PropFor';
  const tagOptions = `TagOptions<${propType}<'${tag}'>>`;
  const ownTypes = attributes.length
    ? [`{\n  ${attributes.flatMap(a => {
      const lines = [`'${a.name}'?: ${attrType(a.name, a.type)};`];
      const camelName = kebabToCamel(a.name);
      if (a.name !== camelName) {
        lines.push(`'${camelName}'?: ${attrType(a.name, a.type)};`);
      }
      return lines;
    }).join('\n  ')}\n}`, tagOptions]
    : [tagOptions];
  const sharedTypes = ['SvgPresentationAttributes'];
  if (includeSvgConditionalAttributes) { sharedTypes.push('SvgConditionalAttributes'); }
  if (includeSvgXLinkAttributes) { sharedTypes.push('SvgXLinkAttributes'); }
  return [...ownTypes, ...sharedTypes, ...globalTypes].join(' & ');
}

function elementType(el) {
  const tag = `'${el.tag}'`;
  if (el.tagType === 'Math') { return 'MathMLElement'; }
  if (el.tagType === 'SvgContent') { return `SvgElementFor<${tag}>`; }
  const types = [`HtmlElementFor<${tag}>`];
  if (el.svgContextual) { types.push(`SvgElementFor<${tag}>`); }
  if (el.mathContextual) { types.push('MathMLElement'); }
  return types.join(' | ');
}

function elementAttributes(el) {
  const element = elementType(el);
  const globalTypes = el.globalTypes.map(type =>
    type === 'GlobalEvents' || type === 'SvgGlobalEvents' ? `${type}<${element}>` : type);
  const definition = { ...el, globalTypes };
  return el.tagType === 'SvgContent' || el.svgContextual ? svgAttributesType(definition) : attributesType(definition);
}

export default function buildDeclarations({
  autofill,
  elements,
  globalAttributes,
  globalEvents,
  htmlElementFallbacks,
  svgConditionalAttributes,
  svgGlobalAttributes,
  svgGlobalEvents,
  svgPresentationAttrTypes,
  svgXLinkAttributes,
}) {
  const tagLookup = new Map(elements.map(el => [el.tag, el]));

  function childTypeRef(tag) {
    const el = tagLookup.get(tag);
    return el ? `${el.pascalTag}Tag` : 'ContentTag';
  }

  const brandedElements = elements.filter(el => el.branded);

  const strictContainers = elements.filter(el => el.strictChildren);

  const htmlEl = elements.find(el => el.tag === 'html');
  const htmlContentType = htmlEl?.strictChildren ? `${htmlEl.pascalTag}Content` : 'Content';

  return `import type * as csstype from 'csstype';

/**
 * Returned by content element methods (div, p, span, …).
 * Call \`.toString()\` to get the HTML string, or \`.toElement()\` to create a live DOM node.
 */
export class ContentTag<ElementType extends Element = Element> {
  toString(): string;
  toElement(): ElementType;
  mount(target: string | Element): void;
  /**
   * Returns the live DOM element produced by the most recent \`.toElement()\` call when that
   * element is still connected to the document, or \`null\` otherwise. Useful for imperative
   * operations like focus or scroll after a keyboard event, or for reconciler-aware code
   * that needs to inspect the current node.
   */
  getDomElement(): ElementType | null;
  /**
   * Registers a signal-tracking effect owned by this tag. Starts on connection,
   * stops on normal removal, and pauses/resumes with own or inherited \`persist: true\`.
   * Receives the live element as its first argument and as \`this\` on each run.
   * Register before \`.toElement()\`. Returns this tag for chaining; never runs during SSR.
   * Effect-body return values are ignored. Use addDisconnectedCallback for timers,
   * listeners and other resources that need explicit teardown.
   */
  effect<E extends Element = HTMLElement>(fn: (this: E, el: E) => void): this;
  /**
   * Registers a callback invoked each time this element is inserted into the live DOM.
   * The callback receives the element as both \`this\` and its first argument. Fires on the
   * initial mount and on every reconnect for \`persist: true\` parents. Callback return
   * values are ignored. Use addDisconnectedCallback for teardown. Returns this for chaining.
   */
  addConnectedCallback<E extends Element = HTMLElement>(fn: (this: E, el: E) => void): this;
  /**
   * Registers a callback invoked each time this element is removed from the live DOM.
   * The callback receives the element as both \`this\` and its first argument. Returns this
   * instance for chaining. The element type defaults to \`HTMLElement\`; narrow it via the
   * generic parameter when you need a more specific interface (e.g. \`HTMLInputElement\`).
   */
  addDisconnectedCallback<E extends Element = HTMLElement>(fn: (this: E, el: E) => void): this;
}

/**
 * Returned by void element methods (br, hr, input, img, …).
 * Void elements have no closing tag and accept no content argument.
 */
export class VoidTag<E extends Element = Element> extends ContentTag<E> {
  toString(): string;
}

/**
 * Returned by \`.literal()\` and \`.unsafeLiteral()\`.
 * Embeds a raw markup string into the output without further processing.
 * Live DOM fragments are parsed in the surrounding HTML, SVG, or MathML context.
 */
export class LiteralTag {
  toString(): string;
  toElement(): DocumentFragment;
}

/**
 * Returned by \`.inlineComment()\`.
 */
export class CommentTag {
  toString(): string;
  toElement(): Comment;
  /**
   * Returns the live comment node from the most recent \`.toElement()\` call when it is still
   * connected to the document, or \`null\` otherwise.
   */
  getDomElement(): Comment | null;
}

${brandedElements.map(el => `export class ${el.pascalTag}Tag extends ${el.returnTagType === 'Void' ? 'Void' : 'Content'}Tag<${elementType(el)}> { private readonly _k: '${el.tag}' }`).join('\n')}

/**
 * Key used to scope a \`signal()\`, \`computed()\`, or \`.transform()\` call to its surrounding
 * computed. Any value with SameValueZero identity works. Strings and numbers are the common
 * choice (e.g. \`item.id\`), but symbols and object references are accepted. Object keys require
 * the same reference across outer re-runs; immutable-update patterns that clone the item lose
 * the match and reset the keyed instance.
 */
export type SignalKey = string | number | object | symbol;

/**
 * Read-only view of a signal. Returned by \`computed()\` and \`.transform()\`.
 * Pass as content or an attribute value. The DOM updates automatically when the value changes.
 */
export interface ReadonlySignal<T> {
  get(): T;
  subscribe(): T;
  readonly value: T;
  stop(): void;
  transform<U>(fn: (value: T) => U, key?: SignalKey): ReadonlySignal<U>;
  /**
   * Keyed list mapper for signals that hold arrays. The first argument is either a function
   * that extracts the key from an item or a property-name string. \`mapFn(item)\` builds the
   * tag the first time that key appears. On every re-render the cached tag is reused, so the
   * mapper does not pay to rebuild thousands of unchanged subtrees only to discard them
   * after the reconciler matches them. The key is stored on the tag instance via a
   * Kensington-internal property and read by the reconciler. It does not appear in the
   * rendered DOM.
   */
  mapWithKey<Item, U>(this: ReadonlySignal<readonly Item[]>, keyFnOrProp: ((item: Item) => SignalKey) | keyof Item, mapFn: (item: Item) => U): ReadonlySignal<U[]>;
  /**
   * Renders the current value into a DOM node and reactively swaps it when the signal changes.
   * Returns a \`DocumentFragment\` containing two comment-node anchors with the rendered content
   * between them. Adoption into a real parent (via \`append\`/\`insertBefore\`) is supported.
   * The effect stops when the start anchor (or any ancestor) is removed from the DOM.
   * Browser only. Throws in non-browser environments.
   */
  toElement(): Node;
  /**
   * Appends \`signal.toElement()\` to the given target element. Equivalent to
   * \`target.appendChild(signal.toElement())\`.
   */
  mount(target: Element): void;
  /**
   * Returns the current value coerced to a string. Inside a reactive context this subscribes,
   * so template-literal coercion of a signal tracks dependencies. Useful for SSR.
   */
  toString(): string;
}

/**
 * Returned by \`signal()\`. Pass as content or an attribute value. The DOM updates automatically
 * when the signal changes. In \`.toString()\` the current value is used as a snapshot.
 * Use \`signal()\` to create instances; do not construct directly.
 */
export class Signal<T> implements ReadonlySignal<T> {
  private constructor();
  get(): T;
  subscribe(): T;
  readonly value: T;
  set(valueOrFn: T | ((current: T) => T)): void;
  stop(): void;
  transform<U>(fn: (value: T) => U, key?: SignalKey): ReadonlySignal<U>;
  mapWithKey<Item, U>(this: Signal<Item[]>, keyFnOrProp: ((item: Item) => SignalKey) | keyof Item, mapFn: (item: Item) => U): ReadonlySignal<U[]>;
  toElement(): Node;
  mount(target: Element): void;
  toString(): string;
}

export type Reactive<T> = T | ReadonlySignal<T>;

/**
 * Allowed element in a \`class\` attribute array. Strings and numbers stringify. \`false\`,
 * \`null\`, \`undefined\`, and \`''\` are silently dropped so conditional patterns like
 * \`isActive && 'active'\` work without casts. A signal element updates the class list live
 * as its value changes.
 */
export type ClassValue = string | number | false | null | undefined | ReadonlySignal<string | number | false | null | undefined | string[]>;

/** Index signature for CSS custom properties (\`--name\`) on style objects. */
type CustomCSSProperties = { [key: \`--\${string}\`]: string | number };

/** A style object where each CSS property may be a static value or a reactive signal. */
type ReactiveStyleProperties = {
  [K in keyof (csstype.Properties<string | number> & csstype.PropertiesHyphen<string | number>)]?: Reactive<string | number>
} & {
  [key: \`--\${string}\`]: Reactive<string | number>;
};

/** Spec-derived instance members for HTML tags missing from the build's DOM map. */
${htmlElementFallbacks}
type HtmlElementFor<Tag extends string> =
  Tag extends keyof HTMLElementTagNameMap ? HTMLElementTagNameMap[Tag] :
  Tag extends keyof HtmlElementFallbacks ? HtmlElementFallbacks[Tag] : HTMLElement;
type SvgElementFor<Tag extends string> =
  Tag extends keyof SVGElementTagNameMap ? SVGElementTagNameMap[Tag] : SVGElement;

type ElementInterface<Tag extends string> =
  Tag extends keyof HTMLElementTagNameMap ? HTMLElementTagNameMap[Tag] :
  Tag extends keyof SVGElementTagNameMap ? SVGElementTagNameMap[Tag] :
  HtmlElementFor<Tag>;
type ElementProps<ElementType> = {
  [K in keyof ElementType]?: ElementType[K] | ReadonlySignal<ElementType[K]>
} & { [key: string]: unknown };
type PropFor<Tag extends string> = ElementProps<ElementInterface<Tag>>;
type ContextualPropFor<Tag extends string> =
  | (Tag extends keyof HTMLElementTagNameMap | keyof HtmlElementFallbacks ? ElementProps<HtmlElementFor<Tag>> : never)
  | (Tag extends keyof SVGElementTagNameMap ? ElementProps<SVGElementTagNameMap[Tag]> : never);

/**
 * Extend this interface via module augmentation to add open prefixes such as \`hx\`.
 * TypeScript accepts \`data-*\`, ARIA attributes, and the \`aria\` shorthand by default.
 * Runtime ARIA validation recognizes WAI-ARIA 1.2 names and names in \`additionalGlobalAttributes\`.
 *
 * @example
 * declare module 'kensington' {
 *   interface NameSpaceAttributes {
 *     [key: \`hx\${string}\`]: string | object; // allow htmx hx-* attributes
 *   }
 * }
 * // t.div({ hxBoost: 'true' }) is now valid
 */
export interface NameSpaceAttributes {
  [key: \`data\${string}\`]: Reactive<string | object>;
  [key: \`aria\${string}\`]: Reactive<string | object | boolean | null | undefined>;
}

export type GlobalAttributes = {
  ${globalAttributes.map(a => `${a.name}?: ${attrType(a.name, a.type)};`).join('\n  ')}
}

/** The DOM supplies currentTarget during dispatch. Capture it before awaiting in a handler. */
type BoundEvent<T extends Event, E extends EventTarget | null> = T & { readonly currentTarget: E };
type EventMapFor<E extends EventTarget | null> =
  E extends SVGElement ? SVGElementEventMap :
  E extends MathMLElement ? MathMLElementEventMap :
  HTMLElementEventMap;
type LegacyEventHandlers = Record<string, (event: any) => void>;
// Form updates and resource or media notifications can dispatch plain DOM events.
type EventHandlers<E extends EventTarget | null> = {
  [K in keyof EventMapFor<E>]?: (event: BoundEvent<
    K extends 'abort' | 'error' | 'input' | 'progress' | 'resize' ? Event : EventMapFor<E>[K] & Event, E
  >) => void;
} & LegacyEventHandlers;

// A custom event can use a standard name. Try this overload after the inferred DOM handlers.
type WithLegacyOn<Attributes> = Omit<Attributes, 'on'> & { on?: LegacyEventHandlers };

export type GlobalEvents<E extends EventTarget | null = EventTarget | null> = {
  ${globalEvents.map(e => `${e}?: string | ((event: BoundEvent<${EVENT_TYPES[e] ?? 'Event'}, E>) => void);`).join('\n  ')}
  on?: Element extends E ? LegacyEventHandlers : EventHandlers<E>;
}
type SvgGlobalAttributes = {
  ${sharedAttributesType(svgGlobalAttributes)}
}

type SvgGlobalEvents<E extends Element> = {
  ${svgGlobalEvents.map(({ name }) =>
    `'${name}'?: Reactive<string | ((event: BoundEvent<Event, E>) => void)>;`).join('\n  ')}
}

type SvgConditionalAttributes = {
  ${sharedAttributesType(svgConditionalAttributes)}
}

type SvgXLinkAttributes = {
  ${sharedAttributesType(svgXLinkAttributes)}
}
${svgPresentationAttrTypes?.length ? `
type SvgPresentationAttributes = {
  ${svgPresentationAttrTypes.flatMap(a => {
    const lines = [`'${a.name}'?: Reactive<${a.type}>;`];
    const camelName = kebabToCamel(a.name);
    if (a.name !== camelName) {
      lines.push(`'${camelName}'?: Reactive<${a.type}>;`);
    }
    return lines;
  }).join('\n  ')}
}
` : ''}
${elements.map(e => `type ${e.attributesTypeName} = ${elementAttributes(e)};`).join('\n\n')}

// Parse each literal before checking the ordered WHATWG grammar.
// This avoids expanding all combinations of optional prefixes and suffixes.
type HtmlSpace = " " | "\\t" | "\\n" | "\\f" | "\\r";
type AutofillWords<S extends string, Word extends string = "", Words extends string[] = []> =
  S extends \`\${infer Char}\${infer Rest}\`
    ? Char extends HtmlSpace
      ? AutofillWords<Rest, "", Word extends "" ? Words : [...Words, Word]>
      : AutofillWords<Rest, \`\${Word}\${Char}\`, Words>
    : Word extends "" ? Words : [...Words, Word];
type AddressContext = "${autofill.addressContexts.join('" | "')}";
type ContactContext = "${autofill.contactContexts.join('" | "')}";
type ContactField = "${autofill.contactFields.join('" | "')}";
type AutofillGroups = {
  ${Object.entries(autofill.fieldsByGroup).map(([group, fields]) =>
    `"${group}": ["${autofill.controlsByGroup[group].join('" | "')}", "${fields.join('" | "')}"];`).join('\n  ')}
};
type AutofillField<Control> = {
  [Group in keyof AutofillGroups]: Control extends AutofillGroups[Group][0] ? AutofillGroups[Group][1] : never
}[keyof AutofillGroups];
type CredentialSuffix<Control> = Control extends "select" ? [] : ["${autofill.credentialSuffix}"?];
type AutofillBody<Control> =
  | [AutofillField<Control>, ...CredentialSuffix<Control>]
  | [ContactContext, ContactField & AutofillField<Control>, ...CredentialSuffix<Control>];
type AutofillAddress<Control> = AutofillBody<Control> | [AddressContext, ...AutofillBody<Control>];
type AutofillTokens<Control> =
  | AutofillAddress<Control>
  | [\`${autofill.sectionPrefix}\${string}\`, ...AutofillAddress<Control>]
  | (Control extends "hidden" ? never : ["on" | "off"]);
type AutocompleteControl = "${[...autofill.inputTypes, 'select', 'textarea'].join('" | "')}";
type AutocompleteAllowed<Control, Value> = Value extends null | undefined ? true :
  Control extends AutocompleteControl
    ? Value extends boolean ? (Control extends "hidden" ? false : true)
      : Value extends string ? string extends Value ? true
        : AutofillWords<Lowercase<Value>> extends AutofillTokens<Control> ? true : false
      : false
    : false;
type InputControl<Type> = Type extends undefined ? "text" : Type;
// Broad strings from forwarded options need runtime validation. Keep checking
// literals and reject autocomplete when none of the input types support it.
type CheckAutocompleteValue<Control, Value> =
  [Extract<Control | Value, ReadonlySignal<unknown>>] extends [never]
    ? CheckStaticAutocompleteValue<Control, Value>
    : [Exclude<Control, ReadonlySignal<unknown>>] extends [never]
      ? unknown
      : [Extract<Control, ReadonlySignal<unknown>>] extends [never]
        ? [Extract<Control, AutocompleteControl>] extends [never] ? never : unknown
        : unknown;
type CheckStaticAutocompleteValue<Control, Value> = string extends Value
    ? [Extract<Control, AutocompleteControl>] extends [never] ? never : unknown
    : false extends AutocompleteAllowed<Control, Value> ? never : unknown;
type InputOptions<Type, Value> =
  { type?: Type; autocomplete?: Value }
  & CheckAutocompleteValue<InputControl<Type>, Value>;

${strictContainers.map(el => {
  const extras = ['LiteralTag', 'CommentTag', 'ReadonlySignal<any>', 'null', 'undefined', 'boolean'];
  const union = [...el.strictChildren.map(tag => childTypeRef(tag)), ...extras].join(' | ');
  return `type ${el.pascalTag}ContentItem = ${union};\ntype ${el.pascalTag}Content = ${el.pascalTag}ContentItem | readonly ${el.pascalTag}Content[];`;
}).join('\n')}

/**
 * Valid content for any tag method: a string, number, tag instance, or an array of those.
 * \`null\`, \`undefined\`, \`false\`, \`true\`, and \`''\` are silently ignored, so conditional
 * patterns like \`condition && t.span('text')\` work without casting.
 *
 * @example
 * t.ul([t.li('one'), t.li(2), t.li(t.span('three'))]);
 */
export type ContentItem = ContentTag | VoidTag | LiteralTag | CommentTag | ReadonlySignal<any> | string | number | boolean | null | undefined;
export type Content = ContentItem | readonly Content[];

export type UniversalAttributes<E extends EventTarget | null = EventTarget | null> =
  NameSpaceAttributes & GlobalAttributes & GlobalEvents<E>;

/** Kensington options shared by built-in and custom element methods. */
type TagOptions<P> = {
  /** Assign DOM properties directly, using the element's property types. */
  prop?: P | null;
  /** Dispatch inferred DOM events after signal-driven form property changes. Default false. */
  dispatchOnPropChange?: boolean;
  /** Pause reactive bindings on removal and resume them on reconnection. Default false. */
  persist?: boolean;
};

type CustomTagAttributes<E extends Element> = UniversalAttributes<E> & TagOptions<PropFor<string>>;

/**
 * The type of a custom element method created with \`createCustomTag\`.
 * \`T\` is the element's specific attribute object type; global and namespace attributes
 * are always accepted in addition to \`T\`.
 *
 * @example
 * class MyEngine extends Kensington {
 *   myCard: ContentMethod<{ 'card-type'?: 'primary' | 'secondary' }> =
 *     this.createCustomTag('my-card', { 'card-type': ['primary', 'secondary'] });
 * }
 */
export interface ContentMethod<T = {}, E extends Element = Element> {
  (attributes: T & CustomTagAttributes<E>, content?: Content): ContentTag<E>;
  (attributes: T & WithLegacyOn<CustomTagAttributes<E>>, content?: Content): ContentTag<E>;
  (content?: Content): ContentTag<E>;
}

type PrimitiveConstructor = StringConstructor | NumberConstructor | BooleanConstructor | FunctionConstructor;
type Primitive = string | number | boolean | Function;
type AttributeValue = PrimitiveConstructor | Primitive | readonly (PrimitiveConstructor | Primitive)[];
type ResolveAttrValue<V> =
  V extends StringConstructor ? string :
  V extends NumberConstructor ? number :
  V extends BooleanConstructor ? boolean :
  V extends FunctionConstructor ? Function :
  V extends readonly (infer U)[] ? ResolveAttrValue<U> :
  V extends string | number | boolean ? V :
  V extends Function ? V :
  unknown;
type CamelCase<S extends string> = S extends \`\${infer Head}-\${infer Rest}\` ? \`\${Head}\${Capitalize<CamelCase<Rest>>}\` : S;
type KebabCase<S extends string> = S extends \`\${infer H}\${infer T}\` ? H extends Uppercase<H> ? H extends Lowercase<H> ? \`\${H}\${KebabCase<T>}\` : \`-\${Lowercase<H>}\${KebabCase<T>}\` : \`\${H}\${KebabCase<T>}\` : S;

/**
 * HTML/SVG/MathML template library. Every tag is a method that accepts optional attributes
 * and/or content, returning a tag object that serializes to formatted HTML via \`.toString()\`
 * or to a live DOM node via \`.toElement()\`.
 *
 * Attribute rules:
 * - camelCase keys convert to kebab-case: \`{ dataBsToggle: 'x' }\` → \`data-bs-toggle="x"\`
 * - nested objects flatten to kebab-case: \`{ data: { id: '1' } }\` → \`data-id="1"\`
 * - boolean attributes: \`true\` or \`''\` renders the bare name. The canonical name (e.g. \`'checked'\`) renders as a value.
 *   Use \`false\`, \`null\` or \`undefined\` to omit the attribute.
 * - Boolean ARIA states and supported HTML enumerated attributes use explicit tokens.
 * - \`class\` accepts a string or string array: \`{ class: ['a', 'b'] }\` → \`class="a b"\`
 *
 * @example
 * import { t } from 'kensington';
 *
 * const html = t.htmlWithDocType({ lang: 'en' }, [
 *   t.head(t.title('My Page')),
 *   t.body(
 *     t.main({ class: 'container' }, [
 *       t.h1('Hello'),
 *       t.input({ type: 'checkbox', checked: true }),
 *       t.literal('<p>raw markup</p>'),
 *     ])
 *   ),
 * ]).toString();
 */
export class Kensington {
  constructor(options?: {
    /** Allow extra attributes on all elements, e.g. \`{ enterkeyhint: ['enter', 'done', 'go', 'next', 'previous', 'search', 'send'] }\`. */
    additionalGlobalAttributes?: Record<string, unknown>;
    /** Add open attribute prefixes, e.g. \`'hx'\` for htmx. Register individual ARIA names via \`additionalGlobalAttributes\`. */
    additionalNamespaces?: string | string[];
    /** Spaces per indentation level. Default: 2. Set to 0 to disable indentation. */
    indentationLevel?: number;
    /** Tag validation and rendered reactive runtime diagnostics. Defaults to \`'off'\`.
     * Does not configure standalone signal, computed, effect, or applyPendingReactiveUpdates calls.
     */
    validationLevel?: 'off' | 'warn' | 'error';
    /** Called with warning messages when \`validationLevel\` is \`'warn'\`. Default: \`console.log\`. */
    logger?: (message: string) => void;
  });

  /**
   * Creates a method for a custom HTML element. Assign to a class property and annotate
   * with \`ContentMethod<T>\` for typed attribute checking.
   *
   * @param tagName - The HTML tag name, e.g. \`'my-card'\`
   * @param allowedAttributes - Map of attribute names to allowed value types/literals
   *
   * @example
   * class MyEngine extends Kensington {
   *   myCard: ContentMethod<{ 'card-type'?: 'primary' | 'secondary' }> =
   *     this.createCustomTag('my-card', { 'card-type': ['primary', 'secondary'] });
   * }
   * const t = new MyEngine();
   * t.myCard({ 'card-type': 'primary' }, 'Content here').toString();
   */
  createCustomTag<const A extends Record<string, AttributeValue> = Record<never, AttributeValue>>(
    tagName: string,
    allowedAttributes?: A
  ): ContentMethod<{
    [K in keyof A as K | CamelCase<K & string> | KebabCase<K & string>]?: Reactive<ResolveAttrValue<A[K]>>
  }, HTMLElement>

  /**
   * Embeds a raw markup string verbatim into the output. Live DOM fragments are
   * parsed in the surrounding HTML, SVG, or MathML context.
   * Use \`.unsafeLiteral()\` for trusted markup that includes \`<script>\` tags.
   *
   * @example
   * t.ul([t.li('typed'), t.literal('<li>raw markup</li>')]).toString();
   */
  literal(str: string | ReadonlySignal<string>): LiteralTag

  /**
   * Like \`.literal()\` but skips the script-tag check. Use only for trusted markup.
   */
  unsafeLiteral(str: string | ReadonlySignal<string>): LiteralTag

  /**
   * Creates an HTML comment. Multi-line strings are formatted across multiple lines.
   * @example
   * t.inlineComment('hello world')  // <!-- hello world -->
   */
  inlineComment(str: string | number | ReadonlySignal<string> | ReadonlySignal<number>): CommentTag

  /**
   * Renders a full HTML document. Identical to \`.html()\` but prepends \`<!DOCTYPE html>\`.
   * Call \`.toString()\` on the result.
   *
   * @example
   * t.htmlWithDocType({ lang: 'en' }, t.body('hello')).toString();
   */
  htmlWithDocType(attributes: HtmlAttributes, content?: ${htmlContentType}): ContentTag<HTMLHtmlElement>;
  htmlWithDocType(attributes: WithLegacyOn<HtmlAttributes>, content?: ${htmlContentType}): ContentTag<HTMLHtmlElement>;
  htmlWithDocType(content?: ${htmlContentType}): ContentTag<HTMLHtmlElement>;

  ${elements.flatMap(el => {
    const attributes = el.attributesTypeName;
    if (el.returnTagType === 'Void') {
      const retType = el.branded ? `${el.pascalTag}Tag` : `VoidTag<${elementType(el)}>`;
      if (el.tag === 'input') {
        const types = `const Type extends InputAttributes['type'] = 'text', const Value extends InputAttributes['autocomplete'] = undefined`;
        return [
          `input<${types}>(attributes?: InputAttributes & InputOptions<Type, Value>): ${retType};`,
          `input<${types}>(attributes?: WithLegacyOn<InputAttributes> & InputOptions<Type, Value>): ${retType};`,
        ];
      }
      return [
        `${el.methodName}(attributes?: ${attributes}): ${retType};`,
        `${el.methodName}(attributes?: WithLegacyOn<${attributes}>): ${retType};`,
      ];
    }
    const retType = el.branded ? `${el.pascalTag}Tag` : `ContentTag<${elementType(el)}>`;
    const contentType = el.strictChildren ? `${el.pascalTag}Content` : 'Content';
    if (el.tag === 'select' || el.tag === 'textarea') {
      const type = `const Value extends ${attributes}['autocomplete'] = undefined`;
      const autocomplete = `{ autocomplete?: Value } & CheckAutocompleteValue<"${el.tag}", Value>`;
      return [
        `${el.methodName}<${type}>(attributes: ${attributes} & ${autocomplete}, content?: ${contentType}): ${retType};`,
        `${el.methodName}<${type}>(attributes: WithLegacyOn<${attributes}> & ${autocomplete}, content?: ${contentType}): ${retType};`,
        `${el.methodName}(content?: ${contentType}): ${retType};`,
      ];
    }
    return [
      `${el.methodName}(attributes: ${attributes}, content?: ${contentType}): ${retType};`,
      `${el.methodName}(attributes: WithLegacyOn<${attributes}>, content?: ${contentType}): ${retType};`,
      `${el.methodName}(content?: ${contentType}): ${retType};`,
    ];
  }).join('\n  ')}
}

export default Kensington;

/**
 * Shared \`Kensington\` instance for use when no subclassing or custom configuration is needed.
 *
 * @example
 * import { t } from 'kensington';
 * const html = t.p({ class: 'intro' }, 'Hello world').toString();
 */
export const t: InstanceType<typeof Kensington>;

/**
 * Creates a reactive signal. Pass as content or an attribute value. The DOM updates live.
 * When called inside a \`computed\` callback with a stable \`key\`, returns the same signal
 * instance across re-runs (scoped to that computed). Use this for local state inside
 * list mappings. Pass the item's id as the key.
 * @example
 * const count = signal(0);
 * document.body.append(t.div(count).toElement());
 * count.set(n => n + 1);
 * @example
 * // Keyed signal inside mapWithKey. Same instance per key across re-runs.
 * const list = items.mapWithKey('id', item => {
 *   const highlight = signal(false, item.id);
 *   return t.li({ class: highlight }, item.label);
 * });
 */
export function signal<T>(initial: T, key?: SignalKey): Signal<T>;

/**
 * Creates a read-only signal derived from other signals. Re-runs automatically whenever
 * any signal read via \`.get()\` inside the function changes.
 * @example
 * const active = signal(true);
 * const cls = computed(() => active.get() ? 'btn-primary' : 'btn-outline');
 */
export function computed<T>(fn: () => T, key?: SignalKey): ReadonlySignal<T>;

/**
 * Immediately applies pending reactive updates, including DOM bindings and user effects.
 * Processes the shared queue, including further updates queued synchronously by effects.
 * Does not wait for promises, lifecycle observers, browser painting, or animations.
 * During a reactive callback or renderForHydration it does nothing.
 * Errors from effect reruns are reported on a microtask, as with automatic updates.
 * @example
 * rotation.set(0);
 * applyPendingReactiveUpdates();
 * element.getBoundingClientRect();
 */
export function applyPendingReactiveUpdates(): void;

/**
 * Signal changes automatically batch effect reruns in a microtask.
 * Call applyPendingReactiveUpdates() when pending reruns must finish before the next line.
 * Runs \`fn\` immediately and re-runs it whenever any signal read via \`.get()\` inside changes.
 * Use for side effects: syncing to localStorage, updating the URL, fetching data, etc.
 *
 * Returns a handle with three methods. \`pause()\` temporarily unsubscribes (no runs while paused);
 * \`resume()\` re-runs the callback and re-establishes signal subscriptions; \`stop()\` permanently
 * destroys the effect (resume() becomes a no-op afterwards). \`persist: true\` on a tag uses
 * pause/resume internally to keep effects alive across DOM removal and re-insertion.
 * @example
 * const e = effect(() => {
 *   localStorage.setItem('sort', sortKey.get());
 * });
 * e.stop(); // unsubscribe permanently
 */
export function effect(fn: () => void): { pause(): void; resume(): void; stop(): void };

/** True if \`v\` is a kensington Signal (or ReadonlySignal). Duck-types via \`_isKensingtonSignal === true\` so it returns true for signals from any kensington module copy. Useful when writing helpers that accept \`Reactive<T>\` and need to differentiate a signal from a static value at runtime. */
export function isKensingtonSignal(v: unknown): v is Signal<unknown>;

/** True in a browser environment, false in Node.js. Use to guard browser-only code that cannot be placed inside effect(). */
export const isBrowser: boolean;

/**
 * Registers component functions and hydrates their server-rendered instances in the page.
 * Kensington finds every matching component rendered by \`renderForHydration\` and mounts it
 * reactively. Registrations last for the document's lifetime and share one observer.
 * Duplicate names warn and are ignored, preserving their original function, context, and nonce.
 * New names in the same call still register. Returns nothing.
 *
 * Pass \`options.context\` to supply a non-serialized runtime bag to every component.
 * The bag is forwarded as the second argument to each component function. Use it for
 * transport handles, identity, signals, and anything else that cannot round-trip through
 * JSON. Construct a matching bag on the server side and pass it to \`renderForHydration\`.
 * Under a strict Content Security Policy, pass \`options.nonce\` so Kensington can authorize
 * the transient style element that suppresses transitions during hydration.
 *
 * @example
 * import { registerComponents } from 'kensington';
 * registerComponents({ counter, userCard }, { context: clientEnv });
 */
export function registerComponents(
  components: Record<string, (state: any, context?: any) => ContentTag | ContentTag[] | null>,
  options?: { context?: unknown; nonce?: string }
): void;

/**
 * Renders a component to an HTML string and embeds the state as a JSON script block for
 * browser-side hydration.
 *
 * Pass \`options.context\` to supply a non-serialized runtime bag to the component function.
 * The bag is forwarded as the second argument. Construct a matching bag on the client side
 * and pass it to \`registerComponents\`. The context is never serialized into the page.
 *
 * @example
 * // server
 * renderForHydration(counter, { count: 42 }, 'counter', { context: serverEnv })
 * // client
 * registerComponents({ counter }, { context: clientEnv })
 */
export function renderForHydration<S>(
  fn: (state: S, context?: any) => ContentTag | ContentTag[] | null | undefined,
  state: S,
  name?: string,
  options?: { context?: unknown }
): LiteralTag;

/**
 * Hot-swaps every live instance of a hydrated component with a new function. State held
 * in keyed signals (\`signal(initial, key)\` called inside the component body) persists
 * across the swap. Form state is preserved via the reconciler's preserve-state path.
 *
 * Call from a bundler HMR accept handler.
 *
 * @example
 * import { hmrReplaceComponent } from 'kensington';
 * import.meta.hot?.accept(mod => hmrReplaceComponent('counter', mod.counter));
 */
export function hmrReplaceComponent(
  name: string,
  newFn: (state: any) => ContentTag | ContentTag[] | null
): void;


`;
}
