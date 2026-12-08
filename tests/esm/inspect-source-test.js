// Tests for the stack parsing behind inspect's source locations. A copy of the module is loaded
// from other paths to stand in for a bundle, since the module decides what is kensington's own
// code from the file it was loaded from.
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { describeFrames, parseFrame, parseSource } from '../../esm/lib/inspect/source.js';

const ESM_SOURCE = fileURLToPath(new URL('../../esm/lib/inspect/source.js', import.meta.url));
const CJS_SOURCE = fileURLToPath(new URL('../../cjs/lib/inspect/source.js', import.meta.url));
const PACKAGE = fileURLToPath(new URL('../../esm/', import.meta.url));
// The real path, because a module's own URL names it and macOS links /var to /private/var.
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'kensington-inspect-source-')));
writeFileSync(join(scratch, 'package.json'), '{ "type": "module" }');
after(() => { rmSync(scratch, { recursive: true, force: true }); });

// Loads a copy of the ES module from `relative` inside the scratch folder, with an optional query.
async function loadCopy(relative, query = '') {
  const file = join(scratch, relative);
  mkdirSync(join(file, '..'), { recursive: true });
  copyFileSync(ESM_SOURCE, file);
  return { file, module: await import(`${pathToFileURL(file).href}${query}`) };
}

function v8(frames) {
  return ['Error: inspect origin', ...frames.map(([name, where]) => (name === '' ? `    at ${where}` : `    at ${name} (${where})`))].join('\n');
}

function gecko(frames) {
  return frames.map(([name, where]) => `${name}@${where}`).join('\n');
}

describe('inspect source frames', () => {
  it('parses V8, Firefox, and WebKit frames, including paths with spaces and @', () => {
    assert.deepEqual(parseFrame('    at makeCart (http://localhost:5173/@fs/Users/me/ui/src/cart.ts?t=1:12:15)'), {
      name: 'makeCart', file: 'http://localhost:5173/@fs/Users/me/ui/src/cart.ts?t=1', line: '12', column: '15',
    });
    assert.deepEqual(parseFrame('    at /Users/me/with space/app.cjs:3:20'), {
      name: '', file: '/Users/me/with space/app.cjs', line: '3', column: '20',
    });
    const anonymous = parseFrame('    at Object.<anonymous> (/Users/me/with space/app.cjs:3:20)');
    assert.equal(anonymous.name, 'Object.<anonymous>');
    assert.deepEqual(parseFrame('makeCart@http://localhost:5173/src/@components/cart.js:4:9'), {
      name: 'makeCart', file: 'http://localhost:5173/src/@components/cart.js', line: '4', column: '9',
    });
    assert.equal(parseFrame('global code@http://localhost:5173/app.js:9:1').name, 'global code');
    assert.equal(parseFrame('@http://localhost:5173/app.js:9:1').file, 'http://localhost:5173/app.js');
    assert.equal(parseFrame('Error: inspect origin'), null);
    assert.equal(parseFrame('[native code]'), null);
  });
});

