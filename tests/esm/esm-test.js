import assert from 'node:assert/strict';
import fs from 'node:fs';
import { before, describe, it } from 'node:test';

import { JSDOM } from 'jsdom';
import Kensington, { t } from 'kensington';

import {
  aAttributes,
  animateAttributes,
  animateMotionAttributes,
  animateTransformAttributes,
  circleAttributes,
  defsAttributes,
  globalEvents,
  rectAttributes,
  scriptAttributes,
  setAttributes,
  svgConditionalAttributes,
  svgGlobalAttributes,
  svgGlobalEvents,
  svgXLinkAttributes,
} from '../../esm/attributes.js';
import attributesArrayFromObject from '../../esm/lib/attributes-array-from-object.js';

// ─── content tag ───────────────────────────────────────────────────────────

describe('content tag', () => {
  it('generates tag', () => {
    assert.strictEqual(t.div().toString(), '<div></div>');
  });
  it('number content', () => {
    assert.strictEqual(t.div(42).toString(), '<div>42</div>');
  });
  it('short content', () => {
    assert.strictEqual(t.div('hi').toString(), '<div>hi</div>');
  });
  it('encodes content', () => {
    assert.strictEqual(t.div('<div></div>').toString(), '<div>&#x3C;div&#x3E;&#x3C;/div&#x3E;</div>');
  });
  it('encodes ampersand in content', () => {
    assert.strictEqual(t.div('a & b').toString(), '<div>a &#x26; b</div>');
  });
  it('encodes double quotes in content', () => {
    assert.strictEqual(t.div('say "hello"').toString(), '<div>say &#x22;hello&#x22;</div>');
  });
  it('encodes all special chars in content without double-encoding', () => {
    assert.strictEqual(t.div('<a href="x&y">').toString(), '<div>&#x3C;a href=&#x22;x&#x26;y&#x22;&#x3E;</div>');
  });
  it('replaces multiple spaces with non-breaking spaces', () => {
    assert.strictEqual(t.div('a  b').toString(), '<div>a  b</div>');
    assert.strictEqual(t.div('a   b').toString(), '<div>a   b</div>');
    assert.strictEqual(t.div('a b').toString(), '<div>a b</div>');
  });
  it('does not replace spaces in preformatted content', () => {
    assert.strictEqual(t.pre('a  b').toString(), '<pre>a  b</pre>');
    assert.strictEqual(t.script('const x  = 1;').toString(), '<script>const x  = 1;</script>');
  });
  it('converts line breaks to br tags', () => {
    assert.strictEqual(t.div('line1\nline2').toString(), '<div>\n  line1<br>\n  line2\n</div>');
  });
  it('converts \\r-only line breaks to br tags', () => {
    assert.strictEqual(t.div('line1\rline2').toString(), '<div>\n  line1<br>\n  line2\n</div>');
  });
  it('mixed content array of strings and tags', () => {
    assert.strictEqual(t.div(['some text', t.span('hi')]).toString(), '<div>\n  some text\n  <span>hi</span>\n</div>');
  });
  it('flattens nested arrays in content', () => {
    assert.strictEqual(
      t.div([['a', 'b'], 'c']).toString(),
      t.div(['a', 'b', 'c']).toString(),
    );
    assert.strictEqual(
      t.div([t.span('x'), [t.span('y'), t.span('z')]]).toString(),
      t.div([t.span('x'), t.span('y'), t.span('z')]).toString(),
    );
  });
  it('ignores empty content', () => {
    assert.strictEqual(t.div('').toString(), '<div></div>');
    assert.strictEqual(t.div(null).toString(), '<div></div>');
    assert.strictEqual(t.div([]).toString(), '<div></div>');
    assert.strictEqual(t.div('content\n\n').toString(), '<div>\n  content<br>\n</div>');
  });
  it('ignores null, undefined, false, and empty string in content array', () => {
    assert.strictEqual(t.div([null, undefined, false, '', 'real']).toString(), '<div>real</div>');
  });
  it('filters true from content', () => {
    assert.strictEqual(t.div(true).toString(), '<div></div>');
    assert.strictEqual(t.div([true, 'hello']).toString(), '<div>hello</div>');
  });
  it('throws on NaN content when validationLevel is error', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.throws(() => tt.div(NaN).toString(), /Invalid content/);
  });
  it('throws on Infinity content when validationLevel is error', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.throws(() => tt.div(Infinity).toString(), /Invalid content/);
    assert.throws(() => tt.div(-Infinity).toString(), /Invalid content/);
  });
  it('renders NaN and Infinity as strings when validationLevel is off', () => {
    assert.strictEqual(t.div(NaN).toString(), '<div>NaN</div>');
    assert.strictEqual(t.div(Infinity).toString(), '<div>Infinity</div>');
  });
  it('ignores false from short-circuit conditional content', () => {
    const show = false;
    assert.strictEqual(t.div([show && t.span('hi'), 'real']).toString(), '<div>real</div>');
  });
  it('literal content', () => {
    assert.strictEqual(t.div(t.literal('<div></div>')).toString(), '<div>\n  <div></div>\n</div>');
  });
  it('literal script content throws', () => {
    const te = new Kensington({ validationLevel: 'error' });
    assert.throws(() => te.div(te.literal('<script></script>')).toString());
    assert.throws(() => te.literal('<SCRIPT>alert(1)</SCRIPT>').toString());
    assert.strictEqual(t.div(t.unsafeLiteral('<script>console.log("hello");</script>')).toString(), `<div>\n  <script>console.log("hello");</script>\n</div>`);
  });
  it('literal throws on non-string input with a clear message', () => {
    const te = new Kensington({ validationLevel: 'error' });
    assert.throws(() => te.literal(null).toString(), { message: 'literal() only accepts a string' });
    assert.throws(() => te.literal(42).toString(), { message: 'literal() only accepts a string' });
  });
  it('inlineComment single-line', () => {
    assert.strictEqual(t.inlineComment('hello world').toString(), '<!-- hello world -->');
  });
  it('inlineComment number', () => {
    assert.strictEqual(t.inlineComment(42).toString(), '<!-- 42 -->');
  });
  it('inlineComment multi-line', () => {
    assert.strictEqual(t.inlineComment('line 1\nline 2').toString(), '<!--\n  line 1\n  line 2\n-->');
  });
  it('inlineComment normalizes CRLF and CR-only line endings', () => {
    assert.strictEqual(t.inlineComment('line 1\r\nline 2').toString(), '<!--\n  line 1\n  line 2\n-->');
    assert.strictEqual(t.inlineComment('line 1\rline 2').toString(), '<!--\n  line 1\n  line 2\n-->');
  });
  it('inlineComment throws on non-string/number', () => {
    const te = new Kensington({ validationLevel: 'error' });
    assert.throws(() => te.inlineComment({}).toString());
  });
  it('inlineComment strips "--" when validationLevel is off', () => {
    assert.strictEqual(t.inlineComment('a -- b').toString(), '<!-- a  b -->');
  });
  it('inlineComment throws when validationLevel is error and text contains "--"', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.throws(() => tt.inlineComment('a -- b').toString(), /must not contain/);
  });
  it('inlineComment warns and strips "--" when validationLevel is warn', (test, done) => {
    let warned = false;
    const tt = new Kensington({ validationLevel: 'warn', logger: () => { warned = true; } });
    const result = tt.inlineComment('close --> tag').toString();
    assert.strictEqual(result, '<!-- close > tag -->');
    assert.ok(warned);
    done();
  });
  it('inlineComment between nested tags', () => {
    assert.strictEqual(
      t.div([t.p('hello'), t.inlineComment('separator'), t.p('world')]).toString(),
      '<div>\n  <p>hello</p>\n  <!-- separator -->\n  <p>world</p>\n</div>',
    );
  });
});

// ─── cross-instance tag compatibility ─────────────────────────────────────

describe('cross-instance tag compatibility', () => {
  // Simulate a ContentTag/LiteralTag/CommentTag from a foreign kensington module instance.
  // In the real scenario, the inner component's class has a different identity than this
  // module's class, so instanceof fails. The _isKensingtonTag prototype marker is the fix.
  class ForeignTag {
    constructor(html) { this.html = html; }
    toString() { return this.html; }
  }
  ForeignTag.prototype._isKensingtonTag = true;

  it('ContentTag instances have _isKensingtonTag on the prototype', () => {
    assert.strictEqual(t.div()._isKensingtonTag, true);
    assert.ok(!Object.hasOwn(t.div(), '_isKensingtonTag'));
  });
  it('LiteralTag instances have _isKensingtonTag on the prototype', () => {
    assert.strictEqual(t.literal('x')._isKensingtonTag, true);
    assert.ok(!Object.hasOwn(t.literal('x'), '_isKensingtonTag'));
  });
  it('CommentTag instances have _isKensingtonTag on the prototype', () => {
    assert.strictEqual(t.inlineComment('x')._isKensingtonTag, true);
    assert.ok(!Object.hasOwn(t.inlineComment('x'), '_isKensingtonTag'));
  });
  it('accepts a tag from a different kensington module instance as content', () => {
    const te = new Kensington({ validationLevel: 'error' });
    const foreignTag = new ForeignTag('<span>foreign</span>');
    assert.strictEqual(te.div(foreignTag).toString(), '<div>\n  <span>foreign</span>\n</div>');
  });
  it('accepts a literal from a different kensington module instance as content', () => {
    const te = new Kensington({ validationLevel: 'error' });
    const foreignLiteral = new ForeignTag('<b>bold</b>');
    assert.strictEqual(te.div(foreignLiteral).toString(), '<div>\n  <b>bold</b>\n</div>');
  });
  it('accepts a comment from a different kensington module instance as content', () => {
    const te = new Kensington({ validationLevel: 'error' });
    const foreignComment = new ForeignTag('<!-- note -->');
    assert.strictEqual(te.div(foreignComment).toString(), '<div>\n  <!-- note -->\n</div>');
  });
});

// ─── literal content ───────────────────────────────────────────────────────

describe('literal content', () => {
  it('does not encode script tags', () => {
    assert.strictEqual(
      t.body(t.script(`const x = "<div></div>";\nconsole.log(x);`)).toString(),
      `<body>\n  <script>const x = "<div></div>";\n  console.log(x);</script>\n</body>`,
    );
  });
  it('encodes pre tag content', () => {
    assert.strictEqual(
      t.div(t.pre('<div></div')).toString(),
      `<div>\n  <pre>&#x3C;div&#x3E;&#x3C;/div</pre>\n</div>`,
    );
  });
  it('does not add whitespace inside textarea and pre', () => {
    assert.strictEqual(
      t.div(t.div(t.textarea('line1\r\nline2'))).toString(),
      `<div>\n  <div>\n    <textarea>line1\nline2</textarea>\n  </div>\n</div>`,
    );
    assert.strictEqual(
      t.div(t.div(t.pre('line1\r\nline2'))).toString(),
      `<div>\n  <div>\n    <pre>line1\nline2</pre>\n  </div>\n</div>`,
    );
  });
  it('resumes indentation after textarea', () => {
    assert.strictEqual(
      t.div([t.textarea('line1\nline2'), t.p('after')]).toString(),
      `<div>\n  <textarea>line1\nline2</textarea>\n  <p>after</p>\n</div>`,
    );
  });
  it('does not escape style tag content', () => {
    assert.strictEqual(
      t.style('td:nth-of-type(1):before { content: "Date"; }').toString(),
      '<style>td:nth-of-type(1):before { content: "Date"; }</style>',
    );
  });
  it('joins multiple content items with newline', () => {
    assert.strictEqual(t.pre(['line1', 'line2']).toString(), '<pre>line1\nline2</pre>');
    assert.strictEqual(t.script(['var a = 1;', 'var b = 2;']).toString(), '<script>var a = 1;\nvar b = 2;</script>');
  });
  it('does not crash when Symbol is passed as content with validationLevel off', () => {
    assert.doesNotThrow(() => t.script(Symbol('x')).toString());
    assert.doesNotThrow(() => t.style(Symbol('x')).toString());
  });
});

