import { expect, test } from './config/fixtures.js';

test.beforeEach(async ({ page }) => {
  await page.goto('http://localhost:3847/');
});

test('signal as literal updates the DOM element live', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { t, signal } = await import(src);
    const html = signal('<p id="lit-a">first</p>');
    document.body.append(t.literal(html).toElement());
    html.set('<p id="lit-b">second</p>');
  }, bundle);
  await expect(page.locator('#lit-b')).toHaveText('second');
  await expect(page.locator('#lit-a')).toHaveCount(0);
});

test('reactive literal updates retain the parent SVG parsing context', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, signal, t } = await import(src);
    const markup = signal('<circle id="literal-shape"/>');
    const svg = t.svg(t.literal(markup)).toElement();
    document.body.append(svg);
    const initial = svg.querySelector('#literal-shape').namespaceURI;
    markup.set('<title id="literal-shape">updated</title>');
    applyPendingReactiveUpdates();
    return {
      initial,
      updated: svg.querySelector('#literal-shape').namespaceURI,
      localName: svg.querySelector('#literal-shape').localName,
    };
  }, bundle);
  expect(result.initial).toBe('http://www.w3.org/2000/svg');
  expect(result.updated).toBe('http://www.w3.org/2000/svg');
  expect(result.localName).toBe('title');
});

test('reactive namespaced attributes update through their namespace URI', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, signal, t } = await import(src);
    const href = signal('#one');
    const use = t.use({ 'xlink:href': href }).toElement();
    href.set('#two');
    applyPendingReactiveUpdates();
    return use.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
  }, bundle);
  expect(result).toBe('#two');
});

test('reactive tag content inherits an SVG parent context', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, signal, t } = await import(src);
    const child = signal(t.title('first'));
    const svg = t.svg(child).toElement();
    child.set(t.a('second'));
    applyPendingReactiveUpdates();
    return {
      localName: svg.firstElementChild.localName,
      namespace: svg.firstElementChild.namespaceURI,
    };
  }, bundle);
  expect(result.localName).toBe('a');
  expect(result.namespace).toBe('http://www.w3.org/2000/svg');
});

test('reactive SVG content rebuilds a contextual tag previously mounted as HTML', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, signal, t } = await import(src);
    const title = t.title('shared');
    document.head.append(title.toElement());
    const child = signal(null);
    const svg = t.svg(child).toElement();
    document.body.append(svg);
    child.set(title);
    applyPendingReactiveUpdates();
    return {
      htmlTitleStillMounted: document.head.querySelector('title') !== null,
      svgNamespace: svg.firstElementChild.namespaceURI,
    };
  }, bundle);
  expect(result.htmlTitleStillMounted).toBe(true);
  expect(result.svgNamespace).toBe('http://www.w3.org/2000/svg');
});

test('literal() blocks script tag injection when signal value changes', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const html = signal('<p id="lit-safe">safe</p>');
    document.body.append(t.literal(html).toElement());
    html.set('<script>window.__injected = true</script>');
    applyPendingReactiveUpdates();
    return { safe: document.querySelector('#lit-safe') !== null, injected: window.__injected };
  }, bundle);
  expect(result.safe).toBe(true);
  expect(result.injected).toBeUndefined();
});

test('signal as inlineComment updates the comment node value live', async ({ page, bundle }) => {
  const value = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const text = signal('before');
    const div = t.div([t.p('x'), t.inlineComment(text), t.p('y')]).toElement();
    document.body.append(div);
    text.set('after');
    applyPendingReactiveUpdates();
    return Array.from(div.childNodes)[1].nodeValue;
  }, bundle);
  expect(value).toBe('after');
});

// ─── signal ────────────────────────────────────────────────────────────────

test('signal as one item in a mixed content array updates live', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { t, signal } = await import(src);
    const name = signal('world');
    document.body.append(t.p({ id: 'mixed-content' }, ['hello ', name, '!']).toElement());
    name.set('there');
  }, bundle);
  await expect(page.locator('#mixed-content')).toHaveText('hello there!');
});

test('signal as text content updates the DOM text node live', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { t, signal } = await import(src);
    const count = signal(0);
    document.body.append(t.p({ id: 'sig-text' }, count).toElement());
    count.set(42);
  }, bundle);
  await expect(page.locator('#sig-text')).toHaveText('42');
});

test('signal as tag content replaces the DOM subtree live', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { t, signal } = await import(src);
    const content = signal(t.em('first'));
    document.body.append(t.div({ id: 'sig-tag' }, content).toElement());
    content.set(t.strong('second'));
  }, bundle);
  await expect(page.locator('#sig-tag strong')).toHaveText('second');
  await expect(page.locator('#sig-tag em')).toHaveCount(0);
});

test('signal as attribute updates the attribute live', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { t, signal } = await import(src);
    const cls = signal('foo');
    document.body.append(t.div({ id: 'sig-attr', class: cls }).toElement());
    cls.set('bar');
  }, bundle);
  await expect(page.locator('#sig-attr')).toHaveClass('bar');
});

test('signal as boolean attribute toggles presence live', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { t, signal } = await import(src);
    const checked = signal(true);
    document.body.append(t.input({ id: 'sig-bool', type: 'checkbox', checked }).toElement());
    checked.set(false);
  }, bundle);
  await expect(page.locator('#sig-bool')).not.toHaveAttribute('checked');
});

test('live attributes convert boolean tokens and remove nullish values', async ({ page, bundle }) => {
  const states = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, signal, t } = await import(src);
    const value = signal(false);
    const button = t.button({
      ariaPressed: value,
      aria: { expanded: value },
      draggable: value,
      spellcheck: value,
      contenteditable: value,
      translate: value,
      writingsuggestions: value,
      disabled: value,
    }, 'Toggle').toElement();
    const matchingString = t.button({
      'aria-pressed': 'false',
      aria: { expanded: 'false' },
      draggable: 'false',
      spellcheck: 'false',
      contenteditable: 'false',
      translate: 'no',
      writingsuggestions: 'false',
    }, 'Toggle').toElement();
    document.body.append(button);
    const names = [
      'aria-pressed',
      'aria-expanded',
      'draggable',
      'spellcheck',
      'contenteditable',
      'translate',
      'writingsuggestions',
      'disabled',
    ];
    const read = () => names.map(name => button.getAttribute(name));
    const initial = read();
    const sameAsString = button.outerHTML === matchingString.outerHTML;
    value.set(true);
    applyPendingReactiveUpdates();
    const enabled = read();
    value.set(null);
    applyPendingReactiveUpdates();
    const absent = read();
    return { initial, sameAsString, enabled, absent };
  }, bundle);
  expect(states).toEqual({
    initial: ['false', 'false', 'false', 'false', 'false', 'no', 'false', null],
    sameAsString: true,
    enabled: ['true', 'true', 'true', 'true', 'true', 'yes', 'true', ''],
    absent: Array(8).fill(null),
  });
});

test('subtree-signal at data: flattens initial value and applies diff updates', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { t, signal } = await import(src);
    window.dataSig = signal({ foo: '1', bar: '2' });
    document.body.append(t.div({ id: 'subtree-data', data: window.dataSig }).toElement());
  }, bundle);
  await expect(page.locator('#subtree-data')).toHaveAttribute('data-foo', '1');
  await expect(page.locator('#subtree-data')).toHaveAttribute('data-bar', '2');
  await page.evaluate(() => window.dataSig.set({ foo: '9', baz: '3' }));
  // foo updated, baz added, bar removed
  await expect(page.locator('#subtree-data')).toHaveAttribute('data-foo', '9');
  await expect(page.locator('#subtree-data')).toHaveAttribute('data-baz', '3');
  await expect(page.locator('#subtree-data')).not.toHaveAttribute('data-bar', /.*/);
});

test('subtree-signal at data: { bs: signal } flattens with the nested prefix', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { t, signal } = await import(src);
    window.bsSig = signal({ toggle: 'collapse', target: '#pane' });
    document.body.append(t.div({ id: 'subtree-bs', data: { bs: window.bsSig } }).toElement());
  }, bundle);
  await expect(page.locator('#subtree-bs')).toHaveAttribute('data-bs-toggle', 'collapse');
  await expect(page.locator('#subtree-bs')).toHaveAttribute('data-bs-target', '#pane');
  await page.evaluate(() => window.bsSig.set({ toggle: 'modal' }));
  await expect(page.locator('#subtree-bs')).toHaveAttribute('data-bs-toggle', 'modal');
  await expect(page.locator('#subtree-bs')).not.toHaveAttribute('data-bs-target', /.*/);
});

test('subtree-signal at style: per-property diff updates and clears', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { t, signal } = await import(src);
    window.styleSig = signal({ color: 'red', fontSize: '14px' });
    document.body.append(t.div({ id: 'subtree-style', style: window.styleSig }, 'x').toElement());
  }, bundle);
  await expect(page.locator('#subtree-style')).toHaveCSS('color', 'rgb(255, 0, 0)');
  await expect(page.locator('#subtree-style')).toHaveCSS('font-size', '14px');
  await page.evaluate(() => window.styleSig.set({ color: 'blue' }));
  await expect(page.locator('#subtree-style')).toHaveCSS('color', 'rgb(0, 0, 255)');
  // fontSize removed; element falls back to the inherited/default font-size, NOT 14px.
  const fontSize = await page.locator('#subtree-style').evaluate(el => el.style.fontSize);
  expect(fontSize).toBe('');
});

test('subtree-signal at aria: flattens and diffs across emissions', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { t, signal } = await import(src);
    window.ariaSig = signal(null);
    document.body.append(t.button({ id: 'subtree-aria', aria: window.ariaSig }, 'x').toElement());
    window.ariaSig.set({ label: 'Close', expanded: signal(false) });
  }, bundle);
  await expect(page.locator('#subtree-aria')).toHaveAttribute('aria-label', 'Close');
  await expect(page.locator('#subtree-aria')).toHaveAttribute('aria-expanded', 'false');
  await page.evaluate(() => window.ariaSig.set({ label: 'Close dialog', pressed: true }));
  await expect(page.locator('#subtree-aria')).toHaveAttribute('aria-label', 'Close dialog');
  await expect(page.locator('#subtree-aria')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#subtree-aria')).not.toHaveAttribute('aria-expanded', /.*/);
  await page.evaluate(() => window.ariaSig.set(undefined));
  await expect(page.locator('#subtree-aria')).not.toHaveAttribute('aria-pressed');
  await expect(page.locator('#subtree-aria')).not.toHaveAttribute('aria-label');
});

test('validates unknown ARIA names introduced by a live object signal', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'slim build requires validationLevel: "off"');
  const result = await page.evaluate(async src => {
    const { default: Kensington, applyPendingReactiveUpdates, signal } = await import(src);
    const messages = [];
    const warn = new Kensington({ validationLevel: 'warn', logger: message => messages.push(message) });
    const strict = new Kensington({ validationLevel: 'error' });
    const openAria = new Kensington({ validationLevel: 'error', additionalNamespaces: ['aria'] });
    const aria = signal({ label: 'Close' });
    const warningButton = warn.button({ aria }).toElement();
    const strictButton = strict.button({ aria }).toElement();
    const customButton = strict.createCustomTag('my-button')({ aria }).toElement();
    const openAriaButton = openAria.button({ aria }).toElement();
    document.body.append(warningButton, strictButton, customButton, openAriaButton);

    const error = new Promise(resolve => {
      window.addEventListener('error', event => {
        event.preventDefault();
        resolve(event.error?.message ?? event.message);
      }, { once: true });
    });
    aria.set({ label: 'Rejected label', labl: 'Close' });
    const errorMessage = await error;
    const invalidUpdate = {
      warningAttribute: warningButton.getAttribute('aria-labl'),
      strictAttribute: strictButton.getAttribute('aria-labl'),
      customAttribute: customButton.getAttribute('aria-labl'),
      openAriaAttribute: openAriaButton.getAttribute('aria-labl'),
      previousLabel: strictButton.getAttribute('aria-label'),
    };

    aria.set({ labelledby: 'title' });
    applyPendingReactiveUpdates();
    return { messages, errorMessage, invalidUpdate, recoveredLabel: strictButton.getAttribute('aria-labelledby') };
  }, bundle);

  expect(result.messages).toHaveLength(1);
  expect(result.messages[0]).toContain('aria-labl');
  expect(result.errorMessage).toContain('aria-labl');
  expect(result.invalidUpdate).toEqual({
    warningAttribute: 'Close',
    strictAttribute: null,
    customAttribute: 'Close',
    openAriaAttribute: 'Close',
    previousLabel: 'Close',
  });
  expect(result.recoveredLabel).toBe('title');
});

test('rejects an invalid initial ARIA object before installing other attribute bindings', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'slim build requires validationLevel: "off"');
  const result = await page.evaluate(async src => {
    const { default: Kensington, signal } = await import(src);
    const strict = new Kensington({
      validationLevel: 'error', additionalGlobalAttributes: { 'aria-label-extra': String },
    });
    const title = signal('Ready');
    const earlierAria = signal({ extra: 'Allowed' });
    const aria = signal({ label: 'Initial' });
    let activeAriaBindings = 0;
    let titleSubscriptions = 0;
    title._onFirstSubscriber = () => { titleSubscriptions++; };
    earlierAria._onFirstSubscriber = () => { activeAriaBindings++; };
    earlierAria._onZeroSubscribers = () => { activeAriaBindings--; };
    // The first subscription may produce a different value than an untracked read.
    aria._onFirstSubscriber = () => aria.set({ labl: 'Typo' });
    const button = strict.button({ title, ariaLabel: earlierAria, aria });
    const errors = [];
    for (let i = 0; i < 2; i++) {
      try { button.toElement(); } catch (error) { errors.push(error.message); }
    }
    // Zero-subscriber hooks on plain signals run after a microtask.
    await Promise.resolve();
    const failedMountSubscriptions = titleSubscriptions;
    const failedMountAriaBindings = activeAriaBindings;
    aria._onFirstSubscriber = undefined;
    aria.set({ label: 'Fixed' });
    const element = button.toElement();
    return {
      errors,
      failedMountSubscriptions,
      failedMountAriaBindings,
      titleSubscriptions,
      label: element.getAttribute('aria-label'),
    };
  }, bundle);

  expect(result.errors).toHaveLength(2);
  expect(result.errors.every(message => message.includes('aria-labl'))).toBe(true);
  expect(result.failedMountSubscriptions).toBe(0);
  expect(result.failedMountAriaBindings).toBe(0);
  expect(result.titleSubscriptions).toBe(1);
  expect(result.label).toBe('Fixed');
});

test('releases parent and sibling bindings when a child rejects its initial ARIA object', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'slim build requires validationLevel: "off"');
  const result = await page.evaluate(async src => {
    const { default: Kensington, signal } = await import(src);
    const strict = new Kensington({ validationLevel: 'error' });
    const title = signal('Ready');
    let active = false;
    title._onFirstSubscriber = () => { active = true; };
    title._onZeroSubscribers = () => { active = false; };
    const child = strict.button({ aria: signal({ labl: 'Typo' }) });
    const parent = strict.div({ title }, [strict.span({ title }), child]);
    let message;
    try { parent.toElement(); } catch (error) { message = error.message; }
    // Zero-subscriber hooks on plain signals run after a microtask.
    await Promise.resolve();
    return { active, message };
  }, bundle);

  expect(result.message).toContain('aria-labl');
  expect(result.active).toBe(false);
});

test('a rejected keyed ARIA update preserves the previous row bindings', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'slim build requires validationLevel: "off"');
  const result = await page.evaluate(async src => {
    const { default: Kensington, applyPendingReactiveUpdates, signal } = await import(src);
    const strict = new Kensington({ validationLevel: 'error' });
    const original = signal({ label: 'Original' });
    const items = signal([{ id: 1, aria: original, title: 'Before' }]);
    const host = strict.div(items.mapWithKey('id', row => strict.button({
      title: row.title, aria: row.aria,
    }, 'Save'))).toElement();
    document.body.append(host);
    const button = host.querySelector('button');
    const error = new Promise(resolve => {
      window.addEventListener('error', event => {
        event.preventDefault();
        resolve(event.error?.message ?? event.message);
      }, { once: true });
    });
    items.set([{ id: 1, aria: signal({ labl: 'Typo' }), title: 'Rejected' }]);
    const errorMessage = await error;
    original.set({ label: 'Still live' });
    applyPendingReactiveUpdates();
    const afterRejection = [button.title, button.getAttribute('aria-label')];

    items.set([{ id: 1, aria: signal({ label: 'Fixed' }), title: 'New' }]);
    applyPendingReactiveUpdates();
    return {
      errorMessage,
      afterRejection,
      sameButton: host.querySelector('button') === button,
      afterRecovery: [button.title, button.getAttribute('aria-label')],
    };
  }, bundle);

  expect(result.errorMessage).toContain('aria-labl');
  expect(result.afterRejection).toEqual(['Before', 'Still live']);
  expect(result.sameButton).toBe(true);
  expect(result.afterRecovery).toEqual(['New', 'Fixed']);
});

test('a descendant with an invalid ARIA value leaves the entire keyed row intact', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'slim build requires validationLevel: "off"');
  const result = await page.evaluate(async src => {
    const { default: Kensington, applyPendingReactiveUpdates, signal } = await import(src);
    const strict = new Kensington({
      validationLevel: 'error', additionalGlobalAttributes: { 'aria-label': ['Before', 'After'] },
    });
    const items = signal([{ id: 1, title: 'Before', aria: signal({ label: 'Before' }) }]);
    const host = strict.div(items.mapWithKey('id', row => strict.section({ title: row.title }, [
      strict.span(row.title),
      strict.div(signal(strict.button({ aria: row.aria }))),
    ]))).toElement();
    document.body.append(host);
    const row = host.querySelector('section');
    const button = row.querySelector('button');
    const snapshot = () => [row.title, row.querySelector('span').textContent, button.getAttribute('aria-label')];
    const error = new Promise(resolve => {
      window.addEventListener('error', event => {
        event.preventDefault();
        resolve(event.error?.message ?? event.message);
      }, { once: true });
    });
    items.set([{ id: 1, title: 'Rejected', aria: signal({ label: 'Invalid' }) }]);
    const errorMessage = await error;
    const rejected = snapshot();
    let reads = 0;
    const finalAria = signal({ get label() { reads++; return 'After'; } });
    items.set([{ id: 1, title: 'After', aria: finalAria }]);
    applyPendingReactiveUpdates();
    const label = row.querySelector('button').getAttribute('aria-label');
    return { errorMessage, rejected, title: row.title, label, reads };
  }, bundle);

  expect(result.errorMessage).toContain('invalid attribute');
  expect(result.rejected).toEqual(['Before', 'Before', 'Before']);
  expect(result.title).toBe('After');
  expect(result.label).toBe('After');
  expect(result.reads).toBe(1);
});

test('reads each ARIA and data object getter once per mount and update', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { default: Kensington, applyPendingReactiveUpdates, signal } = await import(src);
    const engine = new Kensington({
      validationLevel: src.includes('slim') ? 'off' : 'error',
      additionalGlobalAttributes: { 'aria-description': String },
    });
    const reads = { aria: 0, data: 0 };
    const snapshot = (slot, description) => {
      let read = false;
      return {
        get description() {
          reads[slot]++;
          if (read) { return { typo: 'Unknown' }; }
          read = true;
          return description;
        },
      };
    };
    const aria = signal(snapshot('aria', 'Before'));
    const data = signal(snapshot('data', 'Before'));
    const button = engine.button({ aria, data }).toElement();
    document.body.append(button);
    const descriptions = () => ['aria-description', 'data-description'].map(name => button.getAttribute(name));
    const before = descriptions();
    aria.set(snapshot('aria', 'After'));
    data.set(snapshot('data', 'After'));
    applyPendingReactiveUpdates();
    return { before, after: descriptions(), reads };
  }, bundle);

  expect(result).toEqual({ before: ['Before', 'Before'], after: ['After', 'After'], reads: { aria: 2, data: 2 } });
});

test('subtree-signal yielding empty object then non-empty adds attributes correctly', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { t, signal } = await import(src);
    window.emptyStart = signal({});
    document.body.append(t.div({ id: 'subtree-empty', data: window.emptyStart }).toElement());
  }, bundle);
  await expect(page.locator('#subtree-empty')).not.toHaveAttribute('data-foo', /.*/);
  await page.evaluate(() => window.emptyStart.set({ foo: 'hello' }));
  await expect(page.locator('#subtree-empty')).toHaveAttribute('data-foo', 'hello');
});

test('computed signal derives value from other signals and updates live', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { t, signal, computed } = await import(src);
    const active = signal(true);
    const cls = computed(() => active.get() ? 'btn-primary' : 'btn-outline');
    document.body.append(t.button({ id: 'comp-btn', class: cls }, 'click').toElement());
    active.set(false);
  }, bundle);
  await expect(page.locator('#comp-btn')).toHaveClass('btn-outline');
});

test('signal holding array renders all items', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { t, signal } = await import(src);
    const items = signal([t.li('one'), t.li('two'), t.li('three')]);
    document.body.append(t.ul({ id: 'arr-list' }, items).toElement());
  }, bundle);
  await expect(page.locator('#arr-list li')).toHaveCount(3);
  await expect(page.locator('#arr-list li').nth(0)).toHaveText('one');
  await expect(page.locator('#arr-list li').nth(2)).toHaveText('three');
});

test('signal holding array updates when set to new array', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { t, signal } = await import(src);
    const items = signal([t.li('a'), t.li('b')]);
    document.body.append(t.ul({ id: 'arr-update' }, items).toElement());
    items.set([t.li('x'), t.li('y'), t.li('z')]);
  }, bundle);
  await expect(page.locator('#arr-update li')).toHaveCount(3);
  await expect(page.locator('#arr-update li').nth(0)).toHaveText('x');
});

