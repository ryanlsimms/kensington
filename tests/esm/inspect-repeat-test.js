// Run with KENSINGTON_INSPECT=1 (see the test-inspect script).
//
// inspect.repeat() runs an action again and again and reports what grew on every repeat, which
// finds leaks nobody has noticed yet.
/* eslint-disable prefer-arrow-callback */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, it, mock } from 'node:test';
import * as nodeTimers from 'node:timers';
import { promisify } from 'node:util';

import { applyPendingReactiveUpdates, computed, effect, Kensington, signal } from 'kensington';
import { inspect } from 'kensington/inspect';

import { formatRepeat } from '../../esm/lib/inspect/format.js';
import { inspectState, isFakeTimer } from '../../esm/lib/inspect/hook.js';
import { classifyGrowth } from '../../esm/lib/inspect/repeat.js';
import { runFresh } from './helpers/inspect.js';

function sleep(ms) {
  return new Promise(resolve => { setTimeout(resolve, ms); });
}

// The section of a repeat report whose heading starts with title, up to the blank line after it.
// Undefined when the report has no such section.
function section(text, title) {
  const lines = text.split('\n');
  const start = lines.findIndex(line => line.startsWith(title));
  if (start === -1) {
    return undefined;
  }
  const end = lines.indexOf('', start);
  return lines.slice(start, end === -1 ? undefined : end).join('\n');
}

// One count per sample, under one key, as growthSample records them.
function samples(counts) {
  return counts.map(count => new Map([['effect app.js:1:1', { item: { kind: 'effect', site: 'app.js:1:1' }, count }]]));
}