// ─── void tag ──────────────────────────────────────────────────────────────

describe('void tag', () => {
  it('renders without closing tag', () => {
    assert.strictEqual(t.hr().toString(), '<hr>');
  });
  it('does not allow content', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.throws(() => tt.hr({}, 'I am not allowed'));
  });
});

// ─── attributes ────────────────────────────────────────────────────────────

describe('attributes', () => {
  it('converts camelCase to kebab-case', () => {
    assert.strictEqual(t.div({ dataBsTarget: 'abc' }).toString(), '<div data-bs-target="abc"></div>');
  });
  it('converts nested object to kebab-case', () => {
    assert.strictEqual(t.div({ data: { bs: { target: 'abc' } } }).toString(), '<div data-bs-target="abc"></div>');
  });
  it('nested object with all-null values does not produce a trailing space', () => {
    assert.strictEqual(t.div({ id: 'x', data: { foo: null } }).toString(), '<div id="x"></div>');
    assert.strictEqual(t.div({ id: 'x', data: { foo: null }, aria: { label: null } }).toString(), '<div id="x"></div>');
  });
  it('allows pre-hyphenated attribute names', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.strictEqual(tt.div({ 'data-bs-target': 'abc' }).toString(), '<div data-bs-target="abc"></div>');
  });
  it('converts numbers to strings', () => {
    assert.strictEqual(t.td({ colspan: 3 }).toString(), '<td colspan="3"></td>');
  });
  it('aria attributes', () => {
    assert.strictEqual(t.div({ ariaLabel: 'abc' }).toString(), '<div aria-label="abc"></div>');
  });
  it('encodes attribute values', () => {
    assert.strictEqual(t.a({ href: 'http://x.com?a=1&b=2' }).toString(), '<a href="http://x.com?a=1&#x26;b=2"></a>');
  });
  it('encodes double quotes in attribute values', () => {
    assert.strictEqual(t.div({ title: 'say "hello"' }).toString(), '<div title="say &#x22;hello&#x22;"></div>');
  });
  it('encodes angle brackets in attribute values', () => {
    assert.strictEqual(t.div({ title: '<test>' }).toString(), '<div title="&#x3C;test&#x3E;"></div>');
  });
  it('boolean true includes attribute', () => {
    assert.strictEqual(t.input({ type: 'checkbox', checked: true }).toString(), '<input type="checkbox" checked>');
  });
  it('boolean false omits attribute', () => {
    assert.strictEqual(t.input({ type: 'checkbox', checked: false }).toString(), '<input type="checkbox">');
  });
  it('class as array joins with space', () => {
    assert.strictEqual(t.div({ class: ['foo', 'bar'] }).toString(), '<div class="foo bar"></div>');
  });
  it('class array filters falsy values', () => {
    const active = false;
    assert.strictEqual(t.div({ class: [active && 'active', 'btn'] }).toString(), '<div class="btn"></div>');
    assert.strictEqual(t.div({ class: ['foo', '', 'bar'] }).toString(), '<div class="foo bar"></div>');
  });
  it('class array omits attribute when all values are falsy', () => {
    assert.strictEqual(t.div({ class: [] }).toString(), '<div></div>');
    assert.strictEqual(t.div({ class: [false] }).toString(), '<div></div>');
  });
  it('class array filters out non-string/non-number values', () => {
    assert.strictEqual(t.div({ class: ['btn', {}, null, undefined] }).toString(), '<div class="btn"></div>');
  });
  it('class as plain object is omitted', () => {
    assert.strictEqual(t.div({ class: { active: true } }).toString(), '<div></div>');
  });
  it('class as empty object is omitted', () => {
    assert.strictEqual(t.div({ class: {} }).toString(), '<div></div>');
  });
  it('NaN attribute value is omitted', () => {
    assert.strictEqual(t.div({ tabindex: NaN }).toString(), '<div></div>');
  });
  it('Infinity attribute value is omitted', () => {
    assert.strictEqual(t.div({ tabindex: Infinity }).toString(), '<div></div>');
  });
  it('-Infinity attribute value is omitted', () => {
    assert.strictEqual(t.div({ tabindex: -Infinity }).toString(), '<div></div>');
  });
  it('array as non-class attribute is omitted', () => {
    assert.strictEqual(t.div({ id: ['a', 'b'] }).toString(), '<div></div>');
  });
  it('array as non-class attribute throws with validationLevel error', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.throws(
      () => tt.div({ id: ['a', 'b'] }),
      /id=\["a","b"\]/,
    );
  });
  it('style as array is omitted', () => {
    assert.strictEqual(t.div({ style: ['color:red'] }).toString(), '<div></div>');
  });
  it('style as array throws with validationLevel error', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.throws(
      () => tt.div({ style: ['color:red'] }),
      /style=\["color:red"\]/,
    );
  });

  describe('style as object', () => {
    it('converts camelCase keys to css properties', () => {
      assert.strictEqual(
        t.div({ style: { backgroundColor: 'red', fontSize: '14px' } }).toString(),
        '<div style="background-color: red; font-size: 14px"></div>',
      );
    });
    it('passes kebab-case keys through unchanged', () => {
      assert.strictEqual(
        t.div({ style: { 'background-color': 'red', 'font-size': '14px' } }).toString(),
        '<div style="background-color: red; font-size: 14px"></div>',
      );
    });
    it('handles mixed camelCase and kebab-case keys', () => {
      assert.strictEqual(
        t.div({ style: { backgroundColor: 'red', 'font-size': '14px' } }).toString(),
        '<div style="background-color: red; font-size: 14px"></div>',
      );
    });
    it('accepts number values', () => {
      assert.strictEqual(
        t.div({ style: { zIndex: 2, opacity: 0.5 } }).toString(),
        '<div style="z-index: 2; opacity: 0.5"></div>',
      );
    });
    it('keeps 0 as a valid value', () => {
      assert.strictEqual(
        t.div({ style: { opacity: 0 } }).toString(),
        '<div style="opacity: 0"></div>',
      );
    });
    it('drops null values', () => {
      assert.strictEqual(
        t.div({ style: { color: null, fontWeight: 'bold' } }).toString(),
        '<div style="font-weight: bold"></div>',
      );
    });
    it('drops undefined values', () => {
      assert.strictEqual(
        t.div({ style: { color: undefined, fontWeight: 'bold' } }).toString(),
        '<div style="font-weight: bold"></div>',
      );
    });
    it('drops false values', () => {
      assert.strictEqual(
        t.div({ style: { color: false, fontWeight: 'bold' } }).toString(),
        '<div style="font-weight: bold"></div>',
      );
    });
    it('drops true values', () => {
      assert.strictEqual(
        t.div({ style: { color: true, fontWeight: 'bold' } }).toString(),
        '<div style="font-weight: bold"></div>',
      );
    });
    it('drops Infinity values', () => {
      assert.strictEqual(
        t.div({ style: { zIndex: Infinity, fontWeight: 'bold' } }).toString(),
        '<div style="font-weight: bold"></div>',
      );
    });
    it('drops -Infinity values', () => {
      assert.strictEqual(
        t.div({ style: { zIndex: -Infinity, fontWeight: 'bold' } }).toString(),
        '<div style="font-weight: bold"></div>',
      );
    });
    it('drops Symbol values without throwing', () => {
      assert.strictEqual(
        t.div({ style: { color: Symbol('red'), fontWeight: 'bold' } }).toString(),
        '<div style="font-weight: bold"></div>',
      );
    });
    it('drops object values without producing [object Object] in CSS', () => {
      assert.strictEqual(
        t.div({ style: { color: { r: 255 }, fontWeight: 'bold' } }).toString(),
        '<div style="font-weight: bold"></div>',
      );
    });
    it('drops array values without producing a,b in CSS', () => {
      assert.strictEqual(
        t.div({ style: { color: ['red', 'blue'], fontWeight: 'bold' } }).toString(),
        '<div style="font-weight: bold"></div>',
      );
    });
    it('shows Symbol clearly in validation error message rather than crashing', () => {
      const tt = new Kensington({ validationLevel: 'error' });
      assert.throws(
        () => tt.div({ style: { color: Symbol('red') } }).toString(),
        /Symbol\(red\)/,
      );
    });
    it('throws on true value when validationLevel is error', () => {
      const tt = new Kensington({ validationLevel: 'error' });
      assert.throws(() => tt.div({ style: { color: true, fontWeight: 'bold' } }).toString());
    });
    it('warns on true value when validationLevel is warn', () => {
      const expectedMessage = 'invalid attribute `style="color: true"` given for element `div`';
      let received;
      const logger = message => { received = message; };
      const tt = new Kensington({ validationLevel: 'warn', logger });
      assert.doesNotThrow(() => tt.div({ style: { color: true, fontWeight: 'bold' } }).toString());
      assert.ok(received.startsWith(`Error: ${expectedMessage}\n`));
    });
    it('does not throw on valid style object when validationLevel is error', () => {
      const tt = new Kensington({ validationLevel: 'error' });
      assert.doesNotThrow(() => tt.div({ style: { color: 'red', zIndex: 2 } }).toString());
    });
    it('drops empty string values', () => {
      assert.strictEqual(
        t.div({ style: { color: '', fontWeight: 'bold' } }).toString(),
        '<div style="font-weight: bold"></div>',
      );
    });
    it('drops empty string property names', () => {
      assert.strictEqual(
        t.div({ style: { '': 'red', color: 'blue' } }).toString(),
        '<div style="color: blue"></div>',
      );
    });
    it('drops whitespace-only property names', () => {
      assert.strictEqual(
        t.div({ style: { '  ': 'red', color: 'blue' } }).toString(),
        '<div style="color: blue"></div>',
      );
    });
    it('omits style attribute when all values are invalid', () => {
      assert.strictEqual(
        t.div({ style: { color: null, opacity: undefined } }).toString(),
        '<div></div>',
      );
    });
    it('omits style attribute for empty object', () => {
      assert.strictEqual(t.div({ style: {} }).toString(), '<div></div>');
    });
    it('still accepts a plain string', () => {
      assert.strictEqual(
        t.div({ style: 'color: red' }).toString(),
        '<div style="color: red"></div>',
      );
    });
    it('builds style in attribute array', () => {
      const result = attributesArrayFromObject({ style: { backgroundColor: 'red', zIndex: 2 } });
      assert.deepStrictEqual(result, [['style', 'background-color: red; z-index: 2']]);
    });
  });

  it('throws on invalid attribute name', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.throws(() => tt.div({ badAttribute: 'value' }));
  });
  it('throws on invalid attribute value', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.throws(() => tt.form({ method: 'delete' }).toString());
  });
  it('throws when id starts with a number', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.throws(() => tt.div({ id: '123-abc' }).toString());
  });
  it('builds attribute array from object', () => {
    const result = attributesArrayFromObject({
      id: 'a',
      dataName: 'b',
      data: { nestedAttr: 'c', nested: 'd', 'camel-case': 'e', deeply: { nested: { attr: 'f' } } },
      required: false,
      checked: true,
    });
    assert.strictEqual(
      JSON.stringify(result),
      '[["id","a"],["data-name","b"],["data-nested-attr","c"],["data-nested","d"],["data-camel-case","e"],["data-deeply-nested-attr","f"],["checked",""]]',
    );
  });

  describe('validation by type', () => {
    it('validates by function', () => {
      class Custom extends Kensington {
        customElement = this.createCustomTag('custom-element', { 'custom-attr': val => (val > 5) });
      }
      const tt = new Custom({ validationLevel: 'error' });
      assert.throws(() => tt.customElement({ customAttr: 4 }).toString());
      assert.doesNotThrow(() => tt.customElement({ customAttr: 6 }).toString());
    });
  });
});