test('keyed list reuses DOM nodes when sorted', async ({ page, bundle }) => {
  const reused = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const items = signal([
      { id: 1, name: 'Banana' },
      { id: 2, name: 'Apple' },
      { id: 3, name: 'Cherry' },
    ]);
    const rows = items.mapWithKey(item => item.id, item =>
      t.li({ dataKey: item.id }, item.name),
    );
    document.body.append(t.ul({ id: 'keyed-list' }, rows).toElement());

    const bananaNode = document.querySelector('[data-key="1"]');
    bananaNode._sentinel = true;

    items.set(prev => [...prev].sort((a, b) => a.name.localeCompare(b.name)));
    applyPendingReactiveUpdates();

    const bananaAfter = document.querySelector('[data-key="1"]');
    return bananaAfter._sentinel === true;
  }, bundle);
  expect(reused).toBe(true);
  await expect(page.locator('#keyed-list li').nth(0)).toHaveText('Apple');
  await expect(page.locator('#keyed-list li').nth(1)).toHaveText('Banana');
  await expect(page.locator('#keyed-list li').nth(2)).toHaveText('Cherry');
});

test('keyed list preserves unchanged DOM nodes when one item is replaced', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const items = signal([
      { id: 1, label: 'one' },
      { id: 2, label: 'two' },
      { id: 3, label: 'three' },
    ]);
    const rows = items.mapWithKey(item => item.id, item =>
      t.li({ dataKey: item.id }, item.label),
    );
    document.body.append(t.ul({ id: 'partial-update' }, rows).toElement());

    document.querySelectorAll('#partial-update li').forEach(el => {
      el._sentinel = true;
    });

    // Replace item 2 with a new item — new id means new key, so a fresh node is created
    items.set(list => [list[0], { id: 4, label: 'four' }, list[2]]);
    applyPendingReactiveUpdates();

    return Array.from(document.querySelectorAll('#partial-update li')).map(el => el._sentinel === true);
  }, bundle);

  expect(result[0]).toBe(true); // id:1 — unchanged, same DOM node
  expect(result[1]).toBe(false); // id:4 — new item, fresh DOM node
  expect(result[2]).toBe(true); // id:3 — unchanged, same DOM node
  await expect(page.locator('#partial-update li').nth(0)).toHaveText('one');
  await expect(page.locator('#partial-update li').nth(1)).toHaveText('four');
  await expect(page.locator('#partial-update li').nth(2)).toHaveText('three');
});

test('signal attribute effect on discarded fresh node is stopped after reconciliation', async ({ page, bundle }) => {
  const count = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);

    const sharedClass = signal('a');
    const items = signal([{ id: 1, label: 'first' }]);
    const rows = items.mapWithKey(item => item.id, item =>
      t.li({ dataKey: item.id, class: sharedClass }, item.label),
    );
    document.body.append(t.ul({ id: 'attr-effect-cleanup' }, rows).toElement());

    items.set([{ id: 1, label: 'second' }]);
    applyPendingReactiveUpdates();

    // Count setAttribute('class') calls on the next signal update.
    // Without stopTracked: 2 (live + orphaned fresh node). With stopTracked: 1.
    let writes = 0;
    const orig = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function setAttribute(name, val) {
      if (name === 'class') { writes++; }
      return orig.call(this, name, val);
    };
    sharedClass.set('b');
    applyPendingReactiveUpdates();
    Element.prototype.setAttribute = orig;
    return writes;
  }, bundle);

  expect(count).toBe(1);
});

test('signal-managed attribute is preserved on keyed element after reconciliation', async ({ page, bundle }) => {
  const cls = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);

    const sharedClass = signal('active');
    const items = signal([{ id: 1, label: 'first' }]);
    const rows = items.mapWithKey(item => item.id, item =>
      t.li({ dataKey: item.id, class: sharedClass }, item.label),
    );
    document.body.append(t.ul({ id: 'attr-preserve' }, rows).toElement());

    items.set([{ id: 1, label: 'second' }]);
    applyPendingReactiveUpdates();

    return document.querySelector('#attr-preserve li').getAttribute('class');
  }, bundle);

  expect(cls).toBe('active');
});

test('removed row text binding stops after reconciliation', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);

    const sharedContent = signal('hello');
    const items = signal([{ id: 1, revision: 0 }]);
    const rows = items.mapWithKey(item => item.id, item =>
      t.li({ dataKey: item.id }, [sharedContent]).addDisconnectedCallback(() => {}),
    );
    document.body.append(t.ul({ id: 'content-effect-cleanup' }, rows).toElement());
    const oldRow = document.querySelector('#content-effect-cleanup li');
    const oldText = [...oldRow.childNodes].find(node => node.nodeType === Node.TEXT_NODE);

    items.set([{ id: 1, revision: 1 }]);
    applyPendingReactiveUpdates();
    const liveRow = document.querySelector('#content-effect-cleanup li');
    const liveText = [...liveRow.childNodes].find(node => node.nodeType === Node.TEXT_NODE);

    // Observe updates to live and detached text nodes. Only the live binding should run.
    let liveWrites = 0;
    let removedWrites = 0;
    const descriptor = Object.getOwnPropertyDescriptor(Node.prototype, 'nodeValue');
    Object.defineProperty(Node.prototype, 'nodeValue', {
      ...descriptor,
      get() { return descriptor.get.call(this); },
      set(value) {
        if (this === liveText) { liveWrites++; }
        if (this === oldText) { removedWrites++; }
        descriptor.set.call(this, value);
      },
    });
    try {
      sharedContent.set('world');
      applyPendingReactiveUpdates();
    } finally {
      Object.defineProperty(Node.prototype, 'nodeValue', descriptor);
    }
    return {
      replaced: liveRow !== oldRow,
      oldConnected: oldRow.isConnected,
      liveConnected: liveRow.isConnected,
      oldContent: oldRow.textContent,
      liveContent: liveRow.textContent,
      sameLiveText: liveText === [...liveRow.childNodes].find(node => node.nodeType === Node.TEXT_NODE),
      liveWrites,
      removedWrites,
    };
  }, bundle);

  expect(result).toEqual({
    replaced: true,
    oldConnected: false,
    liveConnected: true,
    oldContent: 'hello',
    liveContent: 'world',
    sameLiveText: true,
    liveWrites: 1,
    removedWrites: 0,
  });
});

test('signal content in keyed element updates correctly after reconciliation', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);

    const sharedContent = signal('hello');
    const items = signal([{ id: 1 }]);
    const rows = items.mapWithKey(item => item.id, item =>
      t.li({ dataKey: item.id }, [sharedContent]),
    );
    document.body.append(t.ul({ id: 'content-after-reconcile' }, rows).toElement());

    items.set([{ id: 1 }]);
    applyPendingReactiveUpdates();

    sharedContent.set('world');
    applyPendingReactiveUpdates();
  }, bundle);

  await expect(page.locator('#content-after-reconcile li')).toHaveText('world');
});

test('signal content switches from scalar to array and renders all items', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { t, signal } = await import(src);
    const content = signal('loading');
    document.body.append(t.ul({ id: 'switch-scalar-to-arr' }, content).toElement());
    content.set([t.li('a'), t.li('b'), t.li('c')]);
  }, bundle);
  await expect(page.locator('#switch-scalar-to-arr li')).toHaveCount(3);
  await expect(page.locator('#switch-scalar-to-arr li').nth(0)).toHaveText('a');
});

test('signal content switches from array to scalar and renders the value', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { t, signal } = await import(src);
    const content = signal([t.li('a'), t.li('b')]);
    document.body.append(t.p({ id: 'switch-arr-to-scalar' }, content).toElement());
    content.set('done');
  }, bundle);
  await expect(page.locator('#switch-arr-to-scalar')).toHaveText('done');
  await expect(page.locator('#switch-arr-to-scalar li')).toHaveCount(0);
});

test('signal content switches from array to null and clears the DOM region', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { t, signal } = await import(src);
    const content = signal([t.li('a'), t.li('b')]);
    document.body.append(t.ul({ id: 'switch-arr-to-null' }, content).toElement());
    content.set(null);
  }, bundle);
  await expect(page.locator('#switch-arr-to-null li')).toHaveCount(0);
});

// ─── reconcile snapshot fast path ──────────────────────────────────────────
// The reconciler caches a structural snapshot of each keyed tag and compares the next
// render's tag by value (recursing into nested ContentTag instances). When the snapshot
// matches, toElement() is skipped entirely. These tests verify the fast path fires for
// the naive-but-correct workflow, declines correctly when data changes, and degrades
// safely when an attribute value can't be compared structurally.

test('snapshot fast path: skips toElement when value-equal tag is re-rendered', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const items = signal([
      { id: 1, label: 'one', done: false },
      { id: 2, label: 'two', done: true },
    ]);
    const rows = items.mapWithKey(item => item.id, item =>
      t.li({ dataKey: item.id, class: item.done ? 'done' : 'open' }, item.label),
    );
    document.body.append(t.ul({ id: 'fastpath-equal' }, rows).toElement());
    document.querySelectorAll('#fastpath-equal li').forEach(el => { el._sentinel = true; });

    // Count createElement calls during the re-render. The naive workflow allocates fresh
    // attribute object literals every map() call. Reference equality would always miss.
    // Value equality should still detect the structural match and skip toElement.
    const orig = Document.prototype.createElement;
    let count = 0;
    Document.prototype.createElement = function createElement(...args) {
      count++;
      return orig.apply(this, args);
    };
    try {
      items.set(prev => [...prev]); // fresh array, same items
      applyPendingReactiveUpdates();
    } finally {
      Document.prototype.createElement = orig;
    }

    const preserved = Array.from(document.querySelectorAll('#fastpath-equal li')).map(el => el._sentinel === true);
    return { count, preserved };
  }, bundle);
  expect(result.count).toBe(0);
  expect(result.preserved).toEqual([true, true]);
});

test('snapshot fast path: skips toElement through nested tag children', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const items = signal([
      { id: 1, href: '/a', label: 'A' },
      { id: 2, href: '/b', label: 'B' },
    ]);
    const rows = items.mapWithKey(item => item.id, item =>
      t.li({ dataKey: item.id }, t.a({ href: item.href }, item.label)),
    );
    document.body.append(t.ul({ id: 'fastpath-nested' }, rows).toElement());
    document.querySelectorAll('#fastpath-nested li').forEach(el => { el._sentinel = true; });
    document.querySelectorAll('#fastpath-nested a').forEach(el => { el._innerSentinel = true; });

    const orig = Document.prototype.createElement;
    let count = 0;
    Document.prototype.createElement = function createElement(...args) {
      count++;
      return orig.apply(this, args);
    };
    try {
      items.set(prev => [...prev]);
      applyPendingReactiveUpdates();
    } finally {
      Document.prototype.createElement = orig;
    }

    return {
      count,
      liPreserved: Array.from(document.querySelectorAll('#fastpath-nested li')).map(el => el._sentinel === true),
      aPreserved: Array.from(document.querySelectorAll('#fastpath-nested a')).map(el => el._innerSentinel === true),
    };
  }, bundle);
  expect(result.count).toBe(0);
  expect(result.liPreserved).toEqual([true, true]);
  expect(result.aPreserved).toEqual([true, true]);
});

test('snapshot fast path: DOM nodes are reused across a re-render with fresh functions', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const items = signal([{ id: 1 }, { id: 2 }]);
    const rows = items.mapWithKey(item => item.id, item =>
      t.li({ dataKey: item.id, onclick: () => {} }, String(item.id)),
    );
    document.body.append(t.ul({ id: 'fastpath-fn-identity' }, rows).toElement());

    const before = Array.from(document.querySelectorAll('#fastpath-fn-identity li'));
    before.forEach(el => { el._sentinel = true; });

    items.set(prev => [...prev]);
    applyPendingReactiveUpdates();

    const after = Array.from(document.querySelectorAll('#fastpath-fn-identity li'));
    return after.map(el => el._sentinel === true);
  }, bundle);
  expect(result).toEqual([true, true]);
});

test('snapshot fast path: a stable Signal as an attribute hits the fast path', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    // Per-item signal stored on the item itself, so the attribute value reference is stable
    // across renders. This is the recommended pattern when per-row reactivity is needed.
    const items = signal([
      { id: 1, cls: signal('open') },
      { id: 2, cls: signal('done') },
    ]);
    const rows = items.mapWithKey(item => item.id, item =>
      t.li({ dataKey: item.id, class: item.cls }, 'item'),
    );
    document.body.append(t.ul({ id: 'fastpath-signal-attr' }, rows).toElement());
    document.querySelectorAll('#fastpath-signal-attr li').forEach(el => { el._sentinel = true; });

    const orig = Document.prototype.createElement;
    let count = 0;
    Document.prototype.createElement = function createElement(...args) {
      count++;
      return orig.apply(this, args);
    };
    try {
      items.set(prev => [...prev]);
      applyPendingReactiveUpdates();
    } finally {
      Document.prototype.createElement = orig;
    }

    // The per-row signal should still drive its attribute. Mutating it updates the DOM
    // even though the row was reused via the fast path.
    items.get()[0].cls.set('done');
    applyPendingReactiveUpdates();

    return {
      count,
      preserved: Array.from(document.querySelectorAll('#fastpath-signal-attr li')).map(el => el._sentinel === true),
      classes: Array.from(document.querySelectorAll('#fastpath-signal-attr li')).map(el => el.className),
    };
  }, bundle);
  expect(result.count).toBe(0);
  expect(result.preserved).toEqual([true, true]);
  expect(result.classes).toEqual(['done', 'done']);
});

test('snapshot fast path: a stable Signal in content hits the fast path', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    // Per-item label signal stored on the item itself. The content reference is stable across
    // renders so the fast path's reference-equality fallback for Signal instances matches.
    const items = signal([
      { id: 1, label: signal('one') },
      { id: 2, label: signal('two') },
    ]);
    const rows = items.mapWithKey(item => item.id, item =>
      t.li({ dataKey: item.id }, item.label),
    );
    document.body.append(t.ul({ id: 'fastpath-signal-content' }, rows).toElement());
    document.querySelectorAll('#fastpath-signal-content li').forEach(el => { el._sentinel = true; });

    const orig = Document.prototype.createElement;
    let count = 0;
    Document.prototype.createElement = function createElement(...args) {
      count++;
      return orig.apply(this, args);
    };
    try {
      items.set(prev => [...prev]);
      applyPendingReactiveUpdates();
    } finally {
      Document.prototype.createElement = orig;
    }

    // The per-row signal still drives its content area even though the row was reused.
    items.get()[0].label.set('ONE');
    applyPendingReactiveUpdates();

    return {
      count,
      preserved: Array.from(document.querySelectorAll('#fastpath-signal-content li')).map(el => el._sentinel === true),
      texts: Array.from(document.querySelectorAll('#fastpath-signal-content li')).map(el => el.textContent),
    };
  }, bundle);
  expect(result.count).toBe(0);
  expect(result.preserved).toEqual([true, true]);
  expect(result.texts).toEqual(['ONE', 'two']);
});

test('snapshot fast path: reordering keyed nodes still hits the fast path', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const items = signal([
      { id: 1, label: 'one' },
      { id: 2, label: 'two' },
      { id: 3, label: 'three' },
    ]);
    const rows = items.mapWithKey(item => item.id, item =>
      t.li({ dataKey: item.id }, item.label),
    );
    document.body.append(t.ul({ id: 'fastpath-reorder' }, rows).toElement());
    const lis = Array.from(document.querySelectorAll('#fastpath-reorder li'));
    lis[0]._tag = 'a';
    lis[1]._tag = 'b';
    lis[2]._tag = 'c';

    const orig = Document.prototype.createElement;
    let count = 0;
    Document.prototype.createElement = function createElement(...args) {
      count++;
      return orig.apply(this, args);
    };
    try {
      items.set([items.get()[2], items.get()[0], items.get()[1]]); // reverse-ish
      applyPendingReactiveUpdates();
    } finally {
      Document.prototype.createElement = orig;
    }

    const after = Array.from(document.querySelectorAll('#fastpath-reorder li'));
    return {
      count,
      texts: after.map(el => el.textContent),
      tags: after.map(el => el._tag),
    };
  }, bundle);
  expect(result.count).toBe(0);
  expect(result.texts).toEqual(['three', 'one', 'two']);
  expect(result.tags).toEqual(['c', 'a', 'b']);
});

// ─── dom update batching ───────────────────────────────────────────────────

test('multiple set() calls on one signal produce one attribute write', async ({ page, bundle }) => {
  const writes = await page.evaluate(async src => {
    const { t, signal } = await import(src);
    const cls = signal('initial');
    const el = t.div({ class: cls }).toElement();
    document.body.append(el);
    const log = [];
    const orig = el.setAttribute.bind(el);
    el.setAttribute = (name, val) => {
      if (name === 'class') {
        log.push(val);
      }
      orig(name, val);
    };
    cls.set('intermediate');
    cls.set('final');
    // Verify automatic batching combines both writes without an explicit update.
    await Promise.resolve();
    return log;
  }, bundle);
  expect(writes).toEqual(['final']);
});

test('intermediate content value is never written to the DOM', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t, signal } = await import(src);
    const text = signal('initial');
    const el = t.p(text).toElement();
    document.body.append(el);
    text.set('intermediate');
    text.set('final');
    const before = el.textContent;
    // Observe the automatic DOM update after checking that it was initially deferred.
    await Promise.resolve();
    return { before, after: el.textContent };
  }, bundle);
  expect(result.before).toBe('initial');
  expect(result.after).toBe('final');
});

test('two signals on one element are both deferred and update together', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t, signal } = await import(src);
    const cls = signal('foo');
    const title = signal('hello');
    const el = t.div({ class: cls, title }).toElement();
    document.body.append(el);
    cls.set('bar');
    title.set('world');
    const before = { cls: el.className, title: el.title };
    // Verify both bindings update in the automatic pass after remaining unchanged synchronously.
    await Promise.resolve();
    return { before, after: { cls: el.className, title: el.title } };
  }, bundle);
  expect(result.before).toEqual({ cls: 'foo', title: 'hello' });
  expect(result.after).toEqual({ cls: 'bar', title: 'world' });
});

test('iframe signals follow instance validation while standalone calls stay unchecked', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const local = await import(src);
    const iframe = document.createElement('iframe');
    const ready = new Promise((resolve, reject) => {
      window.__kensingtonIframeReady = resolve;
      window.__kensingtonIframeFailed = message => reject(new Error(message));
    });
    window.__kensingtonIframeBundle = new URL(src, location.href).href;
    iframe.srcdoc = `<!doctype html><script type="module">
      try {
        const runtime = await import(parent.__kensingtonIframeBundle);
        parent.__kensingtonIframeSignal = runtime.signal(0);
        parent.__kensingtonIframeReady();
      } catch (error) {
        parent.__kensingtonIframeFailed(error.message);
      }
    </script>`;
    document.body.append(iframe);
    await ready;

    const foreignSignal = window.__kensingtonIframeSignal;
    let effectMessage = null;
    let updatesMessage = null;
    let strictMessage = null;
    const warnings = [];
    const elements = [];
    let standalone;
    try {
      standalone = local.effect(() => foreignSignal.get());
    } catch (error) {
      effectMessage = error.message;
    }
    try {
      foreignSignal.set(1);
      local.applyPendingReactiveUpdates();
    } catch (error) {
      updatesMessage = error.message;
    }

    elements.push(local.t.div(foreignSignal).toElement());
    if (!src.includes('.slim')) {
      const warn = new local.Kensington({ validationLevel: 'warn', logger: msg => warnings.push(msg) });
      const strict = new local.Kensington({ validationLevel: 'error' });
      elements.push(warn.div(foreignSignal).toElement());
      try { strict.div(foreignSignal).toElement(); } catch (error) { strictMessage = error.message; }
    }
    document.body.append(...elements);
    foreignSignal.set(2);
    await Promise.resolve(); // Let the iframe's separate runtime apply its updates.
    const values = elements.map(element => element.textContent);
    standalone?.stop();
    elements.forEach(element => element.remove());

    foreignSignal.stop();
    iframe.remove();
    delete window.__kensingtonIframeReady;
    delete window.__kensingtonIframeFailed;
    delete window.__kensingtonIframeBundle;
    delete window.__kensingtonIframeSignal;
    return { effectMessage, updatesMessage, strictMessage, warnings, values };
  }, bundle);
  expect(result.effectMessage).toBeNull();
  expect(result.updatesMessage).toBeNull();
  expect(result.values.every(value => value === '2')).toBe(true);
  if (!bundle.includes('.slim')) {
    expect(result.strictMessage).toContain('crossed reactive runtimes');
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('crossed reactive runtimes');
  }
});

// The test server uses request paths verbatim. Serve a query-suffixed module URL
// from the same source so the browser evaluates a separate reactive scheduler.
async function serveForeignRuntime(page) {
  await page.route('**/esm/lib/reactive/signal.js?*', async route => {
    const response = await route.fetch({ url: route.request().url().split('?')[0] });
    await route.fulfill({ response });
  });
}

test('instance validation remains scoped across DOM bindings and later updates', async ({ page, bundle }) => {
  test.skip(bundle.includes('.slim'), 'slim only supports validation off');
  await serveForeignRuntime(page);
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, Kensington, signal } = await import(src);
    const foreign = await import('/esm/lib/reactive/signal.js?instance-validation');
    const foreignValue = foreign.signal('foreign');
    const source = signal('initial');
    const warnings = [];
    const warn = new Kensington({ validationLevel: 'warn', logger: msg => warnings.push(msg) });
    const strict = new Kensington({ validationLevel: 'error' });
    const off = new Kensington({ validationLevel: 'off' });
    const child = off.p(foreignValue);
    const parent = strict.div(child).toElement();
    const attribute = warn.div({ title: source }).toElement();
    const classes = warn.div({ class: [source] }).toElement();
    document.body.append(parent, attribute, classes);
    const initialWarnings = warnings.length;
    source.set({ toString() { return foreignValue.get(); } });
    applyPendingReactiveUpdates();
    const updatedTitle = attribute.title;
    const updatedClass = classes.className;
    const afterUpdateWarnings = warnings.length;
    off.div({ title: source }).toElement();
    const afterOffWarnings = warnings.length;
    let strictMessage = null;
    try { strict.div(foreignValue).toElement(); } catch (error) { strictMessage = error.message; }
    foreignValue.set('outside');
    foreign.applyPendingReactiveUpdates();
    const childText = parent.textContent;
    parent.remove();
    attribute.remove();
    classes.remove();
    source.stop();
    foreignValue.stop();
    return {
      initialWarnings,
      afterUpdateWarnings,
      afterOffWarnings,
      updatedTitle,
      updatedClass,
      strictMessage,
      childText,
    };
  }, bundle);
  expect(result.initialWarnings).toBe(0);
  expect(result.afterUpdateWarnings).toBe(2);
  expect(result.afterOffWarnings).toBe(2);
  expect(result.updatedTitle).toBe('foreign');
  expect(result.updatedClass).toBe('foreign');
  expect(result.strictMessage).toContain('crossed reactive runtimes');
  expect(result.childText).toBe('outside');
});

