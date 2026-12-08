import {
  inNodeProcess,
  inspectClearTimeout,
  inspectState,
  inspectTimeout,
  isFakeTimer,
  isLocalHost,
  runtimeFormat,
  warn,
} from './hook.js';
import {
  BRIDGE_BASE,
  DETAIL_OPTIONS,
  GLOBAL_NAME,
  inspectFailure,
  LIST_OPTIONS,
  QUERY_OPTIONS,
  WARNING_PREFIX,
  WHY_OPTIONS,
} from './shared.js';

// Client side of the kensington-inspect bridge. While inspect is active a browser page opens a
// WebSocket to the bridge, and a Node process a Server-Sent Events stream. The bridge sends a
// request for each curl, this side runs inspect() locally, and the result goes back in a POST. A
// page uses a WebSocket because Playwright does not count one as network activity, so a page
// with inspect on still reaches 'networkidle'. An open EventSource stream never lets it.
//
// If the bridge is not running the client keeps trying, because the page or process is
// usually started before the agent starts the bridge. A Node process tries quickly three times
// and then every 30 seconds. A browser logs every failed attempt to its console and cannot be
// told not to. A page tries when it loads, again 2 seconds later, and then every 10 seconds, so a
// bridge started after the page is found within seconds and the console gets a few lines a
// minute. After the first failure it logs one note saying the refused connection is inspect's.
// A page whose bridge went away tries again after a second first.

// The waits between a Node process's attempts, and between a page's. The last wait repeats.
const RETRY_DELAYS_MS = [1000, 2000, 5000, 30000];
const BROWSER_RETRY_MS = [2000, 10000];
// The wait before a page tries again after its bridge went away, and before a Node process checks
// again whether a fake clock still replaces node:timers.
const RECONNECT_MS = 1000;

// A plain options object whose keys are all in the list.
function isOptions(value, names) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  return Object.keys(value).every(key => names.includes(key));
}

function isIdOrString(value) {
  return typeof value === 'number' || typeof value === 'string';
}

// Over the bridge a target is an id, a label, or a selector, never an object.
function isSafeArguments(call, args) {
  if (!Array.isArray(args)) {
    return false;
  }
  const [first, second] = args;
  if (call === 'checkpoint') {
    return args.length === 0;
  }
  if (call === 'why') {
    return isIdOrString(first) && (args.length === 1 || (args.length === 2 && isOptions(second, WHY_OPTIONS)));
  }
  if (call !== 'inspect') {
    return false;
  }
  if (args.length === 2) {
    return isIdOrString(first) && isOptions(second, typeof first === 'string' ? QUERY_OPTIONS : DETAIL_OPTIONS);
  }
  return args.length === 0 || (args.length === 1 && (isIdOrString(first) || isOptions(first, LIST_OPTIONS)));
}

// Calls the in-page function the bridge route names and keeps its status with the report.
function answer(calls, call, args) {
  if (!isSafeArguments(call, args)) {
    return inspectFailure('inspect: the bridge sent arguments this client does not accept.');
  }
  const result = calls[call](...args);
  if (result === null) {
    return inspectFailure('inspect: failed to create the checkpoint.', 500);
  }
  return typeof result === 'string' ? { text: result, status: 200 } : result;
}

// One request event from the bridge, already parsed from JSON, with an id, the function to call,
// and its arguments. A message with no id is ignored.
function answerRequest(calls, message, reply) {
  if (typeof message?.id === 'string') {
    reply(message.id, answer(calls, message.call, message.args));
  }
}

function retryDelay(attempt) {
  return RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)];
}

function startBrowserClient(calls) {
  const origin = `http://127.0.0.1:${inspectState.port}`;
  // Set while the socket is open. A bridge that was restarted is tried again after a second.
  let opened = false;
  let failures = 0;

  function reply(id, result) {
    // text/plain keeps this a simple cross-origin request, so no preflight is needed. The url
    // and title go along so /tabs stays current after a single-page app navigates.
    fetch(`${origin}${BRIDGE_BASE}/reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ id, ...result, url: location.href, title: document.title }),
    }).catch(() => {});
  }

  function connect() {
    function retry() {
      const delay = opened ? RECONNECT_MS : BROWSER_RETRY_MS[Math.min(failures, BROWSER_RETRY_MS.length - 1)];
      if (!opened && failures === 0) {
        console.info(`${WARNING_PREFIX} the refused connection to 127.0.0.1:${inspectState.port} is inspect looking for `
          + `npx kensington-inspect. It is harmless and repeats every ${BROWSER_RETRY_MS.at(-1) / 1000} seconds until the bridge `
          + 'runs.');
      }
      failures = opened ? 0 : failures + 1;
      opened = false;
      // Inspect's own timer, so a repeat never counts it as the app's and a fake clock never holds it.
      inspectTimeout(connect, delay);
    }

    const params = new URLSearchParams({ url: location.href, title: document.title });
    let socket;
    try {
      socket = new WebSocket(`ws://127.0.0.1:${inspectState.port}${BRIDGE_BASE}/events?${params}`);
    } catch {
      retry();
      return;
    }
    socket.addEventListener('open', () => { opened = true; });
    socket.addEventListener('message', event => {
      try {
        const message = JSON.parse(event.data);
        if (message?.event === 'request') {
          answerRequest(calls, message, reply);
        }
      } catch {
        // A message that is not JSON is ignored.
      }
    });
    // A refused connection fires error and then close, so the next attempt is scheduled once.
    socket.addEventListener('close', retry);
  }

  connect();
}