// ─── argument validation ───────────────────────────────────────────────────

describe('argument validation', () => {
  it('allows content only', () => {
    assert.strictEqual(t.div('content').toString(), '<div>content</div>');
    assert.strictEqual(t.div(['content']).toString(), '<div>content</div>');
  });
  it('treats null-prototype object as attributes', () => {
    const attrs = Object.create(null);
    attrs.id = 'test';
    assert.strictEqual(t.div(attrs).toString(), '<div id="test"></div>');
  });
  it('treats null-prototype object as attributes with content', () => {
    const attrs = Object.create(null);
    attrs.id = 'test';
    assert.strictEqual(t.div(attrs, 'hello').toString(), '<div id="test">hello</div>');
  });
  it('treats object with own constructor property as attributes', () => {
    assert.strictEqual(t.div({ constructor: 'custom', id: 'x' }).toString(), '<div constructor="custom" id="x"></div>');
  });
  it('null-prototype object as an attribute value is omitted without crashing', () => {
    assert.strictEqual(t.div({ id: Object.create(null) }).toString(), '<div></div>');
  });
  it('null-prototype object as a nested attribute value is flattened without crashing', () => {
    const data = Object.create(null);
    data.toggle = 'collapse';
    assert.strictEqual(t.div({ data }).toString(), '<div data-toggle="collapse"></div>');
  });
  it('allows attributes only', () => {
    assert.strictEqual(t.div({ id: 'abc' }).toString(), '<div id="abc"></div>');
  });
  it('allows attributes and content', () => {
    assert.strictEqual(t.div({ id: 'abc' }, 'content').toString(), '<div id="abc">content</div>');
  });
  it('throws on two attribute objects', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.throws(() => tt.div({ class: 'something' }, { id: 'something' }).toString());
  });
  it('throws on two content arguments', () => {
    assert.throws(() => t.div('content', t.div('content')).toString());
  });
  it('throws when first arg is content and second arg is falsy (0)', () => {
    assert.throws(() => t.div('content', 0));
  });
  it('throws when first arg is content and second arg is false', () => {
    assert.throws(() => t.div('content', false));
  });
  it('throws when first arg is content and second arg is empty string', () => {
    assert.throws(() => t.div('content', ''));
  });
  it('throws on three arguments', () => {
    assert.throws(() => t.div({ id: 'something' }, t.div('content'), t.div('invalid argument')));
  });
  it('throws on three arguments when third arg is falsy (0)', () => {
    assert.throws(() => t.div({ id: 'something' }, 'content', 0));
  });
  it('throws on three arguments when third arg is false', () => {
    assert.throws(() => t.div({ id: 'something' }, 'content', false));
  });
  it('throws on invalid content type', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.throws(() => tt.div(new Date()).toString());
  });
  it('NaN attribute value triggers validation error', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.throws(() => tt.div({ tabindex: NaN }), /tabindex/);
  });
  it('Infinity attribute value triggers validation error', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.throws(() => tt.div({ tabindex: Infinity }), /tabindex/);
  });
  it('circular nested attribute object does not stack overflow', () => {
    const circ = { id: 'x' };
    circ.self = circ;
    assert.doesNotThrow(() => t.div(circ).toString());
  });
  it('same nested object reused in two positions renders both', () => {
    const shared = { toggle: 'collapse' };
    assert.strictEqual(
      t.div({ data: shared, aria: shared }).toString(),
      '<div data-toggle="collapse" aria-toggle="collapse"></div>',
    );
  });
  it('attribute with throwing getter is silently skipped', () => {
    const obj = Object.defineProperty({ id: 'x' }, 'bad', {
      get() { throw new Error('getter exploded'); },
      enumerable: true,
    });
    assert.strictEqual(t.div(obj).toString(), '<div id="x"></div>');
  });
  it('null-prototype object as style value renders without crashing', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    const style = Object.create(null);
    style.color = 'red';
    assert.strictEqual(tt.div({ id: 'x', style }).toString(), '<div id="x" style="color: red"></div>');
  });
  it('empty string attribute key is silently skipped', () => {
    assert.strictEqual(t.div({ '': 'val', id: 'x' }).toString(), '<div id="x"></div>');
  });
  it('whitespace-only attribute key is silently skipped', () => {
    assert.strictEqual(t.div({ '   ': 'val', id: 'x' }).toString(), '<div id="x"></div>');
  });
  it('NaN does not pass Number type validation in createCustomTag', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    const xEl = tt.createCustomTag('x-el', { count: Number });
    assert.throws(() => xEl({ count: NaN }), /count/);
  });
  it('Symbol as attribute value gives a validation error without crashing', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.throws(() => tt.div({ id: Symbol('x') }), /id="Symbol\(x\)"/);
  });
  it('Symbol on Number-typed attribute gives a validation error without crashing', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.throws(() => tt.div({ tabindex: Symbol('x') }), /tabindex/);
  });
  it('Symbol in createCustomTag Number attribute gives a validation error without crashing', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    const xEl = tt.createCustomTag('x-el', { count: Number });
    assert.throws(() => xEl({ count: Symbol('x') }), /count/);
  });
  it('style object with throwing getter renders without crashing', () => {
    const style = Object.defineProperty({}, 'color', {
      get() { throw new Error('getter exploded'); },
      enumerable: true,
    });
    assert.strictEqual(t.div({ style }).toString(), '<div></div>');
  });
  it('style object with throwing getter does not crash with validationLevel error', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    const style = Object.defineProperty({ fontSize: '12px' }, 'color', {
      get() { throw new Error('getter exploded'); },
      enumerable: true,
    });
    assert.strictEqual(tt.div({ style }).toString(), '<div style="font-size: 12px"></div>');
  });
  it('null-proto object as non-namespace attribute value gives a validation error without crashing', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    const nullProto = Object.create(null);
    assert.throws(() => tt.div({ id: nullProto }), /non-serializable/);
  });
  it('class array is valid when validationLevel is error', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.strictEqual(tt.div({ class: ['container', 'main'] }).toString(), '<div class="container main"></div>');
  });
  it('class array with Symbol items renders valid items without crashing', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.strictEqual(tt.div({ class: [Symbol('x'), 'foo'] }).toString(), '<div class="foo"></div>');
  });
  it('array error message shows Symbol values rather than null', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.throws(() => tt.div({ tabindex: [Symbol('x'), 'y'] }), /Symbol\(x\)/);
  });
  it('circular content array does not stack overflow', () => {
    const arr = ['a'];
    arr.push(arr);
    assert.doesNotThrow(() => t.div(arr).toString());
  });
  it('mutually referencing content arrays do not stack overflow', () => {
    // Exercises the cycle-detection path in collectContent. The seen Set is now allocated
    // lazily on the first nested array, so this verifies it materialises when needed.
    const a = ['a'];
    const b = ['b', a];
    a.push(b);
    assert.doesNotThrow(() => t.div(a).toString());
  });
  it('attribute objects with deeply nested data namespaces still flatten correctly', () => {
    // Exercises the lazy WeakSet in attributesArrayFromObject. The Set is now allocated
    // only on the first recursable attribute value, so this confirms it's still allocated
    // when the recursive path actually runs.
    assert.strictEqual(
      t.div({ data: { bs: { toggle: 'collapse', target: '#x' } } }).toString(),
      '<div data-bs-toggle="collapse" data-bs-target="#x"></div>',
    );
  });
});

// ─── constructor validation ────────────────────────────────────────────────

describe('constructor validation', () => {
  it('throws on invalid validationLevel', () => {
    assert.throws(
      () => new Kensington({ validationLevel: 'warning' }),
      /validationLevel must be/,
    );
  });
  it('throws on non-string validationLevel', () => {
    assert.throws(
      () => new Kensington({ validationLevel: 1 }),
      /validationLevel must be/,
    );
  });
  it('throws on negative indentationLevel', () => {
    assert.throws(
      () => new Kensington({ indentationLevel: -1 }),
      /indentationLevel must be/,
    );
  });
  it('throws on non-integer indentationLevel', () => {
    assert.throws(
      () => new Kensington({ indentationLevel: 2.5 }),
      /indentationLevel must be/,
    );
  });
  it('throws on non-number indentationLevel', () => {
    assert.throws(
      () => new Kensington({ indentationLevel: '2' }),
      /indentationLevel must be/,
    );
  });
  it('error message for Infinity indentationLevel shows Infinity not null', () => {
    assert.throws(
      () => new Kensington({ indentationLevel: Infinity }),
      /got: Infinity/,
    );
  });
  it('throws on non-function logger', () => {
    assert.throws(
      () => new Kensington({ logger: 'console.log' }),
      /logger must be a function/,
    );
  });
  it('throws on null logger', () => {
    assert.throws(
      () => new Kensington({ logger: null }),
      /logger must be a function/,
    );
  });
  it('accepts valid options without throwing', () => {
    assert.doesNotThrow(() => new Kensington({ validationLevel: 'warn', indentationLevel: 4, logger: () => {} }));
  });
  it('accepts undefined options', () => {
    assert.doesNotThrow(() => new Kensington(undefined).div('hi').toString());
  });
  it('treats null options same as no options', () => {
    assert.strictEqual(new Kensington(null).div('hi').toString(), '<div>hi</div>');
  });
});

// ─── createCustomTag validation ────────────────────────────────────────────

describe('createCustomTag validation', () => {
  it('throws on non-string tagName', () => {
    assert.throws(
      () => new Kensington().createCustomTag(42),
      /tagName must be a non-empty string/,
    );
  });
  it('throws on empty tagName', () => {
    assert.throws(
      () => new Kensington().createCustomTag(''),
      /tagName must be a non-empty string/,
    );
  });
  it('throws on null tagName', () => {
    assert.throws(
      () => new Kensington().createCustomTag(null),
      /tagName must be a non-empty string/,
    );
  });
  it('throws on null allowedAttributes', () => {
    assert.throws(
      () => new Kensington().createCustomTag('my-el', null),
      /allowedAttributes must be a plain object/,
    );
  });
  it('throws on array allowedAttributes', () => {
    assert.throws(
      () => new Kensington().createCustomTag('my-el', []),
      /allowedAttributes must be a plain object/,
    );
  });
  it('invalid type spec error message names the attribute not the type value', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.throws(
      () => tt.createCustomTag('x-el', { size: undefined }),
      /size/,
    );
  });
});

// ─── function attributes ───────────────────────────────────────────────────