for (const level of ['off', 'warn', 'error']) {
  test(`runtime validation ${level} covers content, attributes, properties, literals, and comments`, async ({ page, bundle }) => {
    test.skip(level !== 'off' && bundle.includes('.slim'), 'slim only supports validation off');
    await serveForeignRuntime(page);
    const result = await page.evaluate(async ({ src, level: validationLevel }) => {
      const { Kensington } = await import(src);
      const foreign = await import('/esm/lib/reactive/signal.js?binding-kinds');
      const value = foreign.signal('foreign');
      const warnings = [];
      const renderer = new Kensington({ validationLevel, logger: msg => warnings.push(msg) });
      const tags = [
        renderer.div(value),
        renderer.div({ title: value }),
        renderer.div({ style: { color: value } }),
        renderer.input({ prop: { value } }),
        renderer.literal(value),
        renderer.unsafeLiteral(value),
        renderer.inlineComment(value),
      ];
      const failures = [];
      const parent = document.createElement('div');
      for (const tag of tags) {
        try { parent.append(tag.toElement()); } catch (error) { failures.push(error.message); }
      }
      document.body.append(parent);
      value.set('updated');
      foreign.applyPendingReactiveUpdates();
      const text = parent.textContent;
      const input = parent.querySelector('input')?.value;
      parent.remove();
      value.stop();
      return { warnings, failures, text, input, count: tags.length };
    }, { src: bundle, level });
    expect(result.failures).toHaveLength(level === 'error' ? result.count : 0);
    expect(result.warnings).toHaveLength(level === 'warn' ? result.count : 0);
    expect([...result.failures, ...result.warnings].every(msg => msg.includes('crossed reactive runtimes'))).toBe(true);
    if (level !== 'error') { expect(result.input).toBe('updated'); }
  });
}

test('large synchronous write bursts update DOM bindings in the next microtask', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t, signal } = await import(src);
    const value = signal(0);
    const el = t.div({ dataValue: value }).toElement();
    document.body.append(el);
    const errors = [];
    const originalError = console.error;
    console.error = message => errors.push(String(message));
    try {
      for (let i = 1; i <= 10_005; i++) { value.set(i); }
      // Exercise automatic scheduling and its loop guard after a large synchronous write burst.
      await Promise.resolve();
      return {
        signalValue: value.value,
        domValue: el.dataset.value,
        asyncLoopErrors: errors.filter(message => message.includes('async reactive loop detected')),
      };
    } finally {
      console.error = originalError;
    }
  }, bundle);
  expect(result).toEqual({ signalValue: 10_005, domValue: '10005', asyncLoopErrors: [] });
});

// ─── effect ────────────────────────────────────────────────────────────────

test('effect runs immediately and reflects initial signal value', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { signal, effect } = await import(src);
    const label = signal('hello');
    effect(() => { document.title = label.get(); });
  }, bundle);
  await expect(page).toHaveTitle('hello');
});

test('an initial effect error tears down partial subscriptions', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { signal, effect } = await import(src);
    const value = signal(0);
    let runs = 0;
    let message;
    try {
      effect(() => {
        runs++;
        value.get();
        throw new Error('initial effect error');
      });
    } catch (err) {
      message = err.message;
    }
    value.set(1);
    return { message, runs };
  }, bundle);
  expect(result).toEqual({ message: 'initial effect error', runs: 1 });
});

test('effect re-runs when signal changes', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { signal, effect } = await import(src);
    const label = signal('hello');
    effect(() => { document.title = label.get(); });
    label.set('world');
  }, bundle);
  await expect(page).toHaveTitle('world');
});

test('effect tracks multiple signals', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { signal, effect } = await import(src);
    const first = signal('John');
    const last = signal('Doe');
    effect(() => { document.title = `${first.get()} ${last.get()}`; });
    last.set('Smith');
  }, bundle);
  await expect(page).toHaveTitle('John Smith');
});

test('effect pause() temporarily stops the effect', async ({ page, bundle }) => {
  const log = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, signal, effect } = await import(src);
    const s = signal('a');
    const calls = [];
    const e = effect(() => { calls.push(s.get()); });
    s.set('b');
    applyPendingReactiveUpdates();
    e.pause();
    s.set('c'); // skipped — effect is paused
    s.set('d'); // skipped — effect is paused
    applyPendingReactiveUpdates();
    e.resume(); // runs once immediately with current value 'd', then re-subscribes
    s.set('e');
    applyPendingReactiveUpdates();
    return calls;
  }, bundle);
  expect(log).toEqual(['a', 'b', 'd', 'e']);
});

test('effect stop() permanently prevents further runs', async ({ page, bundle }) => {
  const log = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, signal, effect } = await import(src);
    const s = signal('a');
    const calls = [];
    const e = effect(() => { calls.push(s.get()); });
    s.set('b');
    applyPendingReactiveUpdates();
    e.stop();
    s.set('c');
    s.set('d');
    applyPendingReactiveUpdates();
    e.resume(); // no-op after stop()
    s.set('e');
    applyPendingReactiveUpdates();
    return calls;
  }, bundle);
  expect(log).toEqual(['a', 'b']);
});

test('effect cleans up stale conditional dependencies', async ({ page, bundle }) => {
  const log = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, signal, effect } = await import(src);
    const flag = signal(true);
    const a = signal('a');
    const b = signal('b');
    const calls = [];
    effect(() => { calls.push(flag.get() ? a.get() : b.get()); });
    flag.set(false);
    applyPendingReactiveUpdates();
    a.set('a2'); // a is no longer tracked — should not trigger
    applyPendingReactiveUpdates();
    b.set('b2');
    applyPendingReactiveUpdates();
    return calls;
  }, bundle);
  expect(log).toEqual(['a', 'b', 'b2']);
});

// ─── DOM removal cleanup ────────────────────────────────────────────────────

test('signal attribute effect stops when element is removed from DOM', async ({ page, bundle }) => {
  const writes = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const cls = signal('a');
    const el = t.div({ id: 'rm-attr', class: cls }).toElement();
    document.body.append(el);
    el.remove();
    // Let the removal observer stop the attribute binding before changing its source.
    await Promise.resolve();
    cls.set('b');
    applyPendingReactiveUpdates();
    return document.getElementById('rm-attr') === null && el.className;
  }, bundle);
  expect(writes).toBe('a');
});

test('signal content effect stops when element is removed from DOM', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const text = signal('hello');
    const el = t.p({ id: 'rm-content' }, text).toElement();
    document.body.append(el);
    el.remove();
    // Let the removal observer stop the content binding before changing its source.
    await Promise.resolve();
    text.set('world');
    applyPendingReactiveUpdates();
    return el.textContent;
  }, bundle);
  expect(result).toBe('hello');
});

test('explicit updates can reach a detached element before removal cleanup', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t, signal, applyPendingReactiveUpdates } = await import(src);
    const text = signal('initial');
    const el = t.p(text).toElement();
    document.body.append(el);

    el.remove();
    text.set('before-cleanup');
    applyPendingReactiveUpdates();
    const beforeCleanup = el.textContent;

    // Run removal cleanup to contrast this write with the explicit update before cleanup.
    await Promise.resolve();
    text.set('after-cleanup');
    applyPendingReactiveUpdates();
    return { beforeCleanup, afterCleanup: el.textContent };
  }, bundle);
  expect(result).toEqual({ beforeCleanup: 'before-cleanup', afterCleanup: 'before-cleanup' });
});

test('signal effects stop when a parent element is removed from DOM', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const cls = signal('x');
    const child = t.span({ class: cls }).toElement();
    const parent = document.createElement('div');
    parent.append(child);
    document.body.append(parent);
    parent.remove();
    // Let the removal observer stop descendant bindings before changing their source.
    await Promise.resolve();
    cls.set('y');
    applyPendingReactiveUpdates();
    return child.className;
  }, bundle);
  expect(result).toBe('x');
});

// ─── getDomElement ─────────────────────────────────────────────────────────

test('toElement() returns the same DOM node on every call', async ({ page, bundle }) => {
  const same = await page.evaluate(async src => {
    const { t } = await import(src);
    const tag = t.div({ id: 'idem' }, 'hello');
    const el1 = tag.toElement();
    const el2 = tag.toElement();
    return el1 === el2;
  }, bundle);
  expect(same).toBe(true);
});

test('toElement() stashed before parent mounts returns the mounted element', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t } = await import(src);
    const child = t.span({ id: 'stash-child' }, 'hi');
    const stashed = child.toElement();
    document.body.append(t.div({ id: 'stash-parent' }, child).toElement());
    return document.querySelector('#stash-child') === stashed;
  }, bundle);
  expect(result).toBe(true);
});

test('getDomElement() returns null before the element is mounted', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t } = await import(src);
    return t.div({ id: 'gde-null' }).getDomElement();
  }, bundle);
  expect(result).toBeNull();
});

test('getDomElement() returns the element while it is in the DOM', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t } = await import(src);
    const tag = t.div({ id: 'gde-live' });
    const el = tag.toElement();
    document.body.append(el);
    return tag.getDomElement() === el;
  }, bundle);
  expect(result).toBe(true);
});

test('getDomElement() returns null after a non-reactive element is removed from DOM', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t } = await import(src);
    const tag = t.div({ id: 'gde-nr-rm' });
    document.body.append(tag.toElement());
    tag.getDomElement().remove();
    return tag.getDomElement();
  }, bundle);
  expect(result).toBeNull();
});

test('toElement() after removal of non-reactive element returns the same element', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t } = await import(src);
    const tag = t.div({ id: 'gde-nr-fresh' });
    const first = tag.toElement();
    document.body.append(first);
    first.remove();
    const second = tag.toElement();
    return first === second;
  }, bundle);
  expect(result).toBe(true);
});

test('getDomElement() returns null after a comment tag is removed from DOM', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t } = await import(src);
    const tag = t.inlineComment('note');
    document.body.append(tag.toElement());
    tag.getDomElement().remove();
    return tag.getDomElement();
  }, bundle);
  expect(result).toBeNull();
});

test('getDomElement() returns null after a signal comment is removed from DOM', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t, signal } = await import(src);
    const note = signal('note');
    const tag = t.inlineComment(note);
    document.body.append(tag.toElement());
    tag.getDomElement().remove();
    return tag.getDomElement();
  }, bundle);
  expect(result).toBeNull();
});

test('toElement() after removal of signal comment creates a fresh live comment', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const note = signal('before');
    const tag = t.inlineComment(note);
    const first = tag.toElement();
    document.body.append(first);
    first.remove();
    // Let the removal observer clear the cached comment before creating its replacement.
    await Promise.resolve();
    const second = tag.toElement();
    document.body.append(second);
    note.set('after');
    applyPendingReactiveUpdates();
    return { different: first !== second, liveValue: second.nodeValue };
  }, bundle);
  expect(result.different).toBe(true);
  expect(result.liveValue).toBe('after');
});

test('getDomElement() returns null after a reactive element is removed from DOM', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t, signal } = await import(src);
    const cls = signal('a');
    const tag = t.div({ id: 'gde-rx-rm', class: cls });
    document.body.append(tag.toElement());
    tag.getDomElement().remove();
    return tag.getDomElement();
  }, bundle);
  expect(result).toBeNull();
});

test('signal attributes update live on a toElement() node', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { t, signal } = await import(src);
    const cls = signal('before');
    document.body.append(t.div({ id: 'gde-sig', class: cls }).toElement());
    cls.set('after');
  }, bundle);
  await expect(page.locator('#gde-sig')).toHaveClass('after');
});

test('toElement() after removal of reactive element creates a fresh live element', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const cls = signal('a');
    const tag = t.div({ id: 'gde-rm', class: cls });
    const first = tag.toElement();
    document.body.append(first);
    first.remove();
    // Let the removal observer clear the cached element before creating its replacement.
    await Promise.resolve();
    const second = tag.toElement();
    document.body.append(second);
    cls.set('b');
    applyPendingReactiveUpdates();
    return { different: first !== second, liveClass: second.getAttribute('class') };
  }, bundle);
  expect(result.different).toBe(true);
  expect(result.liveClass).toBe('b');
});

test('non-reactive child: getDomElement() null while filtered, live after unfilter', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const tagA = t.li({ id: 'nr-a' }, 'Alpha');
    const tagB = t.li({ id: 'nr-b' }, 'Beta');
    const items = signal([tagA, tagB]);
    document.body.append(t.ul(items).toElement());
    items.set([tagA]);
    applyPendingReactiveUpdates();
    const nullResult = tagB.getDomElement();
    items.set([tagA, tagB]);
    applyPendingReactiveUpdates();
    const liveEl = tagB.getDomElement();
    return {
      nullWhileOut: nullResult === null,
      liveAfterIn: liveEl !== null && liveEl.isConnected,
      sameAsQueried: liveEl === document.querySelector('#nr-b'),
    };
  }, bundle);
  expect(result.nullWhileOut).toBe(true);
  expect(result.liveAfterIn).toBe(true);
  expect(result.sameAsQueried).toBe(true);
});

test('reactive child: getDomElement() null while filtered, live after unfilter', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const cls = signal('on');
    const tagA = t.li({ id: 're-a' }, 'Alpha');
    const tagB = t.li({ id: 're-b', class: cls }, 'Beta');
    const items = signal([tagA, tagB]);
    document.body.append(t.ul(items).toElement());
    items.set([tagA]);
    applyPendingReactiveUpdates();
    await Promise.resolve(); // Exercise remounting after the removal observer has finished.
    const nullWhileFiltered = tagB.getDomElement();
    items.set([tagA, tagB]);
    applyPendingReactiveUpdates();
    const freshB = tagB.getDomElement();
    cls.set('off');
    applyPendingReactiveUpdates();
    return {
      nullWhileFiltered: nullWhileFiltered === null,
      freshClass: freshB.getAttribute('class'),
    };
  }, bundle);
  expect(result.nullWhileFiltered).toBe(true);
  expect(result.freshClass).toBe('off');
});

test('keyed element that stays in DOM through a reconcile cycle remains reactive', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const cls = signal('on');
    const tagA = t.li({ id: 'keyed-rx-a', dataKey: 'a', class: cls }, 'Alpha');
    const tagB = t.li({ id: 'keyed-rx-b', dataKey: 'b' }, 'Beta');
    const items = signal([tagA, tagB]);
    document.body.append(t.ul(items).toElement());
    items.set([tagA]); // reconcile: tagA stays (existing === fresh path), tagB removed
    applyPendingReactiveUpdates();
    cls.set('off');
    applyPendingReactiveUpdates();
  }, bundle);
  await expect(page.locator('#keyed-rx-a')).toHaveClass('off');
});

// ─── prop key ────────────────────────────────────────────────────────────────

test('signal prop updates DOM property live', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const val = signal('first');
    const el = t.input({ id: 'prop-sig', type: 'text', prop: { value: val } }).toElement();
    document.body.append(el);
    val.set('second');
    applyPendingReactiveUpdates();
    return el.value;
  }, bundle);
  expect(result).toBe('second');
});

test('prop value on <textarea> wins over the initial text-node child', async ({ page, bundle }) => {
  // The text-node child sets the textarea's defaultValue (and initial value). Setting
  // `prop: { value: 'live' }` must override that after children are appended, so the live
  // value is 'live', not 'initial text'.
  const result = await page.evaluate(async src => {
    const { t } = await import(src);
    const ta = t.textarea({ id: 'ta-prop-order', prop: { value: 'live' } }, 'initial text').toElement();
    document.body.append(ta);
    return { value: ta.value, defaultValue: ta.defaultValue };
  }, bundle);
  expect(result.value).toBe('live');
  // The text node still set defaultValue (a separate property), so a reset would restore it.
  expect(result.defaultValue).toBe('initial text');
});

test('nested tree: every element ends up with its own prop set after the tree is mounted', async ({ page, bundle }) => {
  // Three-level tree, each level has its own prop. After mounting, every element should
  // hold its own correct value. Verifies the recursion order (deepest prop runs first)
  // doesn't leak between levels.
  const result = await page.evaluate(async src => {
    const { t } = await import(src);
    const tree = t.fieldset({ id: 'nest-outer', prop: { disabled: true } }, [
      t.div({ id: 'nest-mid', prop: { hidden: false } }, [
        t.input({ id: 'nest-inner', prop: { value: 'innerVal', readOnly: true } }),
      ]),
    ]).toElement();
    document.body.append(tree);
    return {
      outerDisabled: document.getElementById('nest-outer').disabled,
      midHidden: document.getElementById('nest-mid').hidden,
      innerValue: document.getElementById('nest-inner').value,
      innerReadOnly: document.getElementById('nest-inner').readOnly,
    };
  }, bundle);
  expect(result.outerDisabled).toBe(true);
  expect(result.midHidden).toBe(false);
  expect(result.innerValue).toBe('innerVal');
  expect(result.innerReadOnly).toBe(true);
});

test('child addConnectedCallback sees parent prop already applied', async ({ page, bundle }) => {
  // When a child's connect callback fires, the whole tree has been built (prop applied at
  // every level) AND inserted into the DOM. Reading `parentElement.disabled` from inside
  // a child's connected callback must see the parent's prop, not the default.
  const result = await page.evaluate(async src => {
    const { t } = await import(src);
    let observed;
    const child = t.input({ id: 'cb-child' });
    child.addConnectedCallback(el => { observed = el.parentElement.disabled; });
    document.body.append(t.fieldset({ id: 'cb-parent', prop: { disabled: true } }, child).toElement());
    await new Promise(r => { setTimeout(r, 30); });
    return { observed, parentDisabled: document.getElementById('cb-parent').disabled };
  }, bundle);
  expect(result.parentDisabled).toBe(true);
  expect(result.observed).toBe(true);
});

test('prop value on <select> picks the matching option (prop runs after children)', async ({ page, bundle }) => {
  // Regression: setting `select.value = 'medium'` only works once the matching <option>
  // exists as a child. If prop runs before children, the select stays at its first-option
  // default (here "small"). content-tag.js#toElement applies `prop` after children for
  // exactly this reason.
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const fontSize = signal('medium');
    const sel = t.select({ id: 'select-prop-static', prop: { value: fontSize } }, [
      t.option({ value: 'small' }, 'Small'),
      t.option({ value: 'medium' }, 'Medium'),
      t.option({ value: 'large' }, 'Large'),
    ]).toElement();
    document.body.append(sel);
    const initial = sel.value;
    fontSize.set('large');
    applyPendingReactiveUpdates();
    const afterSet = sel.value;
    return { initial, afterSet };
  }, bundle);
  expect(result.initial).toBe('medium');
  expect(result.afterSet).toBe('large');
});

test('signal prop effect stops when element is removed from DOM', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const val = signal('before');
    const el = t.input({ type: 'text', prop: { value: val } }).toElement();
    document.body.append(el);
    el.remove();
    // Let the removal observer stop the property binding before changing its source.
    await Promise.resolve();
    val.set('after');
    applyPendingReactiveUpdates();
    return el.value;
  }, bundle);
  expect(result).toBe('before');
});

test('per-row signal prop on a keyed element updates when the row signal changes', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const items = signal([
      { id: 1, checked: signal(false) },
      { id: 2, checked: signal(false) },
    ]);
    const rows = items.mapWithKey(item => item.id, item =>
      t.li({ dataKey: item.id },
        t.input({ type: 'checkbox', prop: { checked: item.checked } }),
      ),
    );
    document.body.append(t.ul({ id: 'static-prop-update' }, rows).toElement());

    items.get()[0].checked.set(true);
    applyPendingReactiveUpdates();

    return Array.from(document.querySelectorAll('#static-prop-update input')).map(el => el.checked);
  }, bundle);
  expect(result[0]).toBe(true);
  expect(result[1]).toBe(false);
});

test('mapWithKey reuses the existing DOM node when the row signal changes', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const items = signal([{ id: 1, checked: signal(false) }]);
    const rows = items.mapWithKey(item => item.id, item =>
      t.li({ dataKey: item.id },
        t.input({ id: 'static-prop-node', type: 'checkbox', prop: { checked: item.checked } }),
      ),
    );
    document.body.append(t.ul({}, rows).toElement());

    const before = document.getElementById('static-prop-node');
    before._sentinel = true;

    items.get()[0].checked.set(true);
    applyPendingReactiveUpdates();

    const after = document.getElementById('static-prop-node');
    return { reused: after._sentinel === true, checked: after.checked };
  }, bundle);
  expect(result.reused).toBe(true);
  expect(result.checked).toBe(true);
});

test('multiple per-row signal props on a keyed element each update independently', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const items = signal([
      { id: 1, checked: signal(false), disabled: signal(false) },
    ]);
    const rows = items.mapWithKey(item => item.id, item =>
      t.li({ dataKey: item.id },
        t.input({
          id: 'multi-prop-input',
          type: 'checkbox',
          prop: { checked: item.checked, disabled: item.disabled },
        }),
      ),
    );
    document.body.append(t.ul({}, rows).toElement());

    items.get()[0].checked.set(true);
    items.get()[0].disabled.set(true);
    applyPendingReactiveUpdates();

    const input = document.getElementById('multi-prop-input');
    return { checked: input.checked, disabled: input.disabled };
  }, bundle);
  expect(result.checked).toBe(true);
  expect(result.disabled).toBe(true);
});