describe('inspect.repeat', () => {
  it('reports effects an action creates and never stops', async () => {
    const source = signal(0, 'healthLeakSource');
    const made = [];
    const text = await inspect.repeat(() => {
      made.push(effect(() => { source.get(); }));
    });
    assert.match(text, /^repeat, 5 times after 1 warm-up/);
    assert.match(text, /\ngrew on every repeat \(1\)\n {2}effects created at .*inspect-repeat-test\.js:\d+:\d+ {2}1 -> 6, about 1 per repeat/);
    for (const handle of made) {
      handle.stop();
    }
  });

  it('reports intervals an action starts and never clears', async () => {
    const handles = [];
    try {
      const text = await inspect.repeat(() => {
        handles.push(setInterval(() => {}, 1000));
      }, { times: 3 });
      assert.match(text, /^repeat, 3 times after 1 warm-up/);
      assert.match(text, /\ngrew on every repeat \(1\)\n {2}setInterval added at .*inspect-repeat-test\.js:\d+:\d+ {2}1 -> 4, about 1 per repeat\n/);
    } finally {
      for (const handle of handles) {
        clearInterval(handle);
      }
    }
  });

  it('reports nothing when an action cleans up after itself', async () => {
    const source = signal(0, 'healthCleanSource');
    const text = await inspect.repeat(() => {
      const handle = effect(() => { source.get(); });
      const timer = setInterval(() => {}, 1000);
      handle.stop();
      clearInterval(timer);
    });
    assert.match(text, /Nothing kept growing in what was counted/);
    assert.doesNotMatch(text, /grew on every repeat \(/);
  });

  it('does not count what only the first run creates', async () => {
    let cache;
    const source = signal(0, 'healthWarmSource');
    const text = await inspect.repeat(() => {
      cache ??= effect(() => { source.get(); });
    });
    assert.match(text, /Nothing kept growing in what was counted/);
    cache.stop();
  });

  it('does not report a count that rises and falls', async () => {
    const source = signal(0, 'healthWaveSource');
    let held = [];
    const text = await inspect.repeat(index => {
      if (index % 2 === 0) {
        held.push(effect(() => { source.get(); }));
      } else {
        for (const handle of held) {
          handle.stop();
        }
        held = [];
      }
    });
    assert.match(text, /Nothing kept growing in what was counted/);
    for (const handle of held) {
      handle.stop();
    }
  });

  it('waits for async actions and lists the warnings they raised', async () => {
    const loop = signal(0, 'healthWarnLoop');
    const original = console.error;
    console.error = () => {};
    try {
      const text = await inspect.repeat(async () => {
        await Promise.resolve();
        effect(function healthReadsAndWrites() { loop.set(loop.get() + 1); }).stop();
      }, { times: 2 });
      // One warning from each of the 3 runs, the warm-up included.
      assert.match(text, /\nnew during the repeats \(3\)\n(?: {2}warning {2}set-in-effect {2}effect#\d+ "healthReadsAndWrites" {2}count=1\n){3}\n/);
    } finally {
      console.error = original;
    }
  });

  it('stops counting when the action throws, and says where', async () => {
    const text = await inspect.repeat(index => {
      if (index === 3) {
        throw new Error('healthBoom');
      }
    });
    assert.match(text, /^repeat, 2 times after 1 warm-up/);
    assert.match(text, /The action threw on run 3, so counting stopped there\.\n {2}Error: healthBoom/);
    assert.match(text, /Nothing kept growing in what was counted/);
  });

  it('never gives the all-clear when the action throws before there are enough runs', async () => {
    const checked = [];
    for (const failAt of [0, 1, 2]) {
      function action(index) {
        if (index === failAt) {
          throw new Error('healthEarly');
        }
      }
      const text = await inspect.repeat(action);
      const done = Math.max(0, failAt - 1);
      const header = failAt === 0
        ? /^repeat, stopped in the warm-up run\n {2}The warm-up run threw, so nothing was counted\.\n {2}Error: healthEarly/
        : new RegExp(`^repeat, ${done} times? after 1 warm-up`);
      assert.match(text, header, String(failAt));
      if (failAt === 0) {
        assert.doesNotMatch(text, /threw on run 0|0 times after 1 warm-up/);
      }
      assert.match(text, /Not enough completed runs to compare/, String(failAt));
      assert.doesNotMatch(text, /Nothing kept growing|-1/, String(failAt));
      const data = JSON.parse(await inspect.repeat(action, { format: 'json' }));
      assert.equal(data.times, done, String(failAt));
      assert.equal(data.enough, false, String(failAt));
      checked.push(failAt);
    }
    assert.deepEqual(checked, [0, 1, 2]);
  });

  it('reports a count that rises on some runs and never falls', async () => {
    const source = signal(0, 'healthToggleSource');
    const made = [];
    let open = false;
    const text = await inspect.repeat(() => {
      open = !open;
      if (open) {
        made.push(effect(function healthPanel() { source.get(); }));
      }
    }, { times: 6 });
    assert.match(text, /\ngrew in some runs \(1\)\n {2}effects created at .*inspect-repeat-test\.js:\d+:\d+ {2}1 -> 4, grew in 3 of 6 runs and never went down/);
    assert.doesNotMatch(text, /grew on every repeat \(/);
    for (const handle of made) {
      handle.stop();
    }
  });

  it('stays quiet about a count that rose once partway through', async () => {
    const source = signal(0, 'healthOnceSource');
    const made = [];
    const text = await inspect.repeat(index => {
      if (index === 3) {
        made.push(effect(function healthOnce() { source.get(); }));
      }
    });
    assert.match(text, /Nothing kept growing in what was counted/);
    for (const handle of made) {
      handle.stop();
    }
  });

  it('does not count effects and signals that only the action\'s own objects hold', async () => {
    const noDeps = await inspect.repeat(() => {
      effect(function healthNoDeps() {});
    });
    assert.match(noDeps, /Nothing kept growing in what was counted/);
    const localPair = await inspect.repeat(() => {
      const local = signal(0);
      effect(function healthLocalPair() { local.get(); });
    });
    assert.match(localPair, /Nothing kept growing in what was counted/);
  });

  it('counts effects held through a signal made during the repeat that reads an older one', async () => {
    const source = signal(1, 'healthChainSource');
    const made = [];
    const text = await inspect.repeat(() => {
      const doubled = computed(() => source.get() * 2);
      made.push(effect(function healthChained() { doubled.get(); }));
    });
    assert.match(text, /effects created at .*inspect-repeat-test\.js:\d+:\d+ {2}1 -> 6, about 1 per repeat/);
    assert.match(text, /computeds with subscribers, created at .*inspect-repeat-test\.js:\d+:\d+ {2}1 -> 6/);
    for (const handle of made) {
      handle.stop();
    }
  });

  it('reports what background work made apart, and never as the action\'s', async () => {
    const source = signal(0, 'healthBackgroundSource');
    const made = [];
    const timer = setInterval(() => {
      made.push(effect(function healthBackground() { source.get(); }));
    }, 4);
    try {
      const text = await inspect.repeat(() => {}, { wait: 20 });
      assert.match(text, /Nothing kept growing in what was counted/);
      // How many the background timer made depends on timing, but the heading counts the row's effects.
      assert.match(text, /\ncreated during the repeat by code outside the action, or by work the action started that inspect cannot follow \((\d+), not counted as the action's\)\n {2}effects created at .*inspect-repeat-test\.js:\d+:\d+ {2}\1 still alive\n/);
      assert.doesNotMatch(text, /grew on every repeat \(|grew in some runs \(|grew after the action returned \(/);
      const data = JSON.parse(await inspect.repeat(() => {}, { wait: 20, format: 'json' }));
      assert.ok(data.background.count >= 2);
      assert.match(data.background.items[0].what, /^effects created at .*inspect-repeat-test\.js/);
      assert.deepEqual([data.grown, data.partial, data.late], [[], [], []]);
    } finally {
      clearInterval(timer);
      for (const handle of made) {
        handle.stop();
      }
    }
  });

  it('gives the same answer each time while background work runs beside the action', async () => {
    const source = signal(0, 'repeatSteadySource');
    const made = [];
    const timer = setInterval(() => {
      made.push(effect(function repeatSteadyBackground() { source.get(); }));
    }, 4);
    async function slow() {
      await sleep(20);
    }
    const actions = [[() => {}, {}], [slow, {}], [slow, { wait: 20 }]];
    try {
      for (const [action, options] of actions) {
        for (let trial = 0; trial < 2; trial++) {
          const text = await inspect.repeat(action, options);
          assert.match(text, /Nothing kept growing in what was counted/, `${JSON.stringify(options)} #${trial}`);
        }
      }
    } finally {
      clearInterval(timer);
      for (const handle of made) {
        handle.stop();
      }
    }
  });

  it('counts the action\'s leak exactly while other code leaks from the same line', async () => {
    const source = signal(0, 'repeatSameSiteSource');
    const made = [];
    function watch() {
      made.push(effect(function repeatSameSite() { source.get(); }));
    }
    const timer = setInterval(watch, 9);
    try {
      const text = await inspect.repeat(() => { watch(); }, { wait: 10 });
      assert.match(text, /\ngrew on every repeat \(1\)\n {2}effects created at .*inspect-repeat-test\.js:\d+:\d+ {2}1 -> 6, about 1 per repeat\n/);
      assert.match(text, /\ncreated during the repeat by code outside the action, or by work the action started that inspect cannot follow \(\d+, not counted as the action's\)/);
    } finally {
      clearInterval(timer);
      for (const handle of made) {
        handle.stop();
      }
    }
  });

  it('calls a leak from a timer the action started the action\'s, on every trial', async () => {
    const source = signal(0, 'repeatNearSource');
    const made = [];
    for (let trial = 0; trial < 3; trial++) {
      const text = await inspect.repeat(() => {
        setTimeout(() => { made.push(effect(function repeatNear() { source.get(); })); }, 8);
      }, { wait: 10 });
      assert.match(text, /\ngrew after the action returned \(1\)\n {2}effects created at .*inspect-repeat-test\.js:\d+:\d+ {2}1 -> 6, grew in 5 of 5 runs\n/, String(trial));
      assert.match(text, /A callback the action started, such as a timer or a promise callback, made these after the action had settled\.\n {2}They are still the action's\./);
    }
    for (const handle of made) {
      handle.stop();
    }
  });

  it('follows promise callbacks, microtasks, immediates, and updates the action\'s writes cause', async () => {
    const source = signal(0, 'repeatFollowSource');
    const made = [];
    function leak() {
      made.push(effect(function repeatFollowed() { source.get(); }));
    }
    const open = signal(0, 'repeatFollowOpen');
    // An effect made inside an effect warns, which is the point here. The warning is not.
    const quiet = [console.error, console.warn];
    console.error = () => {};
    console.warn = () => {};
    const parent = effect(function repeatFollowParent() {
      if (open.get() > 0) {
        leak();
      }
    });
    const cases = [
      ['then', () => { Promise.resolve().then(leak); }, 'grew on every repeat'],
      ['returned then', () => sleep(1).then(leak), 'grew on every repeat'],
      ['microtask', () => { queueMicrotask(leak); }, 'grew on every repeat'],
      ['immediate', () => { setImmediate(leak); }, 'grew after the action returned'],
      ['chained then', () => { Promise.resolve().then(() => sleep(1)).then(leak); }, 'grew after the action returned'],
      ['flush', () => { open.set(open.get() + 1); }, 'grew on every repeat'],
    ];
    try {
      for (const [name, action, heading] of cases) {
        const text = await inspect.repeat(action, { wait: 5 });
        const pattern = new RegExp(`^${heading} \\(1\\)\\n {2}effects created at .*inspect-repeat-test\\.js:\\d+:\\d+ {2}1 -> 6, `);
        assert.match(section(text, heading) ?? '', pattern, name);
      }
    } finally {
      [console.error, console.warn] = quiet;
      parent.stop();
      for (const handle of made) {
        handle.stop();
      }
    }
  });

  it('follows code after an await of a timer or a resolved promise the action started', async () => {
    const source = signal(0, 'repeatAwaitSource');
    const made = [];
    function leak() {
      made.push(effect(function repeatAfterAwait() { source.get(); }));
    }
    try {
      const timer = await inspect.repeat(async () => {
        await sleep(1);
        leak();
      });
      assert.match(timer, /\ngrew on every repeat \(1\)\n {2}effects created at .*inspect-repeat-test\.js:\d+:\d+ {2}1 -> 6, about 1 per repeat/);
      const resolved = await inspect.repeat(async () => {
        await Promise.resolve();
        await null;
        leak();
      });
      assert.match(resolved, /\ngrew on every repeat \(1\)\n {2}effects created at .*inspect-repeat-test\.js:\d+:\d+ {2}1 -> 6, about 1 per repeat/);
    } finally {
      for (const handle of made) {
        handle.stop();
      }
    }
  });

  it('does not follow code after an await that other code resolves, and says so', async () => {
    const source = signal(0, 'repeatOutsideAwaitSource');
    const made = [];
    // Stands in for a network response, which a task the action did not start resolves.
    const waiting = [];
    const responder = setInterval(() => {
      for (const resolve of waiting.splice(0)) {
        resolve();
      }
    }, 2);
    try {
      const text = await inspect.repeat(async () => {
        await new Promise(resolve => { waiting.push(resolve); });
        made.push(effect(function repeatAfterResponse() { source.get(); }));
      });
      assert.match(text, /Nothing kept growing in what was counted/);
      assert.match(text, /\ncreated during the repeat by code outside the action, or by work the action started that inspect cannot follow \(6, not counted as the action's\)/);
      // The action waited for a task, so its mark did not run out while it still ran.
      assert.doesNotMatch(text, /ran past/);
    } finally {
      clearInterval(responder);
      for (const handle of made) {
        handle.stop();
      }
    }
  });

  it('says when timers the action started had not fired, so their work was not counted', async () => {
    const timers = [];
    const text = await inspect.repeat(() => {
      timers.push(setTimeout(() => {}, 5000));
    });
    for (const timer of timers) {
      clearTimeout(timer);
    }
    assert.match(text, /\n6 timers the action started, directly or from a callback it started, had not fired at the last count\.\nWhat they do after that count is not counted\.\nRaise wait\./);
    assert.match(text, /The number rose from 1 after the warm-up/);
    const data = JSON.parse(await inspect.repeat(() => { setTimeout(() => {}, 0); }, { format: 'json' }));
    assert.equal(data.pendingTimers, 0);
    const quick = await inspect.repeat(() => { setTimeout(() => {}, 0); });
    assert.doesNotMatch(quick, /had not fired at the last count/);
  });

  it('follows timers a timer of the action starts, and leaves cleared ones out', async () => {
    const chains = [];
    const text = await inspect.repeat(() => {
      const chain = { alive: true, timer: undefined };
      chains.push(chain);
      (function tick() {
        if (chain.alive) {
          chain.timer = setTimeout(tick, 2);
        }
      })();
      clearTimeout(setTimeout(() => {}, 5000));
    }, { times: 3 });
    for (const chain of chains) {
      chain.alive = false;
      clearTimeout(chain.timer);
    }
    assert.match(text, /\n4 timers the action started, directly or from a callback it started, had not fired/);
    assert.equal(globalThis.setTimeout.name, 'setTimeout');
  });

  it('points to the doc for what counts only when nothing grew, and keeps the report short', async () => {
    const text = await inspect.repeat(() => {}, { times: 2 });
    assert.equal(text, 'repeat, 2 times after 1 warm-up\n  Nothing kept growing in what was counted.\n\n'
      + 'What counts is in agent-docs/inspect/repeat.md.');
    const data = JSON.parse(await inspect.repeat(() => {}, { times: 2, format: 'json' }));
    assert.equal('counted' in data, false);
    assert.equal('notCounted' in data, false);
    assert.equal(data.ranPastTurns, 0);
    const made = [];
    const source = signal(0, 'repeatDocLineSource');
    const grown = await inspect.repeat(() => { made.push(effect(() => { source.get(); })); }, { times: 2 });
    assert.doesNotMatch(grown, /What counts is in/);
    for (const handle of made) {
      handle.stop();
    }
  });

  it('says that another runtime\'s entities are not counted', async () => {
    const list = globalThis[Symbol.for('kensington.inspect.runtimes.v1')];
    assert.ok(list !== undefined, 'the hook registers its runtime');
    const fake = { id: -1, format: 'cjs' };
    list.runtimes.push(fake);
    try {
      const text = await inspect.repeat(() => {}, { times: 2 });
      assert.match(text, /\nAnother kensington runtime \(cjs\) is loaded here with its own registry\.\nIts entities are not counted\./);
      const data = JSON.parse(await inspect.repeat(() => {}, { times: 2, format: 'json' }));
      assert.deepEqual(data.otherRuntimes, [{ format: 'cjs' }]);
    } finally {
      list.runtimes.splice(list.runtimes.indexOf(fake), 1);
    }
  });

  it('returns JSON, never moves the baseline, and explains bad input', async () => {
    const before = inspect.checkpoint();
    const data = JSON.parse(await inspect.repeat(() => {}, { times: 2, format: 'json' }));
    assert.equal(data.version, 1);
    assert.equal(data.type, 'repeat');
    assert.equal(data.failed, null);
    assert.equal(data.times, 2);
    assert.deepEqual(data.grown, []);
    assert.match(inspect({ since: before }), /^kensington inspect/);
    assert.match(await inspect.repeat('nope'), /^inspect: action must be a function\.\ninspect\.repeat\(action, \{ times, wait, format \}\)/);
  });
});

describe('inspect.repeat input', () => {
  it('returns an inspect error for each invalid option, without running the action', async () => {
    let runs = 0;
    function action() {
      runs++;
    }
    const cases = [
      [3, /^inspect: options must be an object\. Use inspect\.repeat\(action, \{ times, wait, format \}\)\.$/],
      [null, /^inspect: options must be an object\./],
      [[], /^inspect: options must be an object\./],
      [{ nope: 1 }, /^inspect: unknown option "nope"\. Use times, wait, format\.\ninspect\.repeat\(action, \{ times, wait, format \}\)/],
      [{ times: 1 }, /^inspect: times must be a whole number from 2 to 50\.\ninspect\.repeat\(/],
      [{ times: 51 }, /^inspect: times must be a whole number from 2 to 50\./],
      [{ wait: -1 }, /^inspect: wait must be a number of milliseconds from 0 to 107374182\./],
      // Its deadline, 20 times wait, would pass the longest delay a timer holds and fire at once.
      [{ wait: 2 ** 31 }, /^inspect: wait must be a number of milliseconds from 0 to 107374182\./],
      [{ wait: 107374183 }, /^inspect: wait must be a number of milliseconds from 0 to 107374182\./],
      [{ format: 'xml' }, /^inspect: unknown format "xml"\. Use one of text, json\./],
    ];
    for (const [options, expected] of cases) {
      assert.match(await inspect.repeat(action, options), expected, JSON.stringify(options));
    }
    assert.equal(runs, 0);
  });

  it('returns JSON with an error for bad input when the format is json', async () => {
    const badOption = JSON.parse(await inspect.repeat(() => {}, { times: 1, format: 'json' }));
    assert.equal(badOption.version, 1);
    assert.equal(badOption.type, 'error');
    assert.match(badOption.error, /^inspect: times must be a whole number from 2 to 50\./);
    const badAction = JSON.parse(await inspect.repeat('nope', { format: 'json' }));
    assert.equal(badAction.version, 1);
    assert.match(badAction.error, /^inspect: action must be a function\.\ninspect\.repeat\(action, \{ times, wait, format \}\)/);
  });
});

describe('inspect.repeat classification', () => {
  it('calls a count that rose after every run grown', () => {
    const result = classifyGrowth(samples([1, 2, 3, 4, 5, 6]));
    assert.equal(result.grown.length, 1);
    assert.equal(result.grown[0].perRepeat, 1);
    assert.deepEqual([result.partial, result.late], [[], []]);
  });

  it('needs at least two rises, and never a fall, for grew in some runs', () => {
    assert.deepEqual(Object.values(classifyGrowth(samples([0, 0, 1]))), [[], [], []]);
    assert.deepEqual(Object.values(classifyGrowth(samples([0, 1, 0, 1, 2]))), [[], [], []]);
    const partial = classifyGrowth(samples([0, 1, 1, 2]));
    assert.equal(partial.partial.length, 1);
    assert.deepEqual([partial.partial[0].rose, partial.partial[0].runs], [2, 3]);
  });

  it('keeps what the action\'s callbacks made after it settled apart as late', () => {
    const item = { kind: 'effect', site: 'app.js:1:1', late: true };
    const result = classifyGrowth([0, 1, 2, 3].map(count => new Map([['effect app.js:1:1 late', { item, count }]])));
    assert.deepEqual([result.grown, result.partial], [[], []]);
    assert.equal(result.late.length, 1);
    assert.equal(result.late[0].late, undefined);
    assert.deepEqual([result.late[0].first, result.late[0].last, result.late[0].rose], [0, 3, 3]);
  });
});

describe('inspect.repeat, timing', () => {
  it('stays quiet about a one-off with times: 2', async () => {
    const source = signal(0, 'repeatOnceTwo');
    const made = [];
    const text = await inspect.repeat(index => {
      if (index === 1) {
        made.push(effect(function repeatOnceTwoPanel() { source.get(); }));
      }
    }, { times: 2 });
    assert.match(text, /Nothing kept growing in what was counted/);
    for (const handle of made) {
      handle.stop();
    }
  });

  it('does not follow a polling chain started before the repeat', async () => {
    let polling = true;
    (function poll() {
      if (polling) {
        setTimeout(poll, 3);
      }
    })();
    try {
      const text = await inspect.repeat(async () => { await sleep(10); }, { times: 3 });
      assert.doesNotMatch(text, /had not fired at the last count/);
      const data = JSON.parse(await inspect.repeat(async () => { await sleep(10); }, { format: 'json' }));
      assert.equal(data.pendingTimers, 0);
      assert.equal(data.pendingFirst, 0);
    } finally {
      polling = false;
    }
    await sleep(10);
  });

  it('refuses a second repeat while one runs, and restores setTimeout after both', async () => {
    const original = globalThis.setTimeout;
    const first = inspect.repeat(async () => { await sleep(2); }, { times: 2 });
    const second = await inspect.repeat(async () => { await sleep(2); }, { times: 2 });
    assert.match(second, /^inspect: another inspect\.repeat\(\) is still running\. Await it before starting the next one/);
    const secondJson = JSON.parse(await inspect.repeat(() => {}, { format: 'json' }));
    assert.match(secondJson.error, /another inspect\.repeat\(\) is still running/);
    assert.match(await first, /^repeat, 2 times after 1 warm-up/);
    assert.equal(globalThis.setTimeout, original);
    assert.match(await inspect.repeat(() => {}, { times: 2 }), /^repeat, 2 times after 1 warm-up/);
  });

  it('gives up on an action that never settles and restores setTimeout', async () => {
    const original = globalThis.setTimeout;
    const nextTick = process.nextTick;
    const text = await inspect.repeat(() => new Promise(() => {}), { times: 2 });
    assert.equal(process.nextTick, nextTick);
    assert.match(text, /^repeat, stopped in the warm-up run\n/);
    assert.match(text, /The action had not settled after 5000 ms in the warm-up run, so the repeat gave up there and restored setTimeout\.\n {2}The limit is the larger of 5000 ms and 20 times wait, so a larger wait raises it\./);
    assert.match(text, /Not enough completed runs to compare/);
    assert.equal(globalThis.setTimeout, original);
    assert.match(await inspect.repeat(() => {}, { times: 2 }), /^repeat, 2 times after 1 warm-up/);
  });

  it('lists new entities that app arrays keep alive when gc() is exposed', () => {
    const output = runFresh(`
      import { effect, signal } from 'kensington';
      import { inspect } from 'kensington/inspect';
      const stops = [];
      const text = await inspect.repeat(() => {
        const local = signal(0);
        stops.push(effect(function heldByArray() { local.get(); }));
      });
      const data = JSON.parse(await inspect.repeat(() => {}, { times: 2, format: 'json' }));
      process.stdout.write(JSON.stringify({ text, empty: data.aliveUnseen }));
      process.exit(0);
    `, ['--expose-gc']);
    const { text, empty } = JSON.parse(output);
    assert.match(text, /Nothing kept growing in what was counted/);
    // What the warm-up made is long-lived from then on, so only the 5 later runs' signals and
    // effects are new.
    assert.match(section(text, 'alive, held by app objects'), new RegExp([
      '^alive, held by app objects inspect cannot see \\(2\\)',
      ' {2}signals with subscribers, created at \\S+:\\d+:\\d+ {2}5 new ones still alive after garbage collection',
      ' {2}effects created at \\S+:\\d+:\\d+ {2}5 new ones still alive after garbage collection',
      ' {2}Nothing inspect follows holds these, yet they survived garbage collection, so an array, a map, a closure, or another plain reference keeps them\\.',
      ' {2}That may be a cache on purpose, or a leak\\.$',
    ].join('\n')));
    assert.deepEqual(empty, []);
  });

  it('keeps nothing alive that the app let go of, so removed rows are collected and repeat blames nothing', () => {
    const output = runFresh(`
      import { JSDOM } from 'jsdom';
      const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
      for (const key of ['window', 'document', 'Node', 'Element', 'HTMLElement', 'MutationObserver', 'Text', 'Comment', 'Event']) {
        globalThis[key] ??= dom.window[key];
      }
      const { signal, applyPendingReactiveUpdates, default: Kensington } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      const t = new Kensington();
      let collected = 0;
      const registry = new FinalizationRegistry(() => { collected++; });
      const todos = signal([{ id: 1 }], 'gcTodos');
      let nextId = 2;
      function row(item) {
        const editing = signal(false, 'gcEditing:' + item.id);
        registry.register(editing, item.id);
        return t.li([
          t.span(editing.transform(on => on ? 'e' : 'n')),
          t.button({ class: 'edit', onclick: () => editing.set(on => !on) }, 'edit'),
          t.button({ class: 'remove', onclick: () => todos.set(list => list.filter(x => x.id !== item.id)) }, 'x'),
        ]);
      }
      document.body.append(t.ul({ id: 'l' }, todos.mapWithKey('id', row)).toElement());
      applyPendingReactiveUpdates();
      function addAndRemove() {
        todos.set(list => [...list, { id: nextId++ }]);
        applyPendingReactiveUpdates();
        const last = document.getElementById('l').lastElementChild;
        last.children[1].click();
        applyPendingReactiveUpdates();
        last.children[2].click();
        applyPendingReactiveUpdates();
      }
      for (let i = 0; i < 6; i++) {
        addAndRemove();
      }
      // A bound signal whose element left the page, and a signal set from plain code.
      for (let i = 0; i < 6; i++) {
        (() => {
          const bound = signal(i);
          const el = t.span(bound).toElement();
          document.body.append(el);
          applyPendingReactiveUpdates();
          el.remove();
          applyPendingReactiveUpdates();
          registry.register(bound, 'bound');
          const set = signal(i);
          set.set(i + 1);
          registry.register(set, 'set');
        })();
      }
      for (let i = 0; i < 5; i++) {
        await new Promise(resolve => { setTimeout(resolve, 20); });
        gc();
      }
      const data = JSON.parse(await inspect.repeat(addAndRemove, { times: 4, format: 'json' }));
      process.stdout.write(JSON.stringify({ collected, unseen: data.aliveUnseen }));
      process.exit(0);
    `, ['--expose-gc']);
    const { collected, unseen } = JSON.parse(output);
    assert.equal(collected, 18);
    assert.deepEqual(unseen, []);
  });
});

describe('inspect.repeat, followed callbacks', () => {
  it('follows an interval the action starts', async () => {
    const source = signal(0, 'repeatIntervalSource');
    const made = [];
    const text = await inspect.repeat(() => {
      const id = setInterval(() => {
        made.push(effect(function repeatFromInterval() { source.get(); }));
        clearInterval(id);
      }, 0);
    }, { times: 4, wait: 20 });
    assert.match(text, /\ngrew after the action returned \(1\)\n {2}effects created at .*inspect-repeat-test\.js:\d+:\d+ {2}1 -> 5, grew in 4 of 4 runs\n/);
    assert.doesNotMatch(text, /by code outside the action/);
    for (const handle of made) {
      handle.stop();
    }
  });

  it('follows promisify(setTimeout) and promisify(setImmediate)', async () => {
    const source = signal(0, 'repeatPromisifySource');
    const made = [];
    function leak() {
      made.push(effect(function repeatAfterPromisify() { source.get(); }));
    }
    const delay = promisify(setTimeout);
    const cases = [
      ['setTimeout', async () => { assert.equal(await delay(2, 'done'), 'done'); }],
      ['setTimeout in the action', async () => { await promisify(setTimeout)(2); }],
      ['setImmediate', async () => { assert.equal(await promisify(setImmediate)('done'), 'done'); }],
    ];
    try {
      for (const [name, wait] of cases) {
        const data = JSON.parse(await inspect.repeat(async () => {
          await wait();
          leak();
        }, { times: 3, format: 'json' }));
        assert.equal(data.grown.length, 1, name);
        assert.equal(data.background.count, 0, name);
        assert.equal(data.failed, null, name);
      }
    } finally {
      for (const handle of made) {
        handle.stop();
      }
    }
  });

  it('follows process.nextTick and restores it after the repeat, even when the action throws', async () => {
    const source = signal(0, 'repeatNextTickSource');
    const original = process.nextTick;
    const made = [];
    try {
      const data = JSON.parse(await inspect.repeat(() => {
        process.nextTick(() => { made.push(effect(function repeatFromNextTick() { source.get(); })); });
      }, { times: 3, format: 'json' }));
      assert.equal(data.grown.length + data.late.length, 1);
      assert.equal(data.background.count, 0);
      assert.equal(process.nextTick, original);
      const thrown = await inspect.repeat(() => { throw new Error('repeatTickBoom'); }, { times: 2 });
      assert.match(thrown, /The warm-up run threw/);
      assert.equal(process.nextTick, original);
    } finally {
      for (const handle of made) {
        handle.stop();
      }
    }
  });

  it('keeps an async action\'s mark through 40 awaits that need no task', async () => {
    const source = signal(0, 'repeatManyAwaitsSource');
    const made = [];
    async function step(depth) {
      if (depth > 0) {
        await step(depth - 1);
      }
    }
    async function loop() {
      for (let i = 0; i < 40; i++) {
        await null;
      }
    }
    try {
      for (const [name, wait] of [['loop', loop], ['nested', () => step(40)]]) {
        const data = JSON.parse(await inspect.repeat(async () => {
          await wait();
          made.push(effect(function repeatAfterAwaits() { source.get(); }));
        }, { times: 3, format: 'json' }));
        assert.equal(data.grown.length, 1, name);
        assert.equal(data.grown[0].last - data.grown[0].first, 3, name);
        assert.equal(data.background.count, 0, name);
      }
    } finally {
      for (const handle of made) {
        handle.stop();
      }
    }
  });
});

describe('inspect.repeat, report details', () => {
  it('counts only the warnings raised during the repeat', async () => {
    const quiet = [console.error, console.warn];
    console.error = () => {};
    console.warn = () => {};
    const total = signal(0, 'repeatWarnTotal');
    const input = signal(0, 'repeatWarnInput');
    const writer = effect(function repeatWarnWriter() { total.set(total.get() + input.get()); });
    try {
      for (let i = 1; i <= 5; i++) {
        input.set(i);
        applyPendingReactiveUpdates();
        await sleep(0);
      }
      const entry = inspectState.warnings.findLast(warning => (
        warning.code === 'set-in-effect' && warning.entityId === writer._inspect.id
      ));
      const before = entry.count;
      function bump() {
        input.set(input.get() + 1);
      }
      const data = JSON.parse(await inspect.repeat(bump, { times: 2, format: 'json' }));
      const reported = data.warnings.find(warning => (
        warning.code === 'set-in-effect' && warning.entityIds.includes(writer._inspect.id)
      ));
      assert.equal(reported.entity.ref, `effect#${writer._inspect.id}`);
      assert.equal(reported.entityCount, 1);
      assert.ok(before > 0);
      assert.equal(reported.count, entry.count - before);
      const text = await inspect.repeat(() => {}, { times: 2 });
      assert.doesNotMatch(text, /set-in-effect/);
    } finally {
      [console.error, console.warn] = quiet;
      writer.stop();
    }
  });

  it('reports rows a mapWithKey list keeps once, with advice for a list that grows', async () => {
    const t = new Kensington();
    const items = signal([], 'repeatRowsItems');
    const rows = items.mapWithKey('id', function repeatRow(item) { return t.li(item.name); });
    const view = effect(() => { rows.get(); });
    let next = 0;
    try {
      const text = await inspect.repeat(() => {
        next++;
        items.set([...items.get(), { id: next, name: `row ${next}` }]);
      }, { times: 4 });
      assert.match(text, /\ngrew on every repeat \(1\)\n {2}cached rows in mapWithKey .* {2}1 -> 5, about 1 per repeat\n/);
      assert.doesNotMatch(text, /row item signals/);
      assert.match(text, /The action adds rows to a mapWithKey list and never removes them from the list\./);
      assert.doesNotMatch(text, /Stop effects and clear timers/);
    } finally {
      view.stop();
    }
  });

  it('reports signals the action made that a loop still sets once nothing reads them', async () => {
    const handles = [];
    function startLoop(stopAfter) {
      const angle = signal(0, 'repeatSpinnerAngle');
      const view = effect(function repeatSpinnerView() { angle.get(); });
      let ticks = 0;
      function tick() {
        angle.set(value => value + 1);
        ticks++;
        if (ticks < stopAfter) {
          handles.push(setTimeout(tick, 2));
        }
      }
      handles.push(setTimeout(tick, 2));
      return sleep(6).then(() => { view.stop(); });
    }
    try {
      const leaking = await inspect.repeat(() => startLoop(Infinity), { times: 4, wait: 20 });
      assert.match(leaking, /\nmade by the action, read by nothing, and still being set after it settled \(1\)\n {2}signals that nothing reads, created at .*inspect-repeat-test\.js:\d+:\d+ {2}[34] still set, about \d+ times per second each\n/);
      assert.match(leaking, /Stop it where the view goes away, for example with cancelAnimationFrame\(\) or clearInterval\(\) in addDisconnectedCallback\./);
      assert.doesNotMatch(leaking, /still in memory/);
      const data = JSON.parse(await inspect.repeat(() => startLoop(Infinity), { times: 4, wait: 20, format: 'json' }));
      assert.equal(data.stillWritten.length, 1);
      assert.match(data.stillWritten[0].what, /^signals that nothing reads, created at /);
      for (const handle of handles) {
        clearTimeout(handle);
      }
      const stopped = await inspect.repeat(() => startLoop(2), { times: 4, wait: 20 });
      assert.doesNotMatch(stopped, /still being set/);
    } finally {
      for (const handle of handles) {
        clearTimeout(handle);
      }
    }
  });

  it('drops the mark of a queued run when the effect is paused', async () => {
    const source = signal(0, 'repeatPausedSource');
    const handle = effect(function repeatPaused() { source.get(); });
    const seen = [];
    try {
      await inspect.repeat(() => {
        source.set(source.get() + 1);
        seen.push(handle._inspect.scheduledMark !== undefined);
        handle.pause();
        seen.push(handle._inspect.scheduledMark === undefined);
        handle.resume();
      }, { times: 2 });
      assert.deepEqual(seen, [true, true, true, true, true, true]);
    } finally {
      handle.stop();
    }
  });
});

describe('inspect.repeat, fake clocks and marks', () => {
  it('ends a repeat whose action made a wrapped global read-only, so the next one can start', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'queueMicrotask');
    let first;
    try {
      first = await inspect.repeat(() => {
        Object.defineProperty(globalThis, 'queueMicrotask', { writable: false, configurable: true });
      }, { times: 2 });
    } finally {
      Object.defineProperty(globalThis, 'queueMicrotask', descriptor);
    }
    assert.match(first, /^repeat, 2 times after 1 warm-up/);
    assert.match(await inspect.repeat(() => {}, { times: 2 }), /^repeat, 2 times after 1 warm-up/);
  });

  it('counts what a returned thenable makes as the action\'s, from then() and the timers it starts', async () => {
    const source = signal(0, 'thenableLeakSource');
    const made = [];
    const text = await inspect.repeat(() => ({
      then(resolve) {
        made.push(effect(() => { source.get(); }));
        setTimeout(() => {
          made.push(effect(() => { source.get(); }));
          resolve();
        }, 0);
      },
    }), { times: 3 });
    for (const handle of made) {
      handle.stop();
    }
    // One effect from then() itself and one from the timer it starts, each a site of its own.
    assert.match(text, /\ngrew on every repeat \(2\)\n/);
    assert.equal(text.match(/effects created at .*inspect-repeat-test\.js:\d+:\d+ {2}1 -> 4/g)?.length, 2, text);
  });

  it('awaits a thenable whose then function shadows its own call', async () => {
    let thens = 0;
    function then(resolve) {
      thens += 1;
      resolve();
    }
    then.call = undefined;
    const text = await inspect.repeat(() => ({ then }), { times: 2 });
    assert.match(text, /^repeat, 2 times after 1 warm-up/);
    assert.equal(thens, 3);
  });

  it('reads each option once, so a getter cannot pass the check with one value and run with another', async () => {
    let reads = 0;
    const options = {
      get wait() {
        reads += 1;
        return reads === 1 ? 0 : 2 ** 31;
      },
      times: 2,
    };
    assert.match(await inspect.repeat(() => {}, options), /^repeat, 2 times after 1 warm-up/);
    assert.equal(reads, 1);
    const throwing = { get times() { throw new Error('times getter'); } };
    assert.equal(await inspect.repeat(() => {}, throwing), 'inspect: failed to read the options. times getter');
  });

  it('takes off the wrappers it had installed when its setup fails partway', async () => {
    const queue = globalThis.queueMicrotask;
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'scheduler');
    function scheduler() {
      throw new Error('scheduler getter');
    }
    Object.defineProperty(globalThis, 'scheduler', { get: scheduler, configurable: true });
    let first;
    try {
      first = await inspect.repeat(() => {}, { times: 2 });
    } finally {
      if (descriptor === undefined) {
        delete globalThis.scheduler;
      } else {
        Object.defineProperty(globalThis, 'scheduler', descriptor);
      }
    }
    assert.match(first, /scheduler getter/);
    assert.equal(globalThis.queueMicrotask, queue);
    assert.match(await inspect.repeat(() => {}, { times: 2 }), /^repeat, 2 times after 1 warm-up/);
  });

  it('finishes under a fake clock, and leaves nothing installed for the next repeat', async () => {
    const queue = globalThis.queueMicrotask;
    mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    let first;
    try {
      first = await inspect.repeat(() => {}, { times: 2 });
    } finally {
      mock.timers.reset();
    }
    assert.match(first, /^repeat, 2 times after 1 warm-up/);
    assert.equal(globalThis.queueMicrotask, queue);
    assert.match(await inspect.repeat(() => {}, { times: 2 }), /^repeat, 2 times after 1 warm-up/);
  });

  it('says the action\'s timers run on a fake clock rather than to raise wait', async () => {
    const toasts = signal(0, 'repeatFakeToasts');
    const stops = [];
    mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    let text;
    try {
      text = await inspect.repeat(() => {
        // Each toast renders an effect, and its close timer stops it.
        const handle = effect(function repeatFakeToast() { toasts.get(); });
        stops.push(handle);
        setTimeout(() => { handle.stop(); }, 200);
      }, { times: 3, wait: 300 });
    } finally {
      mock.timers.reset();
    }
    assert.match(text, /\n {2}4 timers the action started had not fired on the fake clock, so a fake clock that never advanced is the likely cause\./);
    assert.match(text, /The action's timers run on a fake clock, so they fire only if the action advances it/);
    assert.doesNotMatch(text, /Raise wait|may never stop|Something the action adds is never removed/);
    for (const handle of stops) {
      handle.stop();
    }
  });

  it('detects a fake clock installed before kensington loaded, as jest\'s fakeTimers config does', () => {
    const output = runFresh(`
      // A fake clock that only keeps its timers, installed before the app loads.
      globalThis.setTimeout = function setTimeout() { return 0; };
      globalThis.clearTimeout = function clearTimeout() {};
      const { effect, signal } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      const source = signal(0, 'earlyFakeSource');
      const data = JSON.parse(await inspect.repeat(() => {
        setTimeout(() => { source.set(1); }, 200);
      }, { times: 2, wait: 300, format: 'json' }));
      process.stdout.write(JSON.stringify({ fakeClock: data.fakeClock }));
      process.exit(0);
    `);
    assert.deepEqual(JSON.parse(output), { fakeClock: 'fake' });
  });

  it('keeps the clock of a fake installed before kensington loaded on the timer wrappers', () => {
    const output = runFresh(`
      // jest's fakeTimers config installs @sinonjs/fake-timers before any test file loads.
      // @testing-library looks for its own clock property to tell that fake timers are on.
      const clock = { tick() {} };
      for (const name of ['setTimeout', 'setInterval', 'setImmediate']) {
        const real = globalThis[name];
        globalThis[name] = function fake(...args) { return real(...args); };
        globalThis[name].clock = clock;
      }
      await import('kensington');
      await import('kensington/inspect');
      const names = ['setTimeout', 'setInterval', 'setImmediate'];
      const kept = names.map(name => Object.hasOwn(globalThis[name], 'clock'));
      process.stdout.write(JSON.stringify(kept));
      process.exit(0);
    `);
    assert.deepEqual(JSON.parse(output), [true, true, true]);
  });

  it('looks past a fake clock that also replaced node:timers before kensington loaded', () => {
    const output = runFresh(`
      import { createRequire } from 'node:module';
      const timers = createRequire(import.meta.url)('node:timers');
      // Shaped like @sinonjs/fake-timers, which keeps each real timer on its clock as _name and
      // also replaces node:timers. Its timers never fire here.
      const clock = { tick() {} };
      const real = {};
      for (const name of ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval']) {
        real[name] = globalThis[name];
        clock['_' + name] = real[name];
        const fake = function fake() { return {}; };
        fake.clock = clock;
        globalThis[name] = fake;
        timers[name] = fake;
      }
      const { effect, signal } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      const count = signal(0, 'earlySinonCount');
      const handle = effect(() => { count.get(); });
      for (let index = 0; index < 3; index++) {
        count.set(index + 1);
        await new Promise(resolve => { real.setTimeout(resolve, 5); });
      }
      const summary = JSON.parse(inspect({ format: 'json' }));
      const guard = real.setTimeout(() => { process.stdout.write('hung'); process.exit(0); }, 10000);
      const repeated = JSON.parse(await inspect.repeat(() => { count.set(count.get() + 1); }, { times: 2, format: 'json' }));
      real.clearTimeout(guard);
      handle.stop();
      process.stdout.write(JSON.stringify({ repeated: summary.repeatedInTick.length, times: repeated.times }));
      process.exit(0);
    `);
    assert.deepEqual(JSON.parse(output), { repeated: 0, times: 2 });
  });

  it('finishes a repeat when Node\'s mock.timers was enabled before kensington loaded', () => {
    const output = runFresh(`
      import { mock } from 'node:test';
      mock.timers.enable();
      const { effect, signal } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      const count = signal(0, 'earlyMockCount');
      const handle = effect(() => { count.get(); });
      const data = JSON.parse(await inspect.repeat(() => { count.set(count.get() + 1); }, { times: 2, format: 'json' }));
      handle.stop();
      mock.timers.reset();
      process.stdout.write(JSON.stringify({ times: data.times, fakeClock: data.fakeClock }));
      process.exit(0);
    `);
    assert.deepEqual(JSON.parse(output), { times: 2, fakeClock: 'fake' });
  });

  it('leaves jest mocks of the timers that were on the globals before kensington loaded unwrapped', () => {
    // jest's legacy fake timers and a jest.spyOn(global, 'setTimeout') in a setup file record each
    // call, and tests read the callback they were given.
    const output = runFresh(`
      const mocks = {};
      for (const name of ['setTimeout', 'setInterval', 'setImmediate', 'clearTimeout', 'clearInterval']) {
        const real = globalThis[name];
        const mock = function mockConstructor(...args) {
          mock.mock.calls.push(args);
          return real.apply(this, args);
        };
        mock._isMockFunction = true;
        mock.mock = { calls: [] };
        mocks[name] = mock;
        globalThis[name] = mock;
      }
      await import('kensington');
      await import('kensington/inspect');
      const same = Object.keys(mocks).every(name => globalThis[name] === mocks[name]);
      function later() {}
      clearTimeout(setTimeout(later, 1000));
      clearInterval(setInterval(later, 1000));
      setImmediate(later);
      const given = ['setTimeout', 'setInterval', 'setImmediate'].map(name => mocks[name].mock.calls.at(-1)[0] === later);
      process.stdout.write(JSON.stringify({ same, given }));
      process.exit(0);
    `);
    assert.deepEqual(JSON.parse(output), { same: true, given: [true, true, true] });
  });

  it('takes a vitest spy over a fake setTimeout as the fake clock it spies on', async () => {
    // vi.useFakeTimers() and then vi.spyOn(globalThis, 'setTimeout'). The spy carries the fake's
    // clock and says nothing about what it wraps.
    const real = globalThis.setTimeout;
    const pending = [];
    const clock = {
      tick() {},
      setTimeout(callback) {
        pending.push(callback);
        return pending.length;
      },
      clearTimeout() {},
    };
    const calls = [];
    function spy(...args) {
      calls.push(args);
      return clock.setTimeout(...args);
    }
    spy._isMockFunction = true;
    spy.getMockImplementation = () => undefined;
    spy.clock = clock;
    globalThis.setTimeout = spy;
    let data;
    try {
      data = JSON.parse(await inspect.repeat(() => {
        setTimeout(() => {}, 10);
      }, { times: 2, format: 'json' }));
    } finally {
      globalThis.setTimeout = real;
    }
    assert.equal(data.fakeClock, 'fake');
    assert.equal(calls.length, 3);
  });

  it('closes ticks and finishes a repeat on the real timers Playwright\'s page.clock keeps', () => {
    // A page has no node:timers. Playwright puts plain functions over the window's timers and keeps
    // the real ones, bound, on __pwClock.builtins. Paused, its fakes never fire.
    const output = runFresh(`
      delete process.getBuiltinModule;
      const builtins = {};
      for (const name of ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']) {
        builtins[name] = globalThis[name].bind(globalThis);
        globalThis[name] = (...args) => 0;
      }
      globalThis.__pwClock = { controller: {}, builtins };
      const { effect, signal } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      const count = signal(0, 'playwrightCount');
      const handle = effect(() => { count.get(); });
      for (let index = 0; index < 3; index++) {
        count.set(index + 1);
        await new Promise(resolve => { builtins.setTimeout(resolve, 5); });
      }
      const summary = JSON.parse(inspect({ format: 'json' }));
      const guard = builtins.setTimeout(() => { process.stdout.write('hung'); process.exit(0); }, 10000);
      const data = JSON.parse(await inspect.repeat(() => { count.set(count.get() + 1); }, { times: 2, format: 'json' }));
      builtins.clearTimeout(guard);
      handle.stop();
      process.stdout.write(JSON.stringify({ repeated: summary.repeatedInTick.length, times: data.times, fakeClock: data.fakeClock }));
      process.exit(0);
    `);
    assert.deepEqual(JSON.parse(output), { repeated: 0, times: 2, fakeClock: 'fake' });
  });

  it('ends a repeat as stopped under a paused fake clock with no real timer in reach of a page', () => {
    // A page that is not cross-origin isolated has no SharedArrayBuffer, so only a MessageChannel
    // gets past the fake clock.
    const output = runFresh(`
      delete process.getBuiltinModule;
      delete globalThis.SharedArrayBuffer;
      const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
      for (const name of ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']) {
        globalThis[name] = (...args) => 0;
      }
      globalThis.__pwClock = { controller: {} };
      const { effect, signal } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      const count = signal(0, 'pausedCount');
      const handle = effect(() => { count.get(); });
      const guard = real.setTimeout(() => { process.stdout.write('hung'); process.exit(0); }, 10000);
      const data = JSON.parse(await inspect.repeat(() => { count.set(count.get() + 1); }, { times: 2, format: 'json' }));
      real.clearTimeout(guard);
      handle.stop();
      process.stdout.write(JSON.stringify({ times: data.times, fakeClock: data.fakeClock }));
      process.exit(0);
    `);
    assert.deepEqual(JSON.parse(output), { times: 2, fakeClock: 'stopped' });
  });

  it('takes Node\'s mock.timers for a fake, and not an app\'s bound private-method timer tracker', () => {
    class TimerTracker {
      #setTimeout(callback, ...rest) {
        return nodeTimers.setTimeout(callback, ...rest);
      }

      wrapper() {
        return this.#setTimeout.bind(this);
      }
    }
    const tracker = new TimerTracker().wrapper();
    assert.equal(tracker.name, 'bound #setTimeout');
    assert.equal(isFakeTimer(tracker), false);
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      assert.equal(isFakeTimer(globalThis.setTimeout), true);
    } finally {
      mock.timers.reset();
    }
  });

  it('probes the clock without adding a call to a jest mock of setTimeout', async () => {
    // jest.spyOn(global, 'setTimeout') and jest's legacy fake timers record every call.
    const real = globalThis.setTimeout;
    const calls = [];
    function spy(...args) {
      calls.push(args);
      return real.apply(this, args);
    }
    spy._isMockFunction = true;
    spy.getMockImplementation = () => function implementation(...args) { return real.apply(this, args); };
    globalThis.setTimeout = spy;
    const source = signal(0, 'mockProbeSource');
    try {
      await inspect.repeat(() => {
        source.set(source.get() + 1);
        setTimeout(() => {}, 1);
      }, { times: 2 });
    } finally {
      globalThis.setTimeout = real;
    }
    assert.equal(calls.length, 3);
  });

  it('leaves node:timers alone during a repeat when the globals wrap a fake clock', async () => {
    const require = createRequire(import.meta.url);
    const timers = require('node:timers');
    const before = { setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval };
    const clock = { tick() {} };
    function fake() {
      return {};
    }
    fake.clock = clock;
    globalThis.setTimeout = fake;
    globalThis.setInterval = fake;
    const source = signal(0, 'fakeNodeTimersSource');
    let swapped;
    try {
      // A write, so inspect wraps the fake clock.
      source.set(1);
      await inspect.repeat(() => {
        swapped = timers.setTimeout === globalThis.setTimeout;
      }, { times: 2 });
    } finally {
      Object.assign(globalThis, before);
    }
    assert.equal(swapped, false);
  });

  it('reports no fake clock under real timers', async () => {
    const data = JSON.parse(await inspect.repeat(() => {}, { times: 2, format: 'json' }));
    assert.equal(data.fakeClock, null);
  });

  it('gives up on an action that awaits a timer when every clock is stopped, as Bun\'s fake timers do', async () => {
    // Inspect's own timers stop too, so only immediates run.
    const timers = inspectState.timers;
    inspectState.timers = { start() { return {}; }, clear() {}, soon: timers.soon };
    mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    let data;
    try {
      data = JSON.parse(await inspect.repeat(async () => {
        await new Promise(resolve => { setTimeout(resolve, 10); });
      }, { times: 2, format: 'json' }));
    } finally {
      mock.timers.reset();
      inspectState.timers = timers;
    }
    assert.equal(data.fakeClock, 'stopped');
    assert.equal(data.failed.stopped, true);
    assert.equal(data.failed.index, 0);
    assert.match(formatRepeat(data), /every timer is stopped, as Bun's fake timers or a paused Playwright page.clock stop them/);
  });

  it('ends a stuck repeat that made no progress for longer than a run may take', async () => {
    let ended = false;
    inspectState.repeatRunning = {
      progress: -1e9,
      stale: 0,
      end() {
        ended = true;
      },
    };
    assert.match(await inspect.repeat(() => {}, { times: 2 }), /^repeat, 2 times after 1 warm-up/);
    assert.equal(ended, true);
  });

  it('counts effects on a store the warm-up created lazily', async () => {
    let store;
    const made = [];
    const text = await inspect.repeat(() => {
      store ??= signal(0, 'repeatLazyStore');
      made.push(effect(function repeatOnLazyStore() { store.get(); }));
    }, { times: 3 });
    assert.match(text, /\ngrew on every repeat \(1\)\n {2}effects created at .*inspect-repeat-test\.js:\d+:\d+ {2}1 -> 4, about 1 per repeat/);
    for (const handle of made) {
      handle.stop();
    }
  });

  it('keeps the mark through awaits after a timer the action started and awaited', async () => {
    const source = signal(0, 'repeatAfterSleepSource');
    const made = [];
    async function step() {
      await null;
    }
    const data = JSON.parse(await inspect.repeat(async () => {
      await sleep(1);
      for (let i = 0; i < 20; i++) {
        await step();
      }
      made.push(effect(function repeatAfterSleepAwaits() { source.get(); }));
    }, { times: 3, wait: 5, format: 'json' }));
    assert.equal(data.grown.length, 1);
    assert.equal(data.background.count, 0);
    for (const handle of made) {
      handle.stop();
    }
  });

  it('never leaves an async action\'s mark on the code that called inspect.repeat()', async () => {
    const pending = inspect.repeat(async () => { await null; }, { times: 2 });
    assert.equal(inspectState.creationMark, undefined);
    assert.match(await pending, /^repeat, 2 times after 1 warm-up/);
  });

  it('follows timers from the node:timers object and puts the module back after', async () => {
    const timers = createRequire(import.meta.url)('node:timers');
    const before = timers.setTimeout;
    const source = signal(0, 'repeatNodeTimersSource');
    const made = [];
    const data = JSON.parse(await inspect.repeat(() => {
      timers.setTimeout(() => { made.push(effect(function repeatNodeTimer() { source.get(); })); }, 1);
    }, { times: 3, wait: 20, format: 'json' }));
    assert.equal(data.late.length, 1);
    assert.equal(data.background.count, 0);
    assert.equal(timers.setTimeout, before);
    assert.equal(nodeTimers.setTimeout, before);
    for (const handle of made) {
      handle.stop();
    }
  });

  it('says when what other code made moved in step with the runs, as a library\'s own setTimeout does', async () => {
    // A CommonJS library that took setTimeout from node:timers before the repeat began.
    const { setTimeout: libraryTimeout } = createRequire(import.meta.url)('node:timers');
    const source = signal(0, 'repeatLibraryTimerSource');
    const made = [];
    const text = await inspect.repeat(() => {
      libraryTimeout(() => { made.push(effect(function repeatViaLibrary() { source.get(); })); }, 1);
    }, { times: 3, wait: 20 });
    assert.match(text, /effects created at .*inspect-repeat-test\.js:\d+:\d+ {2}4 still alive, one made in every run\n/);
    assert.match(text, /The action may have started it through a timer or channel inspect cannot follow/);
    for (const handle of made) {
      handle.stop();
    }
  });

  it('leaves the ESM exports of every builtin alone, so a stub restored later stays restored', async () => {
    const fs = createRequire(import.meta.url)('node:fs');
    const original = fs.existsSync;
    fs.existsSync = () => 'stub';
    try {
      const source = signal(0, 'repeatBuiltinSource');
      await inspect.repeat(() => { source.set(source.get() + 1); }, { times: 2 });
    } finally {
      fs.existsSync = original;
    }
    assert.equal(existsSync('/'), true);
  });

  it('says when an async action ran past the turns its mark lasts', async () => {
    const source = signal(0, 'repeatPastTurnsSource');
    const made = [];
    const text = await inspect.repeat(async () => {
      for (let i = 0; i < 12000; i++) {
        await null;
      }
      made.push(effect(function repeatPastTurns() { source.get(); }));
    }, { times: 2 });
    assert.match(text, /\nThe action ran past 10000 microtask turns without waiting for a task\.\nWhat it made after that is listed as other code's\./);
    for (const handle of made) {
      handle.stop();
    }
  });

  it('releases a timeout cleared with clearInterval() or its close()', async () => {
    async function pendingAfter(clear) {
      let timer;
      const data = JSON.parse(await inspect.repeat(() => {
        if (timer !== undefined) {
          clear(timer);
        }
        timer = setTimeout(() => {}, 100000);
      }, { times: 3, format: 'json' }));
      clearTimeout(timer);
      return data.pendingTimers;
    }
    assert.equal(await pendingAfter(handle => clearInterval(handle)), 1);
    assert.equal(await pendingAfter(handle => handle.close()), 1);
    if (typeof Symbol.dispose === 'symbol') {
      assert.equal(await pendingAfter(handle => handle[Symbol.dispose]()), 1);
    }
  });

  it('counts once listeners on document until they fire', () => {
    const output = runFresh(`
      globalThis.document = new EventTarget();
      const { inspect } = await import('kensington/inspect');
      function add() {
        document.addEventListener('keydown', () => {}, { once: true });
      }
      const fired = await inspect.repeat(() => {
        add();
        document.dispatchEvent(new Event('keydown'));
      }, { times: 3 });
      const removed = await inspect.repeat(() => {
        const listener = () => {};
        document.addEventListener('keydown', listener, { once: true });
        document.removeEventListener('keydown', listener);
      }, { times: 3 });
      const leaky = await inspect.repeat(add, { times: 3 });
      process.stdout.write(JSON.stringify({ fired, removed, leaky }));
      process.exit(0);
    `);
    const { fired, removed, leaky } = JSON.parse(output);
    assert.match(fired, /Nothing kept growing/);
    assert.match(removed, /Nothing kept growing/);
    assert.match(section(leaky, 'grew on every repeat') ?? '', /^grew on every repeat \(1\)\n {2}document keydown added at \S+:\d+:\d+ {2}1 -> 4, about 1 per repeat\n/);
  });
});

describe('inspect.repeat, mocks and fake clocks installed or removed later', () => {
  it('leaves a node:test mock of setTimeout alone, so it records only the action\'s callbacks', async () => {
    const spy = mock.method(globalThis, 'setTimeout');
    const given = [];
    let data;
    let text;
    try {
      data = JSON.parse(await inspect.repeat(() => {
        const later = () => {};
        given.push(later);
        setTimeout(later, 1);
      }, { times: 2, wait: 10, format: 'json' }));
      text = await inspect.repeat(() => {}, { times: 2 });
    } finally {
      spy.mock.restore();
    }
    assert.deepEqual(spy.mock.calls.map(call => call.arguments[0]), given);
    assert.equal(data.timersMocked, true);
    assert.equal(data.fakeClock, null);
    assert.match(text, /\nsetTimeout, clearTimeout, or clearInterval is a test's mock or spy here\.\nThe repeat left it alone/);
  });

  it('reports an interval leak on a fake clock installed after load, and releases cleared ones', async () => {
    mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    let leaky;
    let cleared;
    try {
      leaky = JSON.parse(await inspect.repeat(() => {
        setInterval(() => {}, 1000);
        mock.timers.tick(3000);
      }, { times: 3, format: 'json' }));
      cleared = JSON.parse(await inspect.repeat(() => {
        clearInterval(setInterval(() => {}, 1000));
      }, { times: 3, format: 'json' }));
    } finally {
      mock.timers.reset();
    }
    assert.deepEqual(leaky.grown.map(item => item.what.replace(/ at .*/, '')), ['setInterval added']);
    assert.match(leaky.grown[0].what, /inspect-repeat-test\.js:\d+:\d+$/);
    assert.deepEqual(cleared.grown, []);
  });

  it('follows intervals and timer chains again once a fake clock installed before load is removed', () => {
    const output = runFresh(`
      import { mock } from 'node:test';
      mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'setImmediate'] });
      const { signal } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      mock.timers.reset();
      const chain = signal(0, 'afterResetChain');
      const handles = [];
      const data = JSON.parse(await inspect.repeat(() => {
        handles.push(setInterval(() => {}, 1000));
        function again() {
          chain.set(chain.get() + 1);
          handles.push(setTimeout(again, 5));
        }
        handles.push(setTimeout(again, 5));
      }, { times: 3, wait: 20, format: 'json' }));
      for (const handle of handles) {
        clearTimeout(handle);
      }
      process.stdout.write(JSON.stringify({ grown: data.grown.map(item => item.what.replace(/ at .*/, '')), chained: data.pendingTimers > data.pendingFirst }));
      process.exit(0);
    `);
    assert.deepEqual(JSON.parse(output), { grown: ['setInterval added'], chained: true });
  });

  it('keeps effects running once a fake clock installed before load is removed', () => {
    const output = runFresh(`
      // As sinon's clock.uninstall() or jest.useRealTimers() puts the real timers back.
      const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
      const clock = { tick() {}, _setTimeout: real.setTimeout, _clearTimeout: real.clearTimeout };
      globalThis.setTimeout = function setTimeout() { return 0; };
      globalThis.clearTimeout = function clearTimeout() {};
      globalThis.setTimeout.clock = clock;
      globalThis.clearTimeout.clock = clock;
      const { signal, effect } = await import('kensington');
      Object.assign(globalThis, real);
      const errors = [];
      console.error = message => { errors.push(String(message)); };
      const s = signal(0);
      let runs = 0;
      effect(() => { s.get(); runs++; });
      for (let i = 0; i < 600; i++) {
        await new Promise(resolve => { setTimeout(resolve, 0); });
        s.set(i + 1);
      }
      await new Promise(resolve => { setTimeout(resolve, 0); });
      process.stdout.write(JSON.stringify({ runs, errors: errors.length }));
      process.exit(0);
    `);
    assert.deepEqual(JSON.parse(output), { runs: 601, errors: 0 });
  });

  it('runs kensington\'s own timers on a fake clock installed after load, and stops once it is removed', () => {
    const output = runFresh(`
      const { connectLive } = await import('kensington/live');
      const sockets = [];
      globalThis.WebSocket = class {
        constructor() { sockets.push(this); this.readyState = 0; this.listeners = { open: [], close: [], message: [], error: [] }; }
        addEventListener(type, fn) { this.listeners[type].push(fn); }
        send() {}
        close() {}
        emit(type, event = {}) { for (const fn of this.listeners[type]) { fn(event); } }
      };
      // Shaped like @sinonjs/fake-timers, installed by a test after kensington loaded.
      const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
      const queued = [];
      const cleared = [];
      const clock = { tick() {}, _setTimeout: real.setTimeout, _clearTimeout: real.clearTimeout };
      globalThis.setTimeout = function setTimeout(callback, ms) { queued.push({ callback, ms }); return { fake: queued.length }; };
      globalThis.clearTimeout = function clearTimeout(handle) { cleared.push(handle); };
      globalThis.setTimeout.clock = clock;
      globalThis.clearTimeout.clock = clock;
      const transport = connectLive({ url: 'ws://127.0.0.1:0/x', reconnect: { initialDelay: 1000, maxDelay: 1000 } });
      sockets[0].emit('close', { code: 1006 });
      const reconnect = queued.find(entry => entry.ms === 1000);
      reconnect?.callback();
      const onFake = sockets.length;
      Object.assign(globalThis, real);
      sockets.at(-1).emit('close', { code: 1006 });
      const queuedBefore = queued.length;
      transport.close();
      await new Promise(resolve => { setTimeout(resolve, 1200); });
      process.stdout.write(JSON.stringify({ onFake, fakeAfterRemoval: queued.length - queuedBefore, reconnectedAfterClose: sockets.length - onFake }));
      process.exit(0);
    `);
    assert.deepEqual(JSON.parse(output), { onFake: 2, fakeAfterRemoval: 0, reconnectedAfterClose: 0 });
  });

  it('follows timer chains again once a load-time fake puts back a plain JavaScript timer, as jsdom\'s is', () => {
    const output = runFresh(`
      const base = globalThis.setTimeout;
      const baseClear = globalThis.clearTimeout;
      // jest-environment-jsdom's own timers are plain JavaScript over Node's.
      const plain = { setTimeout: function setTimeout(...args) { return base(...args); }, clearTimeout: function clearTimeout(handle) { return baseClear(handle); } };
      const clock = { tick() {}, _setTimeout: plain.setTimeout, _clearTimeout: plain.clearTimeout };
      globalThis.setTimeout = function setTimeout() { return 0; };
      globalThis.clearTimeout = function clearTimeout() {};
      globalThis.setTimeout.clock = clock;
      globalThis.clearTimeout.clock = clock;
      const { signal } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      Object.assign(globalThis, plain);
      const chain = signal(0, 'plainRestoredChain');
      const handles = [];
      const data = JSON.parse(await inspect.repeat(() => {
        function again() {
          chain.set(chain.get() + 1);
          handles.push(setTimeout(again, 5));
        }
        handles.push(setTimeout(again, 5));
      }, { times: 3, wait: 20, format: 'json' }));
      for (const handle of handles) {
        clearTimeout(handle);
      }
      process.stdout.write(JSON.stringify({ chained: data.pendingTimers > 0 && data.pendingTimers > data.pendingFirst }));
      process.exit(0);
    `);
    assert.deepEqual(JSON.parse(output), { chained: true });
  });

  it('leaves a sinon spy, a jasmine spy, or a testdouble.js fake on setTimeout alone', () => {
    const output = runFresh(`
      const { signal, effect } = await import('kensington');
      const s = signal(0);
      effect(() => s.get());
      const original = globalThis.setTimeout;
      const kept = [];
      function sinonLike(...args) { return original(...args); }
      sinonLike.isSinonProxy = true;
      function jasmineLike(...args) { return original(...args); }
      jasmineLike.and = {};
      jasmineLike.calls = { all() { return []; } };
      function tdLike(...args) { return original(...args); }
      tdLike.toString = () => '[test double for "setTimeout"]';
      for (const spy of [sinonLike, jasmineLike, tdLike]) {
        globalThis.setTimeout = spy;
        s.set(s.get() + 1);
        kept.push(globalThis.setTimeout === spy);
      }
      globalThis.setTimeout = original;
      process.stdout.write(JSON.stringify(kept));
      process.exit(0);
    `);
    assert.deepEqual(JSON.parse(output), [true, true, true]);
  });

  it('wraps a bound setTimeout once, and tries a global that ignores writes only once', () => {
    const output = runFresh(`
      const { signal, effect } = await import('kensington');
      const s = signal(0);
      effect(() => s.get());
      // A bound function prints as native code, but this one is inspect's wrapper underneath.
      globalThis.setTimeout = globalThis.setTimeout.bind(globalThis);
      s.set(1);
      const boundName = globalThis.setTimeout.name;
      const original = globalThis.setInterval;
      const fake = function setInterval(...args) { return original(...args); };
      let sets = 0;
      Object.defineProperty(globalThis, 'setInterval', { get: () => fake, set: () => { sets++; }, configurable: true });
      for (let i = 2; i < 5; i++) {
        s.set(i);
      }
      process.stdout.write(JSON.stringify({ boundName, sets }));
      process.exit(0);
    `);
    assert.deepEqual(JSON.parse(output), { boundName: 'bound setTimeout', sets: 1 });
  });

  it('counts intervals and listeners from code with no file at an unknown line', () => {
    const output = runFresh(`
      globalThis.document = new EventTarget();
      const { inspect } = await import('kensington/inspect');
      globalThis.handles = [];
      // As Playwright's page.evaluate() or the DevTools console runs an action.
      const action = new Function('handles.push(setInterval(() => {}, 1000)); document.addEventListener("keydown", () => {});');
      const text = await inspect.repeat(action, { times: 3 });
      for (const handle of globalThis.handles) {
        clearInterval(handle);
      }
      process.stdout.write(JSON.stringify(text));
      process.exit(0);
    `);
    const text = JSON.parse(output);
    const grown = section(text, 'grew on every repeat') ?? '';
    assert.match(grown, /^grew on every repeat \(2\)\n/);
    assert.match(grown, /\n {2}setInterval added at an unknown line {2}1 -> 4, about 1 per repeat\n/);
    assert.match(grown, /\n {2}document keydown added at an unknown line {2}1 -> 4, about 1 per repeat\n/);
  });

  it('drops a repeat\'s timer wrapper that a fake clock installed during the repeat put back after it', () => {
    const output = runFresh(`
      const { signal } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      const before = globalThis.setTimeout;
      let saved;
      // A fake clock installed during the repeat saves the repeat's wrapper, and puts it back when removed.
      await inspect.repeat(index => {
        if (index === 1) {
          saved = globalThis.setTimeout;
          globalThis.setTimeout = function fake() { return 0; };
        }
      }, { times: 2 });
      globalThis.setTimeout = saved;
      signal(0).set(1);
      process.stdout.write(JSON.stringify({ restored: globalThis.setTimeout === before }));
      process.exit(0);
    `);
    assert.deepEqual(JSON.parse(output), { restored: true });
  });

  it('counts listeners by target and line, so one added under a new event name each run piles up', () => {
    const output = runFresh(`
      globalThis.document = new EventTarget();
      const { inspect } = await import('kensington/inspect');
      const text = await inspect.repeat(index => { document.addEventListener('chat:' + index, () => {}); }, { times: 4 });
      process.stdout.write(JSON.stringify(text));
      process.exit(0);
    `);
    const text = JSON.parse(output);
    assert.match(text, /\n {2}document chat:\* added at \S+:\d+:\d+ \(chat:0, chat:1, chat:2, \.\.\.\) {2}1 -> 5, about 1 per repeat/);
    assert.match(text, /\n {2}A listener added under a new event name on every run is not removed by a removeEventListener\(\) call that uses the new name\./);
  });

  it('reports signals the action made that nothing reads and a cache keeps, after gc', () => {
    const script = `
      const { signal } = await import('kensington');
      const { inspect } = await import('kensington/inspect');
      const cache = new Map();
      // A cache keyed by a fresh object on every poll.
      function poll() {
        for (const id of [1, 2, 3]) {
          cache.set({ id }, signal(false));
        }
      }
      process.stdout.write(JSON.stringify(await inspect.repeat(poll, { times: 3 })));
      process.exit(0);
    `;
    const collected = JSON.parse(runFresh(script, ['--expose-gc']));
    assert.match(collected, /\nalive, held by app objects inspect cannot see \(1\)\n {2}signals that nothing reads, created at \S+:\d+:\d+ {2}9 new ones still alive after garbage collection/);
    assert.match(collected, /\n {2}A cache keyed by an object made fresh each time, such as a Map keyed by each poll's message objects/);
  });

  it('counts an interval from WebKit\'s page.evaluate() at an unknown line', () => {
    const output = runFresh(`
      const { inspect } = await import('kensington/inspect');
      const handles = [];
      // WebKit prints frames with no location for code that page.evaluate() runs.
      Error.prepareStackTrace = () => '@\\n@\\nevaluate@\\n@';
      const text = await inspect.repeat(() => { handles.push(setInterval(() => {}, 1000)); }, { times: 3 });
      Error.prepareStackTrace = undefined;
      for (const handle of handles) {
        clearInterval(handle);
      }
      process.stdout.write(JSON.stringify(text));
      process.exit(0);
    `);
    assert.match(section(JSON.parse(output), 'grew on every repeat') ?? '', /^grew on every repeat \(1\)\n {2}setInterval added at an unknown line {2}1 -> 4, about 1 per repeat\n/);
  });

  it('reaches the timers Playwright\'s page.clock holds, and takes another library\'s wrapper for no fake', () => {
    const output = runFresh(`
      delete process.getBuiltinModule;
      const { inspect } = await import('kensington/inspect');
      const { isFakeTimer } = await import('../../esm/lib/inspect/hook.js');
      const { signal } = await import('kensington');
      // page.clock.install() after the page loaded puts arrow functions over the clock's api.
      const timers = new Map();
      let id = 1;
      const real = { setTimeout: globalThis.setTimeout };
      globalThis.__pwClock = { controller: { _timers: timers }, builtins: { setTimeout: real.setTimeout, clearTimeout: globalThis.clearTimeout } };
      globalThis.setTimeout = (func, delay) => { timers.set(id, { func, delay }); return id++; };
      setTimeout(() => {}, 10);
      const zoneLike = function setTimeout(callback, ms) { return real.setTimeout(callback, ms); };
      const count = signal(0, 'playwrightReach');
      count.set(1);
      const wrapped = [...timers.values()].every(timer => timer.inspectTask === true);
      process.stdout.write(JSON.stringify({ wrapped, zoneLike: isFakeTimer(zoneLike), fake: isFakeTimer(globalThis.setTimeout) }));
      process.exit(0);
    `);
    assert.deepEqual(JSON.parse(output), { wrapped: true, zoneLike: false, fake: true });
  });

  it('keeps no callback of a fake clock\'s interval that a reset dropped, and still holds one that runs', () => {
    const output = runFresh(`
      import { mock } from 'node:test';
      import { signal } from 'kensington';
      import { inspect } from 'kensington/inspect';
      const state = globalThis[Symbol.for('kensington.reactive.shared-state.2.v1')].get('inspect:v1');
      const intervals = () => [...state.held].filter(entry => entry.kind === 'interval').length;
      const count = signal(0);
      let collected = 0;
      const registry = new FinalizationRegistry(() => { collected++; });
      for (let i = 0; i < 20; i++) {
        mock.timers.enable({ apis: ['setInterval'] });
        // A write lets inspect wrap the fake clock.
        count.set(i + 1);
        const captured = new Array(100).fill(i);
        registry.register(captured, i);
        setInterval(() => captured.length, 1000);
        mock.timers.reset();
      }
      count.set(0);
      for (let i = 0; i < 4; i++) {
        gc();
        await new Promise(resolve => setImmediate(resolve));
      }
      inspect();
      const afterReset = intervals();
      mock.timers.enable({ apis: ['setInterval'] });
      count.set(1);
      const running = setInterval(() => {}, 1000);
      gc();
      await new Promise(resolve => setImmediate(resolve));
      inspect();
      const whileRunning = intervals();
      clearInterval(running);
      mock.timers.reset();
      process.stdout.write(JSON.stringify({ collected, afterReset, whileRunning }));
      process.exit(0);
    `, ['--expose-gc']);
    assert.deepEqual(JSON.parse(output), { collected: 20, afterReset: 0, whileRunning: 1 });
  });

  it('keeps no cancelled timer alive through another timer of the repeat', () => {
    const output = runFresh(`
      import { inspect } from 'kensington/inspect';
      let collected = 0;
      const registry = new FinalizationRegistry(() => { collected++; });
      let kept;
      async function run() {
        const made = [];
        await inspect.repeat(() => {
          if (made.length < 3) {
            made.push(setTimeout(() => {}, 1e6));
          }
        }, { times: 2 });
        for (const timer of made) {
          clearTimeout(timer);
        }
        for (const timer of made.slice(1)) {
          registry.register(timer, 0);
        }
        kept = made[0];
      }
      await run();
      for (let i = 0; i < 4; i++) {
        gc();
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      process.stdout.write(JSON.stringify({ collected, kept: kept !== undefined }));
      process.exit(0);
    `, ['--expose-gc']);
    assert.deepEqual(JSON.parse(output), { collected: 2, kept: true });
  });

  it('counts a timeout that reschedules itself with refresh() as pending until it is cleared', async () => {
    const handles = [];
    const data = JSON.parse(await inspect.repeat(() => {
      handles.push(setTimeout(function tick() { this.refresh(); }, 1));
    }, { times: 2, format: 'json' }));
    for (const handle of handles) {
      clearTimeout(handle);
    }
    assert.equal(data.pendingTimers, 3);
    const cleared = JSON.parse(await inspect.repeat(() => {
      setTimeout(function tick() {
        this.refresh();
        clearTimeout(this);
      }, 1);
    }, { times: 2, format: 'json' }));
    assert.equal(cleared.pendingTimers, 0);
  });

  it('counts no timeout cleared in its own callback before it is refreshed', async () => {
    const data = JSON.parse(await inspect.repeat(() => {
      setTimeout(function tick() {
        clearTimeout(this);
        this.refresh();
      }, 1);
    }, { times: 2, format: 'json' }));
    assert.equal(data.pendingTimers, 0);
  });

  it('counts no timeout cleared by its numeric id in its own callback before it is refreshed', async () => {
    const data = JSON.parse(await inspect.repeat(() => {
      setTimeout(function tick() {
        clearTimeout(Number(this));
        this.refresh();
      }, 1);
    }, { times: 2, format: 'json' }));
    assert.equal(data.pendingTimers, 0);
  });

  it('keeps no timeout alive that was cleared by its numeric id and refreshed', () => {
    const output = runFresh(`
      import { inspect } from 'kensington/inspect';
      let collected = 0;
      const registry = new FinalizationRegistry(() => { collected++; });
      let pending;
      async function run() {
        const data = JSON.parse(await inspect.repeat(async () => {
          const fired = [];
          for (let i = 0; i < 100; i++) {
            fired.push(new Promise(resolve => {
              const handle = setTimeout(function tick() {
                clearTimeout(Number(this));
                this.refresh();
                resolve();
              }, 1);
              registry.register(handle, i);
            }));
          }
          await Promise.all(fired);
        }, { times: 2, format: 'json' }));
        pending = data.pendingTimers;
      }
      await run();
      for (let i = 0; i < 4; i++) {
        gc();
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      process.stdout.write(JSON.stringify({ collected, pending }));
      process.exit(0);
    `, ['--expose-gc']);
    assert.deepEqual(JSON.parse(output), { collected: 300, pending: 0 });
  });

  it('counts no timeout that fired and was then cleared and refreshed', async () => {
    const data = JSON.parse(await inspect.repeat(async () => {
      const handle = setTimeout(() => {}, 1);
      await new Promise(resolve => {
        setTimeout(resolve, 5);
      });
      clearTimeout(handle);
      handle.refresh();
    }, { times: 2, format: 'json' }));
    assert.equal(data.pendingTimers, 0);
  });

  it('lets go of a Node interval stopped through Symbol.dispose or node:timers', () => {
    const output = runFresh(`
      import timers from 'node:timers';
      import { inspect } from 'kensington/inspect';
      const state = globalThis[Symbol.for('kensington.reactive.shared-state.2.v1')].get('inspect:v1');
      const intervals = () => [...state.held].filter(entry => entry.kind === 'interval').length;
      for (let i = 0; i < 100; i++) {
        const handle = setInterval(() => {}, 1e6);
        if (i % 2 === 0) {
          handle[Symbol.dispose]();
        } else {
          timers.clearInterval(handle);
        }
      }
      inspect();
      const stopped = intervals();
      const running = setInterval(() => {}, 1e6);
      inspect();
      const active = intervals();
      clearInterval(running);
      process.stdout.write(JSON.stringify({ stopped, active }));
      process.exit(0);
    `, ['--expose-gc']);
    assert.deepEqual(JSON.parse(output), { stopped: 0, active: 1 });
  });

  it('keeps no async action alive through the marks of what it made', () => {
    const output = runFresh(`
      import { signal } from 'kensington';
      import { inspect } from 'kensington/inspect';
      const store = [];
      let collected = 0;
      const registry = new FinalizationRegistry(() => { collected++; });
      for (let round = 0; round < 3; round++) {
        await (async () => {
          const captured = new Uint8Array(1024);
          registry.register(captured, round);
          await inspect.repeat(async () => {
            captured[0]++;
            store.push(signal(0));
            await null;
          }, { times: 2 });
        })();
      }
      for (let i = 0; i < 4; i++) {
        gc();
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      process.stdout.write(JSON.stringify({ collected, kept: store.length }));
      process.exit(0);
    `, ['--expose-gc']);
    assert.deepEqual(JSON.parse(output), { collected: 3, kept: 9 });
  });

  it('wraps queueMicrotask and process.nextTick once, though a spy put over them in a repeat is restored', () => {
    const output = runFresh(`
      import { inspect } from 'kensington/inspect';
      Error.stackTraceLimit = 200;
      function frames(fn) {
        try {
          fn();
          return -1;
        } catch (err) {
          return err.stack.split('\\n').filter(line => line.trim().startsWith('at ')).length;
        }
      }
      const depth = () => [frames(() => queueMicrotask(1)), frames(() => process.nextTick(1))];
      const before = depth();
      for (let i = 0; i < 10; i++) {
        const saved = [globalThis.queueMicrotask, process.nextTick];
        await inspect.repeat(() => {
          if (globalThis.queueMicrotask === saved[0]) {
            globalThis.queueMicrotask = function spy(...args) { return saved[0].apply(this, args); };
            process.nextTick = function spy(...args) { return saved[1].apply(this, args); };
          }
        }, { times: 2 });
        [globalThis.queueMicrotask, process.nextTick] = saved;
      }
      const after = depth();
      process.stdout.write(JSON.stringify(after.map((count, index) => count - before[index])));
      process.exit(0);
    `);
    // The last repeat's wrapper stays until the next repeat takes it off, so one layer at most.
    assert.ok(JSON.parse(output).every(extra => extra <= 1), output);
  });
});
