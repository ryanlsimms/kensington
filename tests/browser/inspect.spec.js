// Named function expressions give effects and computeds the labels these tests assert on.
/* eslint-disable prefer-arrow-callback */
import { expect, loadBoth, test, withInspect } from './config/fixtures.js';

// Activation is read once, when kensington first loads in a page, so every test navigates
// with the URL it needs before importing the bundle.
const ON = 'http://localhost:3847/?__kensington_inspect__=1';
const OFF = 'http://localhost:3847/?__kensington_inspect__=0';
const PLAIN = 'http://localhost:3847/';

test('inspect: off by default, returns the browser self-help text, and defines no global', async ({ page, bundle }) => {
  await page.goto(OFF);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    await import(src);
    const { inspect } = await import(inspectSrc);
    return { text: inspect(), checkpoint: inspect.checkpoint(), global: typeof globalThis.__kensington_inspect__ };
  }, withInspect(bundle));
  if (bundle.includes('slim')) {
    expect(result.text).toMatch(/^inspect: slim build detected/);
  } else {
    expect(result.text).toMatch(/^inspect: not activated in this browser tab\./);
    expect(result.text).toContain('?__kensington_inspect__=1');
  }
  expect(result.checkpoint).toBe(null);
  expect(result.global).toBe('undefined');
});

test('inspect: the slim build returns the slim message even when activated', async ({ page, bundle }) => {
  test.skip(!bundle.includes('slim'), 'slim builds only');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    await import(src);
    const { inspect } = await import(inspectSrc);
    const global = globalThis.__kensington_inspect__;
    return { text: inspect(), global: typeof global, globalText: typeof global === 'function' ? global() : '' };
  }, withInspect(bundle));
  expect(result.text).toMatch(/^inspect: slim build detected/);
  // The global is there too, so a tool that calls it learns why there is nothing to see.
  expect(result.global).toBe('function');
  expect(result.globalText).toMatch(/^inspect: slim build detected/);
});

test('inspect: ?__kensington_inspect__=1 activates and defines the global', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    const { effect, signal } = await import(src);
    await import(inspectSrc);
    const count = signal(0, 'browserCount');
    effect(function browserReader() { count.get(); });
    return {
      summary: globalThis.__kensington_inspect__(),
      detail: globalThis.__kensington_inspect__('browserCount'),
      stored: sessionStorage.getItem('__kensington_inspect__'),
    };
  }, withInspect(bundle));
  expect(result.summary).toMatch(/^kensington inspect {2}tick=\d+\nsignals=\d+ computeds=\d+ effects=\d+ bindings=\d+/);
  expect(result.detail).toMatch(/^signal#\d+ "browserCount"/);
  expect(result.detail).toMatch(/subscribers \(1\) {2}effect#\d+/);
  expect(result.stored).toBe('1');
});

test('inspect: activation persists across a reload and turns off with =0', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  await page.evaluate(loadBoth, withInspect(bundle));
  await page.goto(PLAIN);
  const reloaded = await page.evaluate(async ([src, inspectSrc]) => {
    await import(src);
    await import(inspectSrc);
    return typeof globalThis.__kensington_inspect__;
  }, withInspect(bundle));
  expect(reloaded).toBe('function');

  await page.goto(OFF);
  const off = await page.evaluate(async ([src, inspectSrc]) => {
    await import(src);
    const { inspect } = await import(inspectSrc);
    return {
      global: typeof globalThis.__kensington_inspect__,
      stored: sessionStorage.getItem('__kensington_inspect__'),
      text: inspect(),
    };
  }, withInspect(bundle));
  expect(off.global).toBe('undefined');
  expect(off.stored).toBe(null);
  expect(off.text).toMatch(/^inspect: not activated in this browser tab\./);
});

test('inspect: DOM bindings report their element and bound target', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const text = await page.evaluate(async ([src, inspectSrc]) => {
    const { signal, t } = await import(src);
    await import(inspectSrc);
    const title = signal('Save');
    const disabled = signal(false);
    document.body.append(t.button({ id: 'save', class: 'primary', disabled, title }, 'Save').toElement());
    return globalThis.__kensington_inspect__({ kind: 'binding', limit: 0 });
  }, withInspect(bundle));
  expect(text).toMatch(/^binding, since load \(2\)/);
  expect(text).toMatch(/binding#\d+ button#save\.primary \[[^\]]+\]/);
  expect(text).not.toContain('(detached)');
});

test('inspect: a removed binding stops, and a persist binding pauses', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    const { signal, t } = await import(src);
    await import(inspectSrc);
    const plain = t.span({ class: signal('a') }).toElement();
    const kept = t.span({ class: signal('b'), persist: true }).toElement();
    document.body.append(plain, kept);
    const [plainId, keptId] = globalThis.__kensington_inspect__({ kind: 'binding', limit: 0 })
      .match(/binding#\d+/g).map(ref => Number(ref.slice('binding#'.length)));
    plain.remove();
    kept.remove();
    // Let the removal observer stop and pause the bindings.
    await new Promise(resolve => { setTimeout(resolve, 0); });
    return {
      plain: globalThis.__kensington_inspect__(plainId),
      kept: globalThis.__kensington_inspect__(keptId),
    };
  }, withInspect(bundle));
  expect(result.plain).toMatch(/state {2}stopped/);
  expect(result.kept).toMatch(/state {2}paused/);
});

test('inspect: moving a bound node within its parent keeps its binding active', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const text = await page.evaluate(async ([src, inspectSrc]) => {
    const { signal, t } = await import(src);
    await import(inspectSrc);
    const moving = t.li({ persist: true }, [t.span({ class: signal('a') })]).toElement();
    const ul = document.createElement('ul');
    ul.append(moving, document.createElement('li'));
    document.body.append(ul);
    await new Promise(resolve => { setTimeout(resolve, 0); });
    ul.append(moving);
    await new Promise(resolve => { setTimeout(resolve, 0); });
    return globalThis.__kensington_inspect__({ kind: 'binding', limit: 0 });
  }, withInspect(bundle));
  expect(text).toMatch(/binding#\d+ span[^\n]*state=active/);
});

test('inspect: a binding left detached across two summaries is reported as a leak', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    const { signal, t } = await import(src);
    await import(inspectSrc);
    // Built but never inserted. Its binding stays subscribed.
    globalThis.heldElement = t.span({ class: 'toast', title: signal('hi') }).toElement();
    const first = globalThis.__kensington_inspect__();
    const second = globalThis.__kensington_inspect__();
    return { first, second };
  }, withInspect(bundle));
  expect(result.first).not.toMatch(/\nleaks \(/);
  expect(result.second).toMatch(/leaks \(1\)\n {2}binding#\d+ span\.toast \(detached\)[^\n]*element not connected, still subscribed/);
});