describe('function attributes in toString()', () => {
  it('does not throw at tag creation for on* attributes with validationLevel error', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.doesNotThrow(() => tt.button({ onclick: () => {} }));
  });
  it('throws at toString for on* attributes with validationLevel error', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.throws(() => tt.button({ onclick: () => {} }).toString());
  });
  it('throws at tag creation for non-event attributes with validationLevel error', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.throws(() => tt.button({ class: () => {} }));
  });
  it('silently omits on* function attributes with validationLevel off', () => {
    assert.strictEqual(t.button({ onclick: () => {} }).toString(), '<button></button>');
  });
  it('warns and omits on* function attributes with validationLevel warn', () => {
    const messages = [];
    const tt = new Kensington({ validationLevel: 'warn', logger: m => messages.push(m) });
    const result = tt.button({ onclick: () => {} }).toString();
    assert.ok(messages.length > 0);
    assert.strictEqual(result, '<button></button>');
  });
  it('accepts a string value for on* attributes with validationLevel error', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.doesNotThrow(() => tt.button({ onclick: 'handleClick()' }).toString());
  });
  it('does not throw at tag creation for element-specific on* attributes with function value', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.doesNotThrow(() => tt.animate({ onbegin: () => {} }));
  });
  it('throws at toString for element-specific on* attributes with function value', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.throws(() => tt.animate({ onbegin: () => {} }).toString());
  });
  it('accepts a string value for element-specific on* attributes with validationLevel error', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.doesNotThrow(() => tt.animate({ onbegin: 'handleBegin()' }).toString());
  });
  it('silently omits function for non-event attribute in attributeArray (DOM path)', () => {
    const result = attributesArrayFromObject({ class: () => 'foo', onclick: () => {} });
    // class fn is omitted; onclick fn is kept for addEventListener wiring
    assert.ok(!result.some(([k]) => k === 'class'));
    assert.ok(result.some(([k]) => k === 'onclick'));
  });
});

// ─── on key ────────────────────────────────────────────────────────────────

describe('on key', () => {
  it('is silently omitted from toString() output', () => {
    assert.strictEqual(t.div({ on: { click: () => {} } }).toString(), '<div></div>');
  });
  it('accepts a plain object value at all validation levels', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.doesNotThrow(() => tt.div({ on: { click: () => {} } }));
  });
  it('accepts null value', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.doesNotThrow(() => tt.div({ on: null }));
  });
  it('warns when given a non-object value with validationLevel warn', () => {
    const messages = [];
    const tt = new Kensington({ validationLevel: 'warn', logger: m => messages.push(m) });
    tt.div({ on: 'click' });
    assert.ok(messages.some(m => m.includes('invalid attribute')));
  });
  it('throws when given a non-object value with validationLevel error', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.throws(() => tt.div({ on: 'click' }), /invalid attribute/);
  });
  it('throws when given an array value with validationLevel error', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.throws(() => tt.div({ on: ['click'] }), /invalid attribute/);
  });
});

// ─── prop key ──────────────────────────────────────────────────────────────

describe('prop key', () => {
  it('is silently omitted from toString() output', () => {
    assert.strictEqual(t.div({ prop: { id: 'foo' } }).toString(), '<div></div>');
  });
  it('accepts a plain object value at all validation levels', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.doesNotThrow(() => tt.div({ prop: { id: 'foo' } }));
  });
  it('accepts null value', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.doesNotThrow(() => tt.div({ prop: null }));
  });
  it('warns when given a non-object value with validationLevel warn', () => {
    const messages = [];
    const tt = new Kensington({ validationLevel: 'warn', logger: m => messages.push(m) });
    tt.div({ prop: 'foo' });
    assert.ok(messages.some(m => m.includes('invalid attribute')));
  });
  it('throws when given a non-object value with validationLevel error', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.throws(() => tt.div({ prop: 'foo' }), /invalid attribute/);
  });
  it('throws when given an array value with validationLevel error', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.throws(() => tt.div({ prop: ['id'] }), /invalid attribute/);
  });
});

describe('HTML attributes with an empty value', () => {
  const html = JSON.parse(fs.readFileSync(new URL('../../generate/fetched-data/html.json', import.meta.url), 'utf8'));
  const strict = new Kensington({ validationLevel: 'error' });

  it('accepts empty boolean attributes and enumerated alternatives in HTML and the DOM', () => {
    const dom = new JSDOM();
    const previousDocument = globalThis.document;
    globalThis.document = dom.window.document;
    try {
      for (const { attribute, elements, value, booleanPresence } of html.attributes) {
        const boolean = value[0]?.toLowerCase() === 'boolean attribute';
        if (!boolean && !booleanPresence && !value.includes('the empty string')) { continue; }
        for (const element of elements.flatMap(group => group.split(/\n\s*/))) {
          if (!element || element === 'form-associated custom elements') { continue; }
          const name = element === 'HTML elements' ? 'div' : element;
          const tag = strict[name]({ [attribute]: '' });
          assert.ok(tag.toString().startsWith(`<${name} ${attribute}>`), tag.toString());
          assert.equal(tag.toElement().getAttribute(attribute), '', attribute);
          if (boolean) {
            const named = strict[name]({ [attribute]: attribute });
            assert.ok(named.toString().startsWith(`<${name} ${attribute}="${attribute}">`), named.toString());
            assert.equal(named.toElement().getAttribute(attribute), attribute);
          }
          for (const flag of [true, false]) {
            const result = strict[name]({ [attribute]: flag });
            const parsed = JSDOM.fragment(result.toString()).firstChild;
            assert.equal(result.toElement().getAttribute(attribute), parsed.getAttribute(attribute), attribute);
          }
          for (const omitted of [null, undefined]) {
            const result = strict[name]({ [attribute]: omitted });
            assert.equal(result.toString(), strict[name]().toString(), attribute);
            assert.equal(result.toElement().hasAttribute(attribute), false, attribute);
          }
        }
      }
    } finally {
      if (previousDocument === undefined) { delete globalThis.document; }
      else { globalThis.document = previousDocument; }
      dom.window.close();
    }
  });

  it('preserves optional filenames and permissions alongside presence shorthand', () => {
    assert.equal(strict.a({ download: true }).toString(), '<a download></a>');
    assert.equal(strict.area({ download: false }).toString(), '<area>');
    assert.equal(strict.a({ download: 'data.csv' }).toString(), '<a download="data.csv"></a>');
    assert.equal(strict.iframe({ sandbox: true }).toString(), '<iframe sandbox></iframe>');
    assert.equal(strict.iframe({ sandbox: false }).toString(), '<iframe></iframe>');
    assert.equal(strict.iframe({ sandbox: 'allow-forms' }).toString(), '<iframe sandbox="allow-forms"></iframe>');
  });

  it('matches boolean attribute names case-insensitively without changing their spelling', () => {
    assert.equal(strict.input({ checked: 'ChEcKeD' }).toString(), '<input checked="ChEcKeD">');
    for (const disabled of ['checked', 'true', 'false', ' disabled', 'disabled ']) {
      assert.throws(() => strict.input({ disabled }), /invalid attribute/);
    }
  });

  it('enforces autocomplete rules for forms and individual controls', () => {
    const cases = [
      ['form', { autocomplete: false }, 'off', 'email'],
      ['input', { type: 'password', autocomplete: 'current-password' }, 'current-password', 'postal-code'],
      ['input', { autocomplete: 'work email' }, 'work email', 'home postal-code'],
      ['input', { type: 'checkbox', autocomplete: null }, null, true],
      ['select', { autocomplete: ' shipping country ' }, ' shipping country ', 'username webauthn'],
      ['textarea', { autocomplete: 'username webauthn' }, 'username webauthn', 'shipping'],
    ];
    const dom = new JSDOM();
    const previousDocument = globalThis.document;
    globalThis.document = dom.window.document;
    try {
      for (const [tag, attributes, value, invalid] of cases) {
        const valid = strict[tag](attributes);
        const parsed = JSDOM.fragment(valid.toString()).firstChild;
        assert.equal(parsed.getAttribute('autocomplete'), value);
        assert.equal(valid.toElement().getAttribute('autocomplete'), value);
        assert.throws(() => strict[tag]({ ...attributes, autocomplete: invalid }), /invalid attribute/);
        const permissive = t[tag]({ ...attributes, autocomplete: invalid });
        assert.equal(permissive.toElement().hasAttribute('autocomplete'), false);
        assert.doesNotMatch(permissive.toString(), /autocomplete/);
      }
    } finally {
      if (previousDocument === undefined) { delete globalThis.document; }
      else { globalThis.document = previousDocument; }
      dom.window.close();
    }
  });

  it('applies autocomplete diagnostics to the same attribute names as rendering', () => {
    const warnings = [];
    const warn = new Kensington({ validationLevel: 'warn', logger: warning => warnings.push(warning) });
    for (const attributes of [
      { type: 'hidden', Autocomplete: 'off' },
      { Type: 'hidden', autocomplete: false },
    ]) {
      assert.throws(() => strict.input(attributes), /invalid attribute/i);
      assert.equal(warn.input(attributes).toString(), '<input type="hidden">');
      assert.match(warnings.pop(), /autocomplete/i);
    }
    assert.equal(strict.input({ Type: 'password', Autocomplete: 'current-password' }).toString(),
      '<input type="password" autocomplete="current-password">');
  });

  it('accepts the generated vocabulary and ordered autofill details on hidden inputs', () => {
    const { fields, contactFields, addressContexts, contactContexts } = html.autofill;
    const examples = [
      ...fields, ...contactFields,
      ...addressContexts.map(context => `${context} postal-code`),
      ...contactContexts.flatMap(context => contactFields.map(field => `${context} ${field}`)),
      'section-order shipping postal-code', 'username webauthn', '  SECTION-X\tBilling  home EMAIL\nwebauthn ',
    ];
    for (const autocomplete of examples) {
      const input = strict.input({ type: 'hidden', autocomplete });
      assert.equal(input.toString(), `<input type="hidden" autocomplete="${autocomplete}">`);
    }
  });

  it('rejects invalid autocomplete details on hidden inputs in either attribute order', () => {
    const warnings = [];
    const warn = new Kensington({ validationLevel: 'warn', logger: message => warnings.push(message) });
    const invalid = [
      'on', 'off', 'OfF', ' ON ', 'section-home\toff', '', ' \t', 'foo', 'shipping', 'section-a',
      'home postal-code', 'email shipping', 'billing shipping email', 'email email', 'webauthn',
      'webauthn username', 'username webauthn webauthn', 'section-a section-b email', 'home\u00a0email',
    ];
    for (const autocomplete of invalid) {
      assert.throws(() => strict.input({ autocomplete, type: 'hidden' }), /invalid attribute/);
      assert.equal(t.input({ type: 'hidden', autocomplete }).toString(), '<input type="hidden">');
      assert.equal(warn.input({ autocomplete, type: 'hidden' }).toString(), '<input type="hidden">');
      assert.match(warnings.pop(), /autocomplete/);
    }
    assert.equal(strict.input({ autocomplete: 'off' }).toString(), '<input autocomplete="off">');
    const details = strict.input({ type: 'hidden', autocomplete: 'section-on email' });
    assert.equal(details.toString(), '<input type="hidden" autocomplete="section-on email">');
  });

  it('uses explicit on/off tokens except for hidden input autofill', () => {
    for (const flag of [true, false]) {
      const keyword = flag ? 'on' : 'off';
      for (const name of ['form', 'input', 'select', 'textarea']) {
        const tag = strict[name]({ autocomplete: flag, autocapitalize: flag });
        assert.ok(tag.toString().startsWith(`<${name} autocomplete="${keyword}" autocapitalize="${keyword}">`));
      }
      assert.throws(() => strict.input({ type: 'hidden', autocomplete: flag }), /invalid attribute/);
      assert.equal(t.input({ autocomplete: flag, type: 'hidden' }).toString(), '<input type="hidden">');
    }
    const hidden = strict.input({ type: 'hidden', autocomplete: 'email' });
    assert.equal(hidden.toString(), '<input type="hidden" autocomplete="email">');
    assert.throws(() => strict.form({ autocomplete: 'email' }), /invalid attribute/);
  });

  it('uses presence for flags and explicit keywords for opposing states', () => {
    assert.equal(strict.div({ hidden: true }).toString(), '<div hidden></div>');
    assert.equal(strict.div({ hidden: false }).toString(), '<div></div>');
    assert.equal(strict.div({ hidden: 'until-found' }).toString(), '<div hidden="until-found"></div>');
    assert.equal(strict.div({ popover: true, autocorrect: false }).toString(), '<div popover autocorrect="off"></div>');
    assert.equal(strict.div({ popover: false, autocorrect: true }).toString(), '<div autocorrect="on"></div>');
    const video = strict.video({ crossorigin: true, preload: false });
    assert.equal(video.toString(), '<video crossorigin preload="none"></video>');
    assert.equal(strict.video({ crossorigin: false, preload: true }).toString(), '<video preload="auto"></video>');
    for (const hidden of ['true', 'false']) {
      assert.throws(() => strict.div({ hidden }), /invalid attribute/);
    }
    assert.throws(() => strict.div({ draggable: '' }), /invalid attribute/);
    assert.throws(() => strict.input({ checked: 'false' }), /invalid attribute/);
  });
});

