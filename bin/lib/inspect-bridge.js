import { randomInt, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';

import {
  ACTIVE_PARAM,
  ALLOW_FLAG,
  BRIDGE_BASE,
  DEFAULT_BRIDGE_PORT,
  DETAIL_OPTIONS,
  expiredCheckpoint,
  FORMATS,
  inspectCombinationProblem,
  isLocalHostName,
  jsonError,
  LIMIT_PROBLEM,
  LOOPBACK_NAMES,
  MAX_WHY_MATCHES,
  oneOfProblem,
  PORT_PARAM,
  QUERY_OPTIONS,
  unknownOptions,
  WHY_LIMIT_PROBLEM,
} from '../../esm/lib/inspect/shared.js';
import { acceptWebSocket, refuseUpgrade } from './inspect-websocket.js';
import { createSourceMapper } from './source-maps.js';

// Server side of the kensington-inspect bridge. A browser page that has inspect active opens a
// WebSocket here, and a Node process a Server-Sent Events stream, to hear requests. Each answers
// by posting results back. An agent in a terminal asks questions over plain HTTP. Only node:http
// and node:crypto are used, so the bridge needs no dependencies.

const DEFAULT_TIMEOUT_MS = 5000;
const KEEPALIVE_MS = 15000;
const MAX_BODY_BYTES = 16 * 1024 * 1024;
const TAB_ID = /^t\d+$/;
// Listing options that the bridge passes on as they are. limit is checked and passed as a number.
const LISTING_PARAMS = ['kind', 'sort', 'limit', 'group', 'selector', 'format', 'since'];
// The query parameters each relayed route accepts, in the order its error text lists them. Each of
// these routes calls the in-page function of the same name. /tabs is answered by the bridge itself.
const ROUTE_PARAMS = {
  '/inspect': ['tab', 'id', 'query', ...LISTING_PARAMS],
  '/why': ['tab', 'id', 'target', 'limit', 'since'],
  '/checkpoint': ['tab'],
};
const WHOLE_NUMBER = /^\d+$/;

// The text for a since that names no checkpoint, as the page words it, with the route to call.
const EXPIRED_CHECKPOINT = expiredCheckpoint('/checkpoint');

const NO_TABS_TEXT = `No tabs connected. Open the page with ?${ACTIVE_PARAM}=1 in the URL, or ask the user to reload it. A tab disappears when its page closes.
A page connects within about 10 seconds, and a Node process within 30 seconds.
The page must load kensington/inspect, or dist/kensington-inspect.js beside a dist build. Turning inspect on in the URL is not enough.
A Node process connects when it starts with KENSINGTON_INSPECT=1 and imports kensington/inspect.
For a bridge on another port, open the page with &${PORT_PARAM}=N, or set KENSINGTON_INSPECT_PORT=N for a Node process.
A page that runs only the slim build cannot be inspected. Load dist/kensington.js instead of kensington.slim.js.
Only pages on a local host connect. That is localhost, 127.0.0.1, [::1], or a name ending in .localhost or .test.
A page on any other host, even one allowed with ${ALLOW_FLAG}, answers only ${ACTIVE_PARAM}() in the page.`;

function hostnameOf(value) {
  try {
    return new URL(value).hostname;
  } catch {
    return null;
  }
}

// Fetch metadata a browser sends with each request. A request without it, such as one from curl or
// a Node process, is not refused for that.
const ALLOWED_FETCH_SITES = ['none', 'same-origin'];
const REFUSED_FETCH_MODES = ['no-cors'];

// The Host header guards against DNS rebinding. The Origin header keeps a public website
// from driving the bridge through the user's browser. A browser leaves Origin out of a GET that an
// image, a script, or a link on another site makes, so then the fetch metadata decides. A request
// the user made, such as typing the address, passes, and one another site made does not.
function isAllowedRequest(req) {
  const hostName = hostnameOf(`http://${req.headers.host ?? ''}`);
  if (hostName === null || !LOOPBACK_NAMES.includes(hostName)) {
    return false;
  }
  const { origin } = req.headers;
  if (origin !== undefined) {
    // An origin of the string "null" parses to no hostname, so it is refused. isLocalHostName is
    // the rule the hook uses to decide whether a page may activate inspect from its URL, so the
    // bridge accepts exactly the pages that can activate.
    return isLocalHostName(hostnameOf(origin));
  }
  const site = req.headers['sec-fetch-site'];
  const mode = req.headers['sec-fetch-mode'];
  if (site !== undefined && !ALLOWED_FETCH_SITES.includes(site)) {
    return false;
  }
  return mode === undefined || !REFUSED_FETCH_MODES.includes(mode);
}

// The request target as a URL, or null when it does not parse, such as //[ which a page on any
// site can send.
function requestUrl(req) {
  try {
    return new URL(req.url ?? '/', 'http://127.0.0.1');
  } catch {
    return null;
  }
}

function corsHeaders(req) {
  const { origin } = req.headers;
  if (origin === undefined || !isLocalHostName(hostnameOf(origin))) {
    return {};
  }
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Private-Network': 'true',
    Vary: 'Origin',
  };
}

