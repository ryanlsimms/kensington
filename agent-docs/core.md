# Core API reference

> Use this file for the full option rules, `prop`, raw markup, comments, full documents, pre-formatted content, constructor options, one shared instance, the validation policy, and less common exports. The everyday basics are in the root `AGENTS.md`.

## Options

The first argument to any tag method is a plain object. It accepts HTML attributes, event handlers, and DOM property assignments.

- camelCase keys convert to kebab-case: `{ dataBsToggle: 'collapse' }` → `data-bs-toggle="collapse"`
- Nested objects flatten: `{ data: { id: '1' } }` → `data-id="1"`
- Boolean: `{ checked: true }` → `checked`; `{ checked: false }` → attribute omitted. This also applies to `data-*`: `{ data: { ready: true } }` renders as `data-ready=""` (bare attribute, no value), which means `el.dataset.ready === ''` on the live element. **Watch out**: `if (el.dataset.ready) { ... }` is falsy in JS because the empty string is falsy. For click-delegation patterns, use explicit string values like `{ data: { action: 'open-form' } }` and check `el.dataset.action === 'open-form'` rather than truthiness on a bare boolean data attribute.
- ARIA states with boolean tokens, `draggable`, `spellcheck`, `contenteditable`, and `writingsuggestions` write `"true"` or `"false"`. Boolean `translate` writes `"yes"` or `"no"`. Use `null` or `undefined` to omit the attribute.
- Standard HTML boolean attributes also accept `''` or their canonical name, such as `{ disabled: 'disabled' }`. Boolean `hidden`, `popover`, `crossorigin`, `download`, and `sandbox` use attribute presence. Boolean `autocapitalize`, `autocomplete`, and `autocorrect` write `on` or `off`. Boolean `preload` writes `auto` or `none`. Explicit `createCustomTag` validators take precedence over this shorthand.
- On compatible inputs, selects, and textareas, `autocomplete` also accepts ordered autofill tokens for the control. Hidden inputs accept autofill tokens only. Forms accept on/off toggles. Kensington rechecks the value when a signal used for `autocomplete` or input `type` changes.
- `class` accepts a string or array: `{ class: ['a', 'b'] }` → `class="a b"`
- `style` accepts an object: `{ style: { backgroundColor: 'red' } }` → `style="background-color: red"`. Keys can be camelCase or kebab-case. Static values of `null`, `undefined`, `false`, or `''` are silently omitted. Individual property values can be signals. **Two reactive shapes are supported**: per-property signals (`style: { color: colorSignal, fontSize: '1rem' }`, where only the changed property is written on each update) AND whole-object signals (`style: positionComputed` where the computed yields `{top, left, height}`, where the whole map is diffed against the previous emission. properties removed from a new emission have their style cleared). The whole-object form is the natural fit when you have one derived signal that yields a positioning bundle. The per-property form is the natural fit when properties are independently driven.
- The same shape applies to open attribute namespaces. `data: signal({foo: 'bar'})` flattens to `data-foo="bar"` and updates on signal change. `data: { bs: signal({toggle: 'collapse'}) }` does the same one level deeper. Use `additionalNamespaces` for other open prefixes such as `hx`.
- `prop` and `on` do NOT accept whole-object signals (only per-property signals). Their removal semantics are undefined (`prop` would need to "un-set" a DOM property; `on` would need handler identity tracking for `removeEventListener`).
- WAI-ARIA 1.2 names are global attributes. `aria: { label: 'Save' }` and `aria: signal({ label: 'Save' })` are shorthands for `aria-label="Save"`. Use `additionalGlobalAttributes` to allow individual newer ARIA names or `additionalNamespaces: 'aria'` to allow the whole prefix. Kensington checks the expanded names during rendering and on signal updates. Unknown names log at `validationLevel: 'warn'` and throw at `'error'`.
- Standard event handler attributes (`onclick`, `oninput`, etc.) accept a string or function. Functions are wired via `addEventListener` in `toElement()`.
- `on` key for custom event listeners. Pass a plain object mapping event names verbatim to functions: `{ on: { bricksSelectorChange: handler } }`. Names are passed directly to `addEventListener` with no transformation. Silently ignored in `.toString()`.

### DOM properties with `prop`

HTML attributes and DOM properties diverge after user interaction. `input.value` reflects what the user typed, while `getAttribute('value')` still returns the original default. Use the `prop` key to assign directly to DOM properties via `el[name] = value`, bypassing `setAttribute`:

```javascript
t.input({ type: 'text', prop: { value: '' } }).toElement();  // assigns el.value = ''
t.video({ src: '/intro.mp4', prop: { muted: true, playbackRate: 1.5 } }).toElement();
```

`prop` is silently ignored in `.toString()`. Known properties on the element's DOM interface are typed in TypeScript. Expando properties (arbitrary string keys) are also accepted. Property existence and writability are validated at render time via `validationLevel`.

Set `dispatchOnPropChange: true` alongside `prop` to notify delegated form listeners after signal-driven changes. Editable input and textarea `value` changes dispatch `input`; select `value` and checkbox/radio `checked` changes dispatch `change`. Events bubble and cross shadow roots. Initial bindings, unchanged values, unrelated properties and disconnected elements do not dispatch. Unsupported combinations use `validationLevel`; the option is omitted from HTML. See [reactive/dom-properties.md](reactive/dom-properties.md) for details.

For SSR/hydration plus custom elements: `prop` interacts with `renderForHydration` and upgraded custom elements in specific ways. See [reactive/dom-properties.md](reactive/dom-properties.md).

