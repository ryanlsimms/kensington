// Regression tests for reactive-state sharing across full/slim dist files,
// the package root, and `kensington/live`. The original case reproduced a tool-web bug where an app aliases
// `kensington -> dist/slim/min` (to save ~30 KB in prod) while
// `kensington/live` still resolves to its source ESM. Two copies of the
// signal module were loading, each with its own subscriber registry, so
// an `effect()` from the slim bundle never re-ran when the live
// transport wrote to `transport.status` from the ESM copy.
//
// The pending queue is module scoped. A call to applyPendingReactiveUpdates()
// from another copy cannot process it. Every ESM entry point must resolve the same
// source reactive modules, including scheduler, SSR mode, and hydration scope state.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { rollup } from 'rollup';

const distSlim = fileURLToPath(new URL('../../dist/kensington.slim.js', import.meta.url));
const distFull = fileURLToPath(new URL('../../dist/kensington.js', import.meta.url));
const distFullMin = fileURLToPath(new URL('../../dist/kensington.min.js', import.meta.url));
const distSlimMin = fileURLToPath(new URL('../../dist/kensington.slim.min.js', import.meta.url));
const cjsRoot = fileURLToPath(new URL('../../cjs/index.js', import.meta.url));
const sourceRoot = fileURLToPath(new URL('../../esm/index.js', import.meta.url));
const liveClient = fileURLToPath(new URL('../../esm/live/client.js', import.meta.url));
const nodeResolveModule = new URL(
  '../../node_modules/@rollup/plugin-node-resolve/dist/es/index.js',
  import.meta.url,
);
const commonjsModule = new URL(
  '../../node_modules/@rollup/plugin-commonjs/dist/es/index.js',
  import.meta.url,
);

const nodeResolve = (await import(nodeResolveModule.href)).default;
const commonjs = (await import(commonjsModule.href)).default;
const require = createRequire(import.meta.url);

const VIRTUAL_ENTRY = '\0signal-identity-virtual-entry';

async function bundleMixedConsumer() {
  const bundle = await rollup({
    input: VIRTUAL_ENTRY,
    onwarn(warning, warn) {
      if (warning.code === 'MISSING_EXPORT') { return; }
      if (warning.code === 'CIRCULAR_DEPENDENCY') { return; }
      warn(warning);
    },
    plugins: [
      {
        name: 'virtual-entry',
        resolveId(id) {
          if (id === VIRTUAL_ENTRY) { return id; }
          return null;
        },
        load(id) {
          if (id !== VIRTUAL_ENTRY) { return null; }
          // `effect` from the slim bundle (the tool-web alias); `liveSignal`
          // from the source ESM live subpath (the untouched dependency
          // graph a bundler follows via package `exports`).
          return `
            import { effect, signal, isKensingtonSignal } from '${distSlim}';
            import { liveSignal } from '${liveClient}';

            const s = liveSignal(0, 'test-probe');
            const s2 = signal(0);

            let count = 0;
            const handle = effect(() => {
              s.get();
              count++;
            });

            let count2 = 0;
            const handle2 = effect(() => {
              s2.get();
              count2++;
            });

            s.set(1);
            s2.set(1);
            const immediateCount = count;
            const immediateCount2 = count2;

            // Effects and the live mirror share the same automatic update pass.
            // Let the automatic scheduler update both entry points without the explicit helper.
            await Promise.resolve();

            handle.stop();
            handle2.stop();
            export const observedImmediateCount = immediateCount;
            export const observedImmediateCount2 = immediateCount2;
            export const observedCount = count;
            export const observedCount2 = count2;
            export const brandedLive = isKensingtonSignal(s);
            export const brandedPlain = isKensingtonSignal(s2);
          `;
        },
      },
      nodeResolve(),
      commonjs(),
    ],
  });
  const { output } = await bundle.generate({ format: 'esm' });
  await bundle.close();
  return output[0].code;
}