function sendText(req, res, status, text, options = {}) {
  const { type = 'text/plain', headers: extra = {} } = options;
  const headers = {
    'Content-Type': `${type}; charset=utf-8`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...corsHeaders(req),
    ...extra,
  };
  res.writeHead(status, headers);
  res.end(`${text}\n`);
}

function wantsJson(req, url) {
  return req.method === 'GET' && url?.pathname === '/inspect' && url.searchParams.get('format') === 'json';
}

function sendError(req, res, status, message, json, options = {}) {
  const type = json ? 'application/json' : 'text/plain';
  sendText(req, res, status, json ? jsonError(message) : message, { ...options, type });
}

// Resolves with { text }, or with { tooLarge, head } once the body passes MAX_BODY_BYTES. The
// head is the start of the body, which is enough to read the request id of an oversized reply.
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let head = null;
    req.on('data', chunk => {
      if (head !== null) {
        return;
      }
      size += chunk.length;
      chunks.push(chunk);
      if (size > MAX_BODY_BYTES) {
        head = Buffer.concat(chunks).subarray(0, 200).toString('utf8');
        chunks.length = 0;
      }
    });
    req.on('end', () => {
      resolve(head === null ? { text: Buffer.concat(chunks).toString('utf8') } : { tooLarge: true, head });
    });
    req.on('error', reject);
  });
}

// Reads a JSON body. message is undefined when the body is too large or is not JSON.
async function readJson(req) {
  const body = await readBody(req);
  if (body.tooLarge) {
    return { body, message: undefined };
  }
  try {
    return { body, message: JSON.parse(body.text) };
  } catch {
    return { body, message: undefined };
  }
}

function describeTab(tab) {
  const title = tab.title === '' ? '(no title)' : tab.title;
  return `${tab.id}  ${tab.url}  ${title}`;
}

function tabList(tabs) {
  return [...tabs.values()].map(describeTab).join('\n');
}

// Copies each named parameter that is present into the options, with the numeric ones as numbers.
function copyParams(params, names) {
  const options = {};
  for (const name of names) {
    const value = params.get(name);
    if (value !== null) {
      options[name] = name === 'limit' ? Number(value) : value;
    }
  }
  return options;
}

// The arguments of an inspect() call. Returns { args } or { error }.
function inspectArguments(params) {
  const id = params.get('id');
  const query = params.get('query');
  const limit = params.get('limit');
  const format = params.get('format');
  const since = params.get('since');
  const listing = LISTING_PARAMS.some(name => params.get(name) !== null);
  if (id !== null && query !== null) {
    return { error: 'inspect: id and query cannot be combined.' };
  }
  if (id !== null || query !== null) {
    const allowed = query === null ? DETAIL_OPTIONS : QUERY_OPTIONS;
    if (LISTING_PARAMS.some(name => !allowed.includes(name) && params.has(name))) {
      const target = query === null ? 'id' : 'query';
      return { error: `inspect: ${target} can only be combined with tab and ${allowed.join(', ')}.` };
    }
  }
  if (since === '') {
    return { error: EXPIRED_CHECKPOINT };
  }
  const formatProblem = oneOfProblem('format', format ?? undefined, FORMATS);
  if (formatProblem !== undefined) {
    return { error: `inspect: ${formatProblem}` };
  }
  if (limit !== null && !WHOLE_NUMBER.test(limit)) {
    return { error: `inspect: ${LIMIT_PROBLEM}` };
  }
  if (id !== null) {
    if (!WHOLE_NUMBER.test(id)) {
      return { error: 'inspect: id must be a whole number.' };
    }
    return { args: since === null ? [Number(id)] : [Number(id), { since }] };
  }
  if (query !== null) {
    const options = copyParams(params, QUERY_OPTIONS);
    return { args: Object.keys(options).length === 0 ? [query] : [query, options] };
  }
  const options = copyParams(params, LISTING_PARAMS);
  const combination = inspectCombinationProblem(options);
  if (combination !== undefined) {
    return { error: `inspect: ${combination}` };
  }
  return { args: listing ? [options] : [] };
}