describe('ARIA attributes and boolean tokens', () => {
  it('recognizes the WAI-ARIA 1.2 list on HTML, SVG, MathML, and custom tags', () => {
    const ariaData = new URL('../../generate/fetched-data/aria.json', import.meta.url);
    const specs = JSON.parse(fs.readFileSync(ariaData, 'utf8'));
    const tt = new Kensington({ validationLevel: 'error' });
    const custom = tt.createCustomTag('my-button', { kind: String });
    assert.strictEqual(specs.length, 48);
    assert.strictEqual(new Set(specs.map(({ attribute }) => attribute)).size, specs.length);
    for (const { attribute } of specs) {
      for (const create of [tt.button, tt.circle, tt.mfrac, custom]) {
        assert.match(create({ [attribute]: 'value' }).toString(), new RegExp(`${attribute}="value"`));
      }
    }
  });

  it('validates both direct and expanded names', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.throws(() => tt.button({ ariaLabl: 'Close' }), /ariaLabl/);
    assert.throws(() => tt.button({ 'aria-labl': 'Close' }), /aria-labl/);
    assert.throws(() => tt.button({ aria: { label: { extra: 'Close' } } }).toString(), /aria-label-extra/);
    assert.throws(() => tt.button({ aria: { on: 'Close' } }).attributeArray(), /aria-on/);
  });

  it('supports individual and prefix extensions and checks explicit validators', () => {
    const tt = new Kensington({
      validationLevel: 'error',
      additionalGlobalAttributes: { ariaDescription: String, ariaPressed: ['false'] },
    });
    const expected = '<button aria-description="Help" aria-pressed="false"></button>';
    assert.strictEqual(tt.button({ ariaDescription: 'Help', ariaPressed: false }).toString(), expected);
    assert.strictEqual(tt.button({ aria: { description: 'Help', pressed: false } }).toString(), expected);
    assert.throws(() => tt.button({ ariaPressed: true }), /ariaPressed/);
    assert.throws(() => tt.button({ aria: { pressed: true } }).toString(), /aria-pressed/);

    const open = new Kensington({ validationLevel: 'error', additionalNamespaces: 'aria' });
    assert.strictEqual(
      open.button({ aria: { description: 'Help' } }).toString(),
      '<button aria-description="Help"></button>',
    );
  });

  it('warns on unknown names and omits validation when disabled', () => {
    const messages = [];
    const tt = new Kensington({ validationLevel: 'warn', logger: message => messages.push(message) });
    const options = { ariaLabl: 'Close', aria: { descriptionby: 'hint' } };
    const expected = '<button aria-labl="Close" aria-descriptionby="hint"></button>';
    assert.strictEqual(tt.button(options).toString(), expected);
    assert.strictEqual(t.button(options).toString(), expected);
    assert.strictEqual(messages.filter(message => message.includes('not allowed')).length, 2);
  });

  it('ships the ARIA name table only in the full build', () => {
    const full = fs.readFileSync(new URL('../../dist/kensington.min.js', import.meta.url), 'utf8');
    const slim = fs.readFileSync(new URL('../../dist/kensington.slim.min.js', import.meta.url), 'utf8');
    assert.match(full, /aria-activedescendant/);
    assert.doesNotMatch(slim, /aria-activedescendant/);
  });

  it('serializes boolean tokens with validation enabled', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    const input = tt.input({
      ariaChecked: true, aria: { pressed: false }, draggable: true, translate: false, checked: true,
    });
    assert.strictEqual(
      input.toString(),
      '<input aria-checked="true" aria-pressed="false" draggable="true" translate="no" checked>',
    );
  });
});

// ─── namespaces ────────────────────────────────────────────────────────────