test('inspect: a computed that loses its subscribers is reported as sleeping', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    const { computed, effect, signal } = await import(src);
    await import(inspectSrc);
    const base = signal(4);
    const plusOne = computed(function browserPlusOne() { return base.get() + 1; });
    const handle = effect(() => { plusOne.get(); });
    handle.stop();
    base.set(10);
    const asleep = globalThis.__kensington_inspect__('browserPlusOne');
    effect(() => { plusOne.get(); });
    return { asleep, awake: globalThis.__kensington_inspect__('browserPlusOne') };
  }, withInspect(bundle));
  expect(result.asleep).toMatch(/value {2}5\n {2}stale {2}sleeping/);
  expect(result.awake).toMatch(/value {2}11\n/);
  expect(result.awake).not.toMatch(/\n {2}stale {2}/);
});

test('inspect: a dist bundle and source ESM on one page share one registry', async ({ page, bundle }) => {
  test.skip(bundle !== '/esm/index.js', 'runs once, from the source project');
  await page.goto(ON);
  const text = await page.evaluate(async () => {
    const source = await import('/esm/index.js');
    const dist = await import('/dist/kensington.js');
    const { inspect } = await import('/esm/inspect-register.js');
    source.signal(1, 'fromSource');
    dist.signal(2, 'fromDist');
    return inspect({ kind: 'signal', limit: 0 });
  });
  expect(text).toContain('"fromSource"');
  expect(text).toContain('"fromDist"');
});

test('inspect: a selector lists the bindings that drive matching elements', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    const { signal, t } = await import(src);
    await import(inspectSrc);
    const disabled = signal(false);
    const title = signal('Save');
    document.body.append(t.div([
      t.button({ id: 'save', class: 'primary', disabled, title }, 'Save'),
      t.button({ id: 'other', title: signal('Other') }, 'Other'),
    ]).toElement());
    return {
      save: globalThis.__kensington_inspect__({ selector: '#save' }),
      primary: globalThis.__kensington_inspect__({ selector: 'button.primary', sort: 'time' }),
      none: globalThis.__kensington_inspect__({ selector: '.nothing' }),
      invalid: globalThis.__kensington_inspect__({ selector: '##' }),
      clash: globalThis.__kensington_inspect__({ selector: '#save', kind: 'effect' }),
      grouped: globalThis.__kensington_inspect__({ selector: '#save', group: 'source' }),
    };
  }, withInspect(bundle));
  expect(result.save).toMatch(/^bindings matching #save, since load \(2\)/);
  expect(result.save.match(/binding#\d+ button#save\.primary \[/g)).toHaveLength(2);
  expect(result.save).not.toContain('#other');
  // Selector calls are drill-downs and no summary was taken, so the window runs from load.
  expect(result.primary).toMatch(/^bindings matching button\.primary by time, since load\b/);
  expect(result.none).toMatch(/^bindings matching \.nothing, since load \(0\)/);
  expect(result.invalid).toMatch(/"##" is not a valid CSS selector/);
  expect(result.clash).toMatch(/selector lists bindings, so it cannot be combined with another kind/);
  expect(result.grouped).toMatch(/^entities by source \(\d+\)/);
});

test('inspect: a runaway loop in a page is reported by name', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    const { applyPendingReactiveUpdates, effect, signal } = await import(src);
    await import(inspectSrc);
    const spinning = signal(0, 'pageSpinner');
    effect(function pageSpinReader() { spinning.get(); });
    globalThis.__kensington_inspect__();
    for (let i = 1; i <= 600; i++) {
      spinning.set(i);
      applyPendingReactiveUpdates();
    }
    return globalThis.__kensington_inspect__();
  }, withInspect(bundle));
  expect(result).toMatch(/\nrunaway \(2\)/);
  expect(result).toMatch(/signal#\d+ "pageSpinner"[^\n]*set about \d+ per second/);
  expect(result).toMatch(/runaway-effect {2}effect#\d+ "pageSpinReader"/);
});

test('inspect: uncaught errors and rejected promises show up in the summary', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  page.on('pageerror', () => {});
  await page.goto(ON);
  const text = await page.evaluate(async ([src, inspectSrc]) => {
    await import(src);
    await import(inspectSrc);
    setTimeout(() => { throw new Error('outside the graph'); }, 0);
    Promise.reject(new Error('nobody caught this'));
    await new Promise(resolve => { setTimeout(resolve, 100); });
    return globalThis.__kensington_inspect__();
  }, withInspect(bundle));
  expect(text).toMatch(/warnings \(2, last 50 kept\)/);
  expect(text).toMatch(/uncaught-error {2}[^\n]*\n {4}[^\n]*outside the graph/);
  expect(text).toMatch(/unhandled-rejection {2}[^\n]*\n {4}Error: nobody caught this/);
});

test('inspect: says so when inspect is on but its module was never bundled', async ({ page, bundle }) => {
  test.skip(bundle !== '/esm/index.js', 'checks the source modules once');
  const messages = [];
  page.on('console', message => { messages.push(message.text()); });
  await page.goto(ON);
  // kensington/reactive does not include the inspect module, which is what a bundler that
  // drops unused re-exports leaves behind.
  await page.evaluate(async () => { await import('/esm/reactive.js'); });
  await page.waitForTimeout(2000);
  expect(messages.some(line => line.includes('the inspect module is not loaded'))).toBe(true);
  expect(messages.find(line => line.includes('the inspect module'))).toContain("import 'kensington/inspect'");

  messages.length = 0;
  await page.goto(ON);
  await page.evaluate(loadBoth, withInspect(bundle));
  await page.waitForTimeout(2000);
  expect(messages.some(line => line.includes('the inspect module is not loaded'))).toBe(false);
});

test('inspect: reports a binding stopped by a move once its element is back', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    const { signal, t } = await import(src);
    await import(inspectSrc);
    const progress = signal(0, 'browserProgress');
    const kept = signal(0, 'browserKept');
    const list = t.ol([
      t.li({ id: 'moved' }, progress),
      t.li({ id: 'kept', persist: true }, kept),
    ]).toElement();
    document.body.append(list);
    const moved = document.getElementById('moved');
    const persisted = document.getElementById('kept');
    moved.remove();
    persisted.remove();
    await new Promise(resolve => { requestAnimationFrame(resolve); });
    list.append(moved, persisted);
    await new Promise(resolve => { requestAnimationFrame(resolve); });
    // set but unread is measured from a summary, and is never shown on the first one.
    globalThis.__kensington_inspect__();
    progress.set(1);
    kept.set(1);
    await new Promise(resolve => { setTimeout(resolve, 0); });
    const summary = globalThis.__kensington_inspect__();
    const data = JSON.parse(globalThis.__kensington_inspect__({ format: 'json' }));
    return { summary, data, movedText: moved.textContent, keptText: persisted.textContent };
  }, withInspect(bundle));
  expect(result.movedText).toBe('0');
  expect(result.keptText).toBe('1');
  expect(result.summary).toMatch(/\nstopped but back on the page \(1\)\n {2}binding#\d+ li#moved \[\(content\)\] reading signal#\d+ {2}stopped in tick \d+ when its element left the page, and the element is back\.\n {4}Add persist: true to the tag/);
  expect(result.summary).toMatch(/\nset but unread \(1\)\n {2}signal#\d+ "browserProgress"/);
  expect(result.data.stoppedOnPage).toHaveLength(1);
  expect(result.data.stoppedOnPage[0].element).toBe('li#moved [(content)]');
});