describe('reactive-state sharing across package entry points', () => {
  for (const [name, distEntry] of [
    ['full dist', distFull],
    ['minified full dist', distFullMin],
    ['slim dist', distSlim],
    ['minified slim dist', distSlimMin],
  ]) {
    it(`${name} shares signal tracking and pending updates with the source package root`, async () => {
      const root = await import(pathToFileURL(sourceRoot).href);
      const built = await import(pathToFileURL(distEntry).href);

      const value = built.signal(0);
      const seen = [];
      const handle = root.effect(() => { seen.push(value.get()); });
      value.set(1);
      value.set(2);
      assert.deepStrictEqual(seen, [0]);
      root.applyPendingReactiveUpdates();
      assert.deepStrictEqual(seen, [0, 2]);
      value.set(3);
      built.applyPendingReactiveUpdates();
      assert.deepStrictEqual(seen, [0, 2, 3]);
      // Verify the already queued automatic pass does not repeat the explicit updates.
      await Promise.resolve();
      assert.deepStrictEqual(seen, [0, 2, 3]);
      handle.stop();
      value.stop();
    });
  }

  for (const [name, distEntry] of [
    ['full dist', distFull],
    ['minified full dist', distFullMin],
    ['slim dist', distSlim],
    ['minified slim dist', distSlimMin],
  ]) {
    it(`${name} loads as a standalone file`, () => {
      const dir = mkdtempSync(join(tmpdir(), 'kensington-standalone-'));
      try {
        const fixturePath = join(dir, 'standalone.mjs');
        writeFileSync(fixturePath, readFileSync(distEntry));
        const fixtureUrl = pathToFileURL(fixturePath).href;
        execFileSync(process.execPath, [
          '--input-type=module',
          '-e',
          `const { t } = await import(${JSON.stringify(fixtureUrl)}); `
            + `if (t.div('standalone').toString() !== '<div>standalone</div>') process.exit(1);`,
        ], { cwd: dir });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  for (const [name, distEntry] of [
    ['full dist', distFull],
    ['minified full dist', distFullMin],
    ['slim dist', distSlim],
    ['minified slim dist', distSlimMin],
  ]) {
    it(`${name} shares SSR mode and keyed hydration scopes with source ESM`, async () => {
      const root = await import(pathToFileURL(sourceRoot).href);
      const built = await import(pathToFileURL(distEntry).href);
      const hydrationScope = await import('../../esm/lib/reactive/hydration-scope.js');
      let effectRuns = 0;
      let sourceSignal;
      let bundleSignal;
      const scopeId = `shared-runtime-${name}`;

      root.renderForHydration(() => {
        built.effect(() => { effectRuns++; });
        return root.t.div('ssr');
      }, {}, scopeId);
      assert.strictEqual(effectRuns, 0, `${name} must observe source SSR mode`);

      hydrationScope._enterHydrationScope(scopeId);
      try {
        sourceSignal = root.signal(1, 'probe');
      } finally {
        hydrationScope._exitHydrationScope();
      }
      sourceSignal.set(7);
      hydrationScope._enterHydrationScope(scopeId);
      try {
        bundleSignal = built.signal(1, 'probe');
      } finally {
        hydrationScope._exitHydrationScope();
      }
      assert.strictEqual(bundleSignal, sourceSignal, `${name} must reuse the keyed source signal`);
      assert.strictEqual(bundleSignal.get(), 7);
      sourceSignal.stop();
    });
  }

  it('effect from slim bundle re-runs on set through liveSignal', async () => {
    const code = await bundleMixedConsumer();
    // Write the mixed consumer beside the test so its source ESM imports resolve normally.
    const fixturePath = fileURLToPath(
      new URL('./signal-identity-fixture.generated.mjs', import.meta.url),
    );
    writeFileSync(fixturePath, code);
    let mod;
    try {
      mod = await import(pathToFileURL(fixturePath).href);
    } finally {
      rmSync(fixturePath, { force: true });
    }

    // Sanity: same-module signal wakes its own effect.
    assert.strictEqual(mod.observedImmediateCount2, 1,
      `Sanity failed: same-module signal effect should wait for a microtask, got ${mod.observedImmediateCount2}`);
    assert.strictEqual(mod.observedCount2, 2,
      `Sanity failed: signal+effect from the same module should count=2, got ${mod.observedCount2}`);
    assert.strictEqual(mod.brandedPlain, true,
      `Sanity failed: same-module signal should pass isKensingtonSignal, got ${mod.brandedPlain}`);
    assert.strictEqual(mod.brandedLive, true,
      'liveSignal placeholder should pass isKensingtonSignal from the slim bundle. '
        + 'Two module identities would return false.');
    // The actual regression assertion.
    assert.strictEqual(
      mod.observedImmediateCount,
      1,
      `Expected the cross-entry effect to wait for a microtask, got count=${mod.observedImmediateCount}.`,
    );
    assert.strictEqual(
      mod.observedCount,
      2,
      `Expected effect to re-run after set() on a liveSignal, got count=${mod.observedCount}. `
        + 'The standalone bundle and esm/live/client.js must share reactive state. '
        + 'See tests/treeshake/signal-identity-test.js.',
    );
  });

  it('keeps full and slim instance validation independent while sharing the scheduler', async () => {
    const esm = await import(pathToFileURL(sourceRoot).href);
    const strict = new esm.Kensington({ validationLevel: 'error' });
    const foreign = require(cjsRoot).signal('foreign');
    try {
      for (const path of [distSlim, distSlimMin]) {
        const slim = await import(pathToFileURL(path).href);
        assert.doesNotThrow(() => strict.div(slim.t.p(foreign)).toString());
        assert.throws(() => slim.t.div(strict.p(foreign)).toString(), /crossed reactive runtimes/);
      }
    } finally {
      foreign.stop();
    }
  });

  it('scopes diagnostics for mixed CommonJS and ESM runtimes to validated instances', async () => {
    const esm = await import(pathToFileURL(sourceRoot).href);
    const cjs = require(cjsRoot);
    const cjsSignal = cjs.signal(0);
    const esmSignal = esm.signal(0);
    const pattern = /crossed reactive runtimes/;
    const strictEsm = new esm.Kensington({ validationLevel: 'error' });
    const strictCjs = new cjs.Kensington({ validationLevel: 'error' });
    const handles = [];
    try {
      handles.push(esm.effect(() => cjsSignal.get()));
      handles.push(cjs.effect(() => esmSignal.get()));
      assert.doesNotThrow(() => esm.applyPendingReactiveUpdates());
      assert.doesNotThrow(() => cjs.applyPendingReactiveUpdates());
      assert.doesNotThrow(() => esm.t.div(cjsSignal).toString());
      assert.doesNotThrow(() => cjs.t.div(esmSignal).toString());
      assert.throws(
        () => esm.renderForHydration(
          () => {
            return strictEsm.div(cjsSignal);
          },
          {},
          'mixed-runtime',
        ),
        pattern,
      );
      assert.throws(
        () => cjs.renderForHydration(
          () => {
            return strictCjs.div(esmSignal);
          },
          {},
          'mixed-runtime',
        ),
        pattern,
      );
    } finally {
      handles.forEach(handle => handle.stop());
      cjsSignal.stop();
      esmSignal.stop();
    }
  });
});

// Use an isolated process so the legacy state is installed before any modern copy.
describe('property notifications with an older scheduler', () => {
  for (const entry of [sourceRoot, distFull, distFullMin, distSlim, distSlimMin]) {
    it(`drains notifications after legacy flushes through ${entry}`, () => {
      const fixtureUrl = new URL('./fixtures/legacy-scheduler.js', import.meta.url).href;
      const writerUrl = new URL('../../esm/lib/render/prop-events.js', import.meta.url).href;
      execFileSync(process.execPath, ['--input-type=module', '-e', `
        import assert from 'node:assert/strict';
        import { JSDOM } from 'jsdom';
        const { legacySchedule } = await import(${JSON.stringify(fixtureUrl)});
        const { window } = new JSDOM('<body></body>');
        for (const key of ['window', 'document', 'MutationObserver', 'Node', 'Element']) {
          globalThis[key] = key === 'window' ? window : window[key];
        }
        const runtime = await import(${JSON.stringify(pathToFileURL(entry).href)});
        const { createPropWriter } = await import(${JSON.stringify(writerUrl)});
        assert.doesNotThrow(() => runtime.applyPendingReactiveUpdates());
        const value = runtime.signal('a');
        const el = runtime.t.input({ prop: { value }, dispatchOnPropChange: true }).toElement();
        document.body.append(el);
        const events = [];
        el.addEventListener('input', () => events.push(el.value));
        legacySchedule(() => value.set('b'));
        // First the older scheduler runs, then the dedicated notification microtask.
        await Promise.resolve();
        await Promise.resolve();
        assert.deepEqual(events, ['b']);
        legacySchedule(() => value.set('c'));
        runtime.applyPendingReactiveUpdates();
        assert.deepEqual(events, ['b', 'c']);
        await Promise.resolve();
        assert.deepEqual(events, ['b', 'c']);
        // A binding owned directly by an old flush must work without the DOM lifecycle.
        const write = createPropWriter(el, 'value', true);
        write(el, 'initial');
        legacySchedule(() => write(el, 'legacy'));
        await Promise.resolve();
        await Promise.resolve();
        assert.deepEqual(events, ['b', 'c', 'legacy']);
      `], { cwd: fileURLToPath(new URL('../../', import.meta.url)), stdio: 'pipe' });
    });
  }
});