## Raw markup

```javascript
t.literal('<p>trusted raw markup</p>');  // emitted verbatim; blocks <script> tags
t.unsafeLiteral('<script>...</script>'); // skips the script check. Trusted markup only

// Both accept a Signal. When the signal changes, the rendered HTML is re-parsed
// and the element is replaced live.
const html = signal('<p>initial</p>');
t.literal(html);                          // <p>initial</p>, updates on html.set(...)
t.literal(computed(() => marked.parse(text.get()))); // common markdown-preview pattern
```

In `.toElement()`, nested literal fragments are parsed in their actual HTML, SVG, or MathML parent context. Reactive literal updates retain that context. In an HTML context, inline scripts produced by `unsafeLiteral().toElement()` execute, and external scripts load, when the returned fragment or containing tree is inserted into a document. Foreign-content scripts retain their native namespace and browser-defined execution behavior.

Do not rely on scripts inside SVG or MathML literals for portable execution. In current browsers, a Range-created inline SVG script executes in Firefox but remains inert in Chromium and WebKit. Keep foreign-content literals for markup and place initialization in an HTML-context `t.script()` element or normal application JavaScript.

`literal()` is not an HTML sanitizer. Its script-tag check does not remove event-handler attributes, dangerous URLs, embedded active content, or other potentially unsafe markup. Pass trusted markup to both methods.

## inlineComment()

```javascript
t.inlineComment('hello world');           // <!-- hello world -->
t.inlineComment('line 1\nline 2');        // <!--\n  line 1\n  line 2\n-->
t.div([t.p('before'), t.inlineComment('note'), t.p('after')]);
```

`.toElement()` returns a DOM `Comment` node via `document.createComment()`. Accepts a `Signal`. The comment `nodeValue` updates in place on each change.

## Full documents

```javascript
t.htmlWithDocType({ lang: 'en' }, [     // prepends <!DOCTYPE html>
  t.head([t.meta({ charset: 'utf-8' }), t.title('My Page')]),
  t.body(t.main('content')),
]).toString();
```

## Pre-formatted content

`pre`, `script`, `style`, and `textarea` join content array items with newlines and skip extra indentation:

```javascript
t.style([
  'body { margin: 0; }',
  'h1 { color: red; }',
]).toString();
// → <style>\nbody { margin: 0; }\nh1 { color: red; }\n</style>

t.script([
  'const x = 1;',
  'console.log(x);',
]);
```

## Constructor options

```javascript
import Kensington from 'kensington';

const t = new Kensington({
  validationLevel: 'warn',        // 'off' | 'warn' | 'error'. Default 'off'
  additionalNamespaces: ['hx'],   // allow hx-* attributes (htmx), x-* (alpine), etc.
  additionalGlobalAttributes: {   // allow extra attributes on every element with type validation
    'data-theme': ['light', 'dark', 'auto'],
    'wire:loading': Boolean,
  },
  indentationLevel: 2,            // spaces per indent level. Default 2, 0 to disable
  logger: console.warn,           // called when validationLevel is 'warn'. Default console.log
});
```

## One instance per project

The named `t` export is a pre-built instance with default settings. Use it everywhere unless you need custom configuration.

When your project requires custom configuration (additional namespaces, a custom validation level, or design-system subclass), create one instance in a central module and import from there:

```javascript
// lib/html.js
import Kensington from 'kensington';

export const t = new Kensington({ additionalNamespaces: ['hx'] });
```

```javascript
// any other file
import { t } from './lib/html.js';
```

One shared instance keeps configuration consistent. Tags and signals from different instances work as content and attribute values in each other's trees, but a single instance avoids any ambiguity.

## Validation and error policy

`validationLevel` controls how invalid input is handled: `'off'` silently renders nothing (no errors, no warnings), `'warn'` logs via `logger` and renders nothing, `'error'` throws. Never throw when `validationLevel` is `'off'`. Production deployments use `'off'` for performance, and an unexpected throw can crash a server or break a user-facing page. Invalid input at `'off'` must be silently skipped. This applies to invalid attribute values, invalid content items, bad `literal()` input, bad `inlineComment()` input, and any other runtime validation.

## Runtime guard diagnostics

Runtime Guard diagnostics follow the rendering tag's instance validation level. They are disabled with `off`, report through the instance logger with `warn`, and throw with `error`. Bindings retain their originating policy on later updates. Child tags keep their own instance settings. Standalone signal, computed, effect, and applyPendingReactiveUpdates calls have no instance policy. Slim builds omit the diagnostic implementation. Mixing separate reactive runtimes remains unsupported when validation is off. Loop protection is independent of this setting.

## Less common exports

All of these are exported from `'kensington'`.

- The `Kensington` class, for custom configuration. It is both the default export and a named export.
- `applyPendingReactiveUpdates`, for when pending effects and DOM bindings must finish before the next line.
- The `VoidTag`, `LiteralTag`, `CommentTag`, `Content`, and `ContentMethod` types.
- The `NameSpaceAttributes`, `GlobalAttributes`, `GlobalEvents`, `UniversalAttributes`, and `ClassValue` slot types.

The `formAttributes` and `globalAttributes` objects come from `'kensington/attributes'`. Code that only needs the reactive primitives can import `Signal`, `signal`, `computed`, `effect`, `applyPendingReactiveUpdates`, and `isKensingtonSignal` from `'kensington/reactive'`, which leaves out the tag pipeline.