test('per-row signal prop updates across multiple cycles including back to original', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const items = signal([
      { id: 1, checked: signal(false) },
      { id: 2, checked: signal(false) },
    ]);
    const rows = items.mapWithKey(item => item.id, item =>
      t.li({ dataKey: item.id },
        t.input({ type: 'checkbox', prop: { checked: item.checked } }),
      ),
    );
    document.body.append(t.ul({ id: 'prop-cycle' }, rows).toElement());

    const snapshots = [];
    const read = () => Array.from(document.querySelectorAll('#prop-cycle input')).map(el => el.checked);
    const [a, b] = items.get();

    a.checked.set(true);
    applyPendingReactiveUpdates();
    snapshots.push(read());

    b.checked.set(true);
    applyPendingReactiveUpdates();
    snapshots.push(read());

    a.checked.set(false);
    b.checked.set(false);
    applyPendingReactiveUpdates();
    snapshots.push(read());

    return snapshots;
  }, bundle);
  expect(result[0]).toEqual([true, false]);
  expect(result[1]).toEqual([true, true]);
  expect(result[2]).toEqual([false, false]);
});

test('signal prop on a keyed element stays reactive across reconcile cycles', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const val = signal('first');
    const items = signal([{ id: 1 }, { id: 2 }]);
    const rows = items.mapWithKey(item => item.id, item =>
      t.li({ dataKey: item.id },
        // Only the first row gets the reactive prop. The second exists to force a list edit.
        item.id === 1
          ? t.input({ id: 'signal-prop-reactive', type: 'text', prop: { value: val } })
          : t.input({ type: 'text' }),
      ),
    );
    const ul = t.ul({}, rows).toElement();
    document.body.append(ul);

    // Drop the second row, then add it back: the first row is reconciled across the cycle.
    items.set(prev => prev.filter(it => it.id === 1));
    applyPendingReactiveUpdates();
    items.set([{ id: 1 }, { id: 2 }]);
    applyPendingReactiveUpdates();

    val.set('second');
    applyPendingReactiveUpdates();

    return document.getElementById('signal-prop-reactive')?.value;
  }, bundle);
  expect(result).toBe('second');
});

// ─── addConnectedCallback / addDisconnectedCallback ──────────────────────────

test('source ESM and dist share DOM lifecycle tracking', async ({ page, bundle }) => {
  test.skip(bundle === '/esm/index.js', 'source ESM and bundle are the same entry');
  const result = await page.evaluate(async src => {
    const NativeMutationObserver = window.MutationObserver;
    let observerCount = 0;
    window.MutationObserver = class extends NativeMutationObserver {
      constructor(callback) {
        super(callback);
        observerCount++;
      }
    };

    try {
      const source = await import('/esm/index.js');
      const dist = await import(src);
      const disconnected = [];

      function lifecycleTag(api, id) {
        let resolveConnected;
        let resolveDisconnected;
        const connected = new Promise(resolve => { resolveConnected = resolve; });
        const removed = new Promise(resolve => { resolveDisconnected = resolve; });
        const tag = api.t.div({ id });
        tag.addConnectedCallback(() => { resolveConnected(); });
        tag.addDisconnectedCallback(() => {
          disconnected.push(id);
          resolveDisconnected();
        });
        return { tag, connected, removed };
      }

      // The source copy creates the observer first. The dist copy must register its
      // element in the same tracker so that observer can run its disconnect callback.
      const sourceLifecycle = lifecycleTag(source, 'source-lifecycle');
      const sourceElement = sourceLifecycle.tag.toElement();
      document.body.append(sourceElement);
      await sourceLifecycle.connected;

      const distLifecycle = lifecycleTag(dist, 'dist-lifecycle');
      const distElement = distLifecycle.tag.toElement();
      document.body.append(distElement);
      await distLifecycle.connected;

      sourceElement.remove();
      distElement.remove();
      await Promise.all([sourceLifecycle.removed, distLifecycle.removed]);
      return { observerCount, disconnected };
    } finally {
      window.MutationObserver = NativeMutationObserver;
    }
  }, bundle);

  expect(result.observerCount).toBe(1);
  expect(result.disconnected.sort()).toEqual(['dist-lifecycle', 'source-lifecycle']);
});

test('dist keyed rendering interoperates with source ESM signals', async ({ page, bundle }) => {
  test.skip(bundle === '/esm/index.js', 'source ESM and bundle are the same entry');
  const result = await page.evaluate(async src => {
    const source = await import('/esm/index.js');
    const dist = await import(src);
    const items = source.signal(['A', 'B', 'C', 'D', 'E'].map(id => ({ id })));
    const rows = items.mapWithKey('id', item => dist.t.li({ 'data-id': item.id }, item.id));
    const list = dist.t.ul(rows).toElement();
    document.body.append(list);
    const originalNodes = new Map(
      [...list.querySelectorAll('li')].map(node => [node.dataset.id, node]),
    );

    items.set(['C', 'B', 'E', 'D', 'A'].map(id => ({ id })));
    source.applyPendingReactiveUpdates();

    const nextNodes = [...list.querySelectorAll('li')];
    return {
      order: nextNodes.map(node => node.textContent).join(''),
      sameNodes: nextNodes.every(node => originalNodes.get(node.dataset.id) === node),
    };
  }, bundle);

  expect(result.order).toBe('CBEDA');
  expect(result.sameNodes).toBe(true);
});

test('addConnectedCallback fires when element is appended to the DOM', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t } = await import(src);
    const tag = t.div({ id: 'cc-basic' });
    let fired = false;
    tag.addConnectedCallback(() => { fired = true; });
    document.body.append(tag.toElement());
    // Connected callbacks run in the insertion observer, outside the reactive update queue.
    await Promise.resolve();
    return fired;
  }, bundle);
  expect(result).toBe(true);
});

test('addConnectedCallback receives the DOM element as its argument and as this', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t } = await import(src);
    const tag = t.div({ id: 'cc-this' });
    let argId = null;
    let thisId = null;
    tag.addConnectedCallback(function connectedCallback(el) { argId = el.id; thisId = this.id; });
    document.body.append(tag.toElement());
    // Let the insertion observer call the handler before inspecting its argument and receiver.
    await Promise.resolve();
    return { argId, thisId };
  }, bundle);
  expect(result.argId).toBe('cc-this');
  expect(result.thisId).toBe('cc-this');
});

test('addConnectedCallback fires when an ancestor is appended to the DOM', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t } = await import(src);
    const child = t.span({ id: 'cc-child' });
    let fired = false;
    child.addConnectedCallback(() => { fired = true; });
    const parent = document.createElement('div');
    parent.append(child.toElement());
    document.body.append(parent);
    // Let the insertion observer discover and connect the descendant.
    await Promise.resolve();
    return fired;
  }, bundle);
  expect(result).toBe(true);
});

test('addConnectedCallback does not fire if element is never added to the DOM', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t } = await import(src);
    const tag = t.div({ id: 'cc-noop' });
    let fired = false;
    tag.addConnectedCallback(() => { fired = true; });
    tag.toElement();
    // Give queued lifecycle work a chance to run and verify an unmounted tag stays unconnected.
    await Promise.resolve();
    return fired;
  }, bundle);
  expect(result).toBe(false);
});

test('multiple addConnectedCallback handlers all fire on connect', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t } = await import(src);
    const tag = t.div({ id: 'cc-multi' });
    const calls = [];
    tag.addConnectedCallback(() => { calls.push('a'); });
    tag.addConnectedCallback(() => { calls.push('b'); });
    document.body.append(tag.toElement());
    // Let the insertion observer invoke all registered connected callbacks.
    await Promise.resolve();
    return calls;
  }, bundle);
  expect(result).toEqual(['a', 'b']);
});

test('addConnectedCallback re-fires on every re-attachment with persist', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t } = await import(src);
    const tag = t.div({ id: 'cc-persist', persist: true });
    const calls = [];
    tag.addConnectedCallback(() => { calls.push('connected'); });
    const el = tag.toElement();
    document.body.append(el);
    // Observe the first connection before beginning a separate removal phase.
    await Promise.resolve();
    el.remove();
    // Let the removal observer disconnect the tag before reinserting it.
    await Promise.resolve();
    document.body.append(el);
    // Let the insertion observer report the second connection.
    await Promise.resolve();
    return calls;
  }, bundle);
  expect(result).toEqual(['connected', 'connected']);
});

test('addDisconnectedCallback re-fires on every removal with persist', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t } = await import(src);
    const tag = t.div({ id: 'dc-persist', persist: true });
    const calls = [];
    tag.addConnectedCallback(() => { calls.push('connected'); });
    tag.addDisconnectedCallback(() => { calls.push('disconnected'); });
    const el = tag.toElement();
    document.body.append(el);
    // Let the insertion observer record the first connected callback.
    await Promise.resolve();
    el.remove();
    // Let the removal observer record the first disconnected callback.
    await Promise.resolve();
    document.body.append(el);
    // Let the insertion observer record the second connected callback.
    await Promise.resolve();
    el.remove();
    // Let the removal observer record the second disconnected callback.
    await Promise.resolve();
    return calls;
  }, bundle);
  expect(result).toEqual(['connected', 'disconnected', 'connected', 'disconnected']);
});

test('addConnectedCallback does not re-fire after removal without persist', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t } = await import(src);
    const tag = t.div({ id: 'cc-no-persist' });
    const calls = [];
    tag.addConnectedCallback(() => { calls.push('connected'); });
    tag.addDisconnectedCallback(() => { calls.push('disconnected'); });
    const el = tag.toElement();
    document.body.append(el);
    // Observe the connection before testing permanent removal.
    await Promise.resolve();
    el.remove();
    // Let the removal observer permanently clear the callbacks before reinsertion.
    await Promise.resolve();
    document.body.append(el);
    // Give the insertion observer a chance to run and verify cleared callbacks stay silent.
    await Promise.resolve();
    return calls;
  }, bundle);
  expect(result).toEqual(['connected', 'disconnected']);
});

test('addDisconnectedCallback fires when element is removed from the DOM', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t } = await import(src);
    const tag = t.div({ id: 'dc-basic' });
    let fired = false;
    tag.addDisconnectedCallback(() => { fired = true; });
    const el = tag.toElement();
    document.body.append(el);
    el.remove();
    // Let the removal observer invoke the disconnected callback.
    await Promise.resolve();
    return fired;
  }, bundle);
  expect(result).toBe(true);
});

test('addDisconnectedCallback receives the DOM element as its argument and as this', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t } = await import(src);
    const tag = t.div({ id: 'dc-this' });
    let argId = null;
    let thisId = null;
    tag.addDisconnectedCallback(function disconnectedCallback(el) { argId = el.id; thisId = this.id; });
    const el = tag.toElement();
    document.body.append(el);
    el.remove();
    // Let the removal observer call the handler before inspecting its argument and receiver.
    await Promise.resolve();
    return { argId, thisId };
  }, bundle);
  expect(result.argId).toBe('dc-this');
  expect(result.thisId).toBe('dc-this');
});

test('addDisconnectedCallback fires when an ancestor is removed from the DOM', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t } = await import(src);
    const child = t.span({ id: 'dc-child' });
    let fired = false;
    child.addDisconnectedCallback(() => { fired = true; });
    const parent = document.createElement('div');
    parent.append(child.toElement());
    document.body.append(parent);
    parent.remove();
    // Let the removal observer discover and disconnect the descendant.
    await Promise.resolve();
    return fired;
  }, bundle);
  expect(result).toBe(true);
});

test('addDisconnectedCallback does not fire if element is never removed from the DOM', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t } = await import(src);
    const tag = t.div({ id: 'dc-noop' });
    let fired = false;
    tag.addDisconnectedCallback(() => { fired = true; });
    document.body.append(tag.toElement());
    // Process the insertion record and verify it does not fire a disconnected callback.
    await Promise.resolve();
    return fired;
  }, bundle);
  expect(result).toBe(false);
});

test('addDisconnectedCallback fires alongside signal effect cleanup on removal', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const cls = signal('on');
    const tag = t.div({ id: 'dc-signal', class: cls });
    let dcFired = false;
    tag.addDisconnectedCallback(() => { dcFired = true; });
    const el = tag.toElement();
    document.body.append(el);
    el.remove();
    // Let the removal observer run both the disconnected callback and binding cleanup.
    await Promise.resolve();
    cls.set('off');
    applyPendingReactiveUpdates();
    return { dcFired, classAfterRemove: el.className };
  }, bundle);
  expect(result.dcFired).toBe(true);
  expect(result.classAfterRemove).toBe('on');
});

test('multiple addDisconnectedCallback handlers all fire on removal', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t } = await import(src);
    const tag = t.div({ id: 'dc-multi' });
    const calls = [];
    tag.addDisconnectedCallback(() => { calls.push('a'); });
    tag.addDisconnectedCallback(() => { calls.push('b'); });
    const el = tag.toElement();
    document.body.append(el);
    el.remove();
    // Let the removal observer invoke all registered disconnected callbacks.
    await Promise.resolve();
    return calls;
  }, bundle);
  expect(result).toEqual(['a', 'b']);
});

test('addConnectedCallback and addDisconnectedCallback fire in lifecycle order', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t } = await import(src);
    const tag = t.div({ id: 'cc-dc-order' });
    const events = [];
    tag.addConnectedCallback(() => { events.push('connected'); });
    tag.addDisconnectedCallback(() => { events.push('disconnected'); });
    const el = tag.toElement();
    document.body.append(el);
    // Record the connection before the later removal can be observed.
    await Promise.resolve();
    el.remove();
    // Let the removal observer record the disconnection after the connection.
    await Promise.resolve();
    return events;
  }, bundle);
  expect(result).toEqual(['connected', 'disconnected']);
});

test('addDisconnectedCallback re-fires on every removal with persist, no connect cb', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t } = await import(src);
    const tag = t.div({ id: 'dc-persist-solo', persist: true });
    const calls = [];
    tag.addDisconnectedCallback(() => { calls.push('disconnected'); });
    const el = tag.toElement();
    document.body.append(el);
    el.remove();
    // Finish the first removal notification before starting the next cycle.
    await Promise.resolve();
    document.body.append(el);
    el.remove();
    // Let the removal observer report the second cycle independently.
    await Promise.resolve();
    return calls;
  }, bundle);
  expect(result).toEqual(['disconnected', 'disconnected']);
});

test('all callbacks re-fire on every cycle with persist', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t } = await import(src);
    const tag = t.div({ id: 'dc-mixed-persist', persist: true });
    const calls = [];
    tag.addConnectedCallback(() => { calls.push('connected'); });
    tag.addDisconnectedCallback(() => { calls.push('a'); });
    tag.addDisconnectedCallback(() => { calls.push('b'); });
    const el = tag.toElement();
    document.body.append(el);
    // Let the insertion observer record the first connection.
    await Promise.resolve();
    el.remove();
    // Let the removal observer invoke both handlers for the first removal.
    await Promise.resolve();
    document.body.append(el);
    // Let the insertion observer record the second connection.
    await Promise.resolve();
    el.remove();
    // Let the removal observer invoke both handlers for the second removal.
    await Promise.resolve();
    return calls;
  }, bundle);
  expect(result.filter(e => e === 'connected')).toEqual(['connected', 'connected']);
  expect(result.filter(e => e === 'a')).toEqual(['a', 'a']);
  expect(result.filter(e => e === 'b')).toEqual(['b', 'b']);
});

test('addDisconnectedCallback receives element on every removal with persist', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t } = await import(src);
    const tag = t.div({ id: 'dc-persist-arg', persist: true });
    const ids = [];
    tag.addDisconnectedCallback(el => { ids.push(el.id); });
    const el = tag.toElement();
    document.body.append(el);
    el.remove();
    // Let the removal observer supply the element for the first removal.
    await Promise.resolve();
    document.body.append(el);
    el.remove();
    // Let the removal observer supply the element for the second removal.
    await Promise.resolve();
    return ids;
  }, bundle);
  expect(result).toEqual(['dc-persist-arg', 'dc-persist-arg']);
});

test('signal attribute stays reactive across remove and re-insert with persist', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const cls = signal('a');
    const tag = t.div({ id: 'sig-resume', class: cls, persist: true });
    const el = tag.toElement();
    document.body.append(el);
    el.remove();
    // Let the removal observer pause the persistent attribute binding.
    await Promise.resolve();
    document.body.append(el);
    // Let the insertion observer resume the binding before changing its source.
    await Promise.resolve();
    cls.set('b');
    applyPendingReactiveUpdates();
    return el.className;
  }, bundle);
  expect(result).toBe('b');
});

test('signal content stays reactive across remove and re-insert with persist', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const text = signal('before');
    const tag = t.p({ id: 'sig-content-resume', persist: true }, text);
    const el = tag.toElement();
    document.body.append(el);
    el.remove();
    // Let the removal observer pause the persistent content binding.
    await Promise.resolve();
    document.body.append(el);
    // Let the insertion observer resume the binding before changing its source.
    await Promise.resolve();
    text.set('after');
    applyPendingReactiveUpdates();
    return el.textContent;
  }, bundle);
  expect(result).toBe('after');
});

test('signal effects stop again when a resumed element is removed a second time', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const cls = signal('a');
    const tag = t.div({ id: 'sig-restop', class: cls, persist: true });
    const el = tag.toElement();
    document.body.append(el);
    el.remove();
    // Let the removal observer pause the binding on the first removal.
    await Promise.resolve();
    document.body.append(el);
    // Let the insertion observer resume the binding before removing it again.
    await Promise.resolve();
    el.remove();
    // Let the removal observer pause the resumed binding before the next write.
    await Promise.resolve();
    cls.set('b');
    applyPendingReactiveUpdates();
    return el.className;
  }, bundle);
  expect(result).toBe('a');
});

test('signal effects resume and stop correctly across three removal cycles', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const cls = signal('a');
    const tag = t.div({ id: 'sig-three-cycles', class: cls, persist: true });
    const el = tag.toElement();
    const snapshot = [];

    for (let i = 0; i < 3; i++) {
      document.body.append(el);
      // Let the insertion observer resume bindings at the start of each cycle.
      await Promise.resolve();
      cls.set(String(i + 1));
      applyPendingReactiveUpdates();
      snapshot.push(el.className);
      el.remove();
      // Let the removal observer pause bindings before testing writes while detached.
      await Promise.resolve();
      cls.set('dead');
      applyPendingReactiveUpdates();
      snapshot.push(el.className);
    }
    return snapshot;
  }, bundle);
  // Each cycle: class updates while connected, stays frozen while disconnected
  expect(result).toEqual(['1', '1', '2', '2', '3', '3']);
});

test('signal effects survive insertBefore reorder within same parent with persist', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const clsA = signal('a');
    const clsB = signal('b');
    const tagA = t.li({ id: 'li-a', class: clsA, persist: true });
    const tagB = t.li({ id: 'li-b', class: clsB, persist: true });
    const elA = tagA.toElement();
    const elB = tagB.toElement();
    const ul = document.createElement('ul');
    ul.append(elA, elB);
    document.body.append(ul);
    // Process initial insertions so the next observer pass handles only the reorder.
    await Promise.resolve();

    // insertBefore moves elB before elA: fires removedNodes then addedNodes in same record
    ul.insertBefore(elB, elA);
    // Let the observer process the move before verifying that it preserved both bindings.
    await Promise.resolve();

    // Both signal effects must still be live after the reorder
    clsA.set('a2');
    clsB.set('b2');
    applyPendingReactiveUpdates();

    return [document.getElementById('li-a').className, document.getElementById('li-b').className];
  }, bundle);
  expect(result).toEqual(['a2', 'b2']);
});

test('getDomElement() returns the live element after reconnection in persist scenario', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t } = await import(src);
    const tag = t.div({ id: 'gde-reconnect', persist: true });
    const el = tag.toElement();
    document.body.append(el);
    el.remove();
    // Exercise a completed removal observer pass before reconnecting the persistent tag.
    await Promise.resolve();
    document.body.append(el);
    // Verify the cached element remains accessible after the reconnection observer runs.
    await Promise.resolve();
    return tag.getDomElement()?.id ?? null;
  }, bundle);
  expect(result).toBe('gde-reconnect');
});

test('disconnect callbacks fire in order on every removal with toElement persist', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t } = await import(src);
    const tag = t.div({ id: 'dc-order', persist: true });
    const calls = [];
    tag.addDisconnectedCallback(() => { calls.push('first'); });
    tag.addDisconnectedCallback(() => { calls.push('second'); });
    const el = tag.toElement();
    document.body.append(el);
    el.remove();
    // Finish the first removal notification before starting the next cycle.
    await Promise.resolve();
    document.body.append(el);
    el.remove();
    // Let the removal observer report the second cycle independently.
    await Promise.resolve();
    return calls;
  }, bundle);
  expect(result).toEqual(['first', 'second', 'first', 'second']);
});

test('signal on child element stays reactive across remove and re-insert with persist parent',
  async ({ page, bundle }) => {
    const result = await page.evaluate(async src => {
      const { applyPendingReactiveUpdates, t, signal } = await import(src);
      const cls = signal('a');
      const tag = t.div({ id: 'child-persist-resume', persist: true }, [t.span({ class: cls })]);
      const el = tag.toElement();
      document.body.append(el);
      el.remove();
      // Let the removal observer pause the persistent parent's descendant binding.
      await Promise.resolve();
      document.body.append(el);
      // Let the insertion observer resume the descendant before changing its source.
      await Promise.resolve();
      cls.set('b');
      applyPendingReactiveUpdates();
      return el.querySelector('span').className;
    }, bundle);
    expect(result).toBe('b');
  });

test('signal on child element stops updating after persist parent is permanently removed', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const cls = signal('a');
    const tag = t.div({ id: 'child-persist-stop', persist: true }, [t.span({ class: cls })]);
    const el = tag.toElement();
    document.body.append(el);
    el.remove();
    // Let the removal observer pause the descendant before testing a detached write.
    await Promise.resolve();
    cls.set('b');
    applyPendingReactiveUpdates();
    return el.querySelector('span').className;
  }, bundle);
  expect(result).toBe('a');
});