describe('namespaces', () => {
  it('allows extra attribute namespaces', () => {
    const tt = new Kensington({ validationLevel: 'error', additionalNamespaces: 'htmx' });
    assert.strictEqual(tt.div({ htmxTitle: 'abc' }).toString(), '<div htmx-title="abc"></div>');
  });
  it('does not crash when attribute name has no leading lowercase chars', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.throws(() => tt.div({ ABC: 'value' }), /not allowed/);
  });
  it('accepts the union of HTML, SVG, and MathML attributes on contextual tags', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.doesNotThrow(() => tt.title({ fill: 'red', 'xml:space': 'preserve' }).toString());
    assert.doesNotThrow(() => tt.a({ href: '#target', requiredExtensions: 'svg' }).toString());
    assert.doesNotThrow(() => tt.math(
      tt.a({ href: '#math-target', mathcolor: 'red', displaystyle: 'true' }, tt.mi('x')),
    ).toString());
    assert.doesNotThrow(() => tt.script({ href: '/app.js' }).toString());
    assert.doesNotThrow(() => tt.style({ type: 'text/css' }).toString());
  });
  it('preserves element-specific validators when factory defaults are added', () => {
    assert.deepStrictEqual(scriptAttributes['xml:space'], ['preserve']);

    const tt = new Kensington({ validationLevel: 'error' });
    assert.doesNotThrow(() => tt.svg(tt.script({ 'xml:space': 'preserve' }, 'void 0')).toString());
    assert.throws(() => tt.script({ 'xml:space': 'default' }, 'void 0'), /invalid attribute.*xml:space/);
    assert.doesNotThrow(() => tt.svg(tt.g({ 'xml:space': 'default' })).toString());

    const numericTitle = tt.createContentTag('numeric-title', { title: Number });
    assert.doesNotThrow(() => numericTitle({ title: 1 }).toString());
    assert.throws(() => numericTitle({ title: 'one' }), /invalid attribute.*title/);
  });
  it('keeps public SVG element maps complete with isolated array validators', () => {
    assert.strictEqual(aAttributes.id, svgGlobalAttributes.id);
    assert.notStrictEqual(aAttributes.onclick, globalEvents.onclick);
    assert.deepStrictEqual(aAttributes.onclick, globalEvents.onclick);
    assert.notStrictEqual(aAttributes.onshow, svgGlobalEvents.onshow);
    assert.deepStrictEqual(aAttributes.onshow, svgGlobalEvents.onshow);
    assert.strictEqual(aAttributes.requiredExtensions, svgConditionalAttributes.requiredExtensions);
    assert.strictEqual(aAttributes['xlink:href'], svgXLinkAttributes['xlink:href']);

    const tt = new Kensington({ validationLevel: 'error' });
    const chartRect = tt.createCustomTag('chart-rect', rectAttributes);
    assert.doesNotThrow(() => chartRect({
      'xml:space': 'preserve',
      onclick: 'click()',
      ondragexit: 'dragExit()',
      onshow: 'show()',
    }).toString());

    assert.strictEqual(Object.hasOwn(rectAttributes, 'xlink:href'), false);
    assert.strictEqual(Object.hasOwn(defsAttributes, 'requiredExtensions'), false);
  });
  it('isolates mutations to array validators in one public element map', () => {
    assert.notStrictEqual(rectAttributes.onclick, globalEvents.onclick);
    assert.notStrictEqual(rectAttributes.onclick, circleAttributes.onclick);
    assert.notStrictEqual(rectAttributes['xml:space'], svgGlobalAttributes['xml:space']);
    assert.notStrictEqual(rectAttributes['xml:space'], circleAttributes['xml:space']);

    const originalOnclickLength = rectAttributes.onclick.length;
    const originalXmlSpaceLength = rectAttributes['xml:space'].length;
    try {
      rectAttributes.onclick.push(Boolean);
      rectAttributes['xml:space'].push('rect-only');

      assert.deepStrictEqual(globalEvents.onclick, [String, Function]);
      assert.strictEqual(circleAttributes.onclick.includes(Boolean), false);
      assert.deepStrictEqual(svgGlobalAttributes['xml:space'], ['default', 'preserve']);
      assert.strictEqual(circleAttributes['xml:space'].includes('rect-only'), false);

      const tt = new Kensington({ validationLevel: 'error' });
      assert.doesNotThrow(() => tt.rect({ onclick: true, 'xml:space': 'rect-only' }).toString());
      assert.throws(() => tt.circle({ onclick: true }), /invalid attribute.*onclick/);
      assert.throws(() => tt.circle({ 'xml:space': 'rect-only' }), /invalid attribute.*xml:space/);
      assert.throws(() => tt.div({ onclick: true }), /invalid attribute.*onclick/);
    } finally {
      rectAttributes.onclick.length = originalOnclickLength;
      rectAttributes['xml:space'].length = originalXmlSpaceLength;
    }
  });
  it('merges SVG globals while keeping conditional and XLink groups element-specific', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.doesNotThrow(() => tt.feBlend({ 'xml:space': 'preserve', onshow: 'show()' }).toString());
    assert.doesNotThrow(() => tt.rect({ requiredExtensions: 'svg' }).toString());
    assert.doesNotThrow(() => tt.use({ 'xlink:href': '#shape' }).toString());
    assert.throws(() => tt.defs({ requiredExtensions: 'svg' }).toString(), /not allowed/);
    assert.throws(() => tt.rect({ 'xlink:href': '#shape' }).toString(), /not allowed/);
  });
  it('preserves SVG animation fill validators over the shared presentation validator', () => {
    const expected = ['remove', 'freeze'];
    for (const attributes of [
      animateAttributes,
      animateMotionAttributes,
      animateTransformAttributes,
      setAttributes,
    ]) {
      assert.deepStrictEqual(attributes.fill, expected);
    }

    const tt = new Kensington({ validationLevel: 'error' });
    for (const method of ['animate', 'animateMotion', 'animateTransform', 'set']) {
      assert.doesNotThrow(() => tt[method]({ fill: 'remove' }).toString());
      assert.doesNotThrow(() => tt[method]({ fill: 'freeze' }).toString());
      assert.throws(() => tt[method]({ fill: 'bogus' }), /invalid attribute.*fill/);
    }
    assert.doesNotThrow(() => tt.circle({ fill: 'red' }).toString());
  });
  it('allows contextual tags in nested HTML and SVG trees', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.doesNotThrow(() => tt.head(tt.title('HTML title')).toString());
    assert.doesNotThrow(() => tt.svg(tt.g(tt.title('SVG title'))).toString());
    assert.doesNotThrow(() => tt.svg(tt.a({ href: '#target' }, tt.circle())).toString());
    assert.doesNotThrow(() => tt.svg(tt.foreignObject(tt.title('HTML title'))).toString());
  });
  it('throws on unsupported namespace transitions at error level', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    assert.throws(() => tt.div(tt.circle()).toString(), /namespace mismatch.*circle.*HTML/);
    assert.throws(() => tt.svg(tt.foreignObject(tt.circle())).toString(), /namespace mismatch.*circle.*HTML/);
    assert.throws(() => tt.math(tt.title('not MathML')).toString(), /namespace mismatch.*title.*MathML/);
    assert.throws(() => tt.svg(tt.math(tt.mi('x'))).toString(), /namespace mismatch.*math.*SVG/);
    assert.throws(() => tt.math(tt.svg(tt.circle())).toString(), /namespace mismatch.*svg.*MathML/);
  });
  it('warns and preserves intrinsic namespaces for unsupported transitions', () => {
    const messages = [];
    const tt = new Kensington({ validationLevel: 'warn', logger: message => messages.push(message) });
    assert.match(tt.div(tt.circle()).toString(), /<circle><\/circle>/);
    assert.ok(messages.some(message => /namespace mismatch.*circle.*HTML/.test(message)));

    const dom = new JSDOM('<!doctype html>');
    const previousDocument = globalThis.document;
    globalThis.document = dom.window.document;
    try {
      const tree = tt.div([
        tt.svg(tt.div({ id: 'html-div' }, 'x')),
        tt.svg(tt.math({ id: 'math-in-svg' }, tt.mi('x'))),
        tt.math(tt.svg({ id: 'svg-in-math' }, tt.circle())),
      ]).toElement();
      assert.strictEqual(tree.querySelector('#html-div').namespaceURI, 'http://www.w3.org/1999/xhtml');
      assert.strictEqual(tree.querySelector('#math-in-svg').namespaceURI, 'http://www.w3.org/1998/Math/MathML');
      assert.strictEqual(tree.querySelector('#svg-in-math').namespaceURI, 'http://www.w3.org/2000/svg');
    } finally {
      if (previousDocument === undefined) {
        delete globalThis.document;
      } else {
        globalThis.document = previousDocument;
      }
      dom.window.close();
    }
  });
  it('handles MathML text and annotation HTML integration points', () => {
    const tt = new Kensington({ validationLevel: 'error' });
    const mglyph = tt.createMathTag('mglyph');
    assert.doesNotThrow(() => tt.math(tt.mtext(tt.span('HTML phrasing content'))).toString());
    assert.doesNotThrow(() => tt.math(tt.mtext(mglyph())).toString());
    assert.doesNotThrow(() => {
      tt.math(tt.annotationXml({ encoding: 'text/html' }, tt.div('HTML flow content'))).toString();
    });
    assert.doesNotThrow(() => {
      tt.math(tt.annotationXml(tt.svg(tt.circle()))).toString();
    });
  });
  it('treats an unreadable annotation-xml encoding attribute as absent', () => {
    const attributes = Object.defineProperty({}, 'encoding', {
      enumerable: true,
      get() { throw new Error('encoding getter exploded'); },
    });
    const tag = t.math(t.annotationXml(attributes, t.mi({ id: 'unreadable-encoding-child' }, 'x')));
    assert.doesNotMatch(tag.toString(), /encoding=/);

    const dom = new JSDOM('<!doctype html>');
    const previousDocument = globalThis.document;
    globalThis.document = dom.window.document;
    try {
      const child = tag.toElement().querySelector('#unreadable-encoding-child');
      assert.strictEqual(child.namespaceURI, 'http://www.w3.org/1998/Math/MathML');
    } finally {
      if (previousDocument === undefined) {
        delete globalThis.document;
      } else {
        globalThis.document = previousDocument;
      }
      dom.window.close();
    }
  });
  it('keeps live DOM and parsed-string namespaces aligned for valid namespace trees', () => {
    const dom = new JSDOM('<!doctype html>');
    const previousDocument = globalThis.document;
    globalThis.document = dom.window.document;
    try {
      const tag = t.div([
        t.svg([
          t.title({ id: 'svg-title-parity' }, 'SVG title'),
          t.foreignObject(t.div({ id: 'foreign-div-parity' }, 'HTML content')),
        ]),
        t.math([
          t.mtext(t.span({ id: 'math-text-parity' }, 'HTML phrasing content')),
          t.annotationXml(t.svg({ id: 'annotation-svg-parity' }, t.circle())),
        ]),
      ]);
      const live = tag.toElement();
      const template = document.createElement('template');
      template.innerHTML = tag.toString();
      for (const id of [
        'svg-title-parity',
        'foreign-div-parity',
        'math-text-parity',
        'annotation-svg-parity',
      ]) {
        assert.strictEqual(
          live.querySelector(`#${id}`).namespaceURI,
          template.content.querySelector(`#${id}`).namespaceURI,
        );
      }
    } finally {
      if (previousDocument === undefined) {
        delete globalThis.document;
      } else {
        globalThis.document = previousDocument;
      }
      dom.window.close();
    }
  });
  it('parses literal fragments in their actual HTML, SVG, and MathML parent contexts', () => {
    const dom = new JSDOM('<!doctype html>');
    const previousDocument = globalThis.document;
    globalThis.document = dom.window.document;
    try {
      const tag = t.div([
        t.svg([
          t.literal('<circle id="literal-svg-circle"></circle><text id="literal-svg-text">x</text>'),
          t.foreignObject(t.literal('<section id="literal-svg-html">HTML</section>')),
        ]),
        t.math([
          t.unsafeLiteral('<mrow id="literal-math-row"><mi id="literal-math-mi">x</mi></mrow>'),
          t.mtext(t.literal('<span id="literal-math-html">HTML</span>')),
          t.annotationXml(
            { encoding: 'text/html' },
            t.literal('<section id="literal-annotation-html">HTML</section>'),
          ),
          t.annotationXml(t.literal(
            '<svg id="literal-annotation-svg"><circle id="literal-annotation-circle"></circle></svg>',
          )),
        ]),
      ]);
      const live = tag.toElement();
      const template = document.createElement('template');
      template.innerHTML = tag.toString();
      for (const id of [
        'literal-svg-circle',
        'literal-svg-text',
        'literal-svg-html',
        'literal-math-row',
        'literal-math-mi',
        'literal-math-html',
        'literal-annotation-html',
        'literal-annotation-svg',
        'literal-annotation-circle',
      ]) {
        const liveNode = live.querySelector(`#${id}`);
        const parsedNode = template.content.querySelector(`#${id}`);
        assert.ok(liveNode, `missing live #${id}`);
        assert.ok(parsedNode, `missing parsed #${id}`);
        assert.strictEqual(liveNode.namespaceURI, parsedNode.namespaceURI, `namespace mismatch for #${id}`);
      }
      assert.strictEqual(live.querySelector('#literal-svg-circle').namespaceURI, 'http://www.w3.org/2000/svg');
      assert.strictEqual(live.querySelector('#literal-svg-html').namespaceURI, 'http://www.w3.org/1999/xhtml');
      assert.strictEqual(live.querySelector('#literal-math-mi').namespaceURI, 'http://www.w3.org/1998/Math/MathML');
      assert.strictEqual(live.querySelector('#literal-math-html').namespaceURI, 'http://www.w3.org/1999/xhtml');
      assert.strictEqual(live.querySelector('#literal-annotation-html').namespaceURI, 'http://www.w3.org/1999/xhtml');
      assert.strictEqual(live.querySelector('#literal-annotation-circle').namespaceURI, 'http://www.w3.org/2000/svg');
    } finally {
      if (previousDocument === undefined) {
        delete globalThis.document;
      } else {
        globalThis.document = previousDocument;
      }
      dom.window.close();
    }
  });
  it('parses standalone literal fragments with an HTML contextual range', () => {
    const dom = new JSDOM('<!doctype html>');
    const previousDocument = globalThis.document;
    globalThis.document = dom.window.document;
    const originalCreateRange = dom.window.Document.prototype.createRange;
    let rangeCalls = 0;
    dom.window.Document.prototype.createRange = function createRange() {
      rangeCalls += 1;
      return originalCreateRange.call(this);
    };
    try {
      const fragment = t.literal('<span id="standalone-literal">x</span>').toElement();
      assert.strictEqual(rangeCalls, 1);
      assert.strictEqual(fragment.nodeType, dom.window.Node.DOCUMENT_FRAGMENT_NODE);
      assert.strictEqual(
        fragment.querySelector('#standalone-literal').namespaceURI,
        'http://www.w3.org/1999/xhtml',
      );
    } finally {
      dom.window.Document.prototype.createRange = originalCreateRange;
      if (previousDocument === undefined) {
        delete globalThis.document;
      } else {
        globalThis.document = previousDocument;
      }
      dom.window.close();
    }
  });
  it('reuses a contextual literal range within one parent but not across parents', () => {
    const dom = new JSDOM('<!doctype html>');
    const previousDocument = globalThis.document;
    globalThis.document = dom.window.document;
    const originalCreateRange = dom.window.Document.prototype.createRange;
    let rangeCalls = 0;
    dom.window.Document.prototype.createRange = function createRange() {
      rangeCalls += 1;
      return originalCreateRange.call(this);
    };
    try {
      const live = t.div([
        t.literal('<span id="range-html-a"></span>'),
        t.em({ id: 'range-html-middle' }),
        t.literal('<span id="range-html-b"></span>'),
        t.svg([
          t.literal('<circle id="range-svg-a"></circle>'),
          t.g({ id: 'range-svg-middle' }),
          t.literal('<circle id="range-svg-b"></circle>'),
        ]),
        t.section([
          t.literal('<i id="range-section-a-1"></i>'),
          t.literal('<i id="range-section-a-2"></i>'),
        ]),
        t.section([
          t.literal('<i id="range-section-b-1"></i>'),
          t.literal('<i id="range-section-b-2"></i>'),
        ]),
      ]).toElement();

      assert.strictEqual(rangeCalls, 4);
      assert.deepStrictEqual(
        Array.from(live.children, child => child.id || child.localName),
        ['range-html-a', 'range-html-middle', 'range-html-b', 'svg', 'section', 'section'],
      );
      assert.deepStrictEqual(
        Array.from(live.querySelector('svg').children, child => child.id),
        ['range-svg-a', 'range-svg-middle', 'range-svg-b'],
      );
      assert.strictEqual(live.querySelector('#range-html-a').namespaceURI, 'http://www.w3.org/1999/xhtml');
      assert.strictEqual(live.querySelector('#range-svg-a').namespaceURI, 'http://www.w3.org/2000/svg');
    } finally {
      dom.window.Document.prototype.createRange = originalCreateRange;
      if (previousDocument === undefined) {
        delete globalThis.document;
      } else {
        globalThis.document = previousDocument;
      }
      dom.window.close();
    }
  });
  it('assigns standard namespace URIs to namespaced DOM attributes', () => {
    const dom = new JSDOM('<!doctype html>');
    const previousDocument = globalThis.document;
    globalThis.document = dom.window.document;
    try {
      const svg = t.svg({
        xmlns: 'http://www.w3.org/2000/svg',
        'xmlns:xlink': 'http://www.w3.org/1999/xlink',
      }, t.use({
        'xlink:href': '#shape',
        'xml:space': 'preserve',
      })).toElement();
      const use = svg.firstElementChild;
      assert.strictEqual(svg.getAttributeNode('xmlns').namespaceURI, 'http://www.w3.org/2000/xmlns/');
      assert.strictEqual(svg.getAttributeNode('xmlns:xlink').namespaceURI, 'http://www.w3.org/2000/xmlns/');
      assert.strictEqual(use.getAttributeNode('xlink:href').namespaceURI, 'http://www.w3.org/1999/xlink');
      assert.strictEqual(use.getAttributeNode('xml:space').namespaceURI, 'http://www.w3.org/XML/1998/namespace');
      assert.strictEqual(use.getAttributeNS('http://www.w3.org/1999/xlink', 'href'), '#shape');
    } finally {
      if (previousDocument === undefined) {
        delete globalThis.document;
      } else {
        globalThis.document = previousDocument;
      }
      dom.window.close();
    }
  });
});