test('inspect: why names a binding stopped by a move, from a CSS selector', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    const { signal, t } = await import(src);
    await import(inspectSrc);
    const status = signal('idle', 'browserWhyStatus');
    const list = t.ul([t.li({ id: 'why-moved' }, status)]).toElement();
    document.body.append(list);
    const moved = document.getElementById('why-moved');
    moved.remove();
    await new Promise(resolve => { requestAnimationFrame(resolve); });
    list.append(moved);
    await new Promise(resolve => { requestAnimationFrame(resolve); });
    globalThis.__kensington_inspect__();
    status.set('done');
    await new Promise(resolve => { setTimeout(resolve, 0); });
    return globalThis.__kensington_inspect__.why('#why-moved');
  }, withInspect(bundle));
  expect(result).toMatch(/^why binding#\d+ li#why-moved \[\(content\)\]/);
  // A bundle names its own position after the element, so allow one source location there.
  expect(result).toMatch(/\n {2}verdict {2}binding#\d+ li#why-moved \[\(content\)\](?: \S+)? stopped, but its element is on the page\.(?:\n {4}[^\n]*)*?\n {4}[^\n]*persist: true/);
});

test('inspect: window listeners added again without removal pile up by line', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    await import(src);
    await import(inspectSrc);
    const code = [
      'export function wire() {',
      '  window.addEventListener("keydown", () => {});',
      '}',
      'export function wireOnce(handler) {',
      '  window.addEventListener("resize", handler);',
      '}',
    ].join('\n');
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    const { wire, wireOnce } = await import(url);
    globalThis.__kensington_inspect__();
    function onResize() {}
    for (let i = 0; i < 3; i++) {
      wire();
      wireOnce(onResize);
    }
    const summary = globalThis.__kensington_inspect__();
    window.removeEventListener('resize', onResize);
    return { summary };
  }, withInspect(bundle));
  expect(result.summary).toMatch(/\ntimers and listeners piling up \(1\)\n {2}window keydown by .*:2:\d+ {2}3 active, up from 0 at last summary\./);
  expect(result.summary).not.toMatch(/window resize/);
});

test('inspect: listener tracking handles aborted and re-registered callbacks', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    await import(src);
    await import(inspectSrc);
    const registration = `export function register(callback, signal) {
      document.addEventListener('inspect-probe', callback, { signal });
    }`;
    const url = URL.createObjectURL(new Blob([registration], { type: 'text/javascript' }));
    const { register } = await import(url);
    URL.revokeObjectURL(url);
    const inspect = globalThis.__kensington_inspect__;
    const since = inspect.checkpoint();
    const snapshot = () => JSON.parse(inspect({ format: 'json', since })).pilingUp;
    const aborted = new AbortController();
    aborted.abort();
    const first = new AbortController();
    const second = new AbortController();
    let calls = 0;
    const listener = () => { calls++; };
    const other = () => { calls++; };
    register(listener, aborted.signal);
    register(other, aborted.signal);
    const ignored = snapshot();
    register(listener, first.signal);
    document.removeEventListener('inspect-probe', listener);
    first.abort();
    register(listener, second.signal);
    register(other, second.signal);
    document.dispatchEvent(new Event('inspect-probe'));
    const active = snapshot();
    second.abort();
    document.dispatchEvent(new Event('inspect-probe'));
    return { ignored, active, afterAbort: snapshot(), calls };
  }, withInspect(bundle));
  expect(result.ignored).toEqual([]);
  expect(result.active).toEqual([expect.objectContaining({ what: 'document inspect-probe', active: 2 })]);
  expect(result.afterAbort).toEqual([]);
  expect(result.calls).toBe(2);
});

test('inspect: a window listener removed through EventTarget.prototype is released', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    await import(src);
    await import(inspectSrc);
    const registration = `export function register(callback) {
      window.addEventListener('resize', callback);
    }`;
    const url = URL.createObjectURL(new Blob([registration], { type: 'text/javascript' }));
    const { register } = await import(url);
    URL.revokeObjectURL(url);
    const inspect = globalThis.__kensington_inspect__;
    const since = inspect.checkpoint();
    for (let i = 0; i < 5; i++) {
      const callback = () => {};
      register(callback);
      EventTarget.prototype.removeEventListener.call(window, 'resize', callback);
    }
    const remove = EventTarget.prototype.removeEventListener;
    const descriptor = Object.getOwnPropertyDescriptor(EventTarget.prototype, 'removeEventListener');
    return {
      pilingUp: JSON.parse(inspect({ format: 'json', since })).pilingUp,
      shape: [remove.name, remove.length, descriptor.writable, descriptor.enumerable, descriptor.configurable],
    };
  }, withInspect(bundle));
  expect(result.pilingUp).toEqual([]);
  expect(result.shape).toEqual(['removeEventListener', 2, true, true, true]);
});

test('inspect: the globals it wraps keep their own names, in minified bundles too', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const { names, report } = await page.evaluate(async ([src, inspectSrc]) => {
    await import(src);
    await import(inspectSrc);
    const namesPerRun = [];
    const text = await globalThis.__kensington_inspect__.repeat(() => {
      namesPerRun.push({
        setTimeout: setTimeout.name,
        setInterval: setInterval.name,
        clearTimeout: clearTimeout.name,
        clearInterval: clearInterval.name,
        queueMicrotask: queueMicrotask.name,
        then: Promise.prototype.then.name,
        define: customElements.define.name,
        now: Date.now.name,
        performanceNow: performance.now.name,
        windowAdd: window.addEventListener.name,
        windowRemove: window.removeEventListener.name,
        documentAdd: document.addEventListener.name,
        prototypeRemove: EventTarget.prototype.removeEventListener.name,
      });
    }, { times: 2, format: 'json' });
    return { names: namesPerRun, report: JSON.parse(text) };
  }, withInspect(bundle));
  expect(report.error).toBeUndefined();
  expect(report.failed).toBeNull();
  expect(report.times).toBe(2);
  expect(names).toHaveLength(3);
  const expected = {
    setTimeout: 'setTimeout',
    setInterval: 'setInterval',
    clearTimeout: 'clearTimeout',
    clearInterval: 'clearInterval',
    queueMicrotask: 'queueMicrotask',
    then: 'then',
    define: 'define',
    now: 'now',
    performanceNow: 'now',
    windowAdd: 'addEventListener',
    windowRemove: 'removeEventListener',
    documentAdd: 'addEventListener',
    prototypeRemove: 'removeEventListener',
  };
  expect(names).toEqual([expected, expected, expected]);
});