describe('inspect source in unbundled code', () => {
  const runtime = `${PACKAGE}lib/reactive/signal.js:10:5`;

  it('skips kensington files and keeps an app function named like a runtime function', () => {
    const stack = v8([
      ['createSignalMeta', `${PACKAGE}lib/inspect/hook.js:240:13`],
      ['new Signal', runtime],
      ['signal', runtime],
      ['Object.set', '/app/src/store.js:6:30'],
      ['handleClick', '/app/src/main.js:9:3'],
    ]);
    assert.equal(parseSource(stack), '/app/src/store.js:6:30');
  });

  it('prints a Windows file URL as a Windows path, as a CommonJS frame prints it', () => {
    const stack = v8([
      ['signal', 'C:\\proj\\node_modules\\kensington\\esm\\lib\\reactive\\signal.js:10:5'],
      ['makeCart', 'file:///C:/app/src/cart.js:12:15'],
    ]);
    assert.equal(parseSource(stack), 'C:\\app\\src\\cart.js:12:15');
  });

  it('names an inline script in a page served at the site root', () => {
    const { cwd } = process;
    const hadLocation = Object.hasOwn(globalThis, 'location');
    const location = globalThis.location;
    try {
      delete process.cwd;
      globalThis.location = { origin: 'http://127.0.0.1:4000' };
      assert.equal(parseSource(v8([['', 'http://127.0.0.1:4000/:9:3']])), '/ (inline script):9:3');
      assert.equal(parseSource(v8([['', 'http://127.0.0.1:4000/app.js:9:3']])), 'app.js:9:3');
    } finally {
      process.cwd = cwd;
      if (hadLocation) {
        globalThis.location = location;
      } else {
        delete globalThis.location;
      }
    }
  });

  it('keeps an app frame from a path with @ in it and strips its query', () => {
    const stack = v8([
      ['signal', 'http://localhost:5173/node_modules/.vite/deps/kensington.js?v=1a2b:1267:15'],
      ['makeCart', 'http://localhost:5173/@fs/Users/me/ui/src/@components/cart.ts?t=1:12:15'],
    ]);
    assert.equal(parseSource(stack), 'http://localhost:5173/@fs/Users/me/ui/src/@components/cart.ts:12:15');
  });

  it('skips node_modules/kensington and Vite dependency files in Firefox and WebKit stacks', () => {
    const deps = 'http://localhost:5173/node_modules/.vite/deps/kensington.js?v=1';
    const installed = 'http://localhost:3000/node_modules/kensington/esm/lib/reactive/signal.js';
    for (const file of [deps, installed]) {
      const stack = gecko([
        ['createSignalMeta', `${file}:120:13`],
        ['Signal', `${file}:434:17`],
        ['noteNoopSet', `${file}:500:3`],
        ['flush', `${file}:600:3`],
        ['effect', 'http://localhost:3000/src/app.js:8:5'],
      ]);
      assert.equal(parseSource(stack), 'http://localhost:3000/src/app.js:8:5', file);
    }
  });

  it('reports this test file for a stack taken here', () => {
    function makeHere() {
      return new Error('here').stack;
    }
    assert.match(parseSource(makeHere()), /^tests\/esm\/inspect-source-test\.js:\d+:\d+$/);
  });
});

