// Regression test for tree-shaking on the slim build. Builds a synthetic consumer that only
// imports reactive primitives from the prebuilt slim bundle, then runs Rollup + terser to
// see what survives. Asserts the resulting bundle stays under a small budget, which catches
// any regression where the Kensington class (or its transitive imports) leak into a signal-
// only consumer through a missed @__PURE__ annotation, a stray side effect, or similar.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import nodeResolve from '@rollup/plugin-node-resolve';
import terser from '@rollup/plugin-terser';
import { rollup } from 'rollup';

const distSlim = fileURLToPath(new URL('../../dist/kensington.slim.js', import.meta.url));
const VIRTUAL_ENTRY = '\0treeshake-virtual-entry';
const tagConstruction = 'createCustomTag: tagName must be a non-empty string';
const runtimeGuard = 'crossed reactive runtimes';

async function bundleConsumer(entry = distSlim, includeTags = false) {
  const bundle = await rollup({
    input: VIRTUAL_ENTRY,
    onwarn(warning, warn) {
      if (warning.code === 'MISSING_EXPORT') { return; }
      warn(warning);
    },
    plugins: [
      {
        name: 'virtual-entry',
        resolveId(id) {
          return id === VIRTUAL_ENTRY ? id : null;
        },
        load(id) {
          if (id !== VIRTUAL_ENTRY) { return null; }
          // The fixture uses every imported symbol so the bundler can't drop them. Anything
          // it drops is from the slim runtime, not from this user code.
          if (includeTags) {
            return `import { t, signal } from '${entry}';
export const tag = t.div(signal('value'));
export const render = () => tag.toElement();`;
          }
          return `import { signal, effect, computed } from '${entry}';
export const s = signal(0);
export const doubled = computed(() => s.get() * 2);
export const stopFn = effect(() => { void doubled.get(); });`;
        },
      },
      terser(),
    ],
  });
  const { output } = await bundle.generate({ format: 'esm' });
  await bundle.close();
  return output[0].code;
}

describe('tree-shaking', () => {
  it('signal-only slim consumer drops the Kensington class and tag construction', async () => {
    const code = await bundleConsumer();
    const sizeKiB = Buffer.byteLength(code) / 1024;
    // Rollup sees dist as a single input. Check the emitted code for a string that survives
    // minification when the tag constructor is retained, plus the size of the whole output.
    assert.ok(!code.includes(tagConstruction),
      'Bundle still contains createCustomTag. Kensington class was not tree-shaken.');
    assert.ok(
      sizeKiB < 28.5,
      `signal-only slim bundle is ${sizeKiB.toFixed(2)} KiB, budget is 28.5 KiB. Tree-shaking may have regressed.`,
    );
  });

  for (const name of ['kensington.slim.js', 'kensington.slim.min.js']) {
    it(`${name} does not load the Runtime Guard even when tag rendering is retained`, async () => {
      const entry = fileURLToPath(new URL(`../../dist/${name}`, import.meta.url));
      const code = await bundleConsumer(entry, true);
      assert.ok(code.includes(tagConstruction), 'The fixture should retain tag construction.');
      assert.ok(!code.includes(runtimeGuard), 'The slim bundle retained the Runtime Guard.');
      assert.ok(code.includes('kensington.reactive.shared-state.2.v1'));
    });
  }

  it('retains the Runtime Guard in the full bundle with the same tag consumer', async () => {
    const entry = fileURLToPath(new URL('../../dist/kensington.js', import.meta.url));
    const code = await bundleConsumer(entry, true);
    assert.ok(code.includes(tagConstruction), 'The fixture should retain tag construction.');
    assert.ok(code.includes(runtimeGuard), 'The control should retain the Runtime Guard.');
  });
});

describe('package sideEffects', () => {
  // A bundler drops an import of a module it is told has no side effects. The inspect entries do
  // register inspect, so each runtime entry must be listed.
  it('lists every inspect runtime entry in sideEffects', async () => {
    const pkg = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
    const entry = pkg.exports['./inspect'];
    const files = [entry.import.default, entry.require.default, pkg.exports['./dist/inspect'].default];
    for (const file of files) {
      assert.ok(pkg.sideEffects.includes(file), `${file} is missing from sideEffects`);
    }
  });

  for (const [name, core, inspectEntry] of [
    ['core alone', 'kensington'],
    ['source Inspect', 'kensington', 'kensington/inspect'],
    ['dist Inspect', 'kensington/dist', 'kensington/dist/inspect'],
  ]) {
    it(`bundles ${name} with the expected registration`, async () => {
      // Use a package-local importer path so node-resolve applies exports and sideEffects.
      const input = fileURLToPath(new URL('./inspect-consumer.mjs', import.meta.url));
      const fixture = `import { signal } from '${core}';
        ${inspectEntry === undefined ? '' : `import '${inspectEntry}';`}
        const signalToInspect = signal(1, 'bundledProbe');
        const inspect = globalThis.__kensington_inspect__;
        if (typeof inspect !== '${inspectEntry === undefined ? 'undefined' : 'function'}') {
          throw new Error('Unexpected Inspect registration');
        }
        if (inspect && !inspect(signalToInspect).includes('bundledProbe')) {
          throw new Error('Inspect did not see the bundled signal');
        }`;
      const bundle = await rollup({
        input,
        onwarn(warning, warn) {
          if (warning.code !== 'CIRCULAR_DEPENDENCY') { warn(warning); }
        },
        plugins: [{
          name: 'inspect-consumer',
          resolveId(id) { return id === input ? id : null; },
          load(id) { return id === input ? fixture : null; },
        }, nodeResolve()],
      });
      try {
        const { output: [chunk] } = await bundle.generate({ format: 'esm' });
        assert.deepEqual(chunk.imports, [], 'The fixture must bundle the package.');
        execFileSync(process.execPath, ['--input-type=module', '-'], {
          input: chunk.code,
          env: { ...process.env, KENSINGTON_INSPECT: '1', KENSINGTON_INSPECT_QUIET: '1' },
        });
      } finally {
        await bundle.close();
      }
    });
  }
});