test('inspect: a window event type leaves no listener once its listeners go', async ({ page, bundle, browserName }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  test.skip(browserName !== 'chromium', 'counts listeners through the Chrome DevTools Protocol');
  await page.goto(ON);
  await page.evaluate(loadBoth, withInspect(bundle));
  const cdp = await page.context().newCDPSession(page);
  async function windowListeners() {
    const { result } = await cdp.send('Runtime.evaluate', { expression: 'window' });
    const { listeners } = await cdp.send('DOMDebugger.getEventListeners', { objectId: result.objectId });
    return listeners.length;
  }
  const before = await windowListeners();
  await page.evaluate(() => {
    for (let i = 0; i < 200; i++) {
      const callback = () => {};
      window.addEventListener(`row:${i}`, callback);
      window.removeEventListener(`row:${i}`, callback);
    }
  });
  expect(await windowListeners()).toBe(before);
});

test('inspect: lists an element that something else changed after its binding wrote it', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    const { signal, t } = await import(src);
    await import(inspectSrc);
    const total = signal('$30', 'pageTotal');
    const state = signal('open', 'pageState');
    const draft = signal('kept', 'pageDraft');
    const root = t.div([
      t.span({ id: 'page-total' }, total),
      t.p({ id: 'page-state', data: { state } }, 'status'),
      t.input({ id: 'page-draft', prop: { value: draft } }),
      t.span({ id: 'page-clean' }, signal('fine', 'pageClean')),
    ]).toElement();
    document.body.append(root);
    await new Promise(resolve => { setTimeout(resolve, 0); });
    const inspect = globalThis.__kensington_inspect__;
    const quiet = JSON.parse(inspect({ format: 'json' })).pageMismatches;
    // Code outside the binding changes the element directly.
    document.getElementById('page-total').firstElementChild?.remove();
    const totalSpan = document.getElementById('page-total');
    for (const node of [...totalSpan.childNodes]) {
      if (node.nodeType === 3) {
        node.data = '$99';
      }
    }
    document.getElementById('page-state').setAttribute('data-state', 'closed');
    // A focused input the user is typing in is never reported.
    const input = document.getElementById('page-draft');
    input.focus();
    input.value = 'typing';
    const summary = inspect();
    const data = JSON.parse(inspect({ format: 'json' }));
    const why = inspect.why('#page-total');
    return { quiet, summary, data, why };
  }, withInspect(bundle));
  expect(result.quiet).toEqual([]);
  // The cause is a guess, so it is listed under possible problems, not as a fact.
  expect(result.summary).not.toMatch(/\npage differs from state/);
  expect(result.summary).toMatch(/\npossible problems \(2\)\n/);
  expect(result.summary).toMatch(/binding#\d+ span#page-total \[\(content\)\] reading signal#\d+ {2}shows "\$99", but showed "\$30" right after the binding wrote "\$30"\.\n {4}The user, the browser, or other code changed the element/);
  expect(result.summary).toMatch(/binding#\d+ p#page-state \[data-state\] reading signal#\d+ {2}shows "closed", but showed "open" right after the binding wrote "open"/);
  expect(result.summary).not.toMatch(/page-draft/);
  expect(result.data.pageMismatches).toHaveLength(0);
  expect(result.data.pageChanged).toHaveLength(2);
  expect(result.summary).toContain(`\ndrill down  inspect.why(${result.data.pageChanged[0].id})`);
  expect(result.data.possibleProblems.map(item => item.type)).toEqual(['pageChanged', 'pageChanged']);
  expect(result.why).toMatch(/verdict {2}binding#\d+ span#page-total \[\(content\)\](?: \S+)? shows "\$99", but showed "\$30" right after it wrote "\$30"/);
});

test('inspect: the page check ignores the browser normalizing what a binding wrote', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    const { signal, t } = await import(src);
    await import(inspectSrc);
    const inspect = globalThis.__kensington_inspect__;
    inspect();
    const root = t.div([
      t.input({ type: 'range', min: 0, max: 100, prop: { value: signal(150, 'normalVolume') } }),
      t.input({ type: 'email', prop: { value: signal(' a@b.c ', 'normalEmail') } }),
      t.input({ type: 'checkbox', prop: { checked: signal(1, 'normalChecked') } }),
      t.textarea({ prop: { value: signal('a\r\nb', 'normalNotes') } }),
      t.div({ prop: { innerHTML: signal('<b>x</b><br/>', 'normalHtml') } }),
      t.div({ prop: { hidden: signal(1, 'normalHidden') } }, 'x'),
      t.div({ style: { height: '20px', overflow: 'auto' }, prop: { scrollTop: signal(400, 'normalScroll') } }, 'short'),
      t.button({ 'aria-pressed': signal(true, 'normalPressed'), hidden: signal(false, 'normalHid') }, 'x'),
      t.div(signal('  a  b  ', 'normalSpaces')),
    ]).toElement();
    document.body.append(root);
    await new Promise(resolve => { setTimeout(resolve, 30); });
    return { summary: inspect(), data: JSON.parse(inspect({ format: 'json' })) };
  }, withInspect(bundle));
  expect(result.summary).toMatch(/^kensington inspect /);
  expect(result.data.error).toBeUndefined();
  expect(result.summary).not.toMatch(/page differs from state|possible problems/);
  expect(result.data.pageMismatches).toEqual([]);
  expect(result.data.pageChanged).toEqual([]);
});

test('inspect: the page check calls a user change possible and prints empty as present', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    const { signal, t } = await import(src);
    await import(inspectSrc);
    const inspect = globalThis.__kensington_inspect__;
    const open = signal(false, 'userDetailsOpen');
    const details = t.details({ open }, [t.summary('more'), 'body']).toElement();
    document.body.append(details);
    await new Promise(resolve => { setTimeout(resolve, 30); });
    inspect();
    details.querySelector('summary').click();
    await new Promise(resolve => { setTimeout(resolve, 30); });
    return inspect();
  }, withInspect(bundle));
  expect(result).not.toMatch(/\npage differs from state/);
  expect(result).toMatch(/\npossible problems \(1\)\n {2}binding#\d+ details \[open\] reading signal#\d+ {2}shows present, but showed no attribute right after the binding wrote false\.\n {4}The user, the browser, or other code changed the element after the binding wrote it/);
});

test('inspect: the page check says when code replaced a content binding with text', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    const { signal, t } = await import(src);
    await import(inspectSrc);
    const inspect = globalThis.__kensington_inspect__;
    const element = t.div({ id: 'greeting' }, ['Hello ', signal('Ada', 'greetingName')]).toElement();
    document.body.append(element);
    await new Promise(resolve => { setTimeout(resolve, 30); });
    inspect();
    element.textContent = 'Hello Grace';
    return { summary: inspect(), data: JSON.parse(inspect({ format: 'json' })) };
  }, withInspect(bundle));
  expect(result.summary).toMatch(/\npossible problems \(1\)\n {2}binding#\d+ div#greeting \[\(content\)\] reading signal#\d+ {2}the comments that mark where this binding writes are gone, so it can no longer update the page\.\n {4}The element now reads "Hello Grace"/);
  expect(result.data.pageChanged).toEqual([expect.objectContaining({ removed: true, shown: '"Hello Grace"' })]);
});