// ─── additionalGlobalAttributes ────────────────────────────────────────────

describe('additionalGlobalAttributes', () => {
  it('allows a new attribute on any element', () => {
    const tt = new Kensington({ validationLevel: 'error', additionalGlobalAttributes: { popover: String } });
    assert.strictEqual(tt.div({ popover: 'auto' }).toString(), '<div popover="auto"></div>');
    assert.strictEqual(tt.button({ popover: 'manual' }).toString(), '<button popover="manual"></button>');
  });
  it('validates the attribute value against the provided type', () => {
    const tt = new Kensington({
      validationLevel: 'error',
      additionalGlobalAttributes: { enterkeyhint: ['enter', 'done'] },
    });
    assert.doesNotThrow(() => tt.input({ enterkeyhint: 'enter' }));
    assert.throws(() => tt.input({ enterkeyhint: 'invalid' }), /invalid attribute/);
  });
  it('normalizes camelCase keys to kebab-case', () => {
    const tt = new Kensington({ validationLevel: 'error', additionalGlobalAttributes: { myAttr: String } });
    assert.strictEqual(tt.div({ myAttr: 'val' }).toString(), '<div my-attr="val"></div>');
  });
  it('throws on non-object additionalGlobalAttributes', () => {
    assert.throws(
      () => new Kensington({ additionalGlobalAttributes: 'bad' }),
      /additionalGlobalAttributes must be a plain object/,
    );
  });
  it('throws on array additionalGlobalAttributes', () => {
    assert.throws(
      () => new Kensington({ additionalGlobalAttributes: [] }),
      /additionalGlobalAttributes must be a plain object/,
    );
  });
});

// ─── custom tags ───────────────────────────────────────────────────────────

describe('custom tags', () => {
  it('uses explicit custom validators before HTML boolean shorthand', () => {
    const engine = new Kensington({ validationLevel: 'error' });
    const custom = engine.createCustomTag('custom-player', {
      preload: Boolean,
      autocorrect: value => typeof value === 'boolean',
      autocomplete: 'off',
    });
    assert.equal(custom({ preload: false, autocorrect: true, translate: false }).toString(),
      '<custom-player autocorrect translate="no"></custom-player>');
    assert.equal(custom({ preload: true }).toString(), '<custom-player preload></custom-player>');
    assert.throws(() => custom({ autocomplete: false }), /invalid attribute/);
    assert.throws(() => custom({ autocorrect: 'on' }), /invalid attribute/);
    assert.equal(custom({ autocomplete: 'off' }).toString(), '<custom-player autocomplete="off"></custom-player>');
    const customInput = engine.createCustomTag('input', { autocomplete: 'manual' });
    assert.equal(customInput({ autocomplete: 'manual' }).toString(), '<input autocomplete="manual"></input>');
    assert.equal(engine.video({ preload: false }).toString(), '<video preload="none"></video>');
  });

  it('creates a custom tag', () => {
    class Custom extends Kensington {
      customElement = this.createCustomTag('custom-element');
    }
    const tt = new Custom({ validationLevel: 'error' });
    assert.strictEqual(tt.customElement().toString(), '<custom-element></custom-element>');
  });
  it('validates attribute type', () => {
    class CustomBad extends Kensington {
      customElement = this.createCustomTag('custom-element', { date: null });
    }
    class CustomGood extends Kensington {
      customElement = this.createCustomTag('custom-element', { date: String });
    }
    assert.throws(() => { new CustomBad({ validationLevel: 'error' }); });
    assert.doesNotThrow(() => {
      const tt = new CustomGood({ validationLevel: 'error' });
      tt.customElement({ date: 'some date' });
    });
  });
  it('validates hyphenated attribute names', () => {
    class Custom extends Kensington {
      customElement = this.createCustomTag('custom-element', { hyphenatedAttribute: String });
    }
    const tt = new Custom({ validationLevel: 'error' });
    const expected = '<custom-element hyphenated-attribute="something"></custom-element>';
    assert.strictEqual(tt.customElement({ hyphenatedAttribute: 'something' }).toString(), expected);
    assert.strictEqual(tt.customElement({ 'hyphenated-attribute': 'something' }).toString(), expected);
  });
  it('validates array of allowed values', () => {
    class Custom extends Kensington {
      customElement = this.createCustomTag('custom-element', { customAttr: [Number, 'a string'] });
    }
    const tt = new Custom({ validationLevel: 'error' });
    assert.doesNotThrow(() => tt.customElement({ customAttr: 4 }).toString());
    assert.doesNotThrow(() => tt.customElement({ customAttr: 'a string' }).toString());
    assert.throws(() => tt.customElement({ customAttr: 'some other string' }).toString());
  });
  it('accepts a function as a custom validator', () => {
    class Custom extends Kensington {
      customElement = this.createCustomTag('custom-element', {
        score: v => typeof v === 'number' && v >= 0 && v <= 100,
      });
    }
    const tt = new Custom({ validationLevel: 'error' });
    assert.doesNotThrow(() => tt.customElement({ score: 42 }).toString());
    assert.throws(() => tt.customElement({ score: 101 }).toString());
    assert.throws(() => tt.customElement({ score: 'high' }).toString());
  });
  it('accepts a string literal as a direct attribute type', () => {
    class Custom extends Kensington {
      customElement = this.createCustomTag('custom-element', { type: 'primary' });
    }
    const tt = new Custom({ validationLevel: 'error' });
    assert.doesNotThrow(() => tt.customElement({ type: 'primary' }).toString());
    assert.throws(() => tt.customElement({ type: 'secondary' }).toString());
  });
});

// ─── other ─────────────────────────────────────────────────────────────────

describe('other', () => {
  it('destructure tags from instance', () => {
    const { div } = t;
    assert.strictEqual(div().toString(), '<div></div>');
  });
  it('default indentation level', () => {
    assert.strictEqual(t.div(t.div(t.div())).toString(), '<div>\n  <div>\n    <div></div>\n  </div>\n</div>');
  });
  it('custom indentation level', () => {
    const tt = new Kensington({ indentationLevel: 4 });
    assert.strictEqual(tt.div(tt.span('hi')).toString(), '<div>\n    <span>hi</span>\n</div>');
  });
  it('indentation level 0 disables indentation', () => {
    const tt = new Kensington({ indentationLevel: 0 });
    assert.strictEqual(tt.div(tt.span('hi')).toString(), '<div>\n<span>hi</span>\n</div>');
  });
  it('string interpolation calls toString implicitly', () => {
    assert.strictEqual(`${t.div('hi')}`, '<div>hi</div>');
  });
  it('toElement throws with helpful message in non-browser environment', () => {
    assert.throws(() => t.div().toElement(), { message: 'toElement only supported in browser' });
  });
  it('literal().toElement() throws with helpful message in non-browser environment', () => {
    assert.throws(() => t.literal('<p>hi</p>').toElement(), { message: 'toElement only supported in browser' });
  });
  it('inlineComment().toElement() throws with helpful message in non-browser environment', () => {
    assert.throws(() => t.inlineComment('test').toElement(), { message: 'toElement only supported in browser' });
  });
  it('warn validation level calls logger with message and stack', () => {
    const errorMessage = 'invalid attribute `id="123-abc"` given for element `div`';
    let received;
    const logger = message => { received = message; };
    const tt = new Kensington({ validationLevel: 'warn', logger });
    assert.doesNotThrow(() => tt.div({ id: '123-abc' }).toString());
    assert.ok(received.startsWith(`Error: ${errorMessage}\n`));
  });
});

// ─── slim build ───────────────────────────────────────────────────────────