// The arguments of an inspect.why() call. Returns { args } or { error }.
function whyArguments(params) {
  const id = params.get('id');
  const target = params.get('target');
  const limit = params.get('limit');
  if (id !== null && target !== null) {
    return { error: 'inspect: id and target cannot be combined.' };
  }
  if (id === null && (target === null || target === '')) {
    return { error: 'inspect: id or target is required.\nPass an id, a label, or in a browser tab a CSS selector.' };
  }
  if (id !== null && (!WHOLE_NUMBER.test(id) || !Number.isSafeInteger(Number(id)))) {
    return { error: 'inspect: id must be a whole number.' };
  }
  if (limit !== null && (!WHOLE_NUMBER.test(limit) || Number(limit) < 1 || Number(limit) > MAX_WHY_MATCHES)) {
    return { error: `inspect: ${WHY_LIMIT_PROBLEM}` };
  }
  if (params.get('since') === '') {
    return { error: EXPIRED_CHECKPOINT };
  }
  const options = copyParams(params, ['limit', 'since']);
  return { args: [id === null ? target : Number(id), options] };
}

// Builds the call for the route's in-page function from query parameters. Returns
// { call, args } or { error }. call is inspect, why, or checkpoint.
function buildArguments(route, params) {
  const valid = ROUTE_PARAMS[route];
  const unknown = [...new Set(params.keys())].filter(name => !valid.includes(name));
  if (unknown.length > 0) {
    return { error: `inspect: ${unknownOptions(unknown, valid, 'parameter')}` };
  }
  const call = route.slice(1);
  if (call === 'checkpoint') {
    return { call, args: [] };
  }
  const built = call === 'why' ? whyArguments(params) : inspectArguments(params);
  return built.error === undefined ? { call, args: built.args } : built;
}

// The tab a request's tab parameter names, or the only tab when it names none. Returns { tab }, or
// { status, text } for the error.
function selectTab(tabs, tabQuery) {
  if (tabs.size === 0) {
    return { status: 503, text: NO_TABS_TEXT };
  }
  let candidates = [...tabs.values()];
  // A tab id names one connection. After a reload the page connects with a new id, so an old id
  // must not fall back to matching some other tab's url.
  if (tabQuery !== null && TAB_ID.test(tabQuery)) {
    const tab = tabs.get(tabQuery);
    if (tab === undefined) {
      return { status: 404, text: `Tab ${tabQuery} is no longer connected. A reload connects with a new id. Connected tabs.\n${tabList(tabs)}` };
    }
    return { tab };
  }
  if (tabQuery !== null) {
    const needle = tabQuery.toLowerCase();
    candidates = candidates.filter(tab => (
      tab.url.toLowerCase().includes(needle) || tab.title.toLowerCase().includes(needle)
    ));
    if (candidates.length === 0) {
      return { status: 404, text: `No connected tab matches "${tabQuery}". Connected tabs.\n${tabList(tabs)}` };
    }
  }
  if (candidates.length > 1) {
    const list = candidates.map(describeTab).join('\n');
    return { status: 409, text: `More than one tab matches. Pass ?tab= with part of the url or title, or a tab id.\n${list}` };
  }
  return { tab: candidates[0] };
}