test('inspect: the page check says a binding whose last run threw did not miss a change', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    const { applyPendingReactiveUpdates, signal, t } = await import(src);
    await import(inspectSrc);
    const inspect = globalThis.__kensington_inspect__;
    const quantity = signal(1, 'threwQuantity');
    document.body.append(t.input({ type: 'number', prop: { valueAsNumber: quantity } }).toElement());
    await new Promise(resolve => { setTimeout(resolve, 30); });
    inspect();
    quantity.set(Infinity);
    try {
      applyPendingReactiveUpdates();
    } catch {
      // The binding's error is rethrown. The summary reports it.
    }
    await new Promise(resolve => { setTimeout(resolve, 30); });
    return { summary: inspect(), data: JSON.parse(inspect({ format: 'json' })) };
  }, withInspect(bundle));
  expect(result.summary).not.toMatch(/missed a change/);
  expect(result.summary).toMatch(/\npage differs from state \(1, 1 new\)\n {2}new {2}binding#\d+ input \[prop:valueAsNumber\] reading signal#\d+ {2}last wrote 1, but it now holds Infinity\.\n {4}Its last run threw/);
  expect(result.data.pageMismatches).toEqual([expect.objectContaining({ behind: true, threw: true })]);
});

test('inspect: the page check skips an input the user is typing in inside a shadow root', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    const { signal, t } = await import(src);
    await import(inspectSrc);
    const inspect = globalThis.__kensington_inspect__;
    const name = signal('Ada', 'shadowName');
    const host = document.createElement('div');
    document.body.append(host);
    const root = host.attachShadow({ mode: 'open' });
    const input = t.input({ prop: { value: name }, onchange: event => name.set(event.target.value) }).toElement();
    root.append(input);
    await new Promise(resolve => { setTimeout(resolve, 30); });
    inspect();
    input.focus();
    document.execCommand('insertText', false, ' L');
    return { typed: input.value, summary: inspect() };
  }, withInspect(bundle));
  expect(result.typed).toBe('Ada L');
  expect(result.summary).not.toMatch(/possible problems/);
  expect(result.summary).not.toMatch(/page differs from state/);
});

test('inspect: the page check says a select value did not take without its options', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    const { computed, signal, t } = await import(src);
    await import(inspectSrc);
    const inspect = globalThis.__kensington_inspect__;
    const options = signal([], 'selectOptions');
    const choice = signal('b', 'selectChoice');
    const ready = signal('b', 'selectReady');
    const select = t.select({ prop: { value: choice } }, [
      computed(() => options.get().map(option => t.option({ value: option }, option))),
    ]).toElement();
    const choices = [t.option({ value: 'a' }, 'a'), t.option({ value: 'b' }, 'b')];
    const staticSelect = t.select({ prop: { value: ready } }, choices).toElement();
    document.body.append(select, staticSelect);
    await new Promise(resolve => { setTimeout(resolve, 30); });
    inspect();
    options.set(['a', 'b', 'c']);
    await new Promise(resolve => { setTimeout(resolve, 30); });
    return { value: select.value, summary: inspect(), data: JSON.parse(inspect({ format: 'json' })) };
  }, withInspect(bundle));
  expect(result.value).toBe('a');
  expect(result.summary).toMatch(/\npage differs from state \(1\)\n {2}binding#\d+ select \[prop:value\] reading signal#\d+ {2}wrote "b", but the element read back "" right after, so the write did not take\.\n {4}It shows "a" now\.\n {4}For a select, that usually means no option with that value existed yet/);
  expect(result.summary).not.toMatch(/possible problems/);
  expect(result.data.pageMismatches).toEqual([
    expect.objectContaining({ writeRefused: true, shown: '"a"', shownAfterWrite: '""' }),
  ]);
  expect(result.data.pageChanged).toEqual([]);
});

test('inspect: the page check takes a blank value that an input reads back empty', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    const { signal, t } = await import(src);
    await import(inspectSrc);
    const inspect = globalThis.__kensington_inspect__;
    const email = signal('  ', 'blankEmail');
    const note = signal('\n', 'blankNote');
    const site = signal(' 5 ', 'paddedUrl');
    const fields = [
      t.input({ type: 'email', prop: { value: email } }).toElement(),
      t.input({ type: 'text', prop: { value: note } }).toElement(),
      t.input({ type: 'url', prop: { value: site } }).toElement(),
    ];
    document.body.append(...fields);
    await new Promise(resolve => { setTimeout(resolve, 30); });
    return {
      values: fields.map(field => field.value),
      summary: inspect(),
      data: JSON.parse(inspect({ format: 'json' })),
    };
  }, withInspect(bundle));
  expect(result.values[0]).toBe('');
  expect(result.values[1]).toBe('');
  expect(result.summary).not.toMatch(/did not take/);
  expect(result.data.pageMismatches).toEqual([]);
});

test('inspect: repeat keeps detached bindings apart from list rows that come and go', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    const { signal, t } = await import(src);
    await import(inspectSrc);
    const inspect = globalThis.__kensington_inspect__;
    const store = signal('x', 'repeatChurnStore');
    const items = signal([{ id: 1 }, { id: 2 }], 'repeatChurnItems');
    document.body.append(t.ul(items.mapWithKey('id', () => t.li(t.span(store)))).toElement());
    // A poller adds a row and removes it again, on and on.
    const poller = { on: true };
    let next = 10;
    (async () => {
      while (poller.on) {
        items.set([...items.get(), { id: next++ }]);
        await new Promise(resolve => { setTimeout(resolve, 7); });
        items.set(items.get().slice(0, -1));
        await new Promise(resolve => { setTimeout(resolve, 5); });
      }
    })();
    const held = [];
    try {
      return await inspect.repeat(() => { held.push(t.span(store).toElement()); }, { wait: 10, times: 4 });
    } finally {
      poller.on = false;
    }
  }, withInspect(bundle));
  expect(result).toMatch(/\ngrew on every repeat \(1\)\n {2}bindings on <span> elements not on the page(?:, made at \S+)? {2}\d+ -> \d+, about 1 per repeat/);
  // The poller's rows are other code's work, so they are never counted as the action's. They may
  // show in the section for other code, depending on where the poller is when the repeat ends.
  expect(result.split('\ncreated during the repeat by code outside the action')[0]).not.toMatch(/cached rows|row item signals/);
});

