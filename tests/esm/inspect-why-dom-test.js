// Run with KENSINGTON_INSPECT=1 (see the test-inspect script).
//
// inspect.why() against a jsdom page, for findings that need elements. The page is installed as
// globals before kensington loads, so this file runs in its own process apart from the other why
// tests, which run without a document.
/* eslint-disable prefer-arrow-callback */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
const GLOBALS = 'window document Node Element HTMLElement Comment Text DocumentFragment MutationObserver Event '
  + 'CustomEvent customElements ShadowRoot';
for (const name of GLOBALS.split(' ')) {
  globalThis[name] = name === 'window' ? dom.window : dom.window[name];
}

const {
  applyPendingReactiveUpdates,
  computed,
  effect,
  Kensington,
  registerComponents,
  renderForHydration,
  signal,
  t,
} = await import('kensington');
const { inspect } = await import('kensington/inspect');
const { nextTask } = await import('./helpers/inspect.js');

describe('inspect why on a page', () => {
  it('suggests why on an overwritten input unless a confirmed problem takes priority', async () => {
    const draft = signal('saved', 'domOverwrittenDraft');
    const input = t.input({ id: 'dom-overwritten', prop: { value: draft } }).toElement();
    const panel = document.createElement('section');
    panel.append(input);
    document.body.append(panel);
    try {
      applyPendingReactiveUpdates();
      await nextTask();
      inspect();
      const since = inspect.checkpoint();
      input.value = 'overwritten by app code';
      const data = JSON.parse(inspect({ since, format: 'json' }));
      assert.deepEqual(data.pageMismatches, []);
      assert.equal(data.pageChanged.length, 1);
      const [binding] = data.pageChanged;
      assert.equal(binding.shown, '"overwritten by app code"');
      assert.match(inspect({ since }), new RegExp(`\\ndrill down {2}inspect\\.why\\(${binding.id}\\)`));
      assert.match(inspect.why(binding.id, { since }), /verdict {2}binding#\d+ input#dom-overwritten.*shows "overwritten by app code", but showed "saved"/);

      const count = signal(0, 'domOverwrittenCount');
      const stale = computed(function domOverwrittenStale() { return count.value; });
      panel.append(t.output(stale).toElement());
      applyPendingReactiveUpdates();
      count.set(1);
      const withFact = inspect({ since });
      const staleId = /\n {2}new {2}computed#(\d+) "domOverwrittenStale"/.exec(withFact)?.[1];
      assert.ok(staleId, withFact);
      assert.match(withFact, /possible problems \(1\)/);
      assert.match(withFact, new RegExp(`\\ndrill down {2}inspect\\.why\\(${staleId}\\)`));
    } finally {
      panel.remove();
      await nextTask();
    }
  });

  it('counts the matched elements without bindings in the singular and the plural', () => {
    const box = document.createElement('div');
    box.innerHTML = '<span class="dom-plain-one"></span><b class="dom-plain-two"></b><b class="dom-plain-two"></b>';
    document.body.append(box);
    try {
      assert.match(inspect.why('.dom-plain-one'), / It matches 1 element, but it has no binding, and no binding rendered it\. /);
      assert.match(inspect.why('.dom-plain-two'), / It matches 2 elements, but none has a binding, and none was rendered by one\. /);
    } finally {
      box.remove();
    }
  });

  it('blames removed markers, not a throw, when a set follows them, and the binding does not throw', async () => {
    const message = signal('hello', 'domMarkersMessage');
    const element = t.p({ id: 'dom-markers' }, message).toElement();
    document.body.append(element);
    applyPendingReactiveUpdates();
    await nextTask();
    const since = inspect.checkpoint();
    element.textContent = 'overwritten by app code';
    message.set('world');
    applyPendingReactiveUpdates();
    await nextTask();
    assert.equal(element.textContent, 'overwritten by app code');
    const text = inspect.why('#dom-markers', { since });
    assert.match(text, /verdict {2}binding#\d+ p#dom-markers .*the comments that mark where this binding writes are gone/);
    assert.doesNotMatch(text, /TypeError|threw/);
    assert.doesNotMatch(inspect({ since }), /\nerrors \(/);
  });

  it('explains the list binding that rendered a row before a binding inside the row', async () => {
    const theme = signal('light', 'domRowTheme');
    const todos = signal([{ id: 1, text: 'a' }, { id: 2, text: 'b' }], 'domRowTodos');
    const rows = todos.mapWithKey('id', function domRow(item) {
      return t.li({ class: 'row' }, [t.span({ class: 'text' }, item.text), t.button({ title: theme }, 'x')]);
    });
    document.body.append(t.ul({ id: 'dom-rows' }, rows).toElement());
    applyPendingReactiveUpdates();
    await nextTask();
    inspect();
    const list = todos.value;
    list[0].text = 'A!';
    todos.set([...list]);
    applyPendingReactiveUpdates();
    await nextTask();
    const text = inspect.why('#dom-rows li:first-child');
    assert.match(text, /^why binding#\d+ ul#dom-rows \[\(content\)\]/);
    assert.match(text, /verdict {2}signal#\d+ "item 1" holds an object that was changed in place after mapWithKey last set it/);
  });

  it('walks only the asked row of a list, so another row\'s break does not lead', async () => {
    const theme = signal('light', 'domOtherTheme');
    const todos = signal([{ id: 1, text: 'a' }, { id: 2, text: 'b' }], 'domOtherTodos');
    const rows = todos.mapWithKey('id', function domOtherRow(item) {
      return t.li({ class: 'row' }, [t.span({ class: 'text' }, item.text), t.button({ title: theme }, 'x')]);
    });
    document.body.append(t.ul({ id: 'dom-other' }, rows).toElement());
    applyPendingReactiveUpdates();
    await nextTask();
    inspect();
    const list = todos.value;
    list[0].text = 'A!';
    todos.set([...list]);
    const button = document.querySelector('#dom-other li:nth-child(2) button');
    const parent = button.parentNode;
    button.remove();
    await nextTask();
    parent.append(button);
    applyPendingReactiveUpdates();
    await nextTask();
    theme.set('dark');
    applyPendingReactiveUpdates();
    await nextTask();
    const text = inspect.why('#dom-other li:nth-child(2)');
    assert.match(text, /^why binding#\d+ button \[title\]/);
    assert.match(text, /verdict {2}binding#\d+ button \[title\] .*stopped, but its element is on the page/);
    assert.doesNotMatch(text, /"item 1"|"domOtherRow 1"|row 1/);
    assert.match(text, /"item 2"/);
    assert.doesNotMatch(text, /partial {2}/);
  });

  it('finds the bindings in the open shadow root of a matched element', async () => {
    const price = signal(1, 'domShadowPrice');
    const host = document.createElement('dom-shadow-card');
    host.id = 'dom-shadow';
    document.body.append(host);
    const root = host.attachShadow({ mode: 'open' });
    const span = t.span({ class: 'p' }, price).toElement();
    root.append(span);
    applyPendingReactiveUpdates();
    await nextTask();
    const heading = /^why binding#\d+ span\.p \[\(content\)\]/;
    assert.match(inspect.why('#dom-shadow'), heading);
    assert.match(inspect.why(host), heading);
  });

  it('says a persist binding paused because its element left the page, and gives a tag effect its line', async () => {
    const count = signal(0, 'domPersistCount');
    const panel = t.div({ id: 'dom-persist', persist: true }, count)
      .effect(function domPersistEffect() { count.get(); })
      .toElement();
    document.body.append(panel);
    applyPendingReactiveUpdates();
    await nextTask();
    panel.remove();
    await nextTask();
    inspect();
    count.set(1);
    applyPendingReactiveUpdates();
    const paused = /paused because its element left the page with persist: true\.\n {4}It resumes when the element is put back/;
    assert.match(inspect.why(panel), paused);
    const effectText = inspect.why('domPersistEffect');
    assert.match(effectText, paused);
    assert.match(effectText, /^why effect#\d+ "domPersistEffect" div#dom-persist \(detached\) tests\/esm\/inspect-why-dom-test\.js:\d+:\d+/);
    assert.doesNotMatch(effectText, /until resume\(\)/);
  });
  it('finds the bindings in a closed shadow root of a matched element', async () => {
    const label = signal('hi', 'domClosedLabel');
    const host = document.createElement('div');
    host.id = 'dom-closed';
    const root = host.attachShadow({ mode: 'closed' });
    root.append(t.span({ class: 'closed-in' }, label).toElement());
    document.body.append(host);
    applyPendingReactiveUpdates();
    await nextTask();
    const text = inspect.why('#dom-closed');
    assert.match(text, /^why binding#\d+ span\.closed-in \[\(content\)\]/);
    assert.doesNotMatch(text, /found nothing/);
  });

  it('finds an element inside a shadow root by a selector', async () => {
    const label = signal('hi', 'domInnerLabel');
    const host = document.createElement('div');
    const root = host.attachShadow({ mode: 'open' });
    root.append(t.span({ id: 'dom-inner-span', title: label }, 'x').toElement());
    document.body.append(host);
    applyPendingReactiveUpdates();
    await nextTask();
    assert.match(inspect.why('#dom-inner-span'), /^why binding#\d+ span#dom-inner-span \[title\]/);
  });

  it('finds the bindings in shadow roots when the light DOM matches only an unbound element', async () => {
    const count = signal(1, 'domShadowMixCount');
    const host = document.createElement('div');
    host.attachShadow({ mode: 'open' }).append(t.span({ class: 'dom-mix' }, count).toElement());
    document.body.append(host);
    const legend = document.createElement('p');
    legend.className = 'dom-mix';
    document.body.append(legend);
    applyPendingReactiveUpdates();
    await nextTask();
    const text = inspect.why('.dom-mix');
    assert.match(text, /^why binding#\d+ span\.dom-mix \[\(content\)\]/);
    assert.doesNotMatch(text, /found nothing/);
  });

  it('puts the binding with a break first, though only a few match', async () => {
    const countries = signal([], 'domRankCountries');
    const country = signal('fr', 'domRankCountry');
    document.body.append(t.select({ id: 'dom-rank', prop: { value: country } },
      countries.mapWithKey('code', item => t.option({ value: item.code }, item.name))).toElement());
    applyPendingReactiveUpdates();
    await nextTask();
    const since = inspect.checkpoint();
    countries.set([{ code: 'de', name: 'Germany' }, { code: 'fr', name: 'France' }]);
    applyPendingReactiveUpdates();
    await nextTask();
    const text = inspect.why('#dom-rank', { since });
    const [first, second] = text.split('\n\n');
    assert.match(first, /^why binding#\d+ [^\n]*select#dom-rank \[prop:value\][^\n]*\n {2}verdict {2}binding#\d+ select#dom-rank \[prop:value\] .*wrote "fr", but the element read back "" right after, so the write did not take\./);
    // The content binding matched too, and it has no break, so it comes second.
    assert.match(second, /^why binding#\d+ [^\n]*select#dom-rank \[\(content\)\][^\n]*\n {2}verdict {2}No break found\./);
  });

  it('says a binding a rerender made in the window rendered from current values', async () => {
    const route = signal('home', 'domMadeRoute');
    const name = signal('ann', 'domMadeName');
    const app = document.createElement('main');
    document.body.append(app);
    const render = effect(function domMadeRender() {
      app.replaceChildren(t.section([t.h1(route.get()), t.p({ id: 'dom-made' }, name)]).toElement());
    });
    applyPendingReactiveUpdates();
    await nextTask();
    const since = inspect.checkpoint();
    route.set('profile');
    applyPendingReactiveUpdates();
    await nextTask();
    const text = inspect.why('#dom-made', { since });
    assert.match(text, /verdict {2}No break found\.\n {4}It was created in tick \d+, after checkpoint began, by a run of effect#\d+ "domMadeRender", so it rendered from the current values/);
    assert.doesNotMatch(text, /elsewhere {2}/);
    render.stop();
  });

  it('blames an effect a stopped row left behind over a row effect that set its value once', async () => {
    const lines = signal([{ id: 1, price: 2 }, { id: 2, price: 10 }], 'domOrphanLines');
    const totals = signal({}, 'domOrphanTotals');
    const total = computed(function domOrphanTotal() {
      return Object.values(totals.get()).reduce((sum, value) => sum + value, 0);
    });
    const rows = lines.mapWithKey('id', function domOrphanRow(line) {
      effect(function domOrphanTrack() {
        totals.set(previous => ({ ...previous, [line.id]: line.price }));
      });
      return t.li(String(line.price));
    });
    // effect() inside a mapFn logs an error, which is the point of this test.
    const { error } = console;
    console.error = () => {};
    try {
      document.body.append(t.div([t.ul(rows), t.p({ id: 'dom-orphan' }, total)]).toElement());
      applyPendingReactiveUpdates();
    } finally {
      console.error = error;
    }
    await nextTask();
    const since = inspect.checkpoint();
    lines.set(list => list.filter(line => line.id !== 2));
    applyPendingReactiveUpdates();
    await nextTask();
    const text = inspect.why('#dom-orphan', { since });
    assert.match(text, /verdict {2}effect#\d+ "domOrphanTrack" .*was created inside computed#\d+ "row 2", which has stopped, and was not stopped with it\.\n {4}It reads no signal, so it never runs again, and what it set in signal#\d+ "domOrphanTotals" was never undone/);
    assert.match(text, /- reads no signal, so it ran once to set signal#\d+ "domOrphanTotals" and never runs again/);
  });

  it('explains a selector over a large list quickly', async () => {
    const todos = signal(Array.from({ length: 3000 }, (_, id) => ({ id, done: false })), 'domBigTodos');
    const filter = signal('all', 'domBigFilter');
    const rows = todos.mapWithKey('id', item => t.li({ class: 'dom-big-row', title: filter }, [
      String(item.id),
      t.input({ class: 'dom-big-check', type: 'checkbox', checked: item.done }),
    ]));
    const list = t.ul({ id: 'dom-big' }, rows).toElement();
    document.body.append(list);
    applyPendingReactiveUpdates();
    await nextTask();
    const since = inspect.checkpoint();
    // Each row's li has a binding. Its checkbox has none, so the list binding that rendered it is explained.
    const expected = {
      '.dom-big-row': /\n2995 more matched, (binding#\d+, ){19}binding#\d+, and 2975 more\. Pass an id/,
      '.dom-big-check': /^why found no binding on that element\. It was rendered by the content of binding#\d+/,
    };
    for (const [selector, pattern] of Object.entries(expected)) {
      const start = performance.now();
      const text = inspect.why(selector, { since });
      const elapsed = performance.now() - start;
      assert.ok(elapsed < 1000, `${selector} took ${Math.round(elapsed)} ms`);
      assert.match(text, pattern);
    }
    list.remove();
  });

  it('leaves out a binding a keyed patch replaced, and names the live one on the same element', async () => {
    const filter = signal('a', 'domPatchFilter');
    const todos = signal([{ id: 1, text: 'one' }, { id: 2, text: 'two' }], 'domPatchTodos');
    const rows = todos.mapWithKey('id', item => t.li({ 'data-patch': item.id }, [
      t.span({ class: 'label', title: filter }, item.text),
    ]));
    const list = t.ul(rows).toElement();
    document.body.append(list);
    applyPendingReactiveUpdates();
    await nextTask();
    const since = inspect.checkpoint();
    todos.set([{ id: 1, text: 'ONE' }, todos.value[1]]);
    applyPendingReactiveUpdates();
    filter.set('b');
    applyPendingReactiveUpdates();
    await nextTask();
    const text = inspect.why('li[data-patch="1"] span', { since });
    assert.match(text, /verdict {2}No break found\.\n {4}It ran \d+ times? since checkpoint/);
    assert.doesNotMatch(text, /Add persist: true|state=stopped/);
    list.remove();
  });

  it('names the live content binding that rendered a row of a nested list after a keyed patch', async () => {
    const groups = signal([{ id: 'g0', items: [{ id: 'i0', text: 'a' }, { id: 'i1', text: 'b' }] }], 'domNestedGroups');
    const outer = groups.mapWithKey('id', group => t.li([
      t.ul(groups.transform(all => all.find(each => each.id === group.id)?.items ?? [], `domNestedItems${group.id}`)
        .mapWithKey('id', item => t.li({ 'data-nested': item.id }, item.text))),
    ]));
    const list = t.ul(outer).toElement();
    document.body.append(list);
    applyPendingReactiveUpdates();
    await nextTask();
    groups.set(groups.value.map(group => ({ ...group })));
    applyPendingReactiveUpdates();
    await nextTask();
    const since = inspect.checkpoint();
    groups.set(groups.value.map(group => ({ ...group, items: group.items.map(item => ({ ...item, text: 'z' })) })));
    applyPendingReactiveUpdates();
    await nextTask();
    const text = inspect.why('li[data-nested="i0"]', { since });
    // The inner list's content binding rendered the row, so why explains it, active and reading the row.
    assert.match(text, /^why found no binding on that element\. It was rendered by the content of binding#(\d+), so it explains that binding\.\n\nwhy binding#\1 ul \[\(content\)\][^\n]*\n {2}verdict {2}No break found\./);
    assert.match(text, /\n {4}binding#\d+ ul \[\(content\)\] .*state=active/);
    assert.match(text, /\n {8}computed#\d+ "row i0" [^\n]*\n {10}signal#\d+ "item i0" {2}value=\{ id: "i0", text: "z" \}/);
    assert.doesNotMatch(text, /Add persist: true|state=stopped/);
    list.remove();
  });

  it('does not name the list that made a new row as a signal set somewhere else', async () => {
    const theme = signal('light', 'domNewRowTheme');
    const todos = signal([{ id: 1 }], 'domNewRowTodos');
    const rows = todos.mapWithKey('id', item => t.li({ 'data-new-row': item.id, 'data-theme': theme }, 'x'));
    const list = t.ul(rows).toElement();
    document.body.append(list);
    applyPendingReactiveUpdates();
    await nextTask();
    theme.set('dark');
    applyPendingReactiveUpdates();
    await nextTask();
    const since = inspect.checkpoint();
    todos.set([...todos.value, { id: 2 }]);
    applyPendingReactiveUpdates();
    await nextTask();
    const text = inspect.why('li[data-new-row="2"]', { since });
    assert.match(text, /It was created in tick \d+, after checkpoint began/);
    assert.doesNotMatch(text, /elsewhere {2}/);
    list.remove();
  });

  it('names a custom element property set before define that hides the class setter', () => {
    class DomPriceTag extends HTMLElement {
      #amount = signal(0, 'domShadowAmount');
      set amount(value) { this.#amount.set(value); }
      get amount() { return this.#amount.get(); }
      connectedCallback() {
        this.replaceChildren(t.span({ class: 'dom-shadow-value' }, this.#amount.transform(a => `$${a}`)).toElement());
      }
    }
    document.body.insertAdjacentHTML('beforeend', '<dom-price-tag id="dom-shadowed-price"></dom-price-tag>');
    const since = inspect.checkpoint();
    document.querySelector('#dom-shadowed-price').amount = 42;
    customElements.define('dom-price-tag', DomPriceTag);
    applyPendingReactiveUpdates();
    const text = inspect.why('#dom-shadowed-price .dom-shadow-value', { since });
    assert.match(text, /verdict {2}binding#\d+ span\.dom-shadow-value .*is in <dom-price-tag#dom-shadowed-price>, which has an own property 'amount', set before customElements\.define, that hides the class setter/);
    document.querySelector('#dom-shadowed-price').remove();
  });

  it('lists a property set before define in the summary, and not one the class re-applies', () => {
    class DomEarlyTag extends HTMLElement {
      #amount = signal(0, 'domEarlyAmount');
      set amount(value) { this.#amount.set(value); }
      get amount() { return this.#amount.get(); }
      connectedCallback() {
        this.replaceChildren(t.span({ class: 'dom-early-value' }, this.#amount.transform(a => `$${a}`)).toElement());
      }
    }
    class DomUpgradedTag extends DomEarlyTag {
      connectedCallback() {
        if (Object.hasOwn(this, 'amount')) {
          const value = this.amount;
          delete this.amount;
          this.amount = value;
        }
        super.connectedCallback();
      }
    }
    document.body.insertAdjacentHTML('beforeend', '<dom-early-tag id="dom-early"></dom-early-tag>'
      + '<dom-upgraded-tag id="dom-upgraded"></dom-upgraded-tag>');
    const since = inspect.checkpoint();
    document.querySelector('#dom-early').amount = 42;
    document.querySelector('#dom-upgraded').amount = 42;
    customElements.define('dom-early-tag', DomEarlyTag);
    customElements.define('dom-upgraded-tag', DomUpgradedTag);
    applyPendingReactiveUpdates();
    assert.equal(document.querySelector('#dom-upgraded').textContent, '$42');
    const text = inspect({ since });
    assert.match(text, /<dom-early-tag#dom-early> has an own property 'amount', set before customElements\.define in tick \d+, that hides the class setter, so setting it never reaches the class\.\n {4}Bindings in it, such as binding#\d+/);
    assert.doesNotMatch(text, /dom-upgraded/);
    const data = JSON.parse(inspect({ since, format: 'json' }));
    const early = data.setBeforeDefine.map(item => [item.name, item.props]);
    assert.deepEqual(early, [['dom-early-tag#dom-early', ['amount']]]);
    assert.ok(data.possibleProblems.some(item => item.type === 'setBeforeDefine'));
    const why = inspect.why(data.setBeforeDefine[0].binding.id, { since });
    assert.match(why, /<dom-early-tag#dom-early>, which has an own property 'amount', set before customElements\.define/);
    document.querySelector('#dom-early').remove();
    document.querySelector('#dom-upgraded').remove();
    assert.equal(JSON.parse(inspect({ format: 'json' })).setBeforeDefine.length, 0);
  });

  it('names the set state a rerun dropped when a fresh unkeyed signal took its place', async () => {
    const faqs = signal([{ id: 1, q: 'a' }, { id: 2, q: 'b' }], 'domDroppedFaqs');
    const rows = faqs.transform(list => list.map(item => {
      const open = signal(false);
      return t.li({ class: 'dom-dropped-row' }, [
        t.button({ onclick: () => open.set(value => !value) }, item.q),
        open.transform(value => (value ? 'open' : '')),
      ]);
    }), 'domDroppedRows');
    const list = t.ul(rows).toElement();
    document.body.append(list);
    applyPendingReactiveUpdates();
    list.querySelector('button').click();
    applyPendingReactiveUpdates();
    await nextTask();
    const since = inspect.checkpoint();
    faqs.set(value => [...value, { id: 3, q: 'c' }]);
    applyPendingReactiveUpdates();
    await nextTask();
    const text = inspect.why('.dom-dropped-row', { since });
    assert.match(text, /is a fresh signal made by a rerun of transform#\d+ "domDroppedRows"\.\n {4}Its rerun in tick \d+ dropped signal#\d+ from the same line, which the app had set 1 time, and last held true, so that state is gone\./);
    assert.match(text, /agent-docs\/reactive\/lists\.md#reactive-primitives-inside-a-computed-need-a-key-to-persist/);
    list.remove();
  });

  it('wraps customElements.define on the prototype, so a later prototype patch runs and the shape stays native', () => {
    const proto = Object.getPrototypeOf(customElements);
    assert.equal(Object.hasOwn(customElements, 'define'), false);
    assert.equal(customElements.define.length, 2);
    const enumerable = name => Object.getOwnPropertyDescriptor(proto, name).enumerable;
    assert.equal(enumerable('define'), enumerable('get'));
    const before = proto.define;
    let patched = 0;
    proto.define = function define(name, constructor, options) {
      patched++;
      return before.call(this, name, constructor, options);
    };
    try {
      customElements.define('dom-define-patched', class extends HTMLElement {});
      assert.equal(patched, 1);
    } finally {
      proto.define = before;
    }
  });

  it('does not call a deliberate per-instance accessor a shadowed setter', () => {
    class DomAccessorBase extends HTMLElement {
      #label = 'default';
      get label() { return this.#label; }
      set label(value) { this.#label = value; this.setAttribute('data-label', value); }
    }
    customElements.define('dom-accessor-label', class extends DomAccessorBase {
      constructor() {
        super();
        const own = Object.getOwnPropertyDescriptor(DomAccessorBase.prototype, 'label');
        Object.defineProperty(this, 'label', {
          get() { return own.get.call(this); },
          set(value) { own.set.call(this, value); },
          configurable: true,
        });
      }
    });
    const text = signal('hello', 'domAccessorText');
    const k = new Kensington();
    const element = k.createCustomTag('dom-accessor-label')({ id: 'dom-accessor', prop: { label: text } }).toElement();
    document.body.append(element);
    applyPendingReactiveUpdates();
    const since = inspect.checkpoint();
    text.set('world');
    applyPendingReactiveUpdates();
    assert.equal(element.getAttribute('data-label'), 'world');
    assert.doesNotMatch(inspect.why('#dom-accessor', { since }), /hides the class setter/);
    element.remove();
  });

  it('keeps a shadowed property on a holding element out of the verdict for a working light-DOM binding', async () => {
    class DomHolderLabel extends HTMLElement {
      #label = 'default';
      get label() { return this.#label; }
      set label(value) { this.#label = value; this.setAttribute('data-label', value); }
    }
    document.body.insertAdjacentHTML('beforeend', '<dom-holder-label id="dom-holder"></dom-holder-label>');
    const holder = document.getElementById('dom-holder');
    holder.label = 'early';
    customElements.define('dom-holder-label', DomHolderLabel);
    const text = signal('hello', 'domHolderText');
    const handle = effect(function domHolderPush() { holder.label = text.get(); });
    holder.append(t.span({ id: 'dom-holder-inner', title: text }).toElement());
    applyPendingReactiveUpdates();
    await nextTask();
    const since = inspect.checkpoint();
    text.set('world');
    applyPendingReactiveUpdates();
    const why = inspect.why('#dom-holder-inner', { since });
    assert.match(why, /verdict {2}No break found/);
    assert.match(why, /- is in <dom-holder-label#dom-holder>, which has an own property 'label', set before customElements\.define, that hides the class setter/);
    handle.stop();
    holder.remove();
  });

  it('finds a shadowed prop binding among many readers of one signal', async () => {
    const text = signal('hello', 'domManyText');
    const list = t.div(Array.from({ length: 60 }, (_, index) => t.span({ title: text }, String(index)))).toElement();
    document.body.append(list);
    const k = new Kensington();
    const element = k.createCustomTag('dom-many-label')({ id: 'dom-many', prop: { label: text } }).toElement();
    document.body.append(element);
    element.label = 'early';
    customElements.define('dom-many-label', class extends HTMLElement {
      #label = 'default';
      get label() { return this.#label; }
      set label(value) { this.#label = value; }
    });
    applyPendingReactiveUpdates();
    await nextTask();
    const since = inspect.checkpoint();
    text.set('world');
    applyPendingReactiveUpdates();
    assert.match(inspect.why(text, { since }), /verdict {2}binding#\d+ dom-many-label#dom-many \[prop:label\] .*is on <dom-many-label#dom-many>, which has an own property 'label'/);
    list.remove();
    element.remove();
  });

  it('does not blame a per-item draft that a rerun dropped before the checkpoint', () => {
    const selected = signal('a', 'domDraftSelected');
    const editor = computed(function domDraftEditor() {
      const item = selected.get();
      const draft = signal('');
      return t.form([
        t.input({ id: 'dom-draft-note', prop: { value: draft }, oninput: event => draft.set(event.target.value) }),
        t.button({ id: 'dom-draft-save', disabled: computed(() => draft.get().trim() === '') }, `Save ${item}`),
      ]);
    });
    const root = t.div(editor).toElement();
    document.body.append(root);
    applyPendingReactiveUpdates();
    const input = () => document.getElementById('dom-draft-note');
    input().value = 'hello';
    input().dispatchEvent(new window.Event('input'));
    applyPendingReactiveUpdates();
    selected.set('b');
    applyPendingReactiveUpdates();
    const since = inspect.checkpoint();
    const text = inspect.why('#dom-draft-save', { since });
    // The live button reads the draft the latest rerun made, which nothing set since.
    assert.match(text, /^why binding#\d+ button#dom-draft-save \[disabled\][^\n]*\n {2}verdict {2}Nothing it reads was set since checkpoint\.\n {4}signal#\d+ .*did not change, so it had nothing to update with\./);
    assert.match(text, /\n {4}binding#\d+ button#dom-draft-save \[disabled\] .*state=active/);
    assert.doesNotMatch(text, /is a fresh signal made by a rerun/);
    root.remove();
  });

  it('does not say a run waits on a callback when its latest run started no request', async () => {
    const query = signal('a', 'domClearQuery');
    const results = signal([], 'domClearResults');
    const handle = effect(function domClearSearch() {
      const value = query.get();
      if (value === '') {
        results.set([]);
        return;
      }
      new Promise(resolve => { setTimeout(resolve, 1); }).then(() => results.set([`${value}1`]));
    });
    const rows = computed(() => results.get().map(item => t.li(item)));
    const element = t.ul({ id: 'dom-clear-results' }, rows).toElement();
    document.body.append(element);
    applyPendingReactiveUpdates();
    await new Promise(resolve => { setTimeout(resolve, 10); });
    applyPendingReactiveUpdates();
    const since = inspect.checkpoint();
    query.set('');
    applyPendingReactiveUpdates();
    await new Promise(resolve => { setTimeout(resolve, 10); });
    assert.doesNotMatch(inspect.why('#dom-clear-results', { since }), /\n {2}callback {2}/);
    handle.stop();
    element.remove();
  });

  it('names row state that moved to another item when rows are keyed by position', () => {
    function run(key) {
      const items = signal([{ id: 'a' }, { id: 'b' }, { id: 'c' }], `domMove${key}Items`);
      const rows = items.transform(list => list.map((item, pos) => ({ ...item, pos })));
      const list = t.ul({ id: `dom-move-${key}` }, rows.mapWithKey(key, () => {
        const starred = signal(false, 'domMoveStarred');
        return t.li({ class: 'star' }, starred.transform(on => (on ? 'on' : 'off')));
      })).toElement();
      document.body.append(list);
      applyPendingReactiveUpdates();
      const since = inspect.checkpoint();
      items.set(all => all.slice(1));
      applyPendingReactiveUpdates();
      const text = inspect.why(`#dom-move-${key} .star:nth-child(2)`, { since });
      list.remove();
      return text;
    }
    assert.match(run('pos'), /verdict {2}No break in the updates, but signal#\d+ "domMoveStarred" .* has a possible problem\. mapWithKey at \S+ kept key 1 while its item changed from id "b" to id "c"/);
    assert.doesNotMatch(run('id'), /kept key/);
  });

  it('names a hydration whose client render changed the text the server rendered', async () => {
    function domHydratedPrice(state, env) {
      const qty = signal(state.qty, 'domHydratedQty');
      return t.div({ id: 'dom-hydrated-box' }, [
        t.p({ id: 'dom-hydrated-price' }, qty.transform(n => `${env.currency}${n * 10}`)),
      ]);
    }
    document.body.insertAdjacentHTML('beforeend', renderForHydration(domHydratedPrice, { qty: 1 }, 'domHydratedPrice', {
      context: { currency: 'EUR ' },
    }).toString());
    const since = inspect.checkpoint();
    registerComponents({ domHydratedPrice }, { context: { currency: 'USD ' } });
    await new Promise(resolve => { setTimeout(resolve, 20); });
    applyPendingReactiveUpdates();
    const text = inspect.why('#dom-hydrated-price', { since });
    assert.match(text, /verdict {2}No break in the updates, but binding#\d+ p#dom-hydrated-price .* has a possible problem\.\n {4}The hydration of "domHydratedPrice" replaced p#dom-hydrated-price "EUR 10" with "USD 10"/);
    document.getElementById('dom-hydrated-box').remove();
  });

  it('blames a hydration only on the element whose text it changed, not on another with the same tag', async () => {
    function domHydratedNote(state, env) {
      const qty = signal(state.qty, 'domTagQty');
      return t.div({ class: 'dom-tag-box' }, [t.p(qty.transform(n => `${env.currency}${n * 10}`))]);
    }
    const host = document.createElement('div');
    host.innerHTML = renderForHydration(domHydratedNote, { qty: 1 }, 'domHydratedNote', {
      context: { currency: 'EUR ' },
    }).toString();
    document.body.append(host);
    const since = inspect.checkpoint();
    registerComponents({ domHydratedNote }, { context: { currency: 'USD ' } });
    await new Promise(resolve => { setTimeout(resolve, 20); });
    applyPendingReactiveUpdates();
    const note = signal('Remember milk', 'domTagNote');
    const section = t.section({ id: 'dom-tag-notes' }, [t.p({ class: 'note' }, note)]).toElement();
    document.body.append(section);
    applyPendingReactiveUpdates();
    note.set('Remember eggs');
    applyPendingReactiveUpdates();
    const text = inspect.why('#dom-tag-notes p', { since });
    assert.doesNotMatch(text, /hydration of "domHydratedNote"/);
    assert.match(text, /verdict {2}No break found/);
    assert.match(inspect.why(host.querySelector('p'), { since }), /The hydration of "domHydratedNote" replaced p "EUR 10" with "USD 10"/);
    section.remove();
    host.remove();
  });

  it('pairs a table the parser gave a tbody with the client render, so an identical render is no change', async () => {
    function domTableStats() {
      return t.section({ id: 'dom-table-stats' }, [
        t.table([t.tr([t.th('Plan'), t.td('Pro')])]),
        t.p({ id: 'dom-table-one' }, 'Renews monthly'),
        t.p({ id: 'dom-table-two' }, 'Cancel any time'),
        t.template([t.p('kept apart')]),
      ]);
    }
    // The same table, with a paragraph after it whose text the client render changes.
    function domTableTerms(state, env) {
      return t.section({ id: 'dom-table-terms' }, [
        t.table([t.tr([t.th('Plan'), t.td('Pro')])]),
        t.p({ id: 'dom-table-renews' }, `Renews ${env.term}`),
      ]);
    }
    const host = document.createElement('div');
    host.innerHTML = renderForHydration(domTableStats, {}, 'domTableStats').toString()
      + renderForHydration(domTableTerms, {}, 'domTableTerms', { context: { term: 'monthly' } }).toString();
    document.body.append(host);
    assert.notEqual(host.querySelector('#dom-table-stats tbody'), null);
    inspect();
    registerComponents({ domTableStats });
    registerComponents({ domTableTerms }, { context: { term: 'yearly' } });
    await new Promise(resolve => { setTimeout(resolve, 20); });
    applyPendingReactiveUpdates();
    // The client render, which has no tbody, took the server's place, so the hydration ran.
    assert.equal(host.querySelector('#dom-table-stats tbody'), null);
    assert.equal(host.querySelector('#dom-table-stats td').textContent, 'Pro');
    const data = JSON.parse(inspect({ format: 'json' }));
    assert.deepEqual(data.hydrationChanged.filter(item => item.name === 'domTableStats'), []);
    // The walk went on past the paired table to the paragraph whose text changed.
    const terms = data.hydrationChanged.filter(item => item.name === 'domTableTerms');
    const changed = terms.map(item => [item.element, item.from, item.to]);
    assert.deepEqual(changed, [['p#dom-table-renews', '"Renews monthly"', '"Renews yearly"']]);
    host.remove();
  });

  it('says a class field, not a set before define, made the own property that hides the setter', async () => {
    class DomFieldBase extends HTMLElement {
      get label() { return this.dataLabel; }
      set label(value) { this.dataLabel = value; this.dataset.out = value; }
    }
    class DomFieldLabel extends DomFieldBase { label = 'default'; }
    document.body.insertAdjacentHTML('beforeend', '<dom-field-label id="dom-field-pre"></dom-field-label>');
    customElements.define('dom-field-label', DomFieldLabel);
    const text = signal('one', 'domFieldText');
    const k = new Kensington();
    const pre = document.getElementById('dom-field-pre');
    const handle = effect(function domFieldPush() { pre.label = text.get(); });
    pre.append(t.span({ id: 'dom-field-inner' }, text).toElement());
    applyPendingReactiveUpdates();
    const element = k.createCustomTag('dom-field-label')({ id: 'dom-field', prop: { label: text } }).toElement();
    document.body.append(element);
    applyPendingReactiveUpdates();
    await nextTask();
    const since = inspect.checkpoint();
    text.set('two');
    applyPendingReactiveUpdates();
    const inner = inspect.why('#dom-field-inner', { since });
    assert.match(inner, /<dom-field-label#dom-field-pre>, which has an own property 'label' that hides the class setter, made by a class field or constructor assignment of that name after define/);
    assert.doesNotMatch(inner, /set before customElements\.define/);
    // An element made after define was never seen before it, so both causes are named.
    assert.match(inspect.why('#dom-field', { since }), /verdict {2}binding#\d+ dom-field-label#dom-field \[prop:label\] .*the class\.\n {4}A class field or constructor assignment of that name makes one, so does a property set before customElements\.define/);
    handle.stop();
    pre.remove();
    element.remove();
  });

  it('keeps a working attribute binding next to a shadowed property out of the verdict', async () => {
    const tip = signal('tip', 'domShadowTip');
    const k = new Kensington();
    const element = k.createCustomTag('dom-shadow-tip')({ id: 'dom-shadow-tip', title: tip }).toElement();
    document.body.append(element);
    applyPendingReactiveUpdates();
    element.v = 'early';
    customElements.define('dom-shadow-tip', class extends HTMLElement {
      get v() { return this.stored; }
      set v(value) { this.stored = value; }
    });
    await nextTask();
    const since = inspect.checkpoint();
    tip.set('tip2');
    applyPendingReactiveUpdates();
    const text = inspect.why('#dom-shadow-tip', { since });
    assert.match(text, /verdict {2}No break found/);
    assert.match(text, /- is on <dom-shadow-tip#dom-shadow-tip>, which has an own property 'v', set before customElements\.define/);
    element.remove();
  });

  it('names a computed that filters a copy of a list captured before the list changed', () => {
    const products = signal([{ id: 1, name: 'desk' }, { id: 2, name: 'chair' }], 'domStaleProducts');
    const query = signal('', 'domStaleQuery');
    function search(fixed) {
      const all = products.value;
      const visible = computed(function domStaleVisible() {
        const q = query.get();
        return (fixed ? products.get() : all).filter(item => item.name.includes(q));
      });
      return t.ul({ class: 'dom-stale-results' }, visible.mapWithKey('id', item => t.li(item.name)));
    }
    const list = t.div([search(false), search(true)]).toElement();
    document.body.append(list);
    applyPendingReactiveUpdates();
    const since = inspect.checkpoint();
    products.set(items => [...items, { id: 3, name: 'lamp' }]);
    query.set('la');
    applyPendingReactiveUpdates();
    const [stale, fixed] = list.querySelectorAll('.dom-stale-results');
    assert.match(inspect.why(stale, { since }), /verdict {2}computed#\d+ "domStaleVisible" .*returned items from signal#\d+ "domStaleProducts", but does not read it, and it was set since checkpoint\.\n {4}It may use a copy captured earlier, such as const all = domStaleProducts\.value outside the callback\.\n {4}Read domStaleProducts\.get\(\) inside it\./);
    assert.doesNotMatch(inspect.why(fixed, { since }), /copy captured earlier/);
    list.remove();
  });

  it('names a computed that read the clock, since time is not a signal', async () => {
    const postedAt = signal(Date.now() - 5000, 'domClockPosted');
    const ago = computed(function domClockAgo() {
      return Math.round((Date.now() - postedAt.get()) / 60000) < 1 ? 'just now' : 'a while ago';
    });
    const element = t.time({ id: 'dom-clock-ago' }, ago).toElement();
    document.body.append(element);
    applyPendingReactiveUpdates();
    const since = inspect.checkpoint();
    await nextTask();
    assert.match(inspect.why('#dom-clock-ago', { since }), /verdict {2}computed#\d+ "domClockAgo" .*called Date\.now\(\) during its latest run\.\n {4}Time is not a signal, so it never reruns as time passes/);
    const now = signal(Date.now(), 'domClockNow');
    const fixed = computed(function domClockFixed() {
      return now.get() - postedAt.get() < 60000 ? 'just now' : 'later';
    });
    const other = t.time({ id: 'dom-clock-fixed' }, fixed).toElement();
    document.body.append(other);
    applyPendingReactiveUpdates();
    assert.doesNotMatch(inspect.why('#dom-clock-fixed', { since }), /called Date\.now\(\)/);
    element.remove();
    other.remove();
  });

  it('keeps row state quiet when a stable key holds the same record under a new id', () => {
    function run(key, before, after) {
      const items = signal(before, `domStable${key}Items`);
      const list = t.ul({ id: `dom-stable-${key}` }, items.mapWithKey(key, item => {
        const open = signal(false, 'domStableOpen');
        const shown = t.span({ class: 'open' }, open.transform(String));
        return t.li({ class: 'row', onclick: () => open.set(true) }, [shown, item.title]);
      })).toElement();
      document.body.append(list);
      applyPendingReactiveUpdates();
      list.querySelector('.row').click();
      applyPendingReactiveUpdates();
      const since = inspect.checkpoint();
      items.set(after);
      applyPendingReactiveUpdates();
      const text = inspect.why(`#dom-stable-${key} .row .open`, { since });
      assert.match(text, /verdict {2}/);
      assert.doesNotMatch(text, /threw/);
      list.remove();
      return text;
    }
    // A temporary id swapped for the server's under a client key.
    assert.doesNotMatch(run('cid', [{ cid: 'c1', id: 'tmp-1', title: 'A' }], [{ cid: 'c1', id: 41, title: 'A' }]), /kept key/);
    // A record keyed by uuid that gains an id.
    assert.doesNotMatch(run('uuid', [{ uuid: 'u1', title: 'A' }], [{ uuid: 'u1', id: 2, title: 'A' }]), /kept key/);
  });

  it('names row state that moved when records without an id are keyed by position', () => {
    const tags = signal(['red', 'green', 'blue'], 'domTagNames');
    const rows = tags.transform(list => list.map((name, pos) => ({ name, pos })));
    const list = t.ul({ id: 'dom-tag-rows' }, rows.mapWithKey('pos', item => {
      const editing = signal(false, 'domTagEditing');
      const shown = t.span({ class: 'ed' }, editing.transform(String));
      return t.li({ class: 'tag', onclick: () => editing.set(true) }, [shown, item.name]);
    })).toElement();
    document.body.append(list);
    applyPendingReactiveUpdates();
    list.querySelectorAll('.tag')[1].click();
    applyPendingReactiveUpdates();
    const since = inspect.checkpoint();
    tags.set(all => all.slice(1));
    applyPendingReactiveUpdates();
    const text = inspect.why('#dom-tag-rows .tag:nth-child(2) .ed', { since });
    assert.match(text, /kept key 1 while its item changed from name "green" to name "blue" in tick \d+\.\n {4}State made in the row, .*\n {4}The key looks like a position\./);
    list.remove();
  });

  it('says a key looks like a position only when it is a whole number', () => {
    const items = signal([{ id: 'a', slot: 'top' }, { id: 'b', slot: 'next' }], 'domSlotItems');
    const rows = items.transform(list => list.map((item, index) => ({ ...item, slot: ['top', 'next'][index] })));
    const list = t.ul({ id: 'dom-slot-rows' }, rows.mapWithKey(item => `slot-${item.slot}`, () => {
      const open = signal(false, 'domSlotOpen');
      return t.li({ class: 'slot', onclick: () => open.set(true) }, open.transform(on => String(on)));
    })).toElement();
    document.body.append(list);
    applyPendingReactiveUpdates();
    list.querySelector('.slot').click();
    applyPendingReactiveUpdates();
    const since = inspect.checkpoint();
    items.set(all => all.slice(1));
    applyPendingReactiveUpdates();
    const text = inspect.why('#dom-slot-rows .slot', { since });
    assert.match(text, /kept key "slot-top" while its item changed from id "a" to id "b"/);
    assert.doesNotMatch(text, /looks like a position/);
    list.remove();
  });
});