// The connected tabs, and the requests sent to them that wait for an answer. Tab ids count up from
// firstTab.
function createTabRegistry(firstTab) {
  const tabs = new Map();
  const pending = new Map();
  let nextTab = firstTab;

  function settle(requestId, outcome) {
    const entry = pending.get(requestId);
    if (entry === undefined) {
      return;
    }
    pending.delete(requestId);
    clearTimeout(entry.timer);
    entry.resolve(outcome);
  }

  function drop(tab) {
    if (tabs.get(tab.id) !== tab) {
      return;
    }
    tabs.delete(tab.id);
    clearInterval(tab.keepalive);
    for (const [requestId, entry] of pending) {
      if (entry.tabId === tab.id) {
        settle(requestId, { ok: false, text: `Tab ${tab.id} disconnected before it answered.` });
      }
    }
  }

  // A tab's connection. `send(name, payload)` sends one event, `end(name, payload)` sends a last one
  // and closes, `keepalive()` keeps the connection from looking idle, and `close()` closes it.
  function add(url, channel) {
    const tab = {
      id: `t${nextTab++}`,
      url: url.searchParams.get('url') ?? '',
      title: url.searchParams.get('title') ?? '',
      channel,
      keepalive: null,
    };
    tab.keepalive = setInterval(() => { channel.keepalive(); }, KEEPALIVE_MS);
    // A Node runtime that connects again from the same process, thread, and format replaces its
    // older connection, such as the next test file jest runs in band. The older client is told
    // so and does not connect again. Two browser tabs on one url are two pages, so they stay.
    if (tab.url.startsWith('node://')) {
      for (const other of [...tabs.values()]) {
        if (other.url === tab.url) {
          other.channel.end('replaced', {});
          drop(other);
        }
      }
    }
    tabs.set(tab.id, tab);
    return tab;
  }

  // Sends one request over the tab's connection. Resolves with the tab's outcome, or a timed-out one
  // after timeoutMs. A request id is sent only over this tab's connection, and a reply settles only
  // the request its id names. A random id cannot repeat after a bridge restart or be guessed by
  // another tab, so a late or foreign reply neither answers this request nor renames this tab.
  function ask(tab, request, timeoutMs) {
    const requestId = randomUUID();
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        const seconds = timeoutMs / 1000;
        settle(requestId, { ok: false, timedOut: true, text: `Tab ${tab.id} did not answer within ${seconds} seconds.` });
      }, timeoutMs);
      pending.set(requestId, { resolve, timer, tabId: tab.id });
      tab.channel.send('request', { id: requestId, call: request.call, args: request.args });
    });
  }

  // The tab a request was sent to, while it waits for the answer.
  function tabOfRequest(requestId) {
    return tabs.get(pending.get(requestId)?.tabId);
  }

  function closeAll() {
    for (const tab of [...tabs.values()]) {
      clearInterval(tab.keepalive);
      tab.channel.close();
    }
  }

  return { tabs, add, drop, settle, ask, tabOfRequest, closeAll };
}

// Calls the in-page function a route names, in the tab the request picks, and answers with what
// it returned. Positions in the answer are resolved through source maps where the dev server
// serves them.
async function relay(req, res, url, bridge) {
  const { registry, sourceMapper, requestTimeoutMs } = bridge;
  const json = wantsJson(req, url);
  const built = buildArguments(url.pathname, url.searchParams);
  if (built.error !== undefined) {
    sendError(req, res, 400, built.error, json);
    return;
  }
  const picked = selectTab(registry.tabs, url.searchParams.get('tab'));
  if (picked.tab === undefined) {
    sendError(req, res, picked.status, picked.text, json);
    return;
  }
  const { tab } = picked;
  const tabHeader = { headers: { 'X-Kensington-Tab': tab.id } };
  const outcome = await registry.ask(tab, built, requestTimeoutMs);
  if (outcome.timedOut) {
    sendError(req, res, 504, outcome.text, json, tabHeader);
    return;
  }
  if (!outcome.ok) {
    sendError(req, res, 502, outcome.text, json, tabHeader);
    return;
  }
  let status = outcome.status ?? 200;
  if (json) {
    let report;
    try {
      report = JSON.parse(outcome.text);
    } catch {
      // A tab can fail before it has a JSON report to send.
    }
    if (report === null || typeof report !== 'object' || Array.isArray(report)) {
      if (status >= 400) {
        sendError(req, res, status, outcome.text, json, tabHeader);
      } else {
        sendError(req, res, 502, 'inspect: the tab did not return a JSON report.', json, tabHeader);
      }
      return;
    }
    // Older clients send only the body.
    if (outcome.status === undefined && typeof report.error === 'string') {
      status = 400;
    }
  }
  // Resolving positions is a convenience. If it fails the page's own text is still correct. A
  // checkpoint token names no position.
  let text = outcome.text;
  if (built.call !== 'checkpoint') {
    text = await sourceMapper.map(outcome.text, tab.url, { json }).catch(() => outcome.text);
  }
  const type = json ? 'application/json' : 'text/plain';
  sendText(req, res, status, text, { type, ...tabHeader });
}