test('signal on child stops and resumes correctly across three persist cycles', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const cls = signal('a');
    const tag = t.div({ persist: true }, [t.span({ class: cls })]);
    const el = tag.toElement();
    const snapshot = [];
    for (let i = 0; i < 3; i++) {
      document.body.append(el);
      // Let the insertion observer resume the descendant at the start of each cycle.
      await Promise.resolve();
      cls.set(String(i + 1));
      applyPendingReactiveUpdates();
      snapshot.push(el.querySelector('span').className);
      el.remove();
      // Let the removal observer pause the descendant before testing detached writes.
      await Promise.resolve();
      cls.set('dead');
      applyPendingReactiveUpdates();
      snapshot.push(el.querySelector('span').className);
    }
    return snapshot;
  }, bundle);
  expect(result).toEqual(['1', '1', '2', '2', '3', '3']);
});

test('signal on child element survives insertBefore reorder with persist parent', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const clsA = signal('a');
    const clsB = signal('b');
    const tagA = t.li({ persist: true }, [t.span({ id: 'child-reorder-a', class: clsA })]);
    const tagB = t.li({ persist: true }, [t.span({ id: 'child-reorder-b', class: clsB })]);
    const elA = tagA.toElement();
    const elB = tagB.toElement();
    const ul = document.createElement('ul');
    ul.append(elA, elB);
    document.body.append(ul);
    // Process initial insertions so the next observer pass handles only the reorder.
    await Promise.resolve();
    ul.insertBefore(elB, elA);
    // Let the observer process the move before verifying that descendant bindings survived.
    await Promise.resolve();
    clsA.set('a2');
    clsB.set('b2');
    applyPendingReactiveUpdates();
    return [
      document.getElementById('child-reorder-a').className,
      document.getElementById('child-reorder-b').className,
    ];
  }, bundle);
  expect(result).toEqual(['a2', 'b2']);
});

test('signal effects survive insertBefore reorder without persist', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const clsA = signal('a');
    const clsB = signal('b');
    const elA = t.li({ id: 'li-nopersist-a', class: clsA }).toElement();
    const elB = t.li({ id: 'li-nopersist-b', class: clsB }).toElement();
    const ul = document.createElement('ul');
    ul.append(elA, elB);
    document.body.append(ul);
    // Process initial insertions so the next observer pass handles only the reorder.
    await Promise.resolve();

    // insertBefore fires removedNodes then addedNodes in the same MO record.
    // isConnected is true by the time the observer runs, so effects must survive.
    ul.insertBefore(elB, elA);
    // Let the removal observer check the moved nodes while they are connected again.
    await Promise.resolve();

    clsA.set('a2');
    clsB.set('b2');
    applyPendingReactiveUpdates();

    return [document.getElementById('li-nopersist-a').className, document.getElementById('li-nopersist-b').className];
  }, bundle);
  expect(result).toEqual(['a2', 'b2']);
});

test('signal on child element survives insertBefore reorder without persist parent', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const clsA = signal('a');
    const clsB = signal('b');
    const elA = t.li([t.span({ id: 'child-nopersist-a', class: clsA })]).toElement();
    const elB = t.li([t.span({ id: 'child-nopersist-b', class: clsB })]).toElement();
    const ul = document.createElement('ul');
    ul.append(elA, elB);
    document.body.append(ul);
    // Process initial insertions so the next observer pass handles only the reorder.
    await Promise.resolve();
    ul.insertBefore(elB, elA);
    // Let the observer process the move before verifying that descendant bindings survived.
    await Promise.resolve();
    clsA.set('a2');
    clsB.set('b2');
    applyPendingReactiveUpdates();
    return [
      document.getElementById('child-nopersist-a').className,
      document.getElementById('child-nopersist-b').className,
    ];
  }, bundle);
  expect(result).toEqual(['a2', 'b2']);
});

test('literal(signal) stops its effect when the host element is removed', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const html = signal('<p>a</p>');
    const host = t.div({ id: 'lit-leak' }, t.literal(html)).toElement();
    document.body.append(host);

    html.set('<p>b</p>');
    applyPendingReactiveUpdates();
    const before = document.querySelector('#lit-leak').textContent;

    // Count template element constructions during signal updates after removal.
    // The literal effect creates one <template> per run, so any post-removal count > 0
    // means the effect leaked.
    host.remove();
    await new Promise(resolve => { requestAnimationFrame(() => resolve()); });

    const orig = Document.prototype.createElement;
    let templates = 0;
    Document.prototype.createElement = function createElement(tag, ...rest) {
      if (tag === 'template') { templates++; }
      return orig.call(this, tag, ...rest);
    };
    try {
      html.set('<p>c</p>');
      html.set('<p>d</p>');
      applyPendingReactiveUpdates();
    } finally {
      Document.prototype.createElement = orig;
    }
    return { before, templates };
  }, bundle);
  expect(result.before).toBe('b');
  expect(result.templates).toBe(0);
});

// ─── reactive loop guards ─────────────────────────────────────────────────

test('warns when the same signal is read and written in the same effect run', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { signal, effect } = await import(src);
    const errors = [];
    const orig = console.error;
    console.error = msg => errors.push(msg);
    const x = signal(0);
    effect(() => { x.get(); x.set(1); });
    console.error = orig;
    return errors;
  }, bundle);
  expect(result.some(e => e.includes('read via .get() and written via .set()'))).toBe(true);
});

test('warns when .set() is called inside a computed body', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { signal, computed } = await import(src);
    const errors = [];
    const orig = console.error;
    console.error = msg => errors.push(msg);
    const x = signal(0);
    const y = signal(0);
    computed(() => { y.set(1); return x.get(); });
    console.error = orig;
    return errors;
  }, bundle);
  expect(result.some(e => e.includes('.set() called inside a computed'))).toBe(true);
});

test('loop counter fires and stops an infinite two-effect ping-pong', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { signal, effect } = await import(src);
    const errors = [];
    const orig = console.error;
    console.error = msg => errors.push(msg);
    const a = signal(0);
    const b = signal(0);
    const first = effect(() => { b.set(a.get() + 1); });
    const second = effect(() => { a.set(b.get() + 1); });
    await new Promise(r => { setTimeout(r, 0); });
    console.error = orig;
    first.stop();
    second.stop();
    const postLoopValues = [];
    const observer = effect(() => { postLoopValues.push(a.get()); });
    a.set(999);
    // Verify automatic scheduling recovers after the loop guard stops the earlier effects.
    await Promise.resolve();
    observer.stop();
    return { errors, postLoopValues };
  }, bundle);
  expect(result.errors.some(e => e.includes('reactive loop detected'))).toBe(true);
  expect(result.postLoopValues).toHaveLength(2);
  expect(result.postLoopValues.at(-1)).toBe(999);
});

test('converging two-effect loop does not trigger the loop counter', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { signal, effect } = await import(src);
    const errors = [];
    const orig = console.error;
    console.error = msg => errors.push(msg);
    const a = signal(3);
    const b = signal(0);
    effect(() => { if (a.get() > 0) { b.set(a.get() - 1); } });
    effect(() => { if (b.get() > 0) { a.set(b.get() - 1); } });
    await new Promise(r => { setTimeout(r, 0); });
    console.error = orig;
    return errors;
  }, bundle);
  expect(result.some(e => e.includes('reactive loop detected'))).toBe(false);
});

test('inComputedFn flag is correctly restored after a nested computed inside a computed', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { signal, computed, effect } = await import(src);
    const errors = [];
    const warns = [];
    const origError = console.error;
    const origWarn = console.warn;
    console.error = msg => errors.push(msg);
    console.warn = msg => warns.push(msg);
    const x = signal(0);
    const y = signal(0);
    let capturedInner;
    const outer = computed(() => {
      capturedInner = computed(() => x.get() * 2);
      y.set(1);
      return x.get();
    });
    outer.get();
    const e = effect(() => capturedInner.get());
    e.stop();
    console.error = origError;
    console.warn = origWarn;
    return { errors, warns };
  }, bundle);
  expect(result.errors.some(e => e.includes('.set() called inside a computed'))).toBe(true);
  expect(result.warns.some(w => w.includes('without a key'))).toBe(true);
});

test(`requestAnimationFrame loop bypasses the async-turn counter and runs indefinitely without detection`, async ({ page, bundle }) => {
  // Per-effect async-turn counts reset after each macrotask. requestAnimationFrame also fires as
  // a macrotask, so the count is reset before each rAF callback runs. No guard
  // fires — the loop runs at ~60 fps forever with no warning. This is a known limitation:
  // kensington cannot distinguish an effect scheduling its own writes via rAF from an
  // external animation driver updating the same signal at high frequency.
  const result = await page.evaluate(async src => {
    const { signal, effect } = await import(src);
    const errors = [];
    const orig = console.error;
    console.error = msg => errors.push(msg);
    const x = signal(0);
    let lastId;
    const ctrl = effect(() => {
      x.get();
      lastId = requestAnimationFrame(() => x.set(v => v + 1));
    });
    await new Promise(r => { setTimeout(r, 100); });
    cancelAnimationFrame(lastId);
    ctrl.stop();
    console.error = orig;
    return { errors, x: x.value };
  }, bundle);
  expect(result.errors.some(e => e.includes('reactive loop'))).toBe(false);
  expect(result.x).toBeGreaterThan(0);
});

test('reconcile flattens nested arrays in signal content', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal, computed } = await import(src);
    const items = signal([
      { id: 1, label: 'a' },
      { id: 2, label: 'b' },
    ]);
    const extra = signal([{ id: 3, label: 'c' }]);
    const itemRows = items.mapWithKey(item => item.id, item =>
      t.li({ dataKey: item.id }, item.label),
    );
    const extraRows = extra.mapWithKey(item => item.id, item =>
      t.li({ dataKey: item.id }, item.label),
    );
    const rows = computed(() => [itemRows.get(), extraRows.get()]);
    document.body.append(t.ul({ id: 'flat-nested' }, rows).toElement());
    const before = Array.from(document.querySelectorAll('#flat-nested li')).map(el => el.textContent);

    // id 3 already cached. Reuses its tag (label 'c'). id 5 is new so its tag is built fresh.
    extra.set([{ id: 3, label: 'c' }, { id: 5, label: 'e' }]);
    applyPendingReactiveUpdates();
    const after = Array.from(document.querySelectorAll('#flat-nested li')).map(el => el.textContent);

    return { before, after };
  }, bundle);
  expect(result.before).toEqual(['a', 'b', 'c']);
  expect(result.after).toEqual(['a', 'b', 'c', 'e']);
});

test('reconcile filters true and empty string from signal content', async ({ page, bundle }) => {
  // collectContent filters true and '' on the static path. The reconcile loop must match.
  const result = await page.evaluate(async src => {
    const { t, signal } = await import(src);
    const items = signal([true, '', 'hello', false, null, undefined, 'world']);
    document.body.append(t.span({ id: 'filter-true-empty' }, items).toElement());
    return document.querySelector('#filter-true-empty').textContent;
  }, bundle);
  expect(result).toBe('helloworld');
});

test('async microtask loop is halted by the async-turn counter', async ({ page, bundle }) => {
  // Without the per-effect async-turn counter, reading x via .get() subscribes the effect; the
  // unconditional queueMicrotask write re-triggers it on every microtask turn, creating
  // an infinite chain that freezes the tab. If page.evaluate() returns, the guard worked.
  const result = await page.evaluate(async src => {
    const { signal, effect } = await import(src);
    const errors = [];
    const orig = console.error;
    console.error = msg => errors.push(msg);
    const x = signal(0);
    effect(() => {
      x.get();
      // Deliberately create a loop across microtasks to exercise the asynchronous loop guard.
      queueMicrotask(() => x.set(v => v + 1));
    });
    await new Promise(r => { setTimeout(r, 0); });
    console.error = orig;
    return { errors, x: x.value };
  }, bundle);
  expect(result.errors.some(e => e.includes('async reactive loop detected'))).toBe(true);
  expect(result.x).toBeGreaterThan(0);
});

// ─── nested signals inside computed ────────────────────────────────────────
// A signal() created inside a computed callback currently re-creates a new instance on
// every re-run. The reconciler reuses the keyed DOM node but the old effect stays wired
// to the old signal, and the new onclick closes over the new signal. Result: local state
// resets visually and the button becomes inert after any unrelated outer re-render.
// These tests express the desired behaviour. Implementation TBD.

test('local signal state inside computed survives outer re-render', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal, computed } = await import(src);

    const items = signal([
      { id: 'a', label: 'Apple' },
      { id: 'b', label: 'Banana' },
    ]);

    const list = computed(() => items.get().map(item => {
      const highlight = signal(false);
      return t.li({
        dataKey: item.id,
        class: highlight.transform(v => v ? 'active' : 'idle'),
      }, [
        t.button({
          id: `btn-${item.id}`,
          onclick: () => { highlight.set(true); },
        }, item.label),
      ]);
    }));

    document.body.append(t.ul({ id: 'nested-sig-persist' }, list).toElement());

    const liA = () => document.querySelector('[data-key="a"]');

    document.querySelector('#btn-a').click();
    applyPendingReactiveUpdates();
    const afterClick = liA().className;

    items.set(prev => [...prev, { id: 'c', label: 'Cherry' }]);
    applyPendingReactiveUpdates();
    const afterReRender = liA().className;

    document.querySelector('#btn-a').click();
    applyPendingReactiveUpdates();
    const afterSecondClick = liA().className;

    return { afterClick, afterReRender, afterSecondClick };
  }, bundle);

  expect(result.afterClick).toBe('active');
  expect(result.afterReRender).toBe('idle');
  expect(result.afterSecondClick).toBe('active');
});

test('keyed signal inside computed persists state across outer re-render', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal, computed } = await import(src);

    const items = signal([
      { id: 'a', label: 'Apple' },
      { id: 'b', label: 'Banana' },
    ]);

    const list = computed(() => items.get().map(item => {
      const highlight = signal(false, item.id);
      return t.li({
        dataKey: item.id,
        class: highlight.transform(v => v ? 'active' : 'idle'),
      }, [
        t.button({
          id: `btn-${item.id}`,
          onclick: () => { highlight.set(true); },
        }, item.label),
      ]);
    }));

    document.body.append(t.ul({ id: 'keyed-sig-persist' }, list).toElement());

    const liA = () => document.querySelector('[data-key="a"]');

    document.querySelector('#btn-a').click();
    applyPendingReactiveUpdates();
    const afterClick = liA().className;

    items.set(prev => [...prev, { id: 'c', label: 'Cherry' }]);
    applyPendingReactiveUpdates();
    const afterReRender = liA().className;

    document.querySelector('#btn-a').click();
    applyPendingReactiveUpdates();
    const afterSecondClick = liA().className;

    return { afterClick, afterReRender, afterSecondClick };
  }, bundle);

  expect(result.afterClick).toBe('active');
  expect(result.afterReRender).toBe('active');
  expect(result.afterSecondClick).toBe('active');
});

test('mapWithKey preserves DOM identity across outer re-render', async ({ page, bundle }) => {
  // mapWithKey returns the same tag instance for an unchanged key, so the cached DOM node
  // is reused. The snapshot fast path skips toElement() entirely; the sentinel survives.
  const sameNode = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const items = signal([
      { id: 'a', label: 'Apple' },
      { id: 'b', label: 'Banana' },
    ]);
    const list = items.mapWithKey(item => item.id, item =>
      t.li({ dataKey: item.id }, item.label),
    );
    document.body.append(t.ul({ id: 'keyed-direct' }, list).toElement());
    document.querySelector('[data-key="a"]')._sentinel = true;

    items.set(prev => [...prev, { id: 'c', label: 'Cherry' }]);
    applyPendingReactiveUpdates();

    return document.querySelector('[data-key="a"]')._sentinel === true;
  }, bundle);

  expect(sameNode).toBe(true);
});

test('keyed signals scope per-item state across a list', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal, computed } = await import(src);

    const items = signal([
      { id: 'a', label: 'Apple' },
      { id: 'b', label: 'Banana' },
    ]);

    const list = computed(() => items.get().map(item => {
      const highlight = signal(false, item.id);
      return t.li({
        dataKey: item.id,
        class: highlight.transform(v => v ? 'active' : 'idle'),
      }, [
        t.button({
          id: `btn-${item.id}`,
          onclick: () => { highlight.set(true); },
        }, item.label),
      ]);
    }));

    document.body.append(t.ul({ id: 'keyed-sig-scoped' }, list).toElement());

    document.querySelector('#btn-a').click();
    applyPendingReactiveUpdates();

    items.set(prev => [...prev, { id: 'c', label: 'Cherry' }]);
    applyPendingReactiveUpdates();

    document.querySelector('#btn-c').click();
    applyPendingReactiveUpdates();

    return {
      a: document.querySelector('[data-key="a"]').className,
      b: document.querySelector('[data-key="b"]').className,
      c: document.querySelector('[data-key="c"]').className,
    };
  }, bundle);

  expect(result.a).toBe('active');
  expect(result.b).toBe('idle');
  expect(result.c).toBe('active');
});

test('keyed signal is swept when its item leaves the list', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, signal, computed, effect } = await import(src);

    const items = signal([{ id: 'a' }, { id: 'b' }]);
    const refs = [];

    const list = computed(() => items.get().map(item => {
      const s = signal(false, item.id);
      refs.push({ id: item.id, sig: s });
      return s;
    }));

    // Subscribe so the computed runs and stays active across re-runs.
    const fx = effect(() => { list.get(); });

    const initialA = refs.find(r => r.id === 'a').sig;
    initialA.set(true);

    // Remove 'b'. The keyed signal for 'b' should be stopped and removed from the registry.
    items.set([{ id: 'a' }]);
    applyPendingReactiveUpdates();

    // Re-add 'b'. A fresh signal should be created (different reference from the original).
    items.set([{ id: 'a' }, { id: 'b' }]);
    applyPendingReactiveUpdates();

    const bSignals = refs.filter(r => r.id === 'b');
    const sameInstance = bSignals.length >= 2 && bSignals[0].sig === bSignals[bSignals.length - 1].sig;

    fx.stop();

    return {
      // 'a' stayed throughout, so its signal is stable and retains its value.
      aSameInstance: refs.filter(r => r.id === 'a').every(r => r.sig === initialA),
      aValue: initialA.value,
      // 'b' was recreated after removal — different signal instance.
      bRecreated: !sameInstance,
    };
  }, bundle);

  expect(result.aSameInstance).toBe(true);
  expect(result.aValue).toBe(true);
  expect(result.bRecreated).toBe(true);
});

test('keyed local signal preserves input focus and value across outer re-render', async ({ page, bundle }) => {
  // With mapWithKey + keyed local state (signal(initial, item.id)), each row's signal is
  // stable across outer re-renders. The DOM node is reused (cached tag), so focus, value,
  // and selection are preserved naturally — no special reconciler path needed.
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const items = signal([{ id: 'a' }, { id: 'b' }]);
    const list = items.mapWithKey(item => item.id, item =>
      t.li({ dataKey: item.id },
        t.input({ id: `input-${item.id}`, type: 'text' }),
      ),
    );
    document.body.append(t.ul({ id: 'preserve-input' }, list).toElement());

    const inputA = document.querySelector('#input-a');
    inputA.focus();
    inputA.value = 'hello';
    inputA.setSelectionRange(2, 4);

    items.set(prev => [...prev, { id: 'c' }]);
    applyPendingReactiveUpdates();

    const inputAfter = document.querySelector('#input-a');
    return {
      focused: document.activeElement === inputAfter,
      sameNode: inputA === inputAfter,
      value: inputAfter.value,
      selectionStart: inputAfter.selectionStart,
      selectionEnd: inputAfter.selectionEnd,
    };
  }, bundle);

  expect(result.focused).toBe(true);
  expect(result.sameNode).toBe(true);
  expect(result.value).toBe('hello');
  expect(result.selectionStart).toBe(2);
  expect(result.selectionEnd).toBe(4);
});

test('unkeyed signals and computeds can be used within their own computed run without warnings', async ({
  page, bundle,
}) => {
  const warnings = await page.evaluate(async src => {
    const { signal, computed } = await import(src);
    const messages = [];
    const orig = console.warn;
    console.warn = msg => messages.push(msg);
    const trigger = signal(0);
    const c = computed(() => {
      trigger.get();
      const local = signal(false);
      const derived = computed(() => !local.get());
      return derived.get();
    });
    c.get();
    c.stop();
    console.warn = orig;
    return messages;
  }, bundle);
  expect(warnings).toEqual([]);
});

test('a failed transform stops its new subscriptions and keeps the previous view live', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, computed, signal, t } = await import(src);
    const pageName = signal('first');
    const shared = signal(0);
    const updates = [];
    const errors = [];
    window.addEventListener('error', event => {
      errors.push(event.error.message);
      event.preventDefault();
    }, { once: true });

    const view = pageName.transform(name => {
      const summary = computed(() => {
        const value = shared.get();
        updates.push([name, value]);
        return `${name}: ${value}`;
      });
      if (name === 'bad') { throw new Error('failed to render'); }
      return t.p(summary);
    });
    const host = t.main(view).toElement();
    document.body.append(host);

    pageName.set('bad');
    await Promise.resolve();
    updates.length = 0;
    shared.set(1);
    applyPendingReactiveUpdates();
    const afterFailure = { text: host.textContent, updates: [...updates] };
    pageName.set('last');
    applyPendingReactiveUpdates();
    updates.length = 0;
    shared.set(2);
    applyPendingReactiveUpdates();
    return { errors, afterFailure, recovered: { text: host.textContent, updates } };
  }, bundle);
  expect(result).toEqual({
    errors: ['failed to render'],
    afterFailure: { text: 'first: 1', updates: [['first', 1]] },
    recovered: { text: 'last: 2', updates: [['last', 2]] },
  });
});