test('inspect: repeat names the list that owns growing rows, and counts them once', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    const { signal, t } = await import(src);
    await import(inspectSrc);
    const inspect = globalThis.__kensington_inspect__;
    const messages = signal([], 'repeatRowMessages');
    let panel;
    let next = 0;
    return inspect.repeat(() => {
      if (panel === undefined) {
        const rows = messages.mapWithKey('id', function repeatRowList(message) { return t.li(message.text); });
        panel = t.ul(rows).toElement();
        document.body.append(panel);
      }
      messages.set([...messages.get(), { id: next++, text: 'hi' }]);
    }, { times: 3 });
  }, withInspect(bundle));
  // The rows and their item signals are one leak, so the list shows once.
  expect(result).toMatch(/\ngrew on every repeat \(1\)\n {2}(?:cached rows|row item signals with subscribers) in mapWithKey computed#\d+ "repeatRowList" {2}1 -> 4, about 1 per repeat/);
  expect(result).not.toMatch(/created at an unknown line/);
});

test('inspect: repeat reports window listeners an action adds and never removes', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    await import(src);
    await import(inspectSrc);
    const code = [
      'export function openPanel() {',
      '  window.addEventListener("resize", () => {});',
      '}',
      'export function openTidyPanel() {',
      '  const onResize = () => {};',
      '  window.addEventListener("resize", onResize);',
      '  window.removeEventListener("resize", onResize);',
      '}',
    ].join('\n');
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    const { openPanel, openTidyPanel } = await import(url);
    URL.revokeObjectURL(url);
    const inspect = globalThis.__kensington_inspect__;
    const leaky = await inspect.repeat(openPanel, { times: 3 });
    const tidy = await inspect.repeat(openTidyPanel, { times: 3 });
    return { leaky, tidy };
  }, withInspect(bundle));
  expect(result.leaky).toMatch(/window resize added at .*:2:\d+ {2}1 -> 4, about 1 per repeat/);
  expect(result.tidy).toMatch(/Nothing kept growing in what was counted/);
  expect(result.tidy).toMatch(/\nWhat counts is in agent-docs\/inspect\/repeat\.md\.$/);
  expect(result.tidy).not.toMatch(/Not counted\./);
});

test('inspect: repeat counts bindings on detached elements, not ones the page removed', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    const { signal, t } = await import(src);
    await import(inspectSrc);
    const inspect = globalThis.__kensington_inspect__;
    const count = signal(0, 'repeatDetachedCount');
    const host = document.createElement('section');
    document.body.append(host);
    const detached = await inspect.repeat(() => { t.div(count).toElement(); }, { times: 3 });
    const replaced = await inspect.repeat(() => { host.replaceChildren(t.p(count).toElement()); }, { times: 3 });
    const frames = await inspect.repeat(() => {
      (function loop() { requestAnimationFrame(loop); })();
    }, { times: 2 });
    return { detached, replaced, frames };
  }, withInspect(bundle));
  expect(result.detached).toMatch(/bindings on <div> elements not on the page(?:, made at \S+)? {2}1 -> 4, about 1 per repeat/);
  expect(result.replaced).toMatch(/Nothing kept growing in what was counted/);
  // A requestAnimationFrame loop is invisible, so the report points at the doc that says what is counted.
  expect(result.frames).toMatch(/Nothing kept growing in what was counted/);
  expect(result.frames).toMatch(/What counts is in agent-docs\/inspect\/repeat\.md/);
});

test('inspect: repeat names the app line for source core beside the dist inspect file', async ({ page, bundle }) => {
  test.skip(bundle !== '/esm/index.js', 'source core with the dist inspect file only');
  await page.goto(ON);
  const result = await page.evaluate(async () => {
    await import('/esm/index.js');
    await import('/dist/kensington-inspect.js');
    const code = 'export function openPanel() {\n  window.addEventListener("resize", () => {});\n}';
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    const { openPanel } = await import(url);
    URL.revokeObjectURL(url);
    return globalThis.__kensington_inspect__.repeat(openPanel, { times: 3 });
  });
  expect(result).toMatch(/window resize added at blob:.*:2:\d+ {2}1 -> 4, about 1 per repeat/);
  expect(result).not.toMatch(/hook\.js/);
});

test('inspect: a binding names the line that created its tag, not a shared mount helper', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    const k = await import(src);
    await import(inspectSrc);
    // Strict mode in WebKit drops the frame of a function that ends in a tail call, so these do not.
    const code = [
      'export function app({ signal, t }) {',
      '  const name = signal("x", "siteName");',
      '  const cls = signal("a", "siteClass");',
      '  function Leaf() { const leaf = t.span({ class: cls }, [name]); return leaf; }',
      '  function Wrap(n, child) { return n === 0 ? child() : t.div([Wrap(n - 1, child)]); }',
      '  function mount(node) { const el = node.toElement(); document.body.append(el); return el; }',
      '  function Toast() { const toast = t.div({ class: cls }, [t.div([t.div([t.div([t.span([name])])])])]); return toast; }',
      '  return { go() { mount(Wrap(0, Leaf)); mount(Wrap(30, Leaf)); }, openToast() { mount(Toast()); } };',
      '}',
    ].join('\n');
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    const { app } = await import(url);
    URL.revokeObjectURL(url);
    const { go, openToast } = app(k);
    go();
    const inspect = globalThis.__kensington_inspect__;
    const listing = inspect({ kind: 'binding', limit: 0 });
    const repeat = await inspect.repeat(openToast, { times: 3 });
    return { listing, repeat };
  }, withInspect(bundle));
  const lines = result.listing.split('\n').filter(line => /binding#\d+ span/.test(line));
  expect(lines).toHaveLength(4);
  for (const line of lines) {
    expect(line).toMatch(/ blob:\S+:4:\d+ {2}state=active/);
  }
  expect(result.repeat).toMatch(/bindings on <div> elements, made at blob:\S+:7:\d+ {2}1 -> 4, about 1 per repeat/);
  expect(result.repeat).toMatch(/bindings on <span> elements, made at blob:\S+:7:\d+ {2}1 -> 4, about 1 per repeat/);
  expect(result.repeat).not.toMatch(/made at blob:\S+:6:\d+/);
});

test('inspect: repeat counts what the action makes in a flush, a frame, and a callback', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    const { effect, signal, t } = await import(src);
    await import(inspectSrc);
    const inspect = globalThis.__kensington_inspect__;
    const label = signal('x', 'flushLabel');
    const open = signal(0, 'flushOpen');
    const host = document.createElement('section');
    document.body.append(host);
    // An effect from before the repeat renders a panel each time the action bumps open.
    effect(function flushRender() {
      if (open.get() > 0) {
        document.body.append(t.p(label).toElement());
      }
    });
    const flush = await inspect.repeat(() => { open.set(open.get() + 1); }, { times: 3 });
    const frame = await inspect.repeat(() => {
      requestAnimationFrame(() => { document.body.append(t.em(label).toElement()); });
    }, { times: 3, wait: 40 });
    // A listener from code run through evaluate names no line, so it comes from a module.
    const code = 'export function listen() {\n  window.addEventListener("resize", () => {});\n}';
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    const { listen } = await import(url);
    URL.revokeObjectURL(url);
    const connected = await inspect.repeat(() => {
      host.append(t.div('x').addConnectedCallback(listen).toElement());
    }, { times: 3 });
    return { flush, frame, connected };
  }, withInspect(bundle));
  expect(result.flush).toMatch(/\ngrew on every repeat \(1\)\n {2}bindings on <p> elements[^\n]* {2}1 -> 4, about 1 per repeat/);
  expect(result.frame).toMatch(/\ngrew after the action returned \(1\)\n {2}bindings on <em> elements[^\n]* {2}1 -> 4, grew in 3 of 3 runs/);
  expect(result.connected).toMatch(/\ngrew on every repeat \(1\)\n {2}window resize added at blob:\S+:2:\d+ {2}1 -> 4/);
});

