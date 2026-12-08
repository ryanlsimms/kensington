import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';

it('keeps a side-effect-only Inspect import in an installed Bun browser bundle', t => {
  const version = spawnSync('bun', ['--version'], { encoding: 'utf8' });
  if (version.error?.code === 'ENOENT') {
    t.skip('Bun is not installed');
    return;
  }
  assert.equal(version.status, 0, version.stderr);

  const fixture = mkdtempSync(join(tmpdir(), 'kensington-inspect-bun-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const installed = join(fixture, 'node_modules', 'kensington');
  mkdirSync(installed, { recursive: true });
  cpSync(new URL('../../package.json', import.meta.url), join(installed, 'package.json'));
  cpSync(new URL('../../esm', import.meta.url), join(installed, 'esm'), { recursive: true });
  writeFileSync(join(fixture, 'entry.js'), `
    import { signal } from 'kensington';
    import 'kensington/inspect';
    globalThis.probe = signal(42, 'bunProbe');
  `);
  const build = spawnSync('bun', ['build', 'entry.js', '--target', 'browser', '--outfile', 'bundle.mjs'], {
    cwd: fixture,
    encoding: 'utf8',
  });
  assert.equal(build.status, 0, build.stderr);

  const run = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    globalThis.location = new URL('http://localhost/?__kensington_inspect__=1');
    globalThis.document = { title: 'Bun fixture' };
    const connections = [];
    // EventSource tells a browser apart from Node with a DOM. The page connects through a WebSocket.
    globalThis.EventSource = class {};
    globalThis.WebSocket = class {
      constructor(url) { connections.push(url); }
      addEventListener() {}
    };
    await import('./bundle.mjs');
    assert.equal(typeof globalThis.__kensington_inspect__, 'function');
    assert.match(globalThis.__kensington_inspect__.checkpoint(), /^cp-/);
    assert.match(globalThis.__kensington_inspect__('bunProbe'), /value {2}42/);
    assert.equal(connections.length, 1);
    assert.equal(new URL(connections[0]).pathname, '/__kensington_inspect__/events');
    assert.equal(new URL(connections[0]).protocol, 'ws:');
  `], {
    cwd: fixture,
    encoding: 'utf8',
    env: { ...process.env, KENSINGTON_INSPECT: '0' },
  });
  assert.equal(run.status, 0, run.stderr);
});

it('gives up on a repeat whose action awaits a timer under Bun\'s fake timers', t => {
  const version = spawnSync('bun', ['--version'], { encoding: 'utf8' });
  if (version.error?.code === 'ENOENT') {
    t.skip('Bun is not installed');
    return;
  }
  const fixture = mkdtempSync(join(tmpdir(), 'kensington-inspect-bun-clock-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const root = new URL('../../esm/', import.meta.url).pathname;
  writeFileSync(join(fixture, 'stuck.test.js'), `
    import { expect, jest, test } from 'bun:test';
    import { signal } from '${root}index.js';
    import { inspect } from '${root}inspect-register.js';
    test('stuck', async () => {
      jest.useFakeTimers();
      const source = signal(0, 'bunFakeClock');
      const data = JSON.parse(await inspect.repeat(async () => {
        source.set(source.get() + 1);
        await new Promise(resolve => { setTimeout(resolve, 10); });
      }, { times: 2, format: 'json' }));
      jest.useRealTimers();
      expect(data.fakeClock).toBe('stopped');
      expect(data.failed.stopped).toBe(true);
    }, 20000);
  `);
  const run = spawnSync('bun', ['test', './stuck.test.js'], {
    cwd: fixture,
    encoding: 'utf8',
    env: { ...process.env, KENSINGTON_INSPECT: '1' },
    timeout: 30000,
  });
  assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
});