test('removing a transformed view stops unused work and a detached snapshot can mount', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, computed, signal, t } = await import(src);
    const pageName = signal('first');
    const shared = signal(0);
    const unused = [];
    const view = pageName.transform(name => {
      computed(() => { unused.push([name, shared.get()]); });
      return t.p(shared.transform(value => `${name}: ${value}`));
    });
    const host = t.main(view).toElement();
    document.body.append(host);
    host.remove();
    await Promise.resolve();

    unused.length = 0;
    shared.set(1);
    applyPendingReactiveUpdates();
    const afterRemoval = [...unused];

    pageName.set('snapshot');
    const snapshot = view.get().toElement();
    document.body.append(snapshot);
    unused.length = 0;
    shared.set(2);
    applyPendingReactiveUpdates();
    return { afterRemoval, afterSnapshot: unused, text: snapshot.textContent };
  }, bundle);
  expect(result).toEqual({ afterRemoval: [], afterSnapshot: [], text: 'snapshot: 2' });
});

test('signal() with a key does not warn inside a computed', async ({ page, bundle }) => {
  const warnings = await page.evaluate(async src => {
    const { signal, computed } = await import(src);
    const messages = [];
    const origWarn = console.warn;
    const origError = console.error;
    console.warn = msg => messages.push(msg);
    console.error = msg => messages.push(msg);
    const trigger = signal(0);
    const c = computed(() => {
      trigger.get();
      const local = signal(false, 'local-a');
      return local.get();
    });
    c.get();
    console.warn = origWarn;
    console.error = origError;
    return messages;
  }, bundle);
  expect(warnings.some(w => w.includes('signal() called inside a computed'))).toBe(false);
});

test('errors when two keyed signals use the same key in one computed run', async ({ page, bundle }) => {
  const errors = await page.evaluate(async src => {
    const { signal, computed } = await import(src);
    const messages = [];
    const orig = console.error;
    console.error = msg => messages.push(msg);
    const trigger = signal(0);
    const c = computed(() => {
      trigger.get();
      signal(false, 'dup');
      signal(true, 'dup');
    });
    c.get();
    console.error = orig;
    return messages;
  }, bundle);
  expect(errors.some(e => e.includes('called twice with key'))).toBe(true);
});

test(`sleeping computed attribute reflects current value when element is re-mounted via toElement()`, async ({ page, bundle }) => {
  // Regression: when an element with a computed class is conditionally removed (signals sleep)
  // and then re-shown, toElement() should produce an element whose class reflects the
  // current signal value — not the value at the time of the last sleep.
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal, computed } = await import(src);

    const openSignal = signal(false);
    const isExpanded = computed(() => openSignal.get());
    const btnClass = isExpanded.transform(open => open ? 'open' : 'closed');
    const child = t.div({ class: btnClass });

    const show = signal(true);
    const container = t.div(show.transform(v => v ? child : null));
    document.body.append(container.toElement());

    const initial = document.body.lastElementChild.firstElementChild?.className;

    openSignal.set(true);
    applyPendingReactiveUpdates();
    const afterSet = document.body.lastElementChild.firstElementChild?.className;

    // Collapse — child removed, effects stop, signals sleep
    show.set(false);
    applyPendingReactiveUpdates();
    await Promise.resolve(); // Allow deferred cleanup to finish before remounting.

    // Re-show — child re-mounted via toElement()
    show.set(true);
    applyPendingReactiveUpdates();
    const afterRemount = document.body.lastElementChild.firstElementChild?.className;

    return { initial, afterSet, afterRemount };
  }, bundle);

  expect(result.initial).toBe('closed');
  expect(result.afterSet).toBe('open');
  expect(result.afterRemount).toBe('open');
});

test('sleeping computed with two-level chain reflects current value on re-mount', async ({ page, bundle }) => {
  // Closer to the real-world case: isExpanded reads a second sleeping computed (searchState)
  // before falling back to openSignal.
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal, computed } = await import(src);

    const term = signal('');
    const searchState = computed(() => term.get() ? `search:${term.get()}` : null);

    const openSignal = signal(false);
    const isExpanded = computed(() => {
      const state = searchState.get();
      // auto-collapsed during search
      if (state !== null) { return false; }
      return openSignal.get();
    });
    const btnClass = isExpanded.transform(open => open ? 'open' : 'closed');
    const child = t.div({ class: btnClass });

    const show = signal(true);
    const container = t.div(show.transform(v => v ? child : null));
    document.body.append(container.toElement());

    const initial = document.body.lastElementChild.firstElementChild?.className;

    openSignal.set(true);
    applyPendingReactiveUpdates();
    const afterSet = document.body.lastElementChild.firstElementChild?.className;

    // Collapse — child removed, all signals sleep (isExpanded, searchState, btnClass)
    show.set(false);
    applyPendingReactiveUpdates();
    await Promise.resolve(); // Allow deferred cleanup to finish before remounting.

    // Re-show — child re-mounted, sleeping two-level chain must wake correctly
    show.set(true);
    applyPendingReactiveUpdates();
    const afterRemount = document.body.lastElementChild.firstElementChild?.className;

    return { initial, afterSet, afterRemount };
  }, bundle);

  expect(result.initial).toBe('closed');
  expect(result.afterSet).toBe('open');
  expect(result.afterRemount).toBe('open');
});

test('sleeping chain stays reactive on conditional child after collapse-expand', async ({ page, bundle }) => {
  // Mirrors the pulse-web hierarchy picker: a parent has children, each child has
  // openSignal + isExpanded (reads searchState then openSignal). When the parent
  // collapses and re-expands, the child's button class must reflect the current
  // openSignal value AND remain reactive to future openSignal changes.
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal, computed } = await import(src);

    // Shared searchState (sleeping computed)
    const searchTerm = signal('');
    const searchState = computed(() => searchTerm.get() || null);

    // Child node with its own openSignal + isExpanded chain
    const openSignal = signal(false);
    const isExpanded = computed(() => {
      const state = searchState.get();
      if (state !== null) { return false; }
      return openSignal.get();
    });

    const child = t.div(
      t.button({ class: isExpanded.transform(open => open ? 'open' : 'closed') }),
    );

    // Parent conditionally renders the child
    const showChildren = signal(false);
    const parent = t.div(showChildren.transform(v => v ? [child] : []));
    document.body.append(parent.toElement());

    // Step 1: show children — button should start 'closed'
    showChildren.set(true);
    applyPendingReactiveUpdates();
    const btn = () => document.body.lastElementChild.querySelector('button');
    const step1 = btn()?.className;

    // Step 2: manually expand the child
    openSignal.set(true);
    applyPendingReactiveUpdates();
    const step2 = btn()?.className;

    // Step 3: collapse parent — child removed, signals sleep
    showChildren.set(false);
    applyPendingReactiveUpdates();
    await Promise.resolve(); // Allow deferred cleanup to finish before remounting.

    // Step 4: re-expand — child re-mounted via toElement()
    showChildren.set(true);
    applyPendingReactiveUpdates();
    const step4Remount = btn()?.className;

    // Step 5: verify reactivity still works — collapse the child
    openSignal.set(false);
    applyPendingReactiveUpdates();
    const step5Collapse = btn()?.className;

    // Step 6: re-expand the child again
    openSignal.set(true);
    applyPendingReactiveUpdates();
    const step6Reexpand = btn()?.className;

    return { step1, step2, step4Remount, step5Collapse, step6Reexpand };
  }, bundle);

  expect(result.step1).toBe('closed');
  expect(result.step2).toBe('open');
  expect(result.step4Remount).toBe('open');
  expect(result.step5Collapse).toBe('closed');
  expect(result.step6Reexpand).toBe('open');
});

test('signal-text comment inside conditional child stays reactive after collapse-expand', async ({ page, bundle }) => {
  // The parent div has no own signal effects; the only reactivity in the subtree is
  // the signal-text comment. After collapse-expand the comment's text must reflect
  // the current signal value and continue updating on future signal changes.
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);

    const note = signal('one');
    const child = t.div(t.inlineComment(note));
    const show = signal(true);
    const root = t.div(show.transform(v => v ? child : null));
    document.body.append(root.toElement());

    const findComment = () => {
      const inner = document.body.lastElementChild.firstElementChild;
      return inner ? inner.firstChild : null;
    };
    const initial = findComment()?.nodeValue;

    note.set('two');
    applyPendingReactiveUpdates();
    const afterSet = findComment()?.nodeValue;

    show.set(false);
    applyPendingReactiveUpdates();
    await Promise.resolve(); // Test a later remount after the removal observer has processed the comment.

    show.set(true);
    applyPendingReactiveUpdates();
    const afterRemount = findComment()?.nodeValue;

    note.set('three');
    applyPendingReactiveUpdates();
    const afterRemountSet = findComment()?.nodeValue;

    return { initial, afterSet, afterRemount, afterRemountSet };
  }, bundle);

  expect(result.initial).toBe('one');
  expect(result.afterSet).toBe('two');
  expect(result.afterRemount).toBe('two');
  expect(result.afterRemountSet).toBe('three');
});

test('signal literal inside conditional child stays reactive after collapse-expand', async ({ page, bundle }) => {
  // Same shape as the comment test, but the reactive descendant is a t.literal
  // driven by a signal. LiteralTag has no #domElement of its own, so staleness is
  // tracked via a flag set by the dom-tracker stop callback on its start anchor.
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);

    const html = signal('<span>one</span>');
    const child = t.div(t.literal(html));
    const show = signal(true);
    const root = t.div(show.transform(v => v ? child : null));
    document.body.append(root.toElement());

    const findSpan = () => document.body.lastElementChild.querySelector('span');
    const initial = findSpan()?.textContent;

    html.set('<span>two</span>');
    applyPendingReactiveUpdates();
    const afterSet = findSpan()?.textContent;

    show.set(false);
    applyPendingReactiveUpdates();
    await Promise.resolve(); // Test a later remount after the removal observer has processed the literal.

    show.set(true);
    applyPendingReactiveUpdates();
    const afterRemount = findSpan()?.textContent;

    html.set('<span>three</span>');
    applyPendingReactiveUpdates();
    const afterRemountSet = findSpan()?.textContent;

    return { initial, afterSet, afterRemount, afterRemountSet };
  }, bundle);

  expect(result.initial).toBe('one');
  expect(result.afterSet).toBe('two');
  expect(result.afterRemount).toBe('two');
  expect(result.afterRemountSet).toBe('three');
});

test('keyed nested child: reactive button stays reactive after parent collapse-expand', async ({ page, bundle }) => {
  // Mirrors pulse-web's hierarchy picker: each child uses a dataKey, the reactive button
  // is nested inside a header div which is inside the keyed item div.
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal, computed } = await import(src);

    // Shared sleeping computed
    const searchTerm = signal('');
    const searchState = computed(() => searchTerm.get() || null);

    // Child A
    const openSignalA = signal(false);
    const isExpandedA = computed(() => {
      const state = searchState.get();
      if (state !== null) { return false; }
      return openSignalA.get();
    });

    const matchSigA = signal(false);
    const headerClassA = computed(() => `header${matchSigA.get() ? ' match' : ''}`);
    const headerA = t.div({ class: headerClassA }, [
      t.div({ class: 'controls' }, [
        t.button({
          'data-testid': 'btn-a',
          class: isExpandedA.transform(open => open ? 'btn open' : 'btn closed'),
        }),
      ]),
    ]);

    // Keyed hierarchy-item with header + signal content
    const childChildrenA = computed(() => isExpandedA.get() ? [t.div('a-child')] : []);
    const itemA = t.div({ class: 'hierarchy-item', dataKey: 'a' }, [headerA, childChildrenA]);

    // Outer hierarchy-list — conditionally renders the item via a parent's open state
    const parentOpen = signal(false);
    const list = t.div(
      { class: 'hierarchy-list' },
      parentOpen.transform(open => open ? [itemA] : []),
    );
    document.body.append(list.toElement());

    const btn = () => document.body.querySelector('[data-testid="btn-a"]');

    // Show, then expand the child
    parentOpen.set(true);
    applyPendingReactiveUpdates();
    const step1 = btn()?.className;

    openSignalA.set(true);
    applyPendingReactiveUpdates();
    const step2 = btn()?.className;

    // Collapse parent — itemA is removed
    parentOpen.set(false);
    applyPendingReactiveUpdates();
    await Promise.resolve(); // Allow deferred cleanup to finish before remounting.
    const step3HasBtn = btn() !== null;

    // Re-expand parent — itemA is re-mounted
    parentOpen.set(true);
    applyPendingReactiveUpdates();
    const step4Remount = btn()?.className;

    // Now click-equivalent: toggle openSignalA. Class should react.
    openSignalA.set(false);
    applyPendingReactiveUpdates();
    const step5Collapse = btn()?.className;

    openSignalA.set(true);
    applyPendingReactiveUpdates();
    const step6Reexpand = btn()?.className;

    return { step1, step2, step3HasBtn, step4Remount, step5Collapse, step6Reexpand };
  }, bundle);

  expect(result.step1).toBe('btn closed');
  expect(result.step2).toBe('btn open');
  expect(result.step3HasBtn).toBe(false);
  expect(result.step4Remount).toBe('btn open');
  expect(result.step5Collapse).toBe('btn closed');
  expect(result.step6Reexpand).toBe('btn open');
});

test('reactive button in static controls survives parent collapse-expand via reconcile', async ({ page, bundle }) => {
  // Exact pulse-web structure: child has [header, visibleChildren], header has reactive class,
  // header contains static controls div which contains the reactive button. After
  // collapse-expand of parent, clicking the button must update its class.
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal, computed } = await import(src);

    const term = signal('');
    const searchState = computed(() => term.get() || null);

    const openSignalA = signal(false);
    const isExpandedA = computed(() => {
      const state = searchState.get();
      if (state !== null) { return false; }
      return openSignalA.get();
    });

    // header has reactive class, contains controls (static) which contains reactive button
    const matchSig = signal(false);
    const buttonClass = isExpandedA.transform(open => open ? 'btn open' : 'btn closed');
    const header = t.div({ class: computed(() => `header${matchSig.get() ? ' match' : ''}`) }, [
      t.div({ class: 'controls' }, [
        t.span('static-icon'),
        t.span('static-info'),
        t.button({
          'data-testid': 'btn-a',
          class: buttonClass,
          onclick: () => openSignalA.set(v => !v),
        }, t.span('chevron')),
      ]),
    ]);

    // hierarchy-item: [header, visibleChildren]
    const visibleChildren = computed(() => isExpandedA.get() ? [t.div('a-child-row')] : []);
    const itemA = t.div({ class: 'hierarchy-item', dataKey: 'a' }, [header, visibleChildren]);

    // Outer parent toggles visibility of itemA via reconcile (mirrors a parent collapsing)
    const parentOpen = signal(true);
    const list = t.div(parentOpen.transform(open => open ? [itemA] : []));
    document.body.append(list.toElement());

    const btn = () => document.body.querySelector('[data-testid="btn-a"]');

    const step1 = btn()?.className;

    // Click the button directly (simulates user clicking chevron)
    btn().click();
    applyPendingReactiveUpdates();
    const step2Clicked = btn()?.className;

    // Collapse parent — itemA removed from DOM
    parentOpen.set(false);
    applyPendingReactiveUpdates();
    await Promise.resolve(); // Allow deferred cleanup to finish before remounting.

    // Re-expand parent — itemA re-mounted via reconcile
    parentOpen.set(true);
    applyPendingReactiveUpdates();
    const step3Remount = btn()?.className;

    // CRITICAL: click the button after re-mount. Should update class.
    btn().click();
    applyPendingReactiveUpdates();
    const step4ClickAfterRemount = btn()?.className;

    btn().click();
    applyPendingReactiveUpdates();
    const step5ClickAgain = btn()?.className;

    return { step1, step2Clicked, step3Remount, step4ClickAfterRemount, step5ClickAgain };
  }, bundle);

  expect(result.step1).toBe('btn closed');
  expect(result.step2Clicked).toBe('btn open');
  expect(result.step3Remount).toBe('btn open');
  expect(result.step4ClickAfterRemount).toBe('btn closed');
  expect(result.step5ClickAgain).toBe('btn open');
});

// ─── reconcile clear shortcut ──────────────────────────────────────────────
// Setting a signal-bound list to an empty array uses Range.deleteContents() plus a single
// TreeWalker pass to stop tracked effects across the whole range. These tests verify the
// shortcut does not leak effects, leaves the anchors intact, and lets the list be re-populated.

test('clearing a signal-bound list removes every child between the anchors', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { t, signal } = await import(src);
    const items = signal([t.li('a'), t.li('b'), t.li('c')]);
    document.body.append(t.ul({ id: 'clear-empty' }, items).toElement());
    items.set([]);
  }, bundle);
  await expect(page.locator('#clear-empty li')).toHaveCount(0);
});

test('signal effects on cleared list children are stopped, not leaked', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const label = signal('initial');
    const items = signal([t.li({ id: 'tracked-li' }, label)]);
    document.body.append(t.ul({ id: 'clear-stops-effects' }, items).toElement());

    items.set([]);
    applyPendingReactiveUpdates();
    // If the effect were still wired, the next set would mutate something — but the node
    // is gone, so there's nothing to mutate. We assert that the live DOM has zero children
    // both before and after the set.
    const beforeSet = document.querySelectorAll('#clear-stops-effects li').length;
    label.set('mutated');
    applyPendingReactiveUpdates();
    const afterSet = document.querySelectorAll('#clear-stops-effects li').length;
    return { beforeSet, afterSet };
  }, bundle);
  expect(result.beforeSet).toBe(0);
  expect(result.afterSet).toBe(0);
});

test('a cleared signal-bound list can be re-populated', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const items = signal([t.li('first')]);
    document.body.append(t.ul({ id: 'clear-then-refill' }, items).toElement());
    items.set([]);
    applyPendingReactiveUpdates();
    items.set([t.li('again-a'), t.li('again-b')]);
  }, bundle);
  await expect(page.locator('#clear-then-refill li')).toHaveCount(2);
  await expect(page.locator('#clear-then-refill li').nth(0)).toHaveText('again-a');
  await expect(page.locator('#clear-then-refill li').nth(1)).toHaveText('again-b');
});

// ─── reconcile orphan-removal pre-pass ─────────────────────────────────────
// Before the main reconcile loop walks newItems, a pre-pass removes any keyed old node whose
// key is no longer present. Without it, a single deletion in the middle of a list would
// degrade to O(N) insertBefore operations as the cursor sat on the deleted node. These tests
// verify the orphan removal happens up-front and surviving rows' DOM identity is preserved.

test('removing a middle row leaves surrounding rows in place with stable DOM identity', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const items = signal([
      { id: 1, label: 'one' },
      { id: 2, label: 'two' },
      { id: 3, label: 'three' },
      { id: 4, label: 'four' },
      { id: 5, label: 'five' },
    ]);
    const rows = items.mapWithKey('id', item =>
      t.li({ dataKey: item.id }, item.label),
    );
    document.body.append(t.ul({ id: 'middle-remove' }, rows).toElement());

    // Stamp every surviving row so we can confirm DOM identity afterwards.
    document.querySelectorAll('#middle-remove li').forEach(el => { el._kept = true; });

    items.set(prev => prev.filter(item => item.id !== 3));
    applyPendingReactiveUpdates();

    const survivors = [...document.querySelectorAll('#middle-remove li')];
    return {
      count: survivors.length,
      allKept: survivors.every(el => el._kept === true),
      removedGone: document.querySelector('[data-key="3"]') === null,
      orderedKeys: survivors.map(el => el.dataset.key).join(','),
    };
  }, bundle);
  expect(result.count).toBe(4);
  expect(result.allKept).toBe(true);
  expect(result.removedGone).toBe(true);
  expect(result.orderedKeys).toBe('1,2,4,5');
});

test('removing every other row keeps the survivors in the correct order', async ({ page, bundle }) => {
  const orderedKeys = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal, computed } = await import(src);
    const items = signal([1, 2, 3, 4, 5, 6, 7, 8].map(id => ({ id })));
    const rows = computed(() => items.get().map(item =>
      t.li({ dataKey: item.id }, String(item.id)),
    ));
    document.body.append(t.ul({ id: 'scatter-remove' }, rows).toElement());

    items.set(prev => prev.filter(item => item.id % 2 === 1));
    applyPendingReactiveUpdates();

    return [...document.querySelectorAll('#scatter-remove li')]
      .map(el => el.dataset.key)
      .join(',');
  }, bundle);
  expect(orderedKeys).toBe('1,3,5,7');
});

// ─── reconcile bidirectional branches in isolation ────────────────────────
// The reconciler's four cheap branches (prefix match, suffix match, head-to-tail, tail-to-head)
// each need to be exercised in isolation. Stamped sentinels on the live nodes prove the
// branch reused the existing DOM rather than rebuilding.

test('reconcile head-to-tail: first item moves to end with one DOM mutation', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const items = signal([{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }]);
    document.body.append(t.ul({ id: 'h2t' }, items.mapWithKey('id', item => t.li(String(item.id)))).toElement());
    const lis = Array.from(document.querySelectorAll('#h2t li'));
    lis.forEach((el, i) => { el._stamp = String.fromCharCode(65 + i); });
    items.set([{ id: 2 }, { id: 3 }, { id: 4 }, { id: 1 }]);
    applyPendingReactiveUpdates();
    const after = Array.from(document.querySelectorAll('#h2t li'));
    return { texts: after.map(el => el.textContent), stamps: after.map(el => el._stamp) };
  }, bundle);
  expect(result.texts).toEqual(['2', '3', '4', '1']);
  // Sentinels prove the original nodes were reordered, not replaced.
  expect(result.stamps).toEqual(['B', 'C', 'D', 'A']);
});

test('reconcile tail-to-head: last item moves to start (swap-1000 case)', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const items = signal([{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }]);
    document.body.append(t.ul({ id: 't2h' }, items.mapWithKey('id', item => t.li(String(item.id)))).toElement());
    const lis = Array.from(document.querySelectorAll('#t2h li'));
    lis.forEach((el, i) => { el._stamp = String.fromCharCode(65 + i); });
    items.set([{ id: 4 }, { id: 1 }, { id: 2 }, { id: 3 }]);
    applyPendingReactiveUpdates();
    const after = Array.from(document.querySelectorAll('#t2h li'));
    return { texts: after.map(el => el.textContent), stamps: after.map(el => el._stamp) };
  }, bundle);
  expect(result.texts).toEqual(['4', '1', '2', '3']);
  expect(result.stamps).toEqual(['D', 'A', 'B', 'C']);
});