test('inspect: the page check trusts a custom element that stored what it was given', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    const k = await import(src);
    await import(inspectSrc);
    const { computed, signal } = k;
    const t = new k.default();
    const inspect = globalThis.__kensington_inspect__;
    customElements.define('spec-switch', class extends HTMLElement { checked = false; });
    customElements.define('spec-picker', class extends HTMLElement { selectedIndex = 0; });
    customElements.define('spec-field', class extends HTMLElement {
      #value = '';
      #ready = false;
      set value(next) { this.#value = next; }
      get value() { return this.#ready ? this.#value : ''; }
      connectedCallback() { requestAnimationFrame(() => { this.#ready = true; }); }
    });
    const items = signal([1, 2, 3], 'customItems');
    document.body.append(
      t.createCustomTag('spec-switch')({ prop: { checked: computed(() => items.get().length) } }).toElement(),
      t.createCustomTag('spec-picker')({ prop: { selectedIndex: signal('2', 'customIndex') } }).toElement(),
      t.createCustomTag('later-switch')({ prop: { checked: signal('on', 'customLater') } }).toElement(),
      t.createCustomTag('spec-field')({ prop: { value: signal('hello', 'customField') } }).toElement(),
    );
    const early = inspect();
    await new Promise(resolve => { setTimeout(resolve, 30); });
    return { early, later: inspect() };
  }, withInspect(bundle));
  expect(result.early).not.toMatch(/page differs from state/);
  expect(result.later).not.toMatch(/page differs from state/);
});

test('inspect: the page check accepts NaN in a number input and skips a focused one', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    const { signal, t } = await import(src);
    await import(inspectSrc);
    const inspect = globalThis.__kensington_inspect__;
    const wait = () => new Promise(resolve => { setTimeout(resolve, 30); });
    const amount = signal(5, 'numberAmount');
    function onInput(event) {
      amount.set(event.target.valueAsNumber);
    }
    const input = t.input({ type: 'number', prop: { value: amount }, oninput: onInput }).toElement();
    const range = t.input({ type: 'range', prop: { value: signal(Infinity, 'numberRange') } }).toElement();
    document.body.append(input, range);
    await wait();
    input.focus();
    input.select();
    document.execCommand('delete');
    await wait();
    const cleared = inspect();
    document.execCommand('insertText', false, '-');
    await wait();
    const typing = inspect();
    input.blur();
    return { cleared, typing, after: inspect(), value: String(amount.get()) };
  }, withInspect(bundle));
  expect(result.value).toBe('NaN');
  for (const text of [result.cleared, result.typing, result.after]) {
    expect(text).not.toMatch(/page differs from state/);
  }
});

test('inspect: the page check gives a fractional selectedIndex its own hint', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const text = await page.evaluate(async ([src, inspectSrc]) => {
    const { signal, t } = await import(src);
    await import(inspectSrc);
    const index = signal(1.5, 'fractionIndex');
    document.body.append(t.select({ prop: { selectedIndex: index } }, [t.option('A'), t.option('B')]).toElement());
    await new Promise(resolve => { setTimeout(resolve, 30); });
    return globalThis.__kensington_inspect__();
  }, withInspect(bundle));
  expect(text).toMatch(/\[prop:selectedIndex\] reading signal#\d+ {2}wrote 1\.5, but the element read back 1 right after, so the write did not take\.\n {4}It shows 1 now\. selectedIndex takes a whole number, and the select drops the fraction/);
  expect(text).not.toMatch(/no option with that value existed yet/);
});

test('inspect: why on a container explains the broken binding first and names the rest', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    const { computed, signal, t } = await import(src);
    await import(inspectSrc);
    const inspect = globalThis.__kensington_inspect__;
    const qty = signal(1, 'rankQty');
    const price = signal(5, 'rankPrice');
    const names = ['a', 'b', 'c', 'd', 'e', 'f'].map(name => signal(name, `rankName-${name}`));
    const total = computed(function rankTotal() { return qty.get() * price.value; });
    const root = t.table({ id: 'rank-cart' }, [
      ...names.map(name => t.tr(t.td(name))),
      t.tr(t.td({ id: 'rank-total' }, total)),
    ]).toElement();
    document.body.append(root);
    await new Promise(resolve => { setTimeout(resolve, 0); });
    inspect();
    price.set(7);
    await new Promise(resolve => { setTimeout(resolve, 0); });
    return { selector: inspect.why('#rank-cart'), element: inspect.why(root) };
  }, withInspect(bundle));
  for (const text of [result.selector, result.element]) {
    expect(text).toMatch(/^why binding#\d+ td#rank-total \[\(content\)\]/);
    expect(text).toMatch(/\n {2}verdict {2}computed#\d+ "rankTotal" .*read signal#\d+ "rankPrice" with \.value/);
    expect(text).toMatch(/\n\n2 more matched, binding#\d+, binding#\d+\. Pass an id to ask about one of them\.$/);
  }
});

test('inspect: why words a user change as possible and resolves a rendered child', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    const { computed, signal, t } = await import(src);
    await import(inspectSrc);
    const inspect = globalThis.__kensington_inspect__;
    const agreed = signal(false, 'nativeAgreed');
    const name = signal('Ada', 'nativeName');
    const card = computed(function nativeCard() { return t.b({ id: 'native-name' }, name.get()); });
    const root = t.div([
      t.input({ id: 'native-agree', type: 'checkbox', prop: { checked: agreed } }),
      t.p({ id: 'native-card' }, card),
    ]).toElement();
    document.body.append(root);
    await new Promise(resolve => { setTimeout(resolve, 0); });
    document.getElementById('native-agree').click();
    document.getElementById('native-agree').blur();
    await new Promise(resolve => { setTimeout(resolve, 0); });
    inspect();
    return { agree: inspect.why('#native-agree'), child: inspect.why('#native-name') };
  }, withInspect(bundle));
  expect(result.agree).toMatch(/verdict {2}binding#\d+ input#native-agree \[prop:checked\].* shows true, but showed false right after it wrote false\.\n {4}The user, the browser, or other code changed the element after the binding wrote it\.\n {4}If the user changes it/);
  expect(result.agree).not.toMatch(/a script outside kensington/);
  expect(result.child).toMatch(/^why found no binding on that element\. It was rendered by the content of binding#\d+, so it explains that binding\.\n\nwhy binding#\d+ p#native-card \[\(content\)\]/);
});