describe('inspect source in bundles', () => {
  it('skips every frame of a separate kensington bundle file by file, whatever its names', async () => {
    const { file, module } = await loadCopy('web/deps/kensington.js');
    const stack = gecko([
      ['createSignalMeta', `${file}:120:13`],
      ['Signal', `${file}:434:17`],
      ['noteNoopSet', `${file}:500:3`],
      ['someRenamedHelper', `${file}:700:3`],
      ['set', '/app/src/store.js:6:30'],
    ]);
    assert.equal(module.parseSource(stack), '/app/src/store.js:6:30');
    const chrome = v8([
      ['_bindingEffect', `${file}:850:3`],
      ['Object.run', `${file}:44:5`],
      ['createLifecycle', `${file}:23:1`],
      ['Object.effect', '/app/src/widgets.js:3:9'],
    ]);
    assert.equal(module.parseSource(chrome), '/app/src/widgets.js:3:9');
  });

  it('skips frames from files named like kensington\'s dist files, from any origin', async () => {
    // A page loads kensington-inspect.js beside the dist file it uses, so the copy stands in for it.
    const { module } = await loadCopy('site/dist/kensington-inspect.js');
    const names = [
      'kensington.js',
      'kensington.min.js',
      'kensington.slim.js',
      'kensington.slim.min.js',
      'kensington-inspect.js',
    ];
    // A page origin, a CDN folder, and a plain path as a CommonJS frame prints it.
    const origins = ['http://localhost:3000', 'https://cdn.example.com/npm/kensington@2.0.0', '/srv/site'];
    for (const origin of origins) {
      for (const name of names) {
        const file = `${origin}/dist/${name}`;
        const firefox = gecko([
          ['someRenamedHelper', `${file}:700:3`],
          ['makeCart', `${origin}/src/cart.js:4:9`],
        ]);
        assert.equal(module.parseSource(firefox), `${origin}/src/cart.js:4:9`, file);
        const chrome = v8([
          ['someRenamedHelper', `${file}:700:3`],
          ['makeCart', `${origin}/src/cart.js:4:9`],
        ]);
        assert.equal(parseSource(chrome), `${origin}/src/cart.js:4:9`, file);
      }
    }
    // An app file whose name only starts like one is still app code.
    const app = gecko([['makeCart', 'http://localhost:3000/dist/kensington-app.js:4:9']]);
    assert.equal(module.parseSource(app), 'http://localhost:3000/dist/kensington-app.js:4:9');
  });

  it('falls back to runtime names when the app and kensington share one bundle file', async () => {
    const { file, module } = await loadCopy('assets/index-abc.js');
    const where = line => `${file}:${line}:1`;
    const firefox = gecko([
      ['createSignalMeta', where(120)],
      ['Signal', where(434)],
      ['computed', where(1038)],
      ['transform', where(1287)],
      ['makeTotal', where(9100)],
    ]);
    assert.equal(module.parseSource(firefox), `${file}:9100:1`);
    const chrome = v8([
      ['noteNoopSet', where(500)],
      ['Signal2.set', where(520)],
      ['flush', where(176)],
      ['Object.run', where(44)],
      ['new Signal2', where(434)],
      ['signal2', where(1267)],
      ['makeCart', where(9000)],
    ]);
    assert.equal(module.parseSource(chrome), `${file}:9000:1`);
  });

  it('skips the tag classes and the Kensington class when the app and kensington share one bundle file', async () => {
    const { file, module } = await loadCopy('assets/index-tags.js');
    const where = line => `${file}:${line}:1`;
    // A bundler renamed the tag classes. Making a tag with a signal teaches inspect their names.
    class _ContentTag {}
    class VoidTag2 extends _ContentTag {}
    module.noteInternalClass(new VoidTag2());
    const tag = v8([
      ['recordTagOrigin', where(3055)],
      ['new _ContentTag', where(7700)],
      ['Kensington.<anonymous>', where(9400)],
      ['Row', where(13202)],
    ]);
    assert.equal(module.parseSource(tag), `${file}:13202:1`);
    const effect = v8([
      ['recordTagOrigin', where(3055)],
      ['_ContentTag.effect', where(7800)],
      ['VoidTag2.effect', where(8400)],
      ['mount', where(13210)],
    ]);
    assert.equal(module.parseSource(effect), `${file}:13210:1`);
  });

  it('keeps an app subclass of a tag class as app code once a tag made from it is recorded', async () => {
    const { file, module } = await loadCopy('assets/index-subclass.js');
    const where = line => `${file}:${line}:1`;
    class ContentTag {}
    class FancyCard extends ContentTag {}
    module.noteInternalClass(new FancyCard());
    const stack = v8([
      ['recordTagOrigin', where(3055)],
      ['new ContentTag', where(7700)],
      ['new FancyCard', where(12000)],
      ['mount', where(13210)],
    ]);
    assert.equal(module.parseSource(stack), `${file}:12000:1`);
  });

  it('keeps an app class named like a tag class that the bundler renamed in kensington', async () => {
    const { file, module } = await loadCopy('assets/index-clash.js');
    const where = line => `${file}:${line}:1`;
    const app = v8([
      ['createSignalMeta', where(120)],
      ['signal', where(1267)],
      ['new CommentTag2', where(11900)],
      ['makeComments', where(11910)],
    ]);
    // Before any tag is made, only the exact names are kensington's, so CommentTag2 is app code.
    assert.equal(module.parseSource(app), `${file}:11900:1`);
    // Here kensington's class kept CommentTag and the app's became CommentTag2.
    class CommentTag {}
    module.noteInternalClass(new CommentTag());
    assert.equal(module.parseSource(app), `${file}:11900:1`);
    // The other way around, the app's CommentTag is still app code once kensington's is learned.
    const { file: other, module: swapped } = await loadCopy('assets/index-clash2.js');
    class CommentTag2 {}
    swapped.noteInternalClass(new CommentTag2());
    const reversed = v8([
      ['createSignalMeta', `${other}:120:1`],
      ['signal', `${other}:1267:1`],
      ['new CommentTag', `${other}:11900:1`],
      ['makeComments', `${other}:11910:1`],
    ]);
    assert.equal(swapped.parseSource(reversed), `${other}:11900:1`);
  });

  it('skips files directly under lib/ in a learned kensington source folder', async () => {
    const { module } = await loadCopy('fourth/dist/kensington-inspect.js');
    const linked = '/srv/linked/cjs/';
    const stack = v8([
      ['run', `${linked}lib/reactive/signal.js:780:5`],
      ['bindingEffect', `${linked}lib/lifecycle.js:40:5`],
      ['start', '/srv/app/main.js:9:2'],
    ]);
    assert.equal(module.parseSource(stack), '/srv/app/main.js:9:2');
  });

  it('strips a query from its own URL, so a cache-busted copy still knows its package folder', async () => {
    const { file, module } = await loadCopy('pkg/esm/lib/inspect/source.js', '?v=123');
    const root = file.slice(0, -'lib/inspect/source.js'.length);
    const stack = v8([
      ['anyName', `${root}lib/reactive/signal.js:10:5`],
      ['set', '/app/src/store.js:6:30'],
    ]);
    assert.equal(module.parseSource(stack), '/app/src/store.js:6:30');
  });

  it('skips kensington source files served beside the dist inspect file', async () => {
    const { module } = await loadCopy('served/dist/kensington-inspect.js');
    const site = 'http://localhost:3000';
    const listener = v8([
      ['EventTarget.addEventListener', `${site}/esm/lib/inspect/hook.js:1181:84`],
      ['openPanel', `${site}/src/panel.js:2:10`],
    ]);
    assert.equal(module.parseSource(listener), `${site}/src/panel.js:2:10`);
    const made = gecko([
      ['createSignalMeta', `${site}/esm/lib/inspect/hook.js:316:13`],
      ['Signal', `${site}/esm/lib/reactive/signal.js:434:17`],
      ['bind', `${site}/esm/lib/render/attributes.js:90:3`],
      ['toElement', `${site}/esm/tag-classes/content-tag.js:200:5`],
      ['tag', `${site}/esm/kensington.js:12:3`],
      ['makeCart', `${site}/src/cart.js:4:9`],
    ]);
    assert.equal(module.parseSource(made), `${site}/src/cart.js:4:9`);
  });

  it('skips the source files of a second kensington copy, found by a file only kensington has', async () => {
    const { module } = await loadCopy('second/esm/lib/inspect/source.js');
    const other = '/srv/other-copy/esm/';
    const stack = v8([
      ['run', `${other}lib/reactive/signal.js:780:5`],
      ['bindingEffect', `${other}lib/reactive/lifecycle.js:40:5`],
      ['', `${other}index.js:3:1`],
      ['start', '/srv/app/main.js:9:2'],
    ]);
    assert.equal(module.parseSource(stack), '/srv/app/main.js:9:2');
  });

  it('keeps an app\'s own esm/lib files as app code when no kensington marker is in the folder', async () => {
    const { module } = await loadCopy('third/dist/kensington-inspect.js');
    const app = '/srv/my-app/esm/';
    const stack = v8([
      ['format', `${app}lib/util/indent.js:4:2`],
      ['render', `${app}lib/render/attributes.js:8:3`],
      ['', `${app}index.js:1:1`],
    ]);
    assert.equal(module.parseSource(stack), `${app}lib/util/indent.js:4:2`);
    // A kensington folder elsewhere teaches nothing about this one.
    module.parseSource(v8([['run', '/srv/vendor/esm/lib/reactive/signal.js:1:1'], ['x', '/srv/a.js:1:1']]));
    assert.equal(module.parseSource(stack), `${app}lib/util/indent.js:4:2`);
  });

  it('recognizes CommonJS frames whose path has a space in it', () => {
    const folder = join(scratch, 'with space', 'cjs', 'lib', 'inspect');
    mkdirSync(folder, { recursive: true });
    copyFileSync(CJS_SOURCE, join(folder, 'source.js'));
    writeFileSync(join(scratch, 'with space', 'package.json'), '{ "type": "commonjs" }');
    const require = createRequire(join(scratch, 'with space', 'index.cjs'));
    const copy = require('./cjs/lib/inspect/source.js');
    const stack = v8([
      ['signal', join(scratch, 'with space', 'cjs', 'lib', 'reactive', 'signal.js:1267:15')],
      ['make', join(scratch, 'with space', 'app.cjs:3:20')],
    ]);
    assert.equal(copy.parseSource(stack), `${join(scratch, 'with space', 'app.cjs')}:3:20`);
  });
});