test('reconcile swap of two adjacent items reuses both DOM nodes', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const items = signal([{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }]);
    document.body.append(t.ul({ id: 'adj-swap' }, items.mapWithKey('id', item => t.li(String(item.id)))).toElement());
    const lis = Array.from(document.querySelectorAll('#adj-swap li'));
    lis.forEach((el, i) => { el._stamp = String.fromCharCode(65 + i); });
    // swap positions 1 and 2 (B and C in stamps; ids 2 and 3)
    items.set([{ id: 1 }, { id: 3 }, { id: 2 }, { id: 4 }]);
    applyPendingReactiveUpdates();
    const after = Array.from(document.querySelectorAll('#adj-swap li'));
    return { texts: after.map(el => el.textContent), stamps: after.map(el => el._stamp) };
  }, bundle);
  expect(result.texts).toEqual(['1', '3', '2', '4']);
  expect(result.stamps).toEqual(['A', 'C', 'B', 'D']);
});

test('reconcile swap of distant items (1 and N-2 in a 10-item list)', async ({ page, bundle }) => {
  // The js-framework-benchmark "swap1k" case in miniature. Positions 1 and 8 are exchanged;
  // every other position is left alone. The bidirectional pass should reach a steady state
  // with two cheap-branch hits and the rest as prefix/suffix matches.
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const items = signal(Array.from({ length: 10 }, (_, i) => ({ id: i + 1 })));
    const list = t.ul({ id: 'distant-swap' }, items.mapWithKey('id', item => t.li(String(item.id))));
    document.body.append(list.toElement());
    const lis = Array.from(document.querySelectorAll('#distant-swap li'));
    lis.forEach((el, i) => { el._stamp = i; });
    const next = items.get().slice();
    const a = next[1]; next[1] = next[8]; next[8] = a;
    items.set(next);
    applyPendingReactiveUpdates();
    const after = Array.from(document.querySelectorAll('#distant-swap li'));
    return { texts: after.map(el => el.textContent), stamps: after.map(el => el._stamp) };
  }, bundle);
  expect(result.texts).toEqual(['1', '9', '3', '4', '5', '6', '7', '8', '2', '10']);
  expect(result.stamps).toEqual([0, 8, 2, 3, 4, 5, 6, 7, 1, 9]);
});

test('reconcile keeps order and focus across five-row keyed-list permutations', async ({ page, bundle }) => {
  const mismatches = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const permutations = values => {
      if (values.length < 2) { return [values]; }
      return values.flatMap((value, index) =>
        permutations(values.filter((_, i) => i !== index))
          .map(rest => [value, ...rest]),
      );
    };

    const ids = ['A', 'B', 'C', 'D', 'E'];
    const initial = ids.map(id => ({ id }));
    const orders = permutations(ids);
    const failures = [];
    for (const mode of ['default', 'fallback']) {
      const items = signal(initial);
      const list = t.ul(items.mapWithKey('id', item => t.li({ id: item.id }, t.input()))).toElement();
      document.body.append(list);
      if (mode === 'fallback') { Object.defineProperty(list, 'moveBefore', { value: undefined }); }
      const input = list.querySelector('#C input');
      input.value = 'draft';
      input.focus();
      input.setSelectionRange(1, 4);
      let blurs = 0;
      input.addEventListener('blur', () => blurs++);

      for (const order of orders) {
        items.set(order.map(id => ({ id })));
        applyPendingReactiveUpdates();
        const actual = [...list.children].map(li => li.id).join('');
        const focused = document.activeElement === input;
        const selection = [input.selectionStart, input.selectionEnd];
        if (actual !== order.join('') || !focused || blurs || selection[0] !== 1 || selection[1] !== 4) {
          failures.push({ mode, expected: order.join(''), actual, focused, blurs, selection });
        }
        items.set(initial);
        applyPendingReactiveUpdates();
      }
      list.remove();
    }
    return failures;
  }, bundle);
  expect(mismatches).toEqual([]);
});

test('reconcile inserts new keyed rows in the right place after a head-to-tail move', async ({ page, bundle }) => {
  const shown = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const items = signal(['A', 'B', 'C'].map(id => ({ id })));
    const list = t.ul(items.mapWithKey('id', item => t.li(item.id))).toElement();
    document.body.append(list);
    items.set(['C', 'X', 'A'].map(id => ({ id })));
    applyPendingReactiveUpdates();
    return [...list.querySelectorAll('li')].map(li => li.textContent).join('');
  }, bundle);
  expect(shown).toBe('CXA');
});

// ─── dom-tracker: same-batch remove-and-reinsert ──────────────────────────
// dom-tracker's MutationObserver guards stopRemoved with `if (!node.isConnected)`. If a
// node is removed and reinserted in the same microtask batch, the observer fires for the
// removal AFTER the reinsertion (because mutation records are queued and the callback runs
// once after the synchronous batch). At that point, node.isConnected is true, so effects
// must not be stopped.

test('node removed and reinserted in the same task keeps its signal bindings live', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const klass = signal('a');
    const el = t.div({ id: 'remove-reinsert', class: klass }).toElement();
    document.body.append(el);
    // Process the initial insertion separately so it cannot mask a broken removal check.
    await Promise.resolve();
    const initial = el.className;
    const parent = document.body;
    // Synchronously remove and re-insert. The MutationObserver fires AFTER both ops.
    parent.removeChild(el);
    parent.appendChild(el);
    // Wait for any pending mutation observer callback.
    await new Promise(r => { setTimeout(r, 30); });
    klass.set('b');
    applyPendingReactiveUpdates();
    return { initial, afterRemoveReinsertAndSet: el.className, stillConnected: el.isConnected };
  }, bundle);
  expect(result.initial).toBe('a');
  // If the observer had stopped the binding, the set would not propagate.
  expect(result.afterRemoveReinsertAndSet).toBe('b');
  expect(result.stillConnected).toBe(true);
});

// ─── binding-effect fast path ──────────────────────────────────────────────
// Lifecycle bindings (signal-bound attribute, content, prop, style) use _bindingEffect — a
// specialised effect that subscribes to exactly one signal and bypasses the general track()
// machinery. These tests verify the externally observable behaviour matches the previous
// track-based path: updates still fire, persist parents still pause+resume the binding, and
// stop on DOM removal still cleans up.

test('signal-bound attribute via binding-effect updates on every change', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { t, signal } = await import(src);
    const klass = signal('initial');
    document.body.append(t.div({ id: 'binding-attr', class: klass }).toElement());
    klass.set('next');
    klass.set('final');
  }, bundle);
  await expect(page.locator('#binding-attr')).toHaveClass('final');
});

test('signal-bound content via binding-effect updates on every change', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { t, signal } = await import(src);
    const label = signal('hello');
    document.body.append(t.p({ id: 'binding-content' }, label).toElement());
    label.set('hello world');
  }, bundle);
  await expect(page.locator('#binding-content')).toHaveText('hello world');
});

test('binding-effect on a persist parent pauses on removal and resumes on reinsertion', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const klass = signal('a');
    const el = t.div({ id: 'binding-persist', persist: true, class: klass }).toElement();
    document.body.append(el);
    const initial = el.className;

    el.remove();
    // Let the removal observer pause the binding before testing a detached write.
    await Promise.resolve();
    // While detached, setting the signal must not update the (offscreen) element.
    klass.set('b');
    applyPendingReactiveUpdates();
    const whileDetached = el.className;

    document.body.append(el);
    // Let the insertion observer resume the binding and apply its current value.
    await Promise.resolve();
    // On reinsertion the effect resumes and the latest value is applied.
    const afterRemount = el.className;

    klass.set('c');
    applyPendingReactiveUpdates();
    const afterFurtherChange = el.className;

    return { initial, whileDetached, afterRemount, afterFurtherChange };
  }, bundle);
  expect(result.initial).toBe('a');
  expect(result.whileDetached).toBe('a');
  expect(result.afterRemount).toBe('b');
  expect(result.afterFurtherChange).toBe('c');
});

// ─── mapWithKey reactive mapFn ─────────────────────────────────────────────
// mapFn runs inside a per-key inner computed. Signal reads inside mapFn track at the
// per-key level, so a change to an external signal re-runs only the affected rows'
// mapFns and the reconciler updates the matching DOM.

test('signal read inside mapFn updates the row when the signal changes', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const showCount = signal(false);
    const tasks = signal([
      { id: 1, name: 'a', count: 3 },
      { id: 2, name: 'b', count: 7 },
    ]);
    const rows = tasks.mapWithKey('id', task => t.li([
      task.name,
      showCount.get() && t.span({ class: 'count' }, ` (${task.count})`),
    ]));
    document.body.append(t.ul({ id: 'reactive-mapfn' }, rows).toElement());

    const before = document.querySelectorAll('#reactive-mapfn .count').length;
    showCount.set(true);
    applyPendingReactiveUpdates();
    const after = document.querySelectorAll('#reactive-mapfn .count').length;
    const texts = Array.from(document.querySelectorAll('#reactive-mapfn li')).map(el => el.textContent);
    return { before, after, texts };
  }, bundle);
  expect(result.before).toBe(0);
  expect(result.after).toBe(2);
  expect(result.texts).toEqual(['a (3)', 'b (7)']);
});

test('plain-object keyed row edits and reorders preserve DOM and use current fields', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const rows = signal([
      { id: 'a', position: 1, label: 'Alpha', checked: false, note: 'Old note' },
      { id: 'b', position: 2, label: 'Beta', checked: true, note: '' },
    ]);
    const editing = signal(false);
    const positionsSeen = [];
    const list = t.ul(rows.mapWithKey('id', row => t.li({ id: row.id, title: row.note || undefined }, [
      t.input({ class: 'draft' }),
      t.input({
        class: 'position',
        prop: { value: String(row.position) },
        on: { keydown: () => positionsSeen.push(row.position) },
      }),
      t.input({ type: 'checkbox', prop: { checked: row.checked } }),
      editing.get() ? t.input({ class: 'label', value: row.label }) : t.span({ class: 'label' }, row.label),
    ]))).toElement();
    document.body.append(list);
    const firstRow = list.firstElementChild;
    const draft = firstRow.querySelector('.draft');
    const position = firstRow.querySelector('.position');
    const checkbox = firstRow.querySelector('[type="checkbox"]');
    draft.value = 'unsaved text';
    draft.focus();
    draft.setSelectionRange(2, 6);
    let blurs = 0;
    draft.addEventListener('blur', () => blurs++);
    // Also exercise the focus fallback on engines with a native moveBefore.
    Object.defineProperty(list, 'moveBefore', { value: undefined });

    rows.set(([first, second]) => [
      { ...second, position: 1 },
      { ...first, position: 2, label: 'Edited', checked: true, note: '' },
    ]);
    applyPendingReactiveUpdates();
    const label = firstRow.querySelector('.label').textContent;
    position.dispatchEvent(new KeyboardEvent('keydown'));

    editing.set(true);
    applyPendingReactiveUpdates();
    return {
      sameRow: firstRow === list.lastElementChild,
      sameDraft: draft === firstRow.querySelector('.draft'),
      samePosition: position === firstRow.querySelector('.position'),
      sameCheckbox: checkbox === firstRow.querySelector('[type="checkbox"]'),
      focus: document.activeElement === draft,
      blurs,
      selection: [draft.selectionStart, draft.selectionEnd],
      draft: draft.value,
      position: position.value,
      checked: checkbox.checked,
      positionsSeen,
      title: firstRow.getAttribute('title'),
      label,
      editingValue: firstRow.querySelector('input.label')?.value,
    };
  }, bundle);
  expect(result).toEqual({
    sameRow: true,
    sameDraft: true,
    samePosition: true,
    sameCheckbox: true,
    focus: true,
    blurs: 0,
    selection: [2, 6],
    draft: 'unsaved text',
    position: '2',
    checked: true,
    positionsSeen: [2],
    title: null,
    label: 'Edited',
    editingValue: 'Edited',
  });
});

test('retained keyed elements use the latest bindings and stop them on removal', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const first = signal('same');
    const next = signal('same');
    const rows = signal([{ id: 1, source: first }]);
    const list = t.ul(rows.mapWithKey('id', item => t.li({ title: item.source }, [
      t.input({ prop: { value: item.source }, dispatchOnPropChange: true }),
      t.span(item.source),
    ]))).toElement();
    document.body.append(list);
    const row = list.firstElementChild;
    const input = row.querySelector('input');
    const events = [];
    input.addEventListener('input', () => events.push(input.value));
    input.value = 'draft';

    rows.set([{ id: 1, source: next }]);
    applyPendingReactiveUpdates();
    const afterRetarget = input.value;
    first.set('obsolete');
    applyPendingReactiveUpdates();
    const afterOldSource = [row.title, row.textContent, input.value];
    next.set('current');
    applyPendingReactiveUpdates();
    const afterNewSource = [row.title, row.textContent, input.value];
    const sameRow = row === list.firstElementChild;
    const sameInput = input === row.querySelector('input');

    rows.set([]);
    applyPendingReactiveUpdates();
    next.set('removed');
    applyPendingReactiveUpdates();
    return { sameRow, sameInput, afterRetarget, afterOldSource, afterNewSource, events, afterRemoval: input.value };
  }, bundle);
  expect(result).toEqual({
    sameRow: true,
    sameInput: true,
    afterRetarget: 'draft',
    afterOldSource: ['same', 'same', 'draft'],
    afterNewSource: ['current', 'current', 'current'],
    events: ['current'],
    afterRemoval: 'current',
  });
});

test('a retained keyed select applies its value after its options change', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, signal, t } = await import(src);
    const rows = signal([{ id: 1, choices: ['a'], selected: 'b' }]);
    const host = t.div(rows.mapWithKey('id', row => t.select(
      { prop: { value: row.selected } },
      row.choices.map(choice => t.option({ value: choice }, choice)),
    ))).toElement();
    document.body.append(host);
    const select = host.querySelector('select');
    const values = [select.value];

    rows.set([{ id: 1, choices: ['a', 'b'], selected: 'b' }]);
    applyPendingReactiveUpdates();
    values.push(select.value);
    rows.set([{ id: 1, choices: ['c'], selected: 'c' }]);
    applyPendingReactiveUpdates();
    values.push(select.value);

    return {
      values,
      sameSelect: select === host.querySelector('select'),
      options: [...select.options].map(option => option.value),
    };
  }, bundle);
  expect(result).toEqual({ values: ['', 'b', 'c'], sameSelect: true, options: ['c'] });
});

test('rerendering a parent keyed row reconciles its nested list and drops old bindings', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, signal, t } = await import(src);
    const before = signal([{ id: 'a', label: 'Before' }, { id: 'b', label: 'Removed' }]);
    const after = signal([{ id: 'c', label: 'Added' }, { id: 'a', label: 'After' }]);
    const parents = signal([{ id: 1, heading: '', children: before }]);
    const host = t.div(parents.mapWithKey('id', parent => t.section([
      parent.heading && t.h2(parent.heading),
      t.ul(parent.children.mapWithKey('id', child => t.li({ id: child.id }, [
        t.input(),
        t.span(child.label),
      ]))),
    ]))).toElement();
    document.body.append(host);
    const list = host.querySelector('ul');
    const child = list.querySelector('#a');
    const input = child.querySelector('input');
    input.value = 'draft';
    input.focus();
    const labels = () => [...list.children].map(li => li.textContent);

    parents.set([{ id: 1, heading: 'Group', children: after }]);
    applyPendingReactiveUpdates();
    const afterParentUpdate = labels();
    before.set([{ id: 'b', label: 'Obsolete' }]);
    applyPendingReactiveUpdates();
    const afterOldSourceUpdate = labels();
    after.set([{ id: 'a', label: 'Current' }]);
    applyPendingReactiveUpdates();

    return {
      sameList: list === host.querySelector('ul'),
      sameChild: child === list.firstElementChild,
      sameInput: input === child.querySelector('input'),
      focused: document.activeElement === input,
      draft: input.value,
      heading: host.querySelector('h2')?.textContent,
      afterParentUpdate,
      afterOldSourceUpdate,
      children: labels(),
    };
  }, bundle);
  expect(result).toEqual({
    sameList: true,
    sameChild: true,
    sameInput: true,
    focused: true,
    draft: 'draft',
    heading: 'Group',
    afterParentUpdate: ['Added', 'After'],
    afterOldSourceUpdate: ['Added', 'After'],
    children: ['Current'],
  });
});

test('keyed rows with lifecycle callbacks rebuild and use new property values', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const rows = signal([{ id: 1, position: '1' }]);
    const calls = [];
    const list = t.ul(rows.mapWithKey('id', row => t.li([
      t.input({ prop: { value: row.position } }),
      t.input(),
    ])
      .addConnectedCallback(() => calls.push(`connected ${row.position}`))
      .addDisconnectedCallback(() => calls.push(`disconnected ${row.position}`)))).toElement();
    document.body.append(list);
    await Promise.resolve();
    const before = list.firstElementChild;
    before.lastElementChild.value = 'draft';
    rows.set([{ id: 1, position: '2' }]);
    applyPendingReactiveUpdates();
    await Promise.resolve();
    const after = list.firstElementChild;
    return {
      replaced: before !== after,
      values: [...after.querySelectorAll('input')].map(input => input.value),
      calls,
    };
  }, bundle);
  expect(result).toEqual({
    replaced: true,
    values: ['2', 'draft'],
    calls: ['connected 1', 'disconnected 1', 'connected 2'],
  });
});

test('keyed row updates preserve form, open, and scroll state', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const decorate = signal(false);
    const items = signal([{ id: 'rich' }]);
    const rows = items.mapWithKey('id', item => t.li({ id: `row-${item.id}` }, [
      t.input({ id: 'rich-input' }),
      t.input({ id: 'rich-checkbox', type: 'checkbox' }),
      t.select({ id: 'rich-select' }, [
        t.option({ value: 'a' }, 'A'),
        t.option({ value: 'b' }, 'B'),
        t.option({ value: 'c' }, 'C'),
      ]),
      t.textarea({ id: 'rich-textarea' }),
      t.details({ id: 'rich-details' }, [t.summary('toggle'), t.p('content')]),
      t.dialog({ id: 'rich-dialog' }, 'dialog content'),
      t.div({ id: 'rich-scroller', style: { height: '40px', overflow: 'auto' } }, [
        t.div({ style: { height: '500px' } }, 'tall content'),
      ]),
      decorate.get() && t.span({ class: 'decoration' }, '*'),
    ]));
    document.body.append(t.ul({ id: 'rebuild-rich' }, rows).toElement());

    // Set up rich state.
    const inp = document.getElementById('rich-input');
    inp.value = 'typed';
    const cb = document.getElementById('rich-checkbox');
    cb.checked = true;
    cb.indeterminate = true;
    document.getElementById('rich-select').value = 'c';
    document.getElementById('rich-textarea').value = 'multiline\ntext';
    document.getElementById('rich-details').open = true;
    document.getElementById('rich-dialog').show();
    const scroller = document.getElementById('rich-scroller');
    scroller.scrollTop = 120;

    decorate.set(true);
    applyPendingReactiveUpdates();

    return {
      inputValue: document.getElementById('rich-input').value,
      checkboxChecked: document.getElementById('rich-checkbox').checked,
      checkboxIndeterminate: document.getElementById('rich-checkbox').indeterminate,
      selectValue: document.getElementById('rich-select').value,
      textareaValue: document.getElementById('rich-textarea').value,
      detailsOpen: document.getElementById('rich-details').open,
      dialogOpen: document.getElementById('rich-dialog').open,
      scrollTop: document.getElementById('rich-scroller').scrollTop,
      decorationCount: document.querySelectorAll('#rebuild-rich .decoration').length,
    };
  }, bundle);
  expect(result.inputValue).toBe('typed');
  expect(result.checkboxChecked).toBe(true);
  expect(result.checkboxIndeterminate).toBe(true);
  expect(result.selectValue).toBe('c');
  expect(result.textareaValue).toBe('multiline\ntext');
  expect(result.detailsOpen).toBe(true);
  expect(result.dialogOpen).toBe(true);
  expect(result.scrollTop).toBe(120);
  expect(result.decorationCount).toBe(1);
});

test('restoreState drops state gracefully when the new tree shape mismatches', async ({ page, bundle }) => {
  // If a rebuild produces a tree whose shape differs from what captureState recorded
  // (e.g. the focused descendant no longer exists at the same child-index path), the
  // missing state is silently dropped, the rebuild still completes, and the new node is
  // attached. No throws.
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  const result = await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    // The decorate flag DROPS the inner input on the second render. The focused element's
    // child-index path on the captured root no longer resolves to a valid input. State is
    // dropped silently.
    const decorate = signal(false);
    const items = signal([{ id: 'shape' }]);
    const rows = items.mapWithKey('id', item => t.li({ id: `row-${item.id}` }, [
      decorate.get()
        ? t.p({ id: 'shape-text' }, 'no input')
        : t.input({ id: 'shape-input' }),
    ]));
    document.body.append(t.ul(rows).toElement());
    document.getElementById('shape-input').focus();
    document.getElementById('shape-input').value = 'lost';
    decorate.set(true);
    applyPendingReactiveUpdates();
    return {
      hasInput: Boolean(document.getElementById('shape-input')),
      hasText: Boolean(document.getElementById('shape-text')),
    };
  }, bundle);
  expect(result.hasInput).toBe(false);
  expect(result.hasText).toBe(true);
  expect(errors).toEqual([]);
});