test('inspect: why on an element that was never appended does not blame a later render', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    const { computed, signal, t } = await import(src);
    await import(inspectSrc);
    const inspect = globalThis.__kensington_inspect__;
    const price = signal(5, 'detachedPrice');
    const label = computed(function detachedLabel() { return `USD ${price.value}`; });
    const element = t.span({ id: 'detached-price' }, label).toElement();
    await new Promise(resolve => { setTimeout(resolve, 0); });
    inspect();
    price.set(7);
    await new Promise(resolve => { setTimeout(resolve, 0); });
    return inspect.why(element);
  }, withInspect(bundle));
  expect(result).toMatch(/\n {2}verdict {2}computed#\d+ "detachedLabel" .*read signal#\d+ "detachedPrice" with \.value/);
  expect(result).toMatch(/- is bound to an element that is not on the page yet\.\n {8}That is normal for an element from toElement\(\) before it is appended/);
  expect(result).not.toMatch(/made by a later render|different one/);
});

test('inspect: an element passed to inspect points at inspect.why', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    const { signal, t } = await import(src);
    await import(inspectSrc);
    const inspect = globalThis.__kensington_inspect__;
    const count = signal(1, 'pointerCount');
    const element = t.span(count).toElement();
    document.body.append(element);
    await new Promise(resolve => { setTimeout(resolve, 0); });
    inspect();
    count.set(2);
    await new Promise(resolve => { setTimeout(resolve, 0); });
    return { pointer: inspect(element), summary: inspect() };
  }, withInspect(bundle));
  expect(result.pointer).toMatch(/^inspect: that is an element\. Pass it to inspect\.why\(element\)/);
  expect(result.summary).toMatch(/"pointerCount"/);
});

test('inspect: why right after a set says the bindings are waiting for the flush', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    const { computed, signal, t } = await import(src);
    await import(inspectSrc);
    const inspect = globalThis.__kensington_inspect__;
    const count = signal(1, 'syncCount');
    const doubled = computed(function syncDoubled() { return count.get() * 2; });
    document.body.append(t.div([t.span({ id: 'sync-a' }, count), t.span({ id: 'sync-b' }, doubled)]).toElement());
    await new Promise(resolve => { setTimeout(resolve, 0); });
    inspect();
    count.set(5);
    const before = [inspect.why('#sync-a'), inspect.why('#sync-b')];
    await new Promise(resolve => { setTimeout(resolve, 0); });
    return { before, after: inspect.why('#sync-b') };
  }, withInspect(bundle));
  for (const text of result.before) {
    expect(text).toMatch(/\n {2}verdict {2}No break found\.\n {4}binding#\d+ has an update queued, so it is waiting for the next flush\.\n {4}Ask again after the flush/);
  }
  expect(result.after).toMatch(/\n {2}verdict {2}No break found\.\n {4}It ran 1 time since last summary/);
});

test('inspect: detail calls an unappended binding detached, and a leak as summaries do', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    const { signal, t } = await import(src);
    await import(inspectSrc);
    const inspect = globalThis.__kensington_inspect__;
    const count = signal(1, 'detailDetachedCount');
    inspect();
    globalThis.detailDetachedElement = t.span({ title: count }).toElement();
    await new Promise(resolve => { setTimeout(resolve, 0); });
    const id = Number(inspect.why(globalThis.detailDetachedElement).match(/binding#(\d+)/)[1]);
    const before = inspect(id);
    inspect();
    inspect();
    return { before, after: inspect(id) };
  }, withInspect(bundle));
  expect(result.before).toMatch(/\n {2}detached {2}bound to an element that is not on the page\.\n {4}That is normal for an element from toElement\(\) before it is appended/);
  expect(result.before).not.toMatch(/leak/);
  expect(result.after).toMatch(/\n {2}leak {2}its element is not on the page, and the last summary saw it off the page and still subscribed too/);
});

test('inspect: why on a row whose item changed in place names the item, not the list', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.goto(ON);
  const result = await page.evaluate(async ([src, inspectSrc]) => {
    const { signal, t } = await import(src);
    await import(inspectSrc);
    const inspect = globalThis.__kensington_inspect__;
    const todos = signal([{ id: 1, done: false, text: 'a' }, { id: 2, done: false, text: 'b' }], 'rowPlaceTodos');
    const rows = todos.mapWithKey('id', item => t.li({ class: item.done ? 'done' : 'open', id: `row-place-${item.id}` }, [
      t.input({
        type: 'checkbox',
        id: `row-place-check-${item.id}`,
        prop: { checked: item.done },
        onclick: () => {
          item.done = !item.done;
          todos.set([...todos.value]);
        },
      }),
      t.span(item.text),
    ]));
    document.body.append(t.ul({ id: 'row-place-list' }, rows).toElement());
    await new Promise(resolve => { setTimeout(resolve, 0); });
    inspect();
    document.querySelector('#row-place-check-1').click();
    await new Promise(resolve => { setTimeout(resolve, 0); });
    return { row: inspect.why('#row-place-1'), forward: inspect.why('rowPlaceTodos') };
  }, withInspect(bundle));
  for (const text of [result.row, result.forward]) {
    expect(text).toMatch(/\n {2}verdict {2}signal#\d+ "item 1" holds an object that was changed in place after mapWithKey last set it\.[^\n]*\n {4}Replace the item with a new object[^\n]*\n {4}It has not reached computed#\d+ "row 1"\.\n/);
    expect(text).not.toMatch(/! reran .*returned the value it already had/);
    expect(text).toMatch(/- reran 1 time since last summary returning the value it already had/);
  }
  // The forward walk goes on from the list to each row's item signal.
  expect(result.forward).toMatch(/\n {8}signal#\d+ "item 1" [^\n]*\n {10}! the break named in the verdict/);
});

test('inspect: a Playwright clock installed before load holds up no tick or repeat', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  await page.clock.install();
  await page.goto(ON);
  await page.evaluate(loadBoth, withInspect(bundle));
  // Paused, the clock's timers fire only when the test advances it.
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  const result = await page.evaluate(async ([src]) => {
    const { signal } = await import(src);
    const inspect = globalThis.__kensington_inspect__;
    const count = signal(0, 'pausedClockCount');
    inspect();
    // One write after each response, each in a task of its own.
    for (let index = 0; index < 3; index++) {
      await fetch(location.href).then(response => response.text());
      count.set(count.get() + 1);
    }
    const summary = JSON.parse(inspect({ format: 'json' }));
    const text = await inspect.repeat(() => { count.set(count.get() + 1); }, { times: 2, format: 'json' });
    const repeat = JSON.parse(text);
    return { repeated: summary.repeatedInTick.length, times: repeat.times, fakeClock: repeat.fakeClock };
  }, withInspect(bundle));
  expect(result).toEqual({ repeated: 0, times: 2, fakeClock: 'fake' });
});