describe('inspect setter frames', () => {
  it('gives V8, Firefox, and WebKit frames one shape and leaves out the inspect hook', () => {
    const hook = `${PACKAGE}lib/inspect/hook.js:650:20`;
    const chrome = v8([['noteSet', hook], ['Signal.set', '/app/src/a.js:1:2'], ['', '/app/src/b.js:3:4']]);
    assert.deepEqual(describeFrames(chrome, 3), ['at Signal.set (/app/src/a.js:1:2)', 'at /app/src/b.js:3:4']);
    const bundle = 'http://localhost:5173/assets/index.js';
    const firefox = gecko([
      ['noteSet', `${bundle}:650:20`],
      ['set', `${bundle}:520:3`],
      ['tick', 'http://localhost:5173/src/a.js?t=9:1:2'],
    ]);
    assert.deepEqual(describeFrames(firefox, 2), [
      'at set (http://localhost:5173/assets/index.js:520:3)',
      'at tick (http://localhost:5173/src/a.js:1:2)',
    ]);
    const webkit = describeFrames('global code@http://localhost:5173/app.js:9:1', 1);
    assert.deepEqual(webkit, ['at global code (http://localhost:5173/app.js:9:1)']);
  });
  it('starts at the app frame after leading kensington frames from a minified dist file', () => {
    const dist = 'http://localhost:3000/dist/kensington.min.js';
    const stack = v8([
      ['noteSet', `${PACKAGE}lib/inspect/hook.js:650:20`],
      ['or', `${dist}:1:36058`],
      ['pr', `${dist}:1:39808`],
      ['Po.set', `${dist}:1:65019`],
      ['spin', 'http://localhost:3000/t/run-min.js:4:67'],
      ['HTMLButtonElement.onclick', 'http://localhost:3000/t/page.js:9:1'],
    ]);
    const frames = describeFrames(stack, 3);
    assert.equal(frames[0], 'at spin (http://localhost:3000/t/run-min.js:4:67)');
    assert.equal(frames.length, 2);
    assert.ok(frames.every(frame => !frame.includes('kensington.min.js')));
    assert.ok(frames[0].includes(parseSource(stack)));
  });

  it('keeps kensington frames when no frame is app code, so a scheduler setter stays recognizable', () => {
    const stack = v8([
      ['noteSet', `${PACKAGE}lib/inspect/hook.js:650:20`],
      ['_setFromRemote', `${PACKAGE}live/client.js:120:5`],
      ['flush', `${PACKAGE}lib/reactive/signal.js:176:3`],
    ]);
    assert.deepEqual(describeFrames(stack, 2).map(frame => frame.split(' (')[0]), ['at _setFromRemote', 'at flush']);
  });

  it('treats code run through eval as having no file', () => {
    assert.equal(parseFrame('@debugger eval code line 302 > eval:9:18'), null);
    assert.equal(parseFrame('render@http://localhost:3000/app.js line 12 > eval:4:2'), null);
    assert.equal(parseFrame('    at eval (eval at evaluate (:302:30), <anonymous>:9:18)'), null);
    assert.equal(parseFrame('    at <anonymous>:9:18'), null);
    const stack = 'Error\n@debugger eval code line 302 > eval:9:18\nrun@http://localhost:3000/src/app.js:7:3';
    assert.equal(parseSource(stack), 'http://localhost:3000/src/app.js:7:3');
  });
});