// Splits a Server-Sent Events buffer into complete messages and the unfinished rest.
function takeEvents(buffer) {
  const events = [];
  let rest = buffer;
  let end = rest.indexOf('\n\n');
  while (end !== -1) {
    const block = rest.slice(0, end);
    rest = rest.slice(end + 2);
    end = rest.indexOf('\n\n');
    const name = /^event: (.*)$/m.exec(block)?.[1];
    const data = /^data: (.*)$/m.exec(block)?.[1];
    if (name !== undefined && data !== undefined) {
      events.push({ name, data });
    }
  }
  return { events, rest };
}

// How often a Node process checks whether its title changed, for example to the next test file.
const TITLE_CHECK_MS = 500;

function baseName(path) {
  return typeof path === 'string' && path !== '' ? path.split(/[\\/]/).pop() : undefined;
}

// The test file a jest or vitest worker runs now, where the runner says so.
function testFile() {
  try {
    return baseName(globalThis.expect?.getState?.()?.testPath) ?? baseName(globalThis.__vitest_worker__?.filepath);
  } catch {
    return undefined;
  }
}

// How /tabs names this process. One process can hold an ESM and a CommonJS runtime, and a test
// runner can run several files in worker threads of one process, so the url names the thread
// and the format, and the title names the test file and worker where a runner says so.
function nodeTab(process) {
  let thread = 0;
  try {
    thread = process.getBuiltinModule('node:worker_threads')?.threadId ?? 0;
  } catch {
    // No worker threads here.
  }
  const format = runtimeFormat();
  const url = `node://${process.pid}${thread > 0 ? `/thread-${thread}` : ''}/${format}`;
  const details = [];
  if (process.env?.JEST_WORKER_ID !== undefined) {
    details.push(`jest worker ${process.env.JEST_WORKER_ID}`);
  } else if (process.env?.VITEST_WORKER_ID !== undefined) {
    details.push(`vitest worker ${process.env.VITEST_WORKER_ID}`);
  }
  details.push(format);
  const name = testFile() ?? baseName(process.argv?.[1]) ?? 'node';
  return { url, title: `${name} (${details.join(', ')})` };
}

// Makes this the one client for its process, thread, and format, and stops the one before it. A
// test runner such as jest loads a new runtime for each test file in one process. A finished
// file's client would otherwise keep retrying a bridge that is not running, which keeps that
// file's whole environment in memory, and would take the tab from the file running now once the
// bridge starts. The slot is on the node:http module object, which every runtime in this thread
// shares, where jest gives each test file a process object of its own. It holds only the newest
// client's stop function, under a registry symbol, so nothing from an older file's environment
// stays reachable from it.
function claimClientSlot(shared, url, stop) {
  try {
    const key = Symbol.for(`kensington.inspect.bridge-client.v1 ${url}`);
    const previous = shared[key];
    Object.defineProperty(shared, key, { value: stop, configurable: true, writable: true });
    if (typeof previous === 'function' && previous !== stop) {
      previous();
    }
  } catch {
    // Without the slot each runtime keeps its own client.
  }
}

// A fake clock that replaced node:timers, as @sinonjs/fake-timers does when installed before
// kensington loaded, also gets the timers Node's sockets clear, and warns about each one it did not
// make. The client does not connect while such a clock is installed and tries again later.
function nodeTimersFaked(process) {
  try {
    const timers = process.getBuiltinModule('node:timers');
    return isFakeTimer(timers?.setTimeout) || isFakeTimer(timers?.clearTimeout);
  } catch {
    return false;
  }
}