function failRequest(req, res, err) {
  try {
    if (res.headersSent) {
      res.end();
    } else {
      const message = `kensington-inspect failed. ${err instanceof Error ? err.message : String(err)}`;
      sendError(req, res, 500, message, wantsJson(req, requestUrl(req)));
    }
  } catch {
    res.destroy();
  }
}

/**
 * Starts the bridge. Resolves with the running bridge and the port it bound.
 * Pass port 0 to let the operating system choose. `requestTimeoutMs` and `firstTab` exist for tests.
 * Tab ids start at a random number, so an id from before a restart of the bridge names no tab
 * instead of a different page or process.
 * @param {{ port?: number, requestTimeoutMs?: number, firstTab?: number }} [options]
 * @returns {Promise<{ port: number, close: () => Promise<void> }>}
 */
export function startBridge(options = {}) {
  const { port = DEFAULT_BRIDGE_PORT, requestTimeoutMs = DEFAULT_TIMEOUT_MS } = options;
  const { firstTab = randomInt(1, 1000000) } = options;
  const registry = createTabRegistry(firstTab);
  const bridge = { registry, sourceMapper: createSourceMapper(), requestTimeoutMs };

  // A Node process listens on a Server-Sent Events stream, which node:http reads with no library.
  function openStream(req, res, url) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      Connection: 'keep-alive',
      ...corsHeaders(req),
    });
    function event(name, payload) {
      return `event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`;
    }
    const tab = registry.add(url, {
      send(name, payload) { res.write(event(name, payload)); },
      end(name, payload) { res.end(event(name, payload)); },
      keepalive() { res.write(': keepalive\n\n'); },
      close() { res.end(); },
    });
    res.write(`: connected as ${tab.id}\n\n`);
    req.on('close', () => { registry.drop(tab); });
  }

  // A browser page listens on a WebSocket. Each message is the JSON of one event, with its name
  // under `event`.
  function openSocket(req, socket, url) {
    let tab = null;
    const socketChannel = acceptWebSocket(req, socket, () => {
      if (tab !== null) {
        registry.drop(tab);
      }
    });
    if (socketChannel === undefined) {
      return;
    }
    function message(name, payload) {
      return JSON.stringify({ event: name, ...payload });
    }
    tab = registry.add(url, {
      send(name, payload) { socketChannel.send(message(name, payload)); },
      end(name, payload) {
        socketChannel.send(message(name, payload));
        socketChannel.close();
      },
      keepalive() { socketChannel.ping(); },
      close() { socketChannel.close(); },
    });
  }

  async function acceptReply(req, res) {
    const { body, message } = await readJson(req);
    if (body.tooLarge) {
      const requestId = /^\s*\{\s*"id"\s*:\s*"([^"]+)"/.exec(body.head)?.[1];
      if (requestId !== undefined) {
        const megabytes = MAX_BODY_BYTES / (1024 * 1024);
        registry.settle(requestId, { ok: false, text: `The tab's answer is over ${megabytes} MB. Ask for less, for example with limit=20 or a narrower query.` });
      }
      sendText(req, res, 413, 'Reply body is too large.');
      return;
    }
    if (typeof message?.id !== 'string' || typeof message.text !== 'string') {
      sendText(req, res, 400, 'Body must be JSON with id and text.');
      return;
    }
    if (message.status !== undefined && ![200, 400, 404, 500, 503].includes(message.status)) {
      sendText(req, res, 400, 'Invalid reply status.');
      return;
    }
    const tab = registry.tabOfRequest(message.id);
    if (tab !== undefined && typeof message.url === 'string' && typeof message.title === 'string') {
      tab.url = message.url;
      tab.title = message.title;
    }
    registry.settle(message.id, { ok: true, text: message.text, status: message.status });
    sendText(req, res, 204, '');
  }

  // A Node process names the test file it runs now when that changes, such as vitest with
  // --no-isolate moving to the next file in one worker. Only node:// tabs, whose url is unique, are
  // renamed this way.
  async function acceptTitle(req, res) {
    const { message } = await readJson(req);
    if (typeof message?.url !== 'string' || typeof message.title !== 'string' || !message.url.startsWith('node://')) {
      sendText(req, res, 400, 'Body must be JSON with a node:// url and a title.');
      return;
    }
    for (const tab of registry.tabs.values()) {
      if (tab.url === message.url) {
        tab.title = message.title;
      }
    }
    sendText(req, res, 204, '');
  }

  async function routeRequest(req, res, url) {
    if (req.method === 'GET' && url.pathname === `${BRIDGE_BASE}/events`) {
      // The Node client asks for an event stream. A browser loading the address as an image, a
      // script, or a page asks for something else, so it cannot open a tab that way.
      if (!String(req.headers.accept ?? '').includes('text/event-stream')) {
        sendText(req, res, 406, 'The events route answers only Accept: text/event-stream.');
        return;
      }
      openStream(req, res, url);
    } else if (req.method === 'POST' && url.pathname === `${BRIDGE_BASE}/reply`) {
      await acceptReply(req, res);
    } else if (req.method === 'POST' && url.pathname === `${BRIDGE_BASE}/title`) {
      await acceptTitle(req, res);
    } else if (req.method === 'GET' && url.pathname === '/tabs') {
      sendText(req, res, 200, registry.tabs.size === 0 ? NO_TABS_TEXT : tabList(registry.tabs));
    } else if (req.method === 'GET' && Object.hasOwn(ROUTE_PARAMS, url.pathname)) {
      await relay(req, res, url, bridge);
    } else {
      const routes = ['/tabs', ...Object.keys(ROUTE_PARAMS)].join(', ');
      const route = JSON.stringify(`${req.method} ${url.pathname}`);
      sendText(req, res, 404, `inspect: unknown route ${route}. Use GET ${routes}.\nSee npx kensington-inspect --help.`);
    }
  }

  function handleHttpRequest(req, res) {
    if (!isAllowedRequest(req)) {
      const message = 'kensington-inspect only answers requests that come from this machine.';
      sendError(req, res, 403, message, wantsJson(req, requestUrl(req)));
      return;
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders(req));
      res.end();
      return;
    }
    const url = requestUrl(req);
    if (url === null) {
      sendText(req, res, 400, 'The request target is not a valid URL.');
      return;
    }
    routeRequest(req, res, url).catch(err => {
      failRequest(req, res, err);
    });
  }

  function handleUpgrade(req, socket) {
    if (!isAllowedRequest(req)) {
      refuseUpgrade(socket, '403 Forbidden');
      return;
    }
    const url = requestUrl(req);
    if (url === null) {
      refuseUpgrade(socket, '400 Bad Request');
      return;
    }
    if (url.pathname !== `${BRIDGE_BASE}/events`) {
      refuseUpgrade(socket, '404 Not Found');
      return;
    }
    openSocket(req, socket, url);
  }

  // No request may throw out of a handler. An uncaught error would end the bridge process.
  const server = createServer((req, res) => {
    try {
      handleHttpRequest(req, res);
    } catch (err) {
      failRequest(req, res, err);
    }
  });

  server.on('upgrade', (req, socket) => {
    socket.on('error', () => {});
    try {
      handleUpgrade(req, socket);
    } catch {
      socket.destroy();
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      const address = server.address();
      resolve({
        port: typeof address === 'object' && address !== null ? address.port : port,
        close() {
          registry.closeAll();
          return new Promise(done => {
            server.close(() => { done(); });
            server.closeAllConnections();
          });
        },
      });
    });
  });
}
