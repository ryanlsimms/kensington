// Helpers shared by the inspect tests in tests/esm/inspect-*-test.js.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { applyPendingReactiveUpdates, effect } from 'kensington';
import { inspect } from 'kensington/inspect';
import { _clearTransport, connectLive } from 'kensington/live';

import { decode, encode, MSG_SET, MSG_SET_FAIL } from '../../../esm/live/protocol.js';

// The tests/esm folder, where `kensington` resolves through the local node_modules link.
const cwd = fileURLToPath(new URL('..', import.meta.url));

// Effect errors are rethrown on a microtask so one failing effect cannot block the rest.
// Capture them without changing when the microtasks execute, so the test runner does not see them.
export async function captureAsyncErrors(fn) {
  const errors = [];
  const original = globalThis.queueMicrotask;
  globalThis.queueMicrotask = task => original(() => {
    try {
      task();
    } catch (err) {
      errors.push(err);
    }
  });
  try {
    fn();
    await Promise.resolve();
  } finally {
    globalThis.queueMicrotask = original;
  }
  return errors;
}

// The first line of text that passes test, with the lines indented under it, as one string. A
// summary row puts each further sentence of its finding on a line of its own.
export function rowWith(text, test) {
  const lines = text.split('\n');
  const index = lines.findIndex(test);
  if (index === -1) {
    return undefined;
  }
  const indent = lines[index].length - lines[index].trimStart().length;
  const row = [lines[index]];
  for (const line of lines.slice(index + 1)) {
    if (line.trim() === '' || line.length - line.trimStart().length <= indent) {
      break;
    }
    row.push(line);
  }
  return row.join('\n');
}

export function nextTask() {
  return new Promise(resolve => { setTimeout(resolve, 5); });
}

// Runtime warnings also go to the console. Keep the test output readable.
export function muted(fn) {
  const { error, warn } = console;
  console.error = () => {};
  console.warn = () => {};
  try {
    return fn();
  } finally {
    console.error = error;
    console.warn = warn;
  }
}

const watched = [];

// Creates an effect that stopWatched() stops. An effect made here has this file as its source,
// so a test that asserts on an effect's source line creates the effect itself.
export function watch(fn) {
  const handle = effect(fn);
  watched.push(handle);
  return handle;
}

// Pass to afterEach in a describe that uses watch().
export function stopWatched() {
  for (const handle of watched.splice(0)) {
    handle.stop();
  }
  applyPendingReactiveUpdates();
}

export function summaryData(options = {}) {
  const data = JSON.parse(inspect({ ...options, format: 'json' }));
  assert.equal(data.error, undefined, data.error);
  return data;
}

export function labels(items) {
  return items.map(item => item.label);
}

// A fresh Node process with inspect on, for findings about the first summary or that need globals
// set before kensington loads. `flags` go to Node, such as --expose-gc.
export function runFresh(script, flags = []) {
  const env = { ...process.env, KENSINGTON_INSPECT: '1' };
  delete env.NODE_TEST_CONTEXT;
  // Callers parse stdout, so a runner that forces color must not color it.
  delete env.FORCE_COLOR;
  const args = [...flags, '--input-type=module', '-e', script];
  const result = spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

export function installFakeWebSocket() {
  const sockets = [];
  globalThis.WebSocket = class FakeWebSocket {
    constructor() {
      sockets.push(this);
      this.readyState = 0;
      this.sent = [];
      this.listeners = { open: [], close: [], message: [], error: [] };
    }

    addEventListener(type, fn) {
      this.listeners[type].push(fn);
    }

    send(raw) {
      this.sent.push(decode(raw));
    }

    close() {}

    emit(type, event = {}) {
      for (const fn of this.listeners[type]) {
        fn(event);
      }
    }
  };
  return sockets;
}

// Connects a live transport to a fake socket, runs the scenario, and always cleans up.
export async function withLive(fn) {
  const original = globalThis.WebSocket;
  const sockets = installFakeWebSocket();
  const handles = [];
  function connect() {
    const transport = connectLive({ url: 'ws://127.0.0.1:0/__kensington/live' });
    sockets[0].readyState = 1;
    sockets[0].emit('open');
    return transport;
  }
  let transport;
  try {
    await fn({ sockets, handles, connect: () => { transport = connect(); return transport; } });
  } finally {
    for (const handle of handles) {
      handle.stop();
    }
    transport?.close();
    _clearTransport();
    globalThis.WebSocket = original;
  }
}

// Plays the server refusing the write the app sent for `name`.
export function reject(transport, sockets, name, reason) {
  const sent = sockets[0].sent.find(message => message.type === MSG_SET && message.name === name);
  assert.ok(sent, 'the write was sent');
  const message = { type: MSG_SET_FAIL, opId: sent.opId, name, reason, value: null, hasValue: true, lamport: 2 };
  transport.handleMessage(encode(message));
}