// Node has no EventSource. This uses node:http, taken from process.getBuiltinModule so that
// no bundler sees an import of a Node-only module. Sockets and timers are unref'd, so a
// script or test run that finishes is never kept alive by waiting for a bridge.
function startNodeClient(calls) {
  const { process } = globalThis;
  const http = process.getBuiltinModule?.('node:http');
  if (http === undefined) {
    return;
  }
  const { port } = inspectState;
  let attempt = 0;
  // The bridge replaced this connection with a newer one from the same process, thread, and
  // format, or a newer runtime in this process took the slot, such as the next test file jest
  // runs in band. It does not connect again.
  let replaced = false;
  let retry;
  let current;
  function stopClient() {
    replaced = true;
    inspectClearTimeout(retry);
    current?.destroy();
  }
  claimClientSlot(http, nodeTab(process).url, stopClient);

  function post(path, body) {
    // agent: false gives each request a connection of its own, so the app's settings for the
    // global agent, such as maxSockets, never queue a reply behind the event stream.
    const req = http.request({
      host: '127.0.0.1',
      port,
      agent: false,
      path: `${BRIDGE_BASE}/${path}`,
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
    }, res => { res.resume(); });
    req.on('error', () => {});
    req.on('socket', socket => { socket.unref(); });
    req.end(JSON.stringify(body));
  }

  function reply(id, result) {
    // The title goes along so /tabs names the test file running now.
    post('reply', { id, ...result, ...nodeTab(process) });
  }

  // A test runner that runs several files in one worker, such as vitest with --no-isolate, moves
  // on to the next file without connecting again, so the title is sent whenever it changes. The
  // check stops when the connection does.
  function watchTitle(stream, sent) {
    let last = sent;
    function check() {
      if (stream.closed || replaced) {
        return;
      }
      try {
        const tab = nodeTab(process);
        if (tab.title !== last) {
          last = tab.title;
          post('title', tab);
        }
      } catch {
        // The title only names the tab.
      }
      inspectTimeout(check, TITLE_CHECK_MS)?.unref?.();
    }
    inspectTimeout(check, TITLE_CHECK_MS)?.unref?.();
  }

  function connect() {
    // Inspect's own timer, so a repeat never counts it as the app's and a fake clock never holds it.
    function retryIn(ms) {
      retry = inspectTimeout(connect, ms);
      retry?.unref?.();
    }
    let scheduled = false;
    function schedule() {
      if (scheduled || replaced) {
        return;
      }
      scheduled = true;
      const delay = retryDelay(attempt);
      attempt++;
      retryIn(delay);
    }
    if (replaced) {
      return;
    }
    // Checked again soon, without counting as a failed attempt, so the client connects within a
    // second of the fake clock being removed.
    if (nodeTimersFaked(process)) {
      retryIn(RECONNECT_MS);
      return;
    }
    const tab = nodeTab(process);
    const params = new URLSearchParams(tab);
    const req = http.get({
      host: '127.0.0.1',
      port,
      agent: false,
      path: `${BRIDGE_BASE}/events?${params}`,
      headers: { Accept: 'text/event-stream' },
    }, res => {
      if (res.statusCode !== 200) {
        res.resume();
        schedule();
        return;
      }
      attempt = 0;
      const stream = { closed: false };
      function streamClosed() {
        stream.closed = true;
        schedule();
      }
      watchTitle(stream, tab.title);
      res.setEncoding('utf8');
      let buffer = '';
      res.on('data', chunk => {
        const taken = takeEvents(buffer + chunk);
        buffer = taken.rest;
        for (const event of taken.events) {
          try {
            if (event.name === 'request') {
              answerRequest(calls, JSON.parse(event.data), reply);
            } else if (event.name === 'replaced') {
              replaced = true;
            }
          } catch {
            // A request that is not JSON, or fails here, must never take down the process it inspects.
          }
        }
      });
      res.on('end', streamClosed);
      res.on('error', streamClosed);
    });
    current = req;
    req.on('socket', socket => { socket.unref(); });
    req.on('error', schedule);
  }

  connect();
}

/**
 * Connects this page or process to the bridge and keeps it connected. Does nothing when
 * inspect is off, when a connection was already started by another copy of the runtime in
 * the same page or process, or where neither a browser's WebSocket nor node:http is available.
 * @param {{ inspect: Function, why: Function, checkpoint: () => string | null }} calls
 * @returns {void}
 */
export function startBridgeClient(calls) {
  if (!inspectState.active || inspectState.bridgeStarted === true) {
    return;
  }
  // A browser is told apart from Node with a DOM such as jsdom by EventSource, which those lack,
  // though the page itself connects through a WebSocket.
  if (typeof EventSource !== 'undefined' && typeof WebSocket !== 'undefined' && typeof document !== 'undefined') {
    inspectState.bridgeStarted = true;
    // The bridge refuses pages from any other host, so trying would only fill the console with
    // refused connections. inspect() in the page still works.
    if (!isLocalHost()) {
      warn(
        `${WARNING_PREFIX} inspect is on, but this page is not on a local host, so it does not connect to `
        + `kensington-inspect. Call ${GLOBAL_NAME}() in the page instead.`,
      );
      return;
    }
    startBrowserClient(calls);
  } else if (inNodeProcess()) {
    // A Node process connects as a process, also with a DOM such as happy-dom or jsdom as globals,
    // which have no EventSource.
    inspectState.bridgeStarted = true;
    startNodeClient(calls);
  }
}