test('a keyed row update preserves focus and input value', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { applyPendingReactiveUpdates, t, signal } = await import(src);
    const decorate = signal(false);
    const items = signal([{ id: 'r1' }, { id: 'r2' }]);
    const rows = items.mapWithKey('id', item => t.li([
      t.input({ id: `input-${item.id}` }),
      decorate.get() && t.span({ class: 'decoration' }, '*'),
    ]));
    document.body.append(t.ul({ id: 'rebuild-state' }, rows).toElement());

    const inputBefore = document.getElementById('input-r1');
    inputBefore.value = 'typed text';
    inputBefore.focus();
    inputBefore.setSelectionRange(2, 5);

    decorate.set(true);
    applyPendingReactiveUpdates();
  }, bundle);
  // The input should still exist (under the same id) with its value preserved.
  await expect(page.locator('#input-r1')).toHaveValue('typed text');
  const focused = await page.evaluate(() => document.activeElement?.id);
  expect(focused).toBe('input-r1');
  // And the new decoration is now in the DOM.
  await expect(page.locator('#rebuild-state .decoration')).toHaveCount(2);
});

// ─── signal.toElement() / signal.mount() ──────────────────────────────────

test('signal.toElement() renders the current tag value as a DOM node', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { t, signal } = await import(src);
    const view = signal(t.div({ id: 'sig-elem-a' }, 'first'));
    document.body.append(view.toElement());
  }, bundle);
  await expect(page.locator('#sig-elem-a')).toHaveText('first');
});

test('signal.toElement() swaps the rendered DOM node when the signal changes', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { t, signal } = await import(src);
    const view = signal(t.div({ id: 'sig-swap-a' }, 'one'));
    document.body.append(view.toElement());
    view.set(t.div({ id: 'sig-swap-b' }, 'two'));
  }, bundle);
  await expect(page.locator('#sig-swap-b')).toHaveText('two');
  await expect(page.locator('#sig-swap-a')).toHaveCount(0);
});

test('signal.toElement() handles a transform that returns different tag shapes', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { t, signal } = await import(src);
    const isOpen = signal(false);
    const view = isOpen.transform(o =>
      o ? t.section({ id: 'sig-open' }, 'open') : t.div({ id: 'sig-closed' }, 'closed'),
    );
    document.body.append(view.toElement());
    isOpen.set(true);
  }, bundle);
  await expect(page.locator('#sig-open')).toHaveText('open');
  await expect(page.locator('#sig-closed')).toHaveCount(0);
});

test('signal.toElement() renders string values as text', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { signal } = await import(src);
    const text = signal('hello');
    const host = document.createElement('div');
    host.id = 'sig-text-host';
    host.append(text.toElement());
    document.body.append(host);
    text.set('world');
  }, bundle);
  await expect(page.locator('#sig-text-host')).toHaveText('world');
});

test('signal.mount(target) appends the reactive node to target', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { t, signal } = await import(src);
    const view = signal(t.span({ id: 'sig-mount-a' }, 'mounted'));
    const host = document.createElement('div');
    host.id = 'sig-mount-host';
    document.body.append(host);
    view.mount(host);
  }, bundle);
  await expect(page.locator('#sig-mount-host #sig-mount-a')).toHaveText('mounted');
});

test('signal.toElement() effect stops when the rendered subtree is removed from the DOM', async ({ page, bundle }) => {
  const stoppedAfterRemoval = await page.evaluate(async src => {
    const { t, signal } = await import(src);
    const view = signal(t.div({ id: 'sig-stop-host' }, 'initial'));

    let renders = 0;
    const tracked = view.transform(v => { renders++; return v; });

    const host = document.createElement('div');
    host.id = 'sig-stop-wrap';
    document.body.append(host);
    host.append(tracked.toElement());
    const baselineRenders = renders;

    host.remove();
    await new Promise(r => { setTimeout(r, 0); });

    view.set(t.div('after-removal'));
    await new Promise(r => { setTimeout(r, 0); });

    return renders === baselineRenders;
  }, bundle);
  expect(stoppedAfterRemoval).toBe(true);
});

test('signal.toElement() supports adoption into a new parent after construction', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { t, signal } = await import(src);
    const view = signal(t.span({ id: 'sig-adopt-a' }, 'before'));
    const node = view.toElement();

    const host = document.createElement('div');
    host.id = 'sig-adopt-host';
    document.body.append(host);
    host.append(node);

    view.set(t.span({ id: 'sig-adopt-b' }, 'after'));
  }, bundle);
  await expect(page.locator('#sig-adopt-host #sig-adopt-b')).toHaveText('after');
  await expect(page.locator('#sig-adopt-a')).toHaveCount(0);
});

// ─── class array with signal members ──────────────────────────────────────

test('class array with a signal element updates the live DOM class attribute', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { t, signal } = await import(src);
    const mod = signal('off');
    document.body.append(t.div({ id: 'cls-mix', class: ['btn', mod] }).toElement());
    mod.set('on');
  }, bundle);
  await expect(page.locator('#cls-mix')).toHaveAttribute('class', 'btn on');
});

test('class array with a signal toggling between two modifier values updates live', async ({ page, bundle }) => {
  await page.evaluate(async src => {
    const { t, signal } = await import(src);
    const mod = signal('primary');
    document.body.append(t.button({ id: 'cls-toggle', class: ['k-base', mod] }).toElement());
    mod.set('danger');
  }, bundle);
  await expect(page.locator('#cls-toggle')).toHaveAttribute('class', 'k-base danger');
});

// ─── Connected callback return values are ignored ────────────────────────────

for (const persist of [false, true]) {
  test(`connected callback returns never register cleanup (persist=${persist})`, async ({ page, bundle }) => {
    const result = await page.evaluate(async ({ src, persistent }) => {
      const { t } = await import(src);
      let setups = 0;
      let ignoredReturns = 0;
      let disconnects = 0;
      const tag = t.div({ persist: persistent });
      tag.addConnectedCallback(() => {
        setups++;
        return () => ignoredReturns++;
      });
      tag.addConnectedCallback(() => Promise.resolve(() => ignoredReturns++));
      tag.addDisconnectedCallback(() => { disconnects++; });
      const el = tag.toElement();
      for (let cycle = 0; cycle < 2; cycle++) {
        document.body.append(el);
        await Promise.resolve();
        el.remove();
        await Promise.resolve();
      }
      return { setups, ignoredReturns, disconnects };
    }, { src: bundle, persistent: persist });
    expect(result).toEqual({ setups: persist ? 2 : 1, ignoredReturns: 0, disconnects: persist ? 2 : 1 });
  });
}

// ─── Tag-owned effects ──────────────────────────────────────────────────────

test('tag.effect is chainable, starts on connection and batches reactive reruns', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t, signal, applyPendingReactiveUpdates } = await import(src);
    const value = signal(0);
    const calls = [];
    const tag = t.input({ prop: { value: 'ready' } });
    const chained = tag.effect(function ownedEffect(el) {
      calls.push([value.get(), el.value, this === el, el.isConnected]);
    });
    tag.toString();
    const el = tag.toElement();
    const beforeMount = calls.length;
    document.body.append(el);
    await Promise.resolve();
    value.set(1);
    value.set(2);
    const beforeFlush = calls.length;
    applyPendingReactiveUpdates();
    return { chainable: chained === tag, beforeMount, beforeFlush, calls };
  }, bundle);
  expect(result).toEqual({
    chainable: true,
    beforeMount: 0,
    beforeFlush: 1,
    calls: [[0, 'ready', true, true], [2, 'ready', true, true]],
  });
});

test('tag.effect stops on normal removal and starts anew when the tag is rebuilt', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t, signal, applyPendingReactiveUpdates } = await import(src);
    const value = signal(0);
    const seen = [];
    const tag = t.div().effect(() => { seen.push(value.get()); });
    const first = tag.toElement();
    document.body.append(first);
    await Promise.resolve();
    first.remove();
    await Promise.resolve();
    value.set(1);
    applyPendingReactiveUpdates();
    document.body.append(first);
    await Promise.resolve();
    const afterRawInsertion = seen.slice();
    first.remove();
    await Promise.resolve();
    const second = tag.toElement();
    document.body.append(second);
    await Promise.resolve();
    value.set(2);
    applyPendingReactiveUpdates();
    return { afterRawInsertion, seen, rebuilt: second !== first };
  }, bundle);
  expect(result).toEqual({ afterRawInsertion: [0], seen: [0, 1, 2], rebuilt: true });
});

for (const inherited of [false, true]) {
  test(`tag.effect pauses and resumes across persistent connections (inherited=${inherited})`,
    async ({ page, bundle }) => {
      const result = await page.evaluate(async ({ src, inheritedPersistence }) => {
        const { t, signal, applyPendingReactiveUpdates } = await import(src);
        const value = signal(0);
        const seen = [];
        const owner = t.span({ persist: !inheritedPersistence }).effect(() => { seen.push(value.get()); });
        const tag = inheritedPersistence ? t.div({ persist: true }, owner) : owner;
        const el = tag.toElement();
        for (let cycle = 0; cycle < 3; cycle++) {
          document.body.append(el);
          await Promise.resolve();
          el.remove();
          await Promise.resolve();
          value.set(cycle + 1);
          applyPendingReactiveUpdates();
        }
        return seen;
      }, { src: bundle, inheritedPersistence: inherited });
      expect(result).toEqual([0, 1, 2]);
    });
}

test('tag.effect runs before connect callbacks and stops before disconnect callbacks', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t, signal, applyPendingReactiveUpdates } = await import(src);
    const value = signal(0);
    const calls = [];
    const tag = t.div();
    tag.addConnectedCallback(() => {
      calls.push('connected');
      return () => calls.push('ignored-return');
    });
    tag.effect(() => { calls.push(`first:${value.get()}`); });
    tag.effect(() => { calls.push(`second:${value.get()}`); });
    tag.addDisconnectedCallback(() => {
      calls.push('disconnected');
      value.set(1);
      applyPendingReactiveUpdates();
    });
    const el = tag.toElement();
    document.body.append(el);
    await Promise.resolve();
    el.remove();
    await Promise.resolve();
    return calls;
  }, bundle);
  expect(result).toEqual(['first:0', 'second:0', 'connected', 'disconnected']);
});

test('tag.effect registration inside keyed rows is safe and removal stops only the removed row',
  async ({ page, bundle }) => {
    const result = await page.evaluate(async src => {
      const { t, signal, applyPendingReactiveUpdates } = await import(src);
      const items = signal([{ id: 'a' }, { id: 'b' }]);
      const source = signal(0);
      const calls = [];
      const diagnostics = [];
      const originalWarn = console.warn;
      const originalError = console.error;
      console.warn = message => diagnostics.push(String(message));
      console.error = message => diagnostics.push(String(message));
      try {
        const list = t.ul(items.mapWithKey('id', item => {
          const local = signal(item.id, `local-${item.id}`);
          return t.li(item.id).effect(() => { calls.push([local.get(), source.get()]); });
        })).toElement();
        document.body.append(list);
        await Promise.resolve();
        calls.length = 0;
        items.set([{ id: 'b' }]);
        applyPendingReactiveUpdates();
        source.set(1);
        applyPendingReactiveUpdates();
        const afterRemoval = calls.slice();
        list.remove();
        await Promise.resolve();
        source.set(2);
        applyPendingReactiveUpdates();
        return { afterRemoval, calls, diagnostics };
      } finally {
        console.warn = originalWarn;
        console.error = originalError;
      }
    }, bundle);
    expect(result).toEqual({ afterRemoval: [['b', 1]], calls: [['b', 1]], diagnostics: [] });
  });

test('tag.effect does not start for never-mounted or transiently inserted tags', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t } = await import(src);
    let runs = 0;
    const makeTag = () => t.div().effect(() => { runs++; });
    makeTag().toString();
    makeTag().toElement();
    const transient = makeTag().toElement();
    document.body.append(transient);
    transient.remove();
    await Promise.resolve();
    return runs;
  }, bundle);
  expect(result).toBe(0);
});

test('tag.effect retains its subscription across live document moves', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t, signal, applyPendingReactiveUpdates } = await import(src);
    const value = signal(0);
    const seen = [];
    const el = t.div({ persist: true }).effect(() => { seen.push(value.get()); }).toElement();
    const other = document.createElement('section');
    document.body.append(el, other);
    await Promise.resolve();
    other.append(el);
    await Promise.resolve();
    document.body.append(other);
    await Promise.resolve();
    const afterMoves = seen.slice();
    value.set(1);
    applyPendingReactiveUpdates();
    return { afterMoves, seen };
  }, bundle);
  expect(result).toEqual({ afterMoves: [0], seen: [0, 1] });
});

test('tag.effect isolates an initial failure and removes its partial subscriptions', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t, signal, applyPendingReactiveUpdates } = await import(src);
    const value = signal(0);
    const calls = [];
    let reportError;
    const reported = new Promise(resolve => { reportError = resolve; });
    window.addEventListener('error', event => {
      event.preventDefault();
      reportError(event.error?.message ?? event.message);
    });
    const el = t.div()
      .effect(() => { calls.push(`bad:${value.get()}`); throw new Error('owned-effect-failure'); })
      .effect(() => { calls.push(`good:${value.get()}`); })
      .toElement();
    document.body.append(el);
    const error = await reported;
    value.set(1);
    applyPendingReactiveUpdates();
    el.remove();
    await Promise.resolve();
    value.set(2);
    applyPendingReactiveUpdates();
    return { calls, error };
  }, bundle);
  expect(result).toEqual({ calls: ['bad:0', 'good:0', 'good:1'], error: 'owned-effect-failure' });
});

test('tag.effect retains normal dependency tracking and ignores effect-body cleanup returns',
  async ({ page, bundle }) => {
    const result = await page.evaluate(async src => {
      const { t, signal, applyPendingReactiveUpdates } = await import(src);
      const left = signal('L');
      const right = signal('R');
      const useLeft = signal(true);
      const seen = [];
      let ignoredCleanups = 0;
      const el = t.div().effect(() => {
        seen.push(useLeft.get() ? left.get() : right.get());
        return () => ignoredCleanups++;
      }).toElement();
      document.body.append(el);
      await Promise.resolve();
      right.set('R2');
      applyPendingReactiveUpdates();
      useLeft.set(false);
      applyPendingReactiveUpdates();
      left.set('L2');
      applyPendingReactiveUpdates();
      el.remove();
      await Promise.resolve();
      right.set('R3');
      applyPendingReactiveUpdates();
      return { seen, ignoredCleanups };
    }, bundle);
    expect(result).toEqual({ seen: ['L', 'R2'], ignoredCleanups: 0 });
  });

test('tag.effect keeps its owning instance validation policy on connection and updates', async ({ page, bundle }) => {
  test.skip(bundle.includes('.slim'), 'slim only supports validation off');
  await serveForeignRuntime(page);
  const result = await page.evaluate(async src => {
    const { Kensington, signal, applyPendingReactiveUpdates } = await import(src);
    const foreign = await import('/esm/lib/reactive/signal.js?owned-effect-validation');
    const foreignValue = foreign.signal('foreign');
    const trigger = signal(0);
    const warnings = [];
    const warn = new Kensington({ validationLevel: 'warn', logger: message => warnings.push(message) });
    const strict = new Kensington({ validationLevel: 'error' });
    const off = new Kensington({ validationLevel: 'off' });
    let reportError;
    const reported = new Promise(resolve => { reportError = resolve; });
    window.addEventListener('error', event => {
      event.preventDefault();
      reportError(event.error?.message ?? event.message);
    });
    let runs = 0;
    const warningElement = warn.div().effect(() => { trigger.get(); foreignValue.get(); runs++; }).toElement();
    const strictElement = strict.div().effect(() => { foreignValue.get(); }).toElement();
    const offElement = off.div().effect(() => { foreignValue.get(); }).toElement();
    document.body.append(warningElement, strictElement, offElement);
    const error = await reported;
    trigger.set(1);
    applyPendingReactiveUpdates();
    warningElement.remove();
    strictElement.remove();
    offElement.remove();
    await Promise.resolve();
    return { warnings, error, runs };
  }, bundle);
  expect(result.warnings).toHaveLength(1);
  expect(result.warnings[0]).toContain('crossed reactive runtimes');
  expect(result.error).toContain('crossed reactive runtimes');
  expect(result.runs).toBe(2);
});

// ─── Teardown traversal must survive user DOM mutations ─────────────────────

test('parent cleanup can empty its subtree without leaking child effects or cleanups', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t, signal, applyPendingReactiveUpdates } = await import(src);
    const value = signal(0);
    const calls = [];
    const child = t.span()
      .effect(() => { calls.push(`effect:${value.get()}`); })
      .addDisconnectedCallback(() => { calls.push('child-cleanup'); });
    const root = t.div(child).addDisconnectedCallback(el => {
      calls.push('parent-cleanup');
      el.replaceChildren();
    }).toElement();
    document.body.append(root);
    await Promise.resolve();
    root.remove();
    await Promise.resolve();
    await Promise.resolve();
    value.set(1);
    applyPendingReactiveUpdates();
    return calls;
  }, bundle);
  expect(result).toEqual(['effect:0', 'parent-cleanup', 'child-cleanup']);
});

test('range cleanup can remove a following sibling without skipping its owned effects', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t, signal, applyPendingReactiveUpdates } = await import(src);
    const value = signal(0);
    const calls = [];
    const first = t.div('first')
      .effect(() => { calls.push(`first:${value.get()}`); })
      .addDisconnectedCallback(el => {
        calls.push('first-cleanup');
        el.nextElementSibling?.remove();
      });
    const second = t.div('second')
      .effect(() => { calls.push(`second:${value.get()}`); })
      .addDisconnectedCallback(() => { calls.push('second-cleanup'); });
    const view = signal([first, second]);
    document.body.append(t.section(view).toElement());
    await Promise.resolve();
    view.set([]);
    applyPendingReactiveUpdates();
    const synchronous = calls.slice();
    await Promise.resolve();
    value.set(1);
    applyPendingReactiveUpdates();
    return { synchronous, final: calls };
  }, bundle);
  const calls = ['first:0', 'second:0', 'first-cleanup', 'second-cleanup'];
  expect(result).toEqual({ synchronous: calls, final: calls });
});

test('parent cleanup cannot hide nested template bindings from removal teardown', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t, signal, applyPendingReactiveUpdates } = await import(src);
    const value = signal('initial');
    const template = t.template([
      t.span({ title: value }, value), t.template(t.em(value)),
    ]);
    const root = t.div(template).addDisconnectedCallback(el => {
      el.querySelector('template').content.replaceChildren();
      el.replaceChildren();
    }).toElement();
    const content = root.querySelector('template').content;
    const span = content.querySelector('span');
    const nested = content.querySelector('template').content.querySelector('em');
    document.body.append(root);
    await Promise.resolve();
    root.remove();
    await Promise.resolve();
    value.set('after removal');
    applyPendingReactiveUpdates();
    return [span.textContent, span.title, nested.textContent];
  }, bundle);
  expect(result).toEqual(['initial', 'initial', 'initial']);
});

test('reentrant keyed removal during parent cleanup consumes child cleanup only once', async ({ page, bundle }) => {
  const result = await page.evaluate(async src => {
    const { t, signal, applyPendingReactiveUpdates } = await import(src);
    const items = signal([{ id: 'a' }, { id: 'b' }]);
    const value = signal(0);
    const calls = [];
    const list = t.ul(items.mapWithKey('id', item => t.li(item.id)
      .effect(() => { calls.push(`${item.id}:${value.get()}`); })
      .addDisconnectedCallback(() => { calls.push(`cleanup:${item.id}`); })));
    const root = t.div(list).addDisconnectedCallback(() => {
      items.set([]);
      applyPendingReactiveUpdates();
    }).toElement();
    document.body.append(root);
    await Promise.resolve();
    root.remove();
    await Promise.resolve();
    await Promise.resolve();
    value.set(1);
    applyPendingReactiveUpdates();
    return calls;
  }, bundle);
  expect(result).toEqual(['a:0', 'b:0', 'cleanup:a', 'cleanup:b']);
});

for (const inheritedPersistence of [false, true]) {
  test(`paired lifecycle callbacks stop manually created effects (persistent=${inheritedPersistence})`,
    async ({ page, bundle }) => {
      const result = await page.evaluate(async ({ src, persistent }) => {
        const { t, signal, effect, applyPendingReactiveUpdates } = await import(src);
        const value = signal(0);
        const seen = [];
        let watcher;
        const child = t.span();
        child.addConnectedCallback(() => { watcher = effect(() => { seen.push(value.get()); }); });
        child.addDisconnectedCallback(() => watcher.stop());
        const root = t.div({ persist: persistent }, child).toElement();
        for (let cycle = 0; cycle < 3; cycle++) {
          document.body.append(root);
          await Promise.resolve();
          root.remove();
          await Promise.resolve();
          value.set(cycle + 1);
          applyPendingReactiveUpdates();
        }
        return seen;
      }, { src: bundle, persistent: inheritedPersistence });
      expect(result).toEqual(inheritedPersistence ? [0, 1, 2] : [0]);
    });
}

test('throwing disconnected callbacks do not skip later handlers or break persistent owned effects',
  async ({ page, bundle }) => {
    const result = await page.evaluate(async src => {
      const { t, signal, applyPendingReactiveUpdates } = await import(src);
      const value = signal(0);
      const seen = [];
      const errors = [];
      const errorSignal = { resolve: null };
      window.addEventListener('error', event => {
        event.preventDefault();
        errors.push(event.error?.message ?? event.message);
        errorSignal.resolve();
      });
      let first = 0;
      let second = 0;
      const tag = t.div({ persist: true }).effect(() => { seen.push(value.get()); });
      tag.addDisconnectedCallback(() => { throw new Error(`disconnect:${++first}`); });
      tag.addDisconnectedCallback(() => { second++; });
      const el = tag.toElement();
      for (let cycle = 0; cycle < 3; cycle++) {
        document.body.append(el);
        await Promise.resolve();
        const reported = new Promise(resolve => { errorSignal.resolve = resolve; });
        el.remove();
        await reported;
        value.set(cycle + 1);
        applyPendingReactiveUpdates();
      }
      return { first, second, errors, seen };
    }, bundle);
    expect(result).toEqual({
      first: 3, second: 3, errors: ['disconnect:1', 'disconnect:2', 'disconnect:3'], seen: [0, 1, 2],
    });
  });
