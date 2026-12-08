// Activation is decided once per process, when kensington is first imported. Each case
// here spawns a fresh Node process with its own environment.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { BROWSER_HELP, NODE_HELP, SLIM_HELP, USAGE } from '../../esm/lib/inspect/format.js';

const cwd = fileURLToPath(new URL('.', import.meta.url));
const ESM_SCRIPT = `
import { signal } from 'kensington';
import { inspect } from 'kensington/inspect';
const s = signal(1, 'activationProbe');
process.stdout.write(inspect());
process.stdout.write('\\n---\\n');
process.stdout.write(String(s._inspectMeta() === undefined));
`;
const CJS_SCRIPT = `
const { signal } = require('kensington');
const { inspect } = require('kensington/inspect');
const s = signal(1, 'activationProbe');
process.stdout.write(inspect('activationProbe'));
process.stdout.write('\\n' + inspect.checkpoint());
`;

function run(args, value) {
  const env = { ...process.env };
  delete env.KENSINGTON_INSPECT;
  // The parent runs under node --test. Clearing this proves the test runner alone does
  // not activate inspect, and setting it below proves it does not either.
  delete env.NODE_TEST_CONTEXT;
  // A runner that forces color, as an IDE can, would color console.log output and break the
  // exact comparisons below.
  delete env.FORCE_COLOR;
  if (value !== undefined) {
    env.KENSINGTON_INSPECT = value;
  }
  const result = spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

describe('inspect activation in Node', () => {
  it('is on when KENSINGTON_INSPECT=1 is set before the process starts', () => {
    const output = run(['--input-type=module', '-e', ESM_SCRIPT], '1');
    assert.match(output, /^kensington inspect {2}tick=\d+\nsignals=1 /);
    assert.match(output, /---\nfalse$/);
  });

  it('is off by default and returns the Node self-help text', () => {
    const output = run(['--input-type=module', '-e', ESM_SCRIPT]);
    assert.equal(output, `${NODE_HELP}\n---\ntrue`);
    assert.match(NODE_HELP, /KENSINGTON_INSPECT=1 node --test/);
    // A token kept while off is null, which a later summary accepts, and the JSON summary keeps every list.
    const keepToken = "import { inspect } from 'kensington/inspect'; const since = inspect.checkpoint(); "
      + 'console.log(since, inspect({ since }) === inspect());';
    assert.equal(run(['--input-type=module', '-e', keepToken]), 'null true\n');
    const offJson = "import { inspect } from 'kensington/inspect'; console.log(inspect({ format: 'json' }));";
    const data = JSON.parse(run(['--input-type=module', '-e', offJson]));
    assert.equal(data.error, NODE_HELP);
    assert.deepEqual(data.errors.filter(item => item.new), []);
    assert.deepEqual(data.cycles, []);
  });

  it('stays off for any value other than 1', () => {
    for (const value of ['0', 'true', '']) {
      assert.ok(run(['--input-type=module', '-e', ESM_SCRIPT], value).startsWith(NODE_HELP));
    }
  });

  it('stays off under the Node test runner without the variable', () => {
    const env = { ...process.env, NODE_TEST_CONTEXT: 'child-v8' };
    delete env.KENSINGTON_INSPECT;
    const args = ['--input-type=module', '-e', ESM_SCRIPT];
    const result = spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8' });
    assert.ok(result.stdout.startsWith(NODE_HELP), result.stderr);
  });

  it('works through require with the CommonJS build', () => {
    const output = run(['-e', CJS_SCRIPT], '1');
    assert.match(output, /^signal#\d+ "activationProbe" /);
    assert.match(output, /value {2}1/);
    assert.match(output, /\ncp-[\w-]+$/);
  });

  it('has a distinct message for slim builds that names the build to load instead', () => {
    assert.match(SLIM_HELP, /slim build detected/);
    assert.match(SLIM_HELP, /Load dist\/kensington\.js instead of dist\/kensington\.slim\.js/);
    assert.notEqual(SLIM_HELP, NODE_HELP);
  });

  it('names the separate entry, the current call forms, and the bridge port in the Node help', () => {
    assert.match(NODE_HELP, /import \{ inspect \} from 'kensington\/inspect'/);
    assert.match(NODE_HELP, /inspect\.why\(target\), inspect\.checkpoint\(\), and\nawait inspect\.repeat\(action\)/);
    assert.match(NODE_HELP, /KENSINGTON_INSPECT_PORT=N/);
    // The usage is the error and one short line of call forms.
    assert.equal(USAGE.split('\n').length, 2);
    assert.match(USAGE, /^inspect: unrecognized argument\.\n/);
    const forms = ['inspect.checkpoint()', 'inspect.why(target)', 'await inspect.repeat(action)'];
    for (const form of forms) {
      assert.ok(USAGE.includes(form), form);
    }
  });
});

/* eslint-disable camelcase -- sessionStorage keys match the public URL params. */

// Simulates a browser page in a fresh Node process. `document`, `location`, and
// `sessionStorage` are installed before kensington is first imported, and
// KENSINGTON_INSPECT is unset so only the browser rules apply.
function browserScript(search, stored, storageThrows, hostname, allow) {
  return `
const store = new Map(Object.entries(${JSON.stringify(stored)}));
globalThis.document = {};
globalThis.location = { search: ${JSON.stringify(search)}, hostname: ${JSON.stringify(hostname)} };
${allow ? 'globalThis.__kensington_inspect_allow__ = true;' : ''}
${storageThrows
  ? "Object.defineProperty(globalThis, 'sessionStorage', { get() { throw new Error('denied'); } });"
  : `globalThis.sessionStorage = {
  getItem: key => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => { store.set(key, String(value)); },
  removeItem: key => { store.delete(key); },
};`}
const { signal } = await import('kensington');
const { inspect } = await import('kensington/inspect');
signal(1);
const state = globalThis[Symbol.for('kensington.reactive.shared-state.2.v1')].get('inspect:v1');
process.stdout.write(JSON.stringify({
  text: inspect(),
  active: state.active,
  port: state.port,
  storage: Object.fromEntries(store),
  global: typeof globalThis.__kensington_inspect__,
}));
`;
}

function runBrowser(search, stored = {}, storageThrows = false, hostname = 'localhost', allow = false) {
  const output = run(['--input-type=module', '-e', browserScript(search, stored, storageThrows, hostname, allow)]);
  return JSON.parse(output);
}

function runWithStderr(args, value) {
  const env = { ...process.env };
  delete env.KENSINGTON_INSPECT;
  delete env.NODE_TEST_CONTEXT;
  // A runner that forces color, as an IDE can, would color console.log output and break the
  // exact comparisons below.
  delete env.FORCE_COLOR;
  if (value !== undefined) {
    env.KENSINGTON_INSPECT = value;
  }
  return spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8' }).stderr;
}

describe('inspect activation in a browser page', () => {
  it('is off without a param and returns the browser self-help text', () => {
    const result = runBrowser('');
    assert.equal(result.active, false);
    assert.equal(result.text, BROWSER_HELP);
    assert.equal(result.global, 'undefined');
    assert.match(BROWSER_HELP, /\?__kensington_inspect__=1/);
  });

  it('turns on with =1, persists to sessionStorage, defines the global, and uses port 4001', () => {
    const result = runBrowser('?__kensington_inspect__=1');
    assert.equal(result.active, true);
    assert.match(result.text, /^kensington inspect {2}tick=\d+\nsignals=1 /);
    assert.deepStrictEqual(result.storage, { __kensington_inspect__: '1' });
    assert.equal(result.global, 'function');
    assert.equal(result.port, 4001);
  });

  it('uses and stores a port from __kensington_inspect_port__', () => {
    const result = runBrowser('?__kensington_inspect__=1&__kensington_inspect_port__=4002');
    assert.equal(result.port, 4002);
    assert.deepStrictEqual(result.storage, { __kensington_inspect__: '1', __kensington_inspect_port__: '4002' });
  });

  it('ignores an invalid port', () => {
    const result = runBrowser('?__kensington_inspect__=1&__kensington_inspect_port__=nope');
    assert.equal(result.active, true);
    assert.equal(result.port, 4001);
    assert.deepStrictEqual(result.storage, { __kensington_inspect__: '1' });
  });

  it('stays on after a reload with no params, using the stored port', () => {
    const result = runBrowser('', { __kensington_inspect__: '1', __kensington_inspect_port__: '4003' });
    assert.equal(result.active, true);
    assert.equal(result.port, 4003);
  });

  it('turns off with =0 and clears sessionStorage', () => {
    const result = runBrowser('?__kensington_inspect__=0', {
      __kensington_inspect__: '1',
      __kensington_inspect_port__: '4003',
    });
    assert.equal(result.active, false);
    assert.deepStrictEqual(result.storage, {});
    assert.equal(result.global, 'undefined');
    assert.equal(result.text, BROWSER_HELP);
  });

  it('does not turn on from a port param alone', () => {
    const result = runBrowser('?__kensington_inspect_port__=4002');
    assert.equal(result.active, false);
    assert.deepStrictEqual(result.storage, {});
  });

  it('still turns on from the URL when sessionStorage throws', () => {
    const result = runBrowser('?__kensington_inspect__=1', {}, true);
    assert.equal(result.active, true);
    assert.equal(result.global, 'function');
  });

  it('stays off without throwing when sessionStorage throws and there is no param', () => {
    const result = runBrowser('', {}, true);
    assert.equal(result.active, false);
    assert.equal(result.text, BROWSER_HELP);
  });
});

describe('inspect production guardrails', () => {
  it('warns once on stderr when Node activation is on', () => {
    const stderr = runWithStderr(['--input-type=module', '-e', ESM_SCRIPT], '1');
    assert.equal(stderr.match(/Kensington inspect is ON/g).length, 1);
  });

  it('does not warn when inspect is off', () => {
    assert.equal(runWithStderr(['--input-type=module', '-e', ESM_SCRIPT]), '');
  });

  it('honors the URL param on local hosts', () => {
    for (const host of ['localhost', '127.0.0.1', '[::1]', 'app.localhost']) {
      assert.equal(runBrowser('?__kensington_inspect__=1', {}, false, host).active, true, host);
    }
  });

  it('ignores the URL param on a non-local host and stores nothing', () => {
    const result = runBrowser('?__kensington_inspect__=1', {}, false, 'example.com');
    assert.equal(result.active, false);
    assert.deepStrictEqual(result.storage, {});
    assert.equal(result.global, 'undefined');
    assert.equal(result.text, BROWSER_HELP);
  });

  it('ignores a remembered tab flag on a non-local host', () => {
    const result = runBrowser('', { __kensington_inspect__: '1' }, false, 'example.com');
    assert.equal(result.active, false);
  });

  it('allows a non-local host when the page sets the allow flag first', () => {
    const result = runBrowser('?__kensington_inspect__=1', {}, false, 'staging.example.com', true);
    assert.equal(result.active, true);
    assert.equal(result.global, 'function');
  });

  it('warns about an ignored request but stays silent without the param', () => {
    const script = search => browserScript(search, {}, false, 'example.com', false);
    assert.match(runWithStderr(['--input-type=module', '-e', script('?__kensington_inspect__=1')]), /ignored because this host is not local/);
    assert.equal(runWithStderr(['--input-type=module', '-e', script('')]), '');
  });
});

// Runs a script with inspect on and returns its stderr and how long it took, without blocking
// the other cases.
function runTimed(script, extraEnv = {}, flags = []) {
  const base = { ...process.env, KENSINGTON_INSPECT: '1' };
  delete base.NODE_TEST_CONTEXT;
  const env = { ...base, ...extraEnv };
  const started = Date.now();
  return new Promise(resolve => {
    const child = spawn(process.execPath, [...flags, '--input-type=module', '-e', script], { cwd, env });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('exit', code => { resolve({ code, stderr, ms: Date.now() - started }); });
  });
}

describe('inspect notices under test runners and DOM shims', () => {
  const NO_INSPECT = "import { signal } from 'kensington'; signal(1); setTimeout(() => {}, 1700);";

  it('skips the module check under a test runner, and is quiet when asked', async () => {
    const dynamic = NO_INSPECT
      .replace('import {', 'const {')
      .replace("} from 'kensington';", "} = await import('kensington');");
    const jestGlobals = "globalThis[Symbol.for('$$jest-matchers-object')] = {};";
    const [nodeTest, harness, jest, vitest, quiet, flag] = await Promise.all([
      runTimed(NO_INSPECT, { NODE_TEST_CONTEXT: 'child-v8' }, ['--test-isolation=process']),
      runTimed(`import 'node:test'; ${NO_INSPECT}`),
      runTimed(`${jestGlobals} ${dynamic}`, { JEST_WORKER_ID: '1' }),
      runTimed(`globalThis.__vitest_worker__ = {}; ${dynamic}`, { VITEST: 'true' }),
      runTimed(NO_INSPECT, { KENSINGTON_INSPECT_QUIET: '1' }),
      runTimed(`globalThis.__kensington_inspect_quiet__ = true; ${dynamic}`),
    ]);
    for (const result of [nodeTest, harness, jest, vitest]) {
      assert.equal(result.code, 0, result.stderr);
      assert.doesNotMatch(result.stderr, /not loaded/);
      assert.match(result.stderr, /Kensington inspect is ON/);
    }
    assert.equal(quiet.stderr, '');
    assert.equal(flag.stderr, '');
  });

  it('still checks a process a test spawned that only inherited the runner\'s variables', async () => {
    const inherited = { NODE_TEST_CONTEXT: 'child-v8', JEST_WORKER_ID: '1', VITEST: 'true' };
    const result = await runTimed(NO_INSPECT, inherited);
    assert.match(result.stderr, /inspect is on for this process, but the inspect module is not loaded/);
  });

  it('lets a process exit when a beforeExit handler writes a signal', () => {
    // Each write opens a tick, and the task that closes it must not give beforeExit another turn.
    const script = `
      import { signal } from 'kensington';
      const count = signal(0, 'beforeExitCount');
      let runs = 0;
      process.on('beforeExit', () => {
        runs++;
        count.set(runs);
        if (runs > 100) {
          process.exit(3);
        }
      });
    `;
    const env = { ...process.env, KENSINGTON_INSPECT: '1', KENSINGTON_INSPECT_QUIET: '1' };
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd, env, timeout: 10000 });
    assert.equal(result.status, 0);
  });

  it('gives Node advice with a DOM as globals, and never holds the process open for the check', async () => {
    const shim = "globalThis.document = { title: 'shim' }; globalThis.addEventListener = () => {};";
    const [late, quick] = await Promise.all([
      runTimed(`${shim} await import('kensington'); setTimeout(() => {}, 1700);`),
      runTimed(`${shim} await import('kensington');`),
    ]);
    assert.match(late.stderr, /inspect is on for this process, but the inspect module is not loaded\. Add import 'kensington\/inspect' to your dev entry point so/);
    assert.doesNotMatch(late.stderr, /dist\/kensington-inspect\.js/);
    assert.equal(quick.code, 0, quick.stderr);
    assert.ok(quick.ms < 1400, `the process took ${quick.ms} ms to exit`);
  });
});