describe('slim build', () => {
  // Cache the loaded module across tests so we don't re-import the bundled file every time.
  let SlimKensington;
  let tt;
  before(async () => {
    ({ default: SlimKensington } = await import('../../dist/kensington.slim.js'));
    tt = new SlimKensington();
  });

  // ─── constructor ──────────────────────────────────────────────────────

  describe('constructor', () => {
    it('throws when validationLevel is not off', () => {
      const expected = 'The slim build does not include attribute data. '
        + "Set validationLevel: 'off' or use the full build.";
      assert.throws(
        () => new SlimKensington({ validationLevel: 'warn' }),
        { message: expected },
      );
      assert.throws(() => new SlimKensington({ validationLevel: 'error' }));
    });
    it('does not throw when validationLevel is off', () => {
      assert.doesNotThrow(() => new SlimKensington({ validationLevel: 'off' }));
    });
    it('defaults validationLevel to off', () => {
      assert.doesNotThrow(() => new SlimKensington());
      assert.strictEqual(new SlimKensington().validationLevel, 'off');
    });
    it('validates additionalGlobalAttributes', () => {
      assert.throws(() => new SlimKensington({ additionalGlobalAttributes: 'bad' }));
      assert.throws(() => new SlimKensington({ additionalGlobalAttributes: [] }));
      assert.doesNotThrow(() => new SlimKensington({ additionalGlobalAttributes: {} }));
    });
    it('validates indentationLevel', () => {
      assert.throws(() => new SlimKensington({ indentationLevel: -1 }));
      assert.throws(() => new SlimKensington({ indentationLevel: 'two' }));
      assert.doesNotThrow(() => new SlimKensington({ indentationLevel: 0 }));
      assert.doesNotThrow(() => new SlimKensington({ indentationLevel: 4 }));
    });
    it('validates logger', () => {
      assert.throws(() => new SlimKensington({ logger: 'not a fn' }));
      assert.doesNotThrow(() => new SlimKensington({ logger: () => {} }));
    });
    it('accepts additionalNamespaces', () => {
      const k = new SlimKensington({ additionalNamespaces: ['hx'] });
      assert.deepStrictEqual(k.namespaces, ['data', 'hx']);
    });
  });

  // ─── Proxy tag dispatch ────────────────────────────────────────────────

  describe('Proxy dispatch', () => {
    it('dispatches HTML content tags', () => {
      assert.strictEqual(tt.div().toString(), '<div></div>');
      assert.strictEqual(tt.span('hi').toString(), '<span>hi</span>');
      assert.strictEqual(tt.p({ class: 'x' }, 'text').toString(), '<p class="x">text</p>');
    });
    it('dispatches void tags without a closing tag', () => {
      assert.strictEqual(tt.br().toString(), '<br>');
      assert.strictEqual(tt.img({ src: '/x.png' }).toString(), '<img src="/x.png">');
      assert.strictEqual(tt.input({ type: 'text' }).toString(), '<input type="text">');
    });
    it('dispatches SVG tags with the SVG namespace and preserves camelCase', () => {
      assert.strictEqual(tt.svg({ viewBox: '0 0 100 100' }).toString(), '<svg viewBox="0 0 100 100"></svg>');
      assert.strictEqual(tt.circle({ cx: 50, cy: 50, r: 40 }).toString(), '<circle cx="50" cy="50" r="40"></circle>');
      assert.strictEqual(tt.animateMotion().toString(), '<animateMotion></animateMotion>');
    });
    it('dispatches MathML tags including kebab-case mapping', () => {
      assert.strictEqual(tt.math().toString(), '<math></math>');
      assert.strictEqual(tt.mi('x').toString(), '<mi>x</mi>');
      // annotation-xml is the one MathML tag whose method name differs from its tag name.
      assert.strictEqual(tt.annotationXml().toString(), '<annotation-xml></annotation-xml>');
    });
    it('dispatches literal-content tags (script, style) without encoding the body', () => {
      assert.strictEqual(
        tt.script('if (a < b) {}').toString(),
        '<script>if (a < b) {}</script>',
      );
      assert.strictEqual(
        tt.style('a { color: red; }').toString(),
        '<style>a { color: red; }</style>',
      );
    });
    it('dispatches htmlWithDocType with the doctype prefix', () => {
      assert.strictEqual(
        tt.htmlWithDocType(tt.body('hi')).toString(),
        '<!DOCTYPE html>\n<html>\n  <body>hi</body>\n</html>',
      );
    });
    it('returns undefined for unknown tag names', () => {
      assert.strictEqual(tt.notATag, undefined);
      assert.strictEqual(tt.somethingMadeUp, undefined);
    });
    it('returns undefined for symbol keys', () => {
      assert.strictEqual(tt[Symbol.iterator], undefined);
      assert.strictEqual(tt[Symbol.toPrimitive], undefined);
    });
    it('memoizes resolved tag closures so repeated access returns the same fn', () => {
      assert.strictEqual(tt.div, tt.div);
      assert.strictEqual(tt.svg, tt.svg);
    });
    it('names the cached closure after the tag for stack traces', () => {
      assert.strictEqual(tt.div.name, 'div');
      assert.strictEqual(tt.animateMotion.name, 'animateMotion');
    });
    it('supports destructuring', () => {
      const { div, span } = tt;
      assert.strictEqual(div('a').toString(), '<div>a</div>');
      assert.strictEqual(span('b').toString(), '<span>b</span>');
    });
    it('passes instanceof check', () => {
      assert.ok(tt instanceof SlimKensington);
    });
  });

  // ─── attribute handling ───────────────────────────────────────────────

  describe('attributes', () => {
    it('converts user camelCase keys to kebab-case', () => {
      assert.strictEqual(
        tt.div({ dataBsTarget: '#modal' }).toString(),
        '<div data-bs-target="#modal"></div>',
      );
    });
    it('flattens nested attribute namespaces', () => {
      assert.strictEqual(
        tt.div({ data: { bs: { toggle: 'collapse' } } }).toString(),
        '<div data-bs-toggle="collapse"></div>',
      );
    });
    it('renders boolean attributes as bare names', () => {
      assert.strictEqual(
        tt.input({ type: 'checkbox', checked: true }).toString(),
        '<input type="checkbox" checked>',
      );
    });
    it('omits attributes with false or null values', () => {
      assert.strictEqual(
        tt.input({ disabled: false }).toString(),
        '<input>',
      );
    });
    it('joins class arrays and drops falsy entries', () => {
      assert.strictEqual(
        tt.div({ class: ['a', null, '', 'c'] }).toString(),
        '<div class="a c"></div>',
      );
    });
    it('serializes style objects with camelCase to kebab-case keys', () => {
      assert.strictEqual(
        tt.div({ style: { backgroundColor: 'red', zIndex: 2 } }).toString(),
        '<div style="background-color: red; z-index: 2"></div>',
      );
    });
    it('renders additionalGlobalAttributes correctly', () => {
      const k = new SlimKensington({ additionalGlobalAttributes: { enterkeyhint: ['enter'] } });
      assert.strictEqual(
        k.input({ enterkeyhint: 'enter' }).toString(),
        '<input enterkeyhint="enter">',
      );
    });
    it('renders namespaced attributes via additionalNamespaces', () => {
      const k = new SlimKensington({ additionalNamespaces: ['hx'] });
      assert.strictEqual(
        k.div({ hxGet: '/users' }).toString(),
        '<div hx-get="/users"></div>',
      );
    });
  });

  // ─── content handling ────────────────────────────────────────────────

  describe('content', () => {
    it('renders nested tags', () => {
      assert.strictEqual(
        tt.div(tt.p('inner')).toString(),
        '<div>\n  <p>inner</p>\n</div>',
      );
    });
    it('flattens array content and drops falsy entries', () => {
      assert.strictEqual(
        tt.ul([tt.li('a'), false, null, tt.li('b')]).toString(),
        '<ul>\n  <li>a</li>\n  <li>b</li>\n</ul>',
      );
    });
    it('handles encodeContent on HTML content but not on script/style', () => {
      assert.strictEqual(
        tt.div('a < b').toString(),
        '<div>a &#x3C; b</div>',
      );
      assert.strictEqual(
        tt.script('if (a < b) {}').toString(),
        '<script>if (a < b) {}</script>',
      );
    });
  });

  // ─── helper methods ───────────────────────────────────────────────────

  describe('helpers', () => {
    it('literal() embeds raw markup', () => {
      assert.strictEqual(
        tt.div([tt.literal('<span>raw</span>')]).toString(),
        '<div>\n  <span>raw</span>\n</div>',
      );
    });
    it('unsafeLiteral() accepts script content', () => {
      assert.strictEqual(
        tt.div(tt.unsafeLiteral('<script>void 0</script>')).toString(),
        '<div>\n  <script>void 0</script>\n</div>',
      );
    });
    it('inlineComment() emits an HTML comment', () => {
      assert.strictEqual(
        tt.div(tt.inlineComment('note')).toString(),
        '<div>\n  <!-- note -->\n</div>',
      );
    });
  });

  // ─── create*Tag factories ─────────────────────────────────────────────

  describe('create*Tag factories', () => {
    it('createCustomTag works', () => {
      const myCard = tt.createCustomTag('my-card');
      assert.strictEqual(myCard().toString(), '<my-card></my-card>');
      assert.strictEqual(myCard(tt.p('x')).toString(), '<my-card>\n  <p>x</p>\n</my-card>');
    });
    it('createCustomTag throws on non-string tagName', () => {
      assert.throws(() => tt.createCustomTag(''));
      assert.throws(() => tt.createCustomTag(123));
    });
    it('createContentTag, createVoidTag, createSvgContentTag work', () => {
      const customDiv = tt.createContentTag('x-card');
      const customBr = tt.createVoidTag('x-line');
      const customSvg = tt.createSvgContentTag('x-shape');
      assert.strictEqual(customDiv().toString(), '<x-card></x-card>');
      assert.strictEqual(customBr().toString(), '<x-line>');
      assert.strictEqual(customSvg({ viewBox: '0 0 10 10' }).toString(), '<x-shape viewBox="0 0 10 10"></x-shape>');
    });
  });

  // ─── output parity with full build (smoke test) ───────────────────────

  describe('parity with full build', () => {
    it('produces the same output as the full build for common patterns', async () => {
      const { default: Full } = await import('kensington');
      const full = new Full();
      const cases = [
        f => f.div(),
        f => f.div({ class: 'a' }, 'hi'),
        f => f.input({ type: 'checkbox', checked: true }),
        f => f.ul([f.li('a'), f.li('b')]),
        f => f.svg({ viewBox: '0 0 10 10' }, f.circle({ cx: 5, cy: 5, r: 3 })),
        f => f.script('if (a < b) {}'),
      ];
      for (const make of cases) {
        assert.strictEqual(make(tt).toString(), make(full).toString());
      }
    });
  });
});

// ─── bundle size budget ───────────────────────────────────────────────────
//
// Regression guard. Each minified bundle has a maximum size budget. The budgets give some
// headroom over the current measurements so minor variations don't flake, but catch any
// accidental bloat. Update the budgets deliberately when a real feature warrants the growth.

describe('bundle sizes', () => {
  const BUDGETS = [
    { path: '../../dist/kensington.min.js', maxKb: 180 },
    { path: '../../dist/kensington.slim.min.js', maxKb: 23 },
  ];
  for (const { path, maxKb } of BUDGETS) {
    it(`${path.replace('../../dist/', '')} stays under ${maxKb} KB`, () => {
      const stat = fs.statSync(new URL(path, import.meta.url));
      const actualKb = stat.size / 1024;
      assert.ok(
        actualKb < maxKb,
        `${path}: ${actualKb.toFixed(1)} KB exceeds the ${maxKb} KB budget`,
      );
    });
  }
});

// ─── htmlWithDocType ───────────────────────────────────────────────────────

describe('htmlWithDocType', () => {
  it('prepends doctype declaration', () => {
    assert.strictEqual(
      t.htmlWithDocType(t.body('hello')).toString(),
      '<!DOCTYPE html>\n<html>\n  <body>hello</body>\n</html>',
    );
  });
  it('accepts attributes', () => {
    assert.strictEqual(
      t.htmlWithDocType({ lang: 'en' }, t.body('hello')).toString(),
      '<!DOCTYPE html>\n<html lang="en">\n  <body>hello</body>\n</html>',
    );
  });
});

// ─── svg tag ───────────────────────────────────────────────────────────────

describe('svg tag', () => {
  it('renders svg element to string', () => {
    assert.strictEqual(
      t.svg(t.circle({ r: 5, cx: 5, cy: 5 })).toString(),
      '<svg>\n  <circle r="5" cx="5" cy="5"></circle>\n</svg>',
    );
  });
  it('accepts xmlns attribute', () => {
    assert.strictEqual(
      t.svg({ xmlns: 'http://www.w3.org/2000/svg' }).toString(),
      '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    );
  });
  it('does not throw or warn on xmlns attribute when validationLevel is error', () => {
    const te = new Kensington({ validationLevel: 'error' });
    assert.doesNotThrow(() => te.svg({ xmlns: 'http://www.w3.org/2000/svg' }).toString());
  });
  it('does not throw or warn on xmlns attribute when validationLevel is warn', () => {
    let warned = false;
    const tw = new Kensington({ validationLevel: 'warn', logger: () => { warned = true; } });
    assert.doesNotThrow(() => tw.svg({ xmlns: 'http://www.w3.org/2000/svg' }).toString());
    assert.strictEqual(warned, false);
  });
});

// ─── math tag ──────────────────────────────────────────────────────────────

describe('math tag', () => {
  it('renders math element to string', () => {
    assert.strictEqual(
      t.math(t.mfrac([t.mn(1), t.mn(2)])).toString(),
      '<math>\n  <mfrac>\n    <mn>1</mn>\n    <mn>2</mn>\n  </mfrac>\n</math>',
    );
  });
});
