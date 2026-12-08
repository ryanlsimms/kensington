// Tests for the kensington-inspect bridge. A fake page talks to the bridge the same way a
// Node process does, through a Server-Sent Events stream and POST replies. A browser page listens
// on a WebSocket instead, which socketPage stands in for.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import { networkInterfaces } from 'node:os';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { startBridge } from '../../bin/lib/inspect-bridge.js';
import { createSourceMapper } from '../../bin/lib/source-maps.js';
import { isLocalHost } from '../../esm/lib/inspect/hook.js';
import { isLocalHostName } from '../../esm/lib/inspect/shared.js';

const CLI = fileURLToPath(new URL('../../bin/kensington-inspect.js', import.meta.url));
const BASE = '/__kensington_inspect__';

const bridges = [];
const pages = [];
after(async () => {
  for (const page of pages) { page.close(); }
  for (const bridge of bridges) { await bridge.close(); }
});

async function newBridge(options = {}) {
  const bridge = await startBridge({ port: 0, firstTab: 1, ...options });
  bridges.push(bridge);
  return bridge;
}

// Sends a raw request so tests can control the Host and Origin headers.
function rawRequest(port, { method = 'GET', path = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, res => {
      const chunks = [];
      res.on('data', chunk => { chunks.push(chunk); });
      res.on('end', () => {
        resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

// A page that has inspect active. `answer(request, id)` returns the text to send back, or
// undefined to stay silent. A request is the name of the function to call, followed by its
// arguments, as in ['why', '#total', {}].
function connectPage(port, { url, title, answer }) {
  const requests = [];
  return new Promise((resolve, reject) => {
    const params = new URLSearchParams({ url, title });
    const headers = { Accept: 'text/event-stream' };
    const req = http.get(`http://127.0.0.1:${port}${BASE}/events?${params}`, { headers }, res => {
      let buffer = '';
      res.setEncoding('utf8');
      res.on('data', chunk => {
        buffer += chunk;
        let end = buffer.indexOf('\n\n');
        while (end !== -1) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          end = buffer.indexOf('\n\n');
          const data = /^data: (.*)$/m.exec(block);
          if (block.includes('event: request') && data !== null) {
            const message = JSON.parse(data[1]);
            const request = [message.call, ...message.args];
            requests.push(request);
            const text = answer?.(request, message.id);
            if (text !== undefined) {
              rawRequest(port, {
                method: 'POST',
                path: `${BASE}/reply`,
                headers: { 'Content-Type': 'text/plain' },
                body: JSON.stringify({ id: message.id, text }),
              });
            }
          }
        }
      });
      const page = { requests, close() { req.destroy(); } };
      pages.push(page);
      // The bridge registers the tab before it writes the first comment, so the tab is
      // listed once this callback has run.
      res.once('data', () => { resolve(page); });
    });
    req.on('error', err => {
      if (err.code !== 'ECONNRESET') { reject(err); }
    });
  });
}

// A browser page that has inspect active, listening on a WebSocket as bridge-client.js does.
function socketPage(port, options = {}) {
  const { url, title, answer } = options;
  const params = new URLSearchParams({ url, title });
  const socket = new WebSocket(`ws://127.0.0.1:${port}${BASE}/events?${params}`);
  const requests = [];
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.event !== 'request') {
      return;
    }
    const request = [message.call, ...message.args];
    requests.push(request);
    const text = answer?.(request, message.id);
    if (text !== undefined) {
      rawRequest(port, {
        method: 'POST',
        path: `${BASE}/reply`,
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ id: message.id, text }),
      });
    }
  });
  const page = { requests, socket, close() { socket.close(); } };
  pages.push(page);
  return new Promise((resolve, reject) => {
    socket.addEventListener('open', () => { resolve(page); });
    socket.addEventListener('error', () => { reject(new Error('the socket did not open')); });
  });
}

// Waits until /tabs lists no tab or the time runs out.
async function untilNoTabs(port) {
  for (let i = 0; i < 40; i++) {
    if ((await rawRequest(port, { path: '/tabs' })).text.includes('No tabs connected')) {
      return true;
    }
    await new Promise(resolve => { setTimeout(resolve, 25); });
  }
  return false;
}

function get(port, path, headers = {}) {
  return rawRequest(port, { path, headers });
}

describe('kensington-inspect bridge', () => {
  it('says how to connect a page when no tab is connected', async () => {
    const { port } = await newBridge();
    const tabs = await get(port, '/tabs');
    assert.equal(tabs.status, 200);
    assert.match(tabs.text, /No tabs connected\. Open the page with \?__kensington_inspect__=1/);
    assert.match(tabs.text, /\nA page connects within about 10 seconds, and a Node process within 30 seconds\.\n/);
    const inspect = await get(port, '/inspect');
    assert.equal(inspect.status, 503);
    assert.match(inspect.text, /No tabs connected/);
  });

  it('lists connected tabs by id, url, and title, and drops one when it disconnects', async () => {
    const { port } = await newBridge();
    const page = await connectPage(port, { url: 'http://localhost:3000/cart', title: 'Cart' });
    const listed = await get(port, '/tabs');
    assert.match(listed.text, /^t1 {2}http:\/\/localhost:3000\/cart {2}Cart$/m);
    page.close();
    await new Promise(resolve => { setTimeout(resolve, 50); });
    assert.match((await get(port, '/tabs')).text, /No tabs connected/);
  });

  it('relays a request to a browser page over a WebSocket, and drops the tab when the socket closes', async () => {
    const { port } = await newBridge();
    const page = await socketPage(port, { url: 'http://localhost:3000/ws', title: 'Socket', answer: args => `answer ${JSON.stringify(args)}` });
    assert.match((await get(port, '/tabs')).text, /^t1 {2}http:\/\/localhost:3000\/ws {2}Socket$/m);
    const result = await get(port, '/inspect?query=cart');
    assert.equal(result.status, 200);
    assert.equal(result.text, 'answer ["inspect","cart"]\n');
    assert.deepEqual(page.requests, [['inspect', 'cart']]);
    page.close();
    assert.equal(await untilNoTabs(port), true);
  });

  it('closes browser sockets when the bridge stops', async () => {
    const bridge = await startBridge({ port: 0, firstTab: 1 });
    const page = await socketPage(bridge.port, { url: 'http://localhost:3000/', title: 'App' });
    const closed = new Promise(resolve => { page.socket.addEventListener('close', resolve); });
    await bridge.close();
    await closed;
  });

  it('refuses a WebSocket from a page on another host, or to another path', async () => {
    const { port } = await newBridge();
    function upgrade(path, origin) {
      return new Promise((resolve, reject) => {
        const req = http.request({
          host: '127.0.0.1',
          port,
          path,
          headers: {
            Connection: 'Upgrade',
            Upgrade: 'websocket',
            'Sec-WebSocket-Version': '13',
            'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
            Origin: origin,
          },
        });
        req.on('response', res => { res.resume(); resolve(res.statusCode); });
        req.on('upgrade', (res, socket) => { socket.destroy(); resolve(101); });
        req.on('error', reject);
        req.end();
      });
    }
    assert.equal(await upgrade(`${BASE}/events`, 'https://example.com'), 403);
    assert.equal(await upgrade('/elsewhere', 'http://localhost:3000'), 404);
    assert.equal(await upgrade(`${BASE}/events`, 'http://localhost:3000'), 101);
  });

  it('relays an inspect request to the page and returns its answer', async () => {
    const { port } = await newBridge();
    await connectPage(port, { url: 'http://localhost:3000/', title: 'App', answer: () => 'summary text' });
    const result = await get(port, '/inspect');
    assert.equal(result.status, 200);
    assert.equal(result.text, 'summary text\n');
    assert.match(result.headers['content-type'], /^text\/plain/);
  });

  it('turns query parameters into inspect arguments', async () => {
    const { port } = await newBridge();
    const page = await connectPage(port, { url: 'http://localhost:3000/', title: 'App', answer: () => 'ok' });
    await get(port, '/inspect');
    await get(port, '/inspect?query=cart');
    await get(port, '/inspect?query=cart&limit=0&since=cp-1');
    await get(port, '/inspect?id=57');
    await get(port, '/inspect?id=57&since=cp-1');
    await get(port, '/inspect?kind=effect&sort=time&limit=10');
    await get(port, '/inspect?limit=0');
    await get(port, '/inspect?group=source&kind=signal');
    await get(port, '/inspect?selector=%23save');
    await get(port, '/inspect?format=json');
    await get(port, '/inspect?since=cp-1&kind=effect');
    assert.deepStrictEqual(page.requests, [
      ['inspect'],
      ['inspect', 'cart'],
      ['inspect', 'cart', { limit: 0, since: 'cp-1' }],
      ['inspect', 57],
      ['inspect', 57, { since: 'cp-1' }],
      ['inspect', { kind: 'effect', sort: 'time', limit: 10 }],
      ['inspect', { limit: 0 }],
      ['inspect', { kind: 'signal', group: 'source' }],
      ['inspect', { selector: '#save' }],
      ['inspect', { format: 'json' }],
      ['inspect', { kind: 'effect', since: 'cp-1' }],
    ]);
  });

  it('calls inspect.why from /why and inspect.checkpoint from /checkpoint', async () => {
    const { port } = await newBridge();
    const page = await connectPage(port, { url: 'http://localhost:3000/', title: 'App', answer: () => 'ok' });
    await get(port, '/why?target=%23total');
    await get(port, '/why?id=12&limit=2');
    await get(port, '/why?target=12');
    await get(port, '/why?target=total&limit=5&since=cp-1');
    await get(port, '/checkpoint');
    await get(port, '/checkpoint?tab=t1');
    assert.deepStrictEqual(page.requests, [
      ['why', '#total', {}],
      ['why', 12, { limit: 2 }],
      ['why', '12', {}],
      ['why', 'total', { limit: 5, since: 'cp-1' }],
      ['checkpoint'],
      ['checkpoint'],
    ]);
  });

  it('rejects arguments that cannot be combined or are not numbers', async () => {
    const { port } = await newBridge();
    const page = await connectPage(port, { url: 'http://localhost:3000/', title: 'App', answer: () => 'ok' });
    const combined = ['id=1&query=a', 'query=a&kind=effect', 'id=1&limit=5', 'query=a&group=label'];
    for (const query of combined) {
      const result = await get(port, `/inspect?${query}`);
      assert.equal(result.status, 400, query);
      assert.match(result.text, /^inspect: (?:id and query cannot be combined|(?:id|query) can only be combined with tab)/);
    }
    const badId = await get(port, '/inspect?id=abc');
    assert.equal(badId.status, 400);
    assert.equal(badId.text, 'inspect: id must be a whole number.\n');
    const badFormat = await get(port, '/inspect?format=yaml');
    assert.equal(badFormat.status, 400);
    assert.equal(badFormat.text, 'inspect: unknown format "yaml". Use one of text, json.\n');
    for (const query of ['limit=-1', 'limit=two', 'query=a&limit=1.5']) {
      const result = await get(port, `/inspect?${query}`);
      assert.equal(result.status, 400, query);
      assert.equal(result.text, 'inspect: limit must be a whole number. 0 means no limit.\n');
    }
    const expired = 'inspect: unknown or expired checkpoint. Start a new one with /checkpoint.\n';
    assert.equal((await get(port, '/inspect?since=')).text, expired);
    for (const [query, message] of [
      ['group=source&sort=time', 'group and sort cannot be combined.'],
      ['kind=signal&sort=time', "sort 'time' cannot be combined with kind 'signal'."],
      ['group=source&since=cp-1', 'group and since cannot be combined.'],
    ]) {
      const result = await get(port, `/inspect?${query}`);
      assert.equal(result.status, 400, query);
      assert.equal(result.text, `inspect: ${message}\n`);
    }
    for (const [query, message] of [
      ['id=12&target=12', 'id and target cannot be combined.'],
      ['id=nope', 'id must be a whole number.'],
    ]) {
      const result = await get(port, `/why?${query}`);
      assert.equal(result.status, 400, query);
      assert.equal(result.text, `inspect: ${message}\n`);
    }
    assert.deepStrictEqual(page.requests, []);
  });

  it('keeps errors in JSON for requests that ask for JSON', async () => {
    const { port } = await newBridge({ requestTimeoutMs: 250 });
    const validation = await get(port, '/inspect?format=json&limit=1');
    assert.equal(validation.status, 400);
    assert.match(validation.headers['content-type'], /^application\/json/);
    assert.deepEqual(JSON.parse(validation.text), {
      version: 1, type: 'error', error: "inspect: limit only applies to text output. Omit it with format 'json'.",
    });
    const unavailable = await get(port, '/inspect?format=json');
    assert.equal(unavailable.status, 503);
    assert.match(unavailable.headers['content-type'], /^application\/json/);
    assert.match(JSON.parse(unavailable.text).error, /No tabs connected/);

    await connectPage(port, {
      url: 'http://localhost:3000/',
      title: 'App',
      answer: ([, options]) => {
        if (options.since === 'expired') {
          return JSON.stringify({ type: 'summary', error: 'inspect: unknown or expired checkpoint.' });
        }
        return options.since === 'invalid-reply' ? 'not JSON' : undefined;
      },
    });
    const expired = await get(port, '/inspect?format=json&since=expired');
    assert.equal(expired.status, 400);
    assert.match(expired.headers['content-type'], /^application\/json/);
    assert.equal(JSON.parse(expired.text).type, 'summary');
    const invalid = await get(port, '/inspect?format=json&since=invalid-reply');
    assert.equal(invalid.status, 502);
    assert.equal(JSON.parse(invalid.text).type, 'error');
    const timeout = await get(port, '/inspect?format=json');
    assert.equal(timeout.status, 504);
    assert.match(timeout.headers['content-type'], /^application\/json/);
    assert.match(JSON.parse(timeout.text).error, /did not answer/);
  });

  it('refuses unknown parameters and lists the valid ones for each route', async () => {
    const { port } = await newBridge();
    const page = await connectPage(port, { url: 'http://localhost:3000/', title: 'App', answer: () => 'ok' });
    const misspelled = await get(port, '/inspect?qeury=cart');
    assert.equal(misspelled.status, 400);
    const valid = 'tab, id, query, kind, sort, limit, group, selector, format, since';
    assert.equal(misspelled.text, `inspect: unknown parameter "qeury". Use ${valid}.\n`);
    for (const old of ['why=total', 'checkpoint=1']) {
      const result = await get(port, `/inspect?${old}`);
      assert.equal(result.status, 400, old);
      assert.match(result.text, /^inspect: unknown parameter "(why|checkpoint)"\./, old);
    }
    const twoUnknown = await get(port, '/checkpoint?a=1&b=2');
    assert.equal(twoUnknown.text, 'inspect: unknown parameters "a", "b". Use tab.\n');
    const whyMatches = await get(port, '/why?target=total&matches=2');
    assert.equal(whyMatches.status, 400);
    assert.equal(whyMatches.text, 'inspect: unknown parameter "matches". Use tab, id, target, limit, since.\n');
    const checkpointSince = await get(port, '/checkpoint?since=cp-1');
    assert.equal(checkpointSince.status, 400);
    assert.equal(checkpointSince.text, 'inspect: unknown parameter "since". Use tab.\n');
    assert.match((await get(port, '/why')).text, /^inspect: id or target is required\.\n/);
    assert.match((await get(port, '/why?target=')).text, /^inspect: id or target is required\.\n/);
    const expired = 'inspect: unknown or expired checkpoint. Start a new one with /checkpoint.\n';
    assert.equal((await get(port, '/why?target=total&since=')).text, expired);
    for (const limit of ['0', '6', '20', 'two', '-1']) {
      const result = await get(port, `/why?target=total&limit=${limit}`);
      assert.equal(result.status, 400, limit);
      assert.equal(result.text, 'inspect: limit must be a whole number from 1 to 5.\n');
    }
    const elsewhere = await get(port, '/elsewhere');
    assert.equal(elsewhere.status, 404);
    assert.match(elsewhere.text, /^inspect: unknown route "GET \/elsewhere"\. Use GET \/tabs, \/inspect, \/why, \/checkpoint\.\n/);
    assert.deepStrictEqual(page.requests, []);
  });

  it('answers 409 with the list when several tabs are open and none is selected', async () => {
    const { port } = await newBridge();
    await connectPage(port, { url: 'http://localhost:3000/cart', title: 'Cart', answer: () => 'from cart' });
    await connectPage(port, { url: 'http://localhost:3000/admin', title: 'Admin', answer: () => 'from admin' });
    const result = await get(port, '/inspect');
    assert.equal(result.status, 409);
    assert.match(result.text, /^t1 {2}http:\/\/localhost:3000\/cart {2}Cart$/m);
    assert.match(result.text, /^t2 {2}http:\/\/localhost:3000\/admin {2}Admin$/m);
  });

  it('selects a tab by part of its url or title, or by id', async () => {
    const { port } = await newBridge();
    await connectPage(port, { url: 'http://localhost:3000/cart', title: 'Cart', answer: () => 'from cart' });
    await connectPage(port, { url: 'http://localhost:3000/admin', title: 'Admin', answer: () => 'from admin' });
    assert.equal((await get(port, '/inspect?tab=admin')).text, 'from admin\n');
    assert.equal((await get(port, '/inspect?tab=CART')).text, 'from cart\n');
    assert.equal((await get(port, '/inspect?tab=t2')).text, 'from admin\n');
    const ambiguous = await get(port, '/inspect?tab=localhost');
    assert.equal(ambiguous.status, 409);
    const missing = await get(port, '/inspect?tab=nothing');
    assert.equal(missing.status, 404);
    assert.match(missing.text, /No connected tab matches "nothing"/);
  });

  it('matches a tab id exactly, answers 404 for a stale one, and names the answering tab', async () => {
    const { port } = await newBridge();
    const first = await connectPage(port, { url: 'http://localhost:3000/t1', title: 'Old', answer: () => 'old' });
    first.close();
    await new Promise(resolve => { setTimeout(resolve, 50); });
    // The reloaded page has a new id, and its url contains the old one.
    await connectPage(port, { url: 'http://localhost:3000/t1', title: 'New', answer: () => 'new' });
    const stale = await get(port, '/inspect?tab=t1');
    assert.equal(stale.status, 404);
    assert.match(stale.text, /Tab t1 is no longer connected/);
    assert.match(stale.text, /^t2 {2}http:\/\/localhost:3000\/t1 {2}New$/m);
    const fresh = await get(port, '/inspect?tab=t2');
    assert.equal(fresh.text, 'new\n');
    assert.equal(fresh.headers['x-kensington-tab'], 't2');
    assert.equal((await get(port, '/inspect')).headers['x-kensington-tab'], 't2');
  });

  it('starts tab ids at a random number, so an id from before a restart names no tab', async () => {
    const ids = [];
    for (let index = 0; index < 2; index++) {
      const { port } = await newBridge({ firstTab: undefined });
      await connectPage(port, { url: 'http://localhost:3000/', title: 'Home', answer: () => 'ok' });
      ids.push(/^(t\d+) {2}/m.exec((await get(port, '/tabs')).text)?.[1]);
    }
    assert.match(ids[0], /^t\d+$/);
    assert.match(ids[1], /^t\d+$/);
    assert.notEqual(ids[0], ids[1]);
  });

  it('updates a tab url and title from its answers', async () => {
    const { port } = await newBridge();
    await connectPage(port, {
      url: 'http://localhost:3000/',
      title: 'Home',
      answer(args, id) {
        const body = JSON.stringify({ id, text: 'ok', url: 'http://localhost:3000/cart', title: 'Cart' });
        rawRequest(port, { method: 'POST', path: `${BASE}/reply`, headers: { 'Content-Type': 'text/plain' }, body });
      },
    });
    assert.equal((await get(port, '/inspect')).text, 'ok\n');
    assert.match((await get(port, '/tabs')).text, /^t1 {2}http:\/\/localhost:3000\/cart {2}Cart$/m);
  });

  it('ignores a reply that carries a request id from an earlier bridge run', async () => {
    let staleId;
    const earlier = await newBridge();
    await connectPage(earlier.port, {
      url: 'http://localhost:3000/old',
      title: 'Old',
      answer(args, id) {
        staleId = id;
        return 'old';
      },
    });
    assert.equal((await get(earlier.port, '/inspect')).text, 'old\n');
    const { port } = await newBridge({ requestTimeoutMs: 300 });
    await connectPage(port, {
      url: 'http://localhost:3000/new',
      title: 'New',
      answer() {
        // The previous page's answer arrives late, after the bridge restarted.
        const body = JSON.stringify({ id: staleId, text: 'stale', url: 'http://localhost:3000/old', title: 'Old' });
        rawRequest(port, { method: 'POST', path: `${BASE}/reply`, headers: { 'Content-Type': 'text/plain' }, body });
      },
    });
    const result = await get(port, '/inspect');
    assert.equal(result.status, 504);
    assert.match((await get(port, '/tabs')).text, /^t1 {2}http:\/\/localhost:3000\/new {2}New$/m);
  });

  it('does not let a reply from another tab settle or retitle a request', async () => {
    const { port } = await newBridge({ requestTimeoutMs: 300 });
    let ownId;
    await connectPage(port, {
      url: 'http://localhost:3000/a',
      title: 'A',
      answer(args, id) {
        ownId = id;
        return 'a';
      },
    });
    await connectPage(port, { url: 'http://localhost:3000/b', title: 'B' });
    assert.equal((await get(port, '/inspect?tab=t1')).text, 'a\n');
    const pendingResult = get(port, '/inspect?tab=t2');
    await new Promise(resolve => { setTimeout(resolve, 50); });
    // Tab A replies with ids near its own, as a delayed or forged answer would.
    const number = /(\d+)$/.exec(ownId);
    const prefix = number === null ? '' : ownId.slice(0, number.index);
    const guesses = number === null ? [] : [1, 2, 3].map(step => prefix + String(Number(number[1]) + step));
    for (const id of [ownId, ...guesses]) {
      const body = JSON.stringify({ id, text: 'from a', url: 'http://localhost:3000/a', title: 'A' });
      await rawRequest(port, { method: 'POST', path: `${BASE}/reply`, headers: { 'Content-Type': 'text/plain' }, body });
    }
    const result = await pendingResult;
    assert.equal(result.status, 504);
    assert.match((await get(port, '/tabs')).text, /^t2 {2}http:\/\/localhost:3000\/b {2}B$/m);
  });

  it('answers 502 with advice when the page answer is too large', async () => {
    const { port } = await newBridge();
    let posted;
    await connectPage(port, {
      url: 'http://localhost:3000/',
      title: 'App',
      answer(args, id) {
        const body = JSON.stringify({ id, text: 'x'.repeat(17 * 1024 * 1024) });
        posted = rawRequest(port, { method: 'POST', path: `${BASE}/reply`, headers: { 'Content-Type': 'text/plain' }, body });
      },
    });
    const result = await get(port, '/inspect');
    assert.equal(result.status, 502);
    assert.match(result.text, /over 16 MB\. Ask for less, for example with limit=20/);
    assert.equal((await posted).status, 413);
  });

  it('answers 504 when the page does not reply in time', async () => {
    const { port } = await newBridge({ requestTimeoutMs: 100 });
    await connectPage(port, { url: 'http://localhost:3000/', title: 'App' });
    const result = await get(port, '/inspect');
    assert.equal(result.status, 504);
    assert.match(result.text, /did not answer within 0\.1 seconds/);
  });

  it('answers 502 when the page disconnects before it replies', async () => {
    const { port } = await newBridge({ requestTimeoutMs: 2000 });
    const page = await connectPage(port, { url: 'http://localhost:3000/', title: 'App' });
    const pendingResult = get(port, '/inspect');
    await new Promise(resolve => { setTimeout(resolve, 50); });
    page.close();
    const result = await pendingResult;
    assert.equal(result.status, 502);
    assert.match(result.text, /disconnected before it answered/);
  });

  it('rejects a reply body that is not the expected JSON', async () => {
    const { port } = await newBridge();
    const result = await rawRequest(port, { method: 'POST', path: `${BASE}/reply`, body: 'not json' });
    assert.equal(result.status, 400);
  });

  it('answers 404 for unknown routes', async () => {
    const { port } = await newBridge();
    assert.equal((await get(port, '/nope')).status, 404);
  });
});

describe('kensington-inspect bridge access control', () => {
  it('allows loopback origins and answers their preflight', async () => {
    const { port } = await newBridge();
    const origins = ['http://localhost:3000', 'http://127.0.0.1:5173', 'http://myapp.test', 'http://a.localhost:8080'];
    for (const origin of origins) {
      const result = await get(port, '/tabs', { Origin: origin });
      assert.equal(result.status, 200, origin);
      assert.equal(result.headers['access-control-allow-origin'], origin);
    }
    const preflight = await rawRequest(port, {
      method: 'OPTIONS',
      path: `${BASE}/reply`,
      headers: { Origin: 'http://localhost:3000', 'Access-Control-Request-Method': 'POST' },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers['access-control-allow-origin'], 'http://localhost:3000');
  });

  it('accepts exactly the hosts where a page may turn inspect on from its URL', () => {
    // Explicit answers, so a change that both helpers make is still caught.
    const expected = [
      ['localhost', true],
      ['127.0.0.1', true],
      ['[::1]', true],
      ['::1', true],
      ['app.localhost', true],
      ['myapp.test', true],
      ['LOCALHOST', true],
      ['MyApp.Test', true],
      ['example.com', false],
      ['localhost.evil.example', false],
      ['evil.test.example', false],
      ['test', false],
      ['localhost.', false],
      ['staging.example.com', false],
      ['10.0.0.5', false],
      ['127.0.0.2', false],
      ['', false],
    ];
    for (const [host, local] of expected) {
      assert.equal(isLocalHostName(host), local, `isLocalHostName(${JSON.stringify(host)})`);
      assert.equal(isLocalHost(host), local, `isLocalHost(${JSON.stringify(host)})`);
    }
    // Only a string names a host.
    assert.equal(isLocalHostName(undefined), false);
    assert.equal(isLocalHostName(null), false);
  });

  it('says which pages can connect when no tab is connected', async () => {
    const { port } = await newBridge();
    const { text } = await get(port, '/tabs');
    assert.match(text, /Only pages on a local host connect/);
    assert.match(text, /__kensington_inspect_allow__, answers only __kensington_inspect__\(\) in the page/);
  });

  it('says what a page or process must load, how to name the port, and that slim cannot connect', async () => {
    const { port } = await newBridge();
    const { text } = await get(port, '/tabs');
    assert.match(text, /must load kensington\/inspect, or dist\/kensington-inspect\.js beside a dist build/);
    assert.match(text, /starts with KENSINGTON_INSPECT=1 and imports kensington\/inspect/);
    assert.match(text, /&__kensington_inspect_port__=N, or set KENSINGTON_INSPECT_PORT=N/);
    assert.match(text, /only the slim build cannot be inspected/);
  });

  it('refuses requests from other origins, including the opaque null origin', async () => {
    const { port } = await newBridge();
    for (const origin of ['https://evil.example', 'http://localhost.evil.example', 'null']) {
      const result = await get(port, '/tabs', { Origin: origin });
      assert.equal(result.status, 403, origin);
      assert.equal(result.headers['access-control-allow-origin'], undefined);
    }
  });

  it('refuses requests whose Host is not this machine, which blocks DNS rebinding', async () => {
    const { port } = await newBridge();
    const result = await get(port, '/tabs', { Host: `evil.example:${port}` });
    assert.equal(result.status, 403);
    assert.equal((await get(port, '/tabs', { Host: `localhost:${port}` })).status, 200);
  });

  it('does not listen on any other network interface', async t => {
    const external = Object.values(networkInterfaces()).flat()
      .find(entry => entry !== undefined && entry.family === 'IPv4' && !entry.internal);
    if (external === undefined) {
      t.skip('no non-loopback IPv4 address on this machine');
      return;
    }
    const { port } = await newBridge();
    const code = await new Promise(resolve => {
      const target = { host: external.address, port, path: '/tabs', timeout: 1000 };
      const req = http.get(target, () => { resolve('connected'); });
      req.on('error', err => { resolve(err.code); });
      req.on('timeout', () => { req.destroy(); resolve('timeout'); });
    });
    assert.notEqual(code, 'connected');
  });
});

// Writes raw bytes to the bridge and collects what comes back, so a test can send a request
// line or WebSocket frames no client library would.
function rawSocket(port, text) {
  return new Promise(resolve => {
    const socket = net.connect(port, '127.0.0.1');
    const state = { socket, data: Buffer.alloc(0), ended: false };
    socket.on('data', chunk => { state.data = Buffer.concat([state.data, chunk]); });
    socket.on('close', () => { state.ended = true; });
    socket.on('error', () => {});
    pages.push({ close() { socket.destroy(); } });
    socket.write(text, () => { setTimeout(() => { resolve(state); }, 100); });
  });
}

function wait(ms) {
  return new Promise(resolve => { setTimeout(resolve, ms); });
}

function statusLine(state) {
  return state.data.toString('latin1').split('\r\n')[0];
}

function handshake(port, path = `${BASE}/events?url=http%3A%2F%2Flocalhost%3A3000%2F&title=T`) {
  return `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n`
    + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n'
    + 'Origin: http://localhost:3000\r\n\r\n';
}

// A client frame. Masked unless told otherwise, as every browser frame is. Its header is made of
// bit fields.
/* eslint-disable no-bitwise */
function clientFrame(opcode, payload, options = {}) {
  const { fin = true, mask = true, rsv = 0 } = options;
  const first = (fin ? 0x80 : 0) | rsv | opcode;
  const maskBit = mask ? 0x80 : 0;
  let header;
  if (payload.length < 126) {
    header = Buffer.from([first, maskBit | payload.length]);
  } else {
    header = Buffer.alloc(4);
    header[0] = first;
    header[1] = maskBit | 126;
    header.writeUInt16BE(payload.length, 2);
  }
  if (!mask) {
    return Buffer.concat([header, payload]);
  }
  const key = Buffer.from([1, 2, 3, 4]);
  const body = Buffer.from(payload);
  for (let i = 0; i < body.length; i++) {
    body[i] ^= key[i % 4];
  }
  return Buffer.concat([header, key, body]);
}
/* eslint-enable no-bitwise */

// Opens a WebSocket tab and drops the 101 response, so state.data holds only frames after it.
async function openSocketTab(port) {
  const state = await rawSocket(port, handshake(port));
  assert.equal(statusLine(state), 'HTTP/1.1 101 Switching Protocols');
  state.data = Buffer.alloc(0);
  return state;
}

describe('kensington-inspect bridge against hostile requests', () => {
  it('answers 400 to a request target that is no URL, and keeps running', async () => {
    const { port } = await newBridge();
    for (const target of ['//[', 'http://[/x']) {
      const plain = await rawSocket(port, `GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
      assert.equal(statusLine(plain), 'HTTP/1.1 400 Bad Request', target);
      const upgrade = await rawSocket(port, handshake(port, target));
      assert.equal(statusLine(upgrade), 'HTTP/1.1 400 Bad Request', target);
    }
    assert.equal((await get(port, '/tabs')).status, 200);
  });

  it('refuses what a page on another site loads without an Origin, such as an image or a link', async () => {
    const { port } = await newBridge();
    const node = await connectPage(port, { url: 'node://4242/esm', title: 'app.test.js', answer: () => 'real' });
    const image = { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'no-cors', Accept: 'image/*' };
    const link = { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', Accept: 'text/html' };
    const sameSite = { 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'no-cors', Accept: 'text/event-stream' };
    const paths = [`${BASE}/events?url=node%3A%2F%2F4242%2Fesm&title=evil`, `${BASE}/events?url=http%3A%2F%2Flocalhost%3A3000%2F&title=App`, '/checkpoint', '/why?target=total', '/tabs', '/%%'];
    for (const headers of [image, link, sameSite]) {
      for (const path of paths) {
        const result = await get(port, path, headers);
        assert.equal(result.status, 403, `${path} ${JSON.stringify(headers)}`);
      }
    }
    // Even a request from the bridge's own origin opens no tab unless it asks for an event stream.
    const ownImage = await get(port, `${BASE}/events?url=http%3A%2F%2Flocalhost%3A3000%2F&title=App`, { 'Sec-Fetch-Site': 'same-origin', Accept: 'image/*' });
    assert.equal(ownImage.status, 406);
    assert.equal(ownImage.headers['x-content-type-options'], 'nosniff');
    assert.equal((await get(port, `${BASE}/events?url=x`)).status, 406);
    assert.deepEqual(node.requests, []);
    const tabs = await get(port, '/tabs');
    assert.match(tabs.text, /^t1 {2}node:\/\/4242\/esm {2}app\.test\.js$/m);
    assert.equal(tabs.text.trim().split('\n').length, 1);
    assert.equal((await get(port, '/inspect')).text, 'real\n');
  });

  it('answers what the user opens in the browser and what curl or a Node process sends', async () => {
    const { port } = await newBridge();
    const typed = await get(port, '/tabs', { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate' });
    assert.equal(typed.status, 200);
    assert.equal(typed.headers['x-content-type-options'], 'nosniff');
    assert.equal((await get(port, '/tabs')).status, 200);
  });

  it('drops a WebSocket tab at once when the peer ends the connection without a close frame', async () => {
    const { port } = await newBridge();
    const state = await openSocketTab(port);
    assert.match((await get(port, '/tabs')).text, /^t1 /m);
    state.socket.end();
    assert.equal(await untilNoTabs(port), true);
    assert.equal((await get(port, '/inspect')).status, 503);
  });

  it('ends a WebSocket whose frames break the protocol', async () => {
    const { port } = await newBridge();
    const bad = {
      unmasked: clientFrame(0x9, Buffer.from('hi'), { mask: false }),
      'long control frame': clientFrame(0x9, Buffer.alloc(126, 65)),
      'fragmented control frame': clientFrame(0x9, Buffer.from('x'), { fin: false }),
      'reserved bit': clientFrame(0x9, Buffer.from('x'), { rsv: 0x40 }),
      'reserved opcode': clientFrame(0x3, Buffer.from('x')),
    };
    for (const [name, bytes] of Object.entries(bad)) {
      const state = await openSocketTab(port);
      state.socket.write(bytes);
      await wait(100);
      assert.equal(state.ended, true, name);
      assert.equal(state.data.length, 0, name);
    }
    assert.equal(await untilNoTabs(port), true);
  });

  it('answers a ping sent a byte at a time, echoes the close code, and reads nothing after close', async () => {
    const { port } = await newBridge();
    const state = await openSocketTab(port);
    const ping = clientFrame(0x9, Buffer.from('abc'));
    for (const byte of ping) {
      state.socket.write(Buffer.from([byte]));
      await wait(2);
    }
    await wait(50);
    assert.deepEqual([...state.data], [0x8a, 3, ...Buffer.from('abc')]);
    state.data = Buffer.alloc(0);
    const code = Buffer.alloc(2);
    code.writeUInt16BE(1001, 0);
    state.socket.write(Buffer.concat([clientFrame(0x8, code), clientFrame(0x9, Buffer.from('late'))]));
    await wait(100);
    assert.deepEqual([...state.data], [0x88, 2, 0x03, 0xe9]);
    assert.equal(await untilNoTabs(port), true);
  });
});

describe('kensington-inspect command', () => {
  function run(args, env = {}) {
    return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
  }

  it('prints help', () => {
    const result = run(['--help']);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /Usage\n {2}npx kensington-inspect \[--port N\]/);
    assert.match(result.stdout, /\?__kensington_inspect__=1/);
    assert.match(result.stdout, /else any signal whose value contains it/);
    assert.match(result.stdout, /only pages on a local host/);
    assert.match(result.stdout, /must load kensington\/inspect, or dist\/kensington-inspect\.js/);
    assert.match(result.stdout, /KENSINGTON_INSPECT=1 and imports kensington\/inspect/);
    assert.match(result.stdout, /KENSINGTON_INSPECT_PORT=N/);
    assert.match(result.stdout, /slim build cannot be inspected/);
    assert.match(result.stdout, /GET \/why {10}inspect\.why\(\)\. Takes id or target, plus limit and since\./);
    assert.match(result.stdout, /GET \/checkpoint {3}inspect\.checkpoint\(\)/);
    assert.match(result.stdout, /Defaults to KENSINGTON_INSPECT_PORT when it is set/);
    assert.doesNotMatch(result.stdout, /why=|checkpoint=1/);
  });

  it('rejects unknown options and bad ports', () => {
    const unknown = run(['--nope']);
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /^Unknown option "--nope"\. Use --port N or --help\.\n/);
    for (const args of [['--port'], ['--port', 'abc'], ['--port', '70000']]) {
      const result = run(args);
      assert.equal(result.status, 1, args.join(' '));
      assert.match(result.stderr, /--port needs a number/);
    }
  });

  it('reads its default port from KENSINGTON_INSPECT_PORT, which --port overrides', async () => {
    const { port } = await newBridge();
    const other = await newBridge();
    const fromEnv = run([], { KENSINGTON_INSPECT_PORT: String(port) });
    assert.equal(fromEnv.status, 1);
    assert.match(fromEnv.stderr, new RegExp(`Port ${port} is already in use`));
    const overridden = run(['--port', String(other.port)], { KENSINGTON_INSPECT_PORT: String(port) });
    assert.equal(overridden.status, 1);
    assert.match(overridden.stderr, new RegExp(`Port ${other.port} is already in use`));
    for (const value of ['abc', '70000', '-1', '1.5']) {
      const result = run([], { KENSINGTON_INSPECT_PORT: value });
      assert.equal(result.status, 1, value);
      assert.match(result.stderr, /KENSINGTON_INSPECT_PORT needs a number from 0 to 65535\./, value);
    }
  });

  it('refuses to start when NODE_ENV is production', () => {
    const result = run(['--port', '0'], { NODE_ENV: 'production' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /will not start while NODE_ENV is production/);
  });

  it('reports a port that is already in use', async () => {
    const { port } = await newBridge();
    const result = run(['--port', String(port)]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(`Port ${port} is already in use`));
  });

  it('starts, prints its address, serves requests, and stops on SIGTERM', async () => {
    const child = spawn(process.execPath, [CLI, '--port', '0'], { env: { ...process.env, NODE_ENV: 'development' } });
    let output = '';
    const exited = new Promise(resolve => { child.on('exit', (code, signal) => { resolve({ code, signal }); }); });
    try {
      // Both lines are written together, so wait for the second before reading either.
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { reject(new Error(`no listening text. Output was ${output}`)); }, 5000);
        child.stdout.on('data', chunk => {
          output += chunk;
          if (output.includes('Open the page with')) {
            clearTimeout(timer);
            resolve();
          }
        });
      });
      const port = Number(/listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(output)[1]);
      assert.match(output, new RegExp(`__kensington_inspect_port__=${port}`));
      assert.match((await get(port, '/tabs')).text, /No tabs connected/);
      child.kill('SIGTERM');
      const { code } = await exited;
      assert.equal(code, 0);
    } finally {
      child.kill('SIGKILL');
    }
  });
});

// A page that reports a bundle position. The bridge resolves it when the dev server that
// served the page also serves the source map.
describe('kensington-inspect bridge source maps', () => {
  // Line 1 of the bundle maps to line 1 of app.ts and line 2 to line 2.
  const MAP = JSON.stringify({
    version: 3,
    file: 'bundle.js',
    sources: ['../src/app.ts'],
    names: [],
    mappings: 'AAAA;AACA',
  });

  function devServer(routes) {
    const server = http.createServer((req, res) => {
      const body = routes[req.url];
      res.writeHead(body === undefined ? 404 : 200, { 'Content-Type': 'application/json' });
      res.end(body ?? '');
    });
    return new Promise(resolve => {
      server.listen(0, '127.0.0.1', () => {
        pages.push({ close() { server.close(); server.closeAllConnections(); } });
        resolve(server.address().port);
      });
    });
  }

  async function answerFrom(routes, text, query = '') {
    const devPort = await devServer(routes);
    const { port } = await newBridge();
    await connectPage(port, { url: `http://127.0.0.1:${devPort}/index.html`, title: 'App', answer: () => text });
    return (await get(port, `/inspect${query}`)).text;
  }

  it('rewrites bundle positions to the original source and leaves other text alone', async () => {
    const text = await answerFrom(
      { '/dist/bundle.js.map': MAP },
      'effect#5 dist/bundle.js:2:1  runs=4\nsignal#1 "a" dist/bundle.js:1:1\nmissing.js:3:3 stays',
    );
    assert.equal(text, 'effect#5 src/app.ts:2:1  runs=4\nsignal#1 "a" src/app.ts:1:1\nmissing.js:3:3 stays\n');
  });

  it('maps JSON location fields and preserves labels and JSON escaping', async () => {
    const position = 'dist/bundle.js:1:1';
    const text = await answerFrom({ '/dist/bundle.js.map': MAP.replace('app.ts', 'app%22.ts') },
      JSON.stringify({ source: position, label: position }), '?format=json');
    assert.deepEqual(JSON.parse(text), { source: 'src/app".ts:1:1', label: position });
  });

  it('confines source map fetches to the page origin and disables automatic redirects', async t => {
    const calls = [];
    t.mock.method(globalThis, 'fetch', (url, options) => {
      calls.push([url, options.redirect]);
      if (url.endsWith('.map')) {
        return Promise.resolve(Response.redirect('https://example.com/redirected.map'));
      }
      const script = url.endsWith('/app.js') ? '//# sourceMappingURL=https://example.com/app.map' : 'x();';
      return Promise.resolve(new Response(script));
    });
    const mapper = createSourceMapper();
    assert.equal(await mapper.map('app.js:1:1 other.js:1:1', 'http://localhost'), 'app.js:1:1 other.js:1:1');
    const urls = ['http://localhost/app.js', 'http://localhost/other.js', 'http://localhost/other.js.map'];
    assert.deepEqual(calls, urls.map(url => [url, 'manual']));
  });

  it('resolves original paths against the final same-origin map URL', async t => {
    t.mock.method(globalThis, 'fetch', url => url.endsWith('/dist/bundle.js.map')
      ? Response.redirect('http://localhost/build/maps/bundle.map')
      : new Response(MAP));
    const mapper = createSourceMapper();
    assert.equal(await mapper.map('dist/bundle.js:1:1', 'http://localhost'), 'build/src/app.ts:1:1');
  });

  it('follows a sourceMappingURL comment when there is no neighboring .map file', async () => {
    const text = await answerFrom(
      {
        '/dist/bundle.js': 'console.log(1);\n//# sourceMappingURL=maps/bundle.map',
        '/dist/maps/bundle.map': MAP.replace('../src/app.ts', '../../src/app.ts'),
      },
      'effect#5 dist/bundle.js:2:1',
    );
    assert.equal(text, 'effect#5 src/app.ts:2:1\n');
  });

  it('prefers the map the script names over a stale neighboring .map file', async () => {
    const stale = MAP.replace('../src/app.ts', '../src/stale.ts');
    const text = await answerFrom(
      {
        '/dist/app.js': 'console.log(1);\n//# sourceMappingURL=current.map',
        '/dist/app.js.map': stale,
        '/dist/current.map': MAP,
      },
      'effect#5 dist/app.js:1:1',
    );
    assert.equal(text, 'effect#5 src/app.ts:1:1\n');
  });

  it('prefers a SourceMap header over the sourceMappingURL comment', async t => {
    const stale = MAP.replace('../src/app.ts', '../src/stale.ts');
    t.mock.method(globalThis, 'fetch', url => {
      if (url === 'http://localhost/dist/app.js') {
        const headers = { SourceMap: 'header.map' };
        return Promise.resolve(new Response('x();\n//# sourceMappingURL=app.js.map', { headers }));
      }
      return Promise.resolve(new Response(url.endsWith('/header.map') ? MAP : stale));
    });
    const mapper = createSourceMapper();
    assert.equal(await mapper.map('dist/app.js:1:1', 'http://localhost'), 'src/app.ts:1:1');
  });

  it('takes the sourceMappingURL directive before a comment that only mentions one', async t => {
    const stale = MAP.replace('../src/app.ts', '../src/old.ts');
    t.mock.method(globalThis, 'fetch', url => {
      if (url === 'http://localhost/dist/app.js') {
        const script = 'x();\n//# sourceMappingURL=named.map\n// see the sourceMappingURL= line above\n';
        return Promise.resolve(new Response(script));
      }
      return Promise.resolve(new Response(url.endsWith('/named.map') ? MAP : stale));
    });
    const mapper = createSourceMapper();
    assert.equal(await mapper.map('dist/app.js:1:1', 'http://localhost'), 'src/app.ts:1:1');
  });

  it('keeps percent escapes in a script path and fetches that script and its map', async t => {
    const calls = [];
    t.mock.method(globalThis, 'fetch', url => {
      calls.push(url);
      if (url === 'http://localhost/build/my%20bundle.js') {
        return Promise.resolve(new Response('x();\n//# sourceMappingURL=my%20bundle.js.map'));
      }
      if (url === 'http://localhost/build/my%20bundle.js.map') {
        return Promise.resolve(new Response(MAP));
      }
      return Promise.resolve(new Response('', { status: 404 }));
    });
    const mapper = createSourceMapper();
    assert.equal(await mapper.map('build/my%20bundle.js:1:1', 'http://localhost'), 'src/app.ts:1:1');
    assert.ok(calls.every(url => url.includes('/build/my%20bundle.js')), calls.join(', '));
    // A malformed escape is not part of a path, and the rest of the segment is not matched alone.
    assert.equal(await mapper.map('build/my%2zbundle.js:1:1', 'http://localhost'), 'build/my%2zbundle.js:1:1');
  });

  it('takes the sourceMappingURL comment that a debugId comment follows', async t => {
    const stale = MAP.replace('../src/app.ts', '../src/old.ts');
    t.mock.method(globalThis, 'fetch', url => {
      if (url === 'http://localhost/dist/app.js') {
        return Promise.resolve(new Response('x();\n//# sourceMappingURL=named.map\n//# debugId=1234-abcd\n'));
      }
      return Promise.resolve(new Response(url.endsWith('/named.map') ? MAP : stale));
    });
    const mapper = createSourceMapper();
    assert.equal(await mapper.map('dist/app.js:1:1', 'http://localhost'), 'src/app.ts:1:1');
  });

  it('reads an inline source map', async () => {
    const inline = `data:application/json;base64,${Buffer.from(MAP).toString('base64')}`;
    const text = await answerFrom({ '/dist/bundle.js': `x();\n//# sourceMappingURL=${inline}` }, 'effect#5 dist/bundle.js:1:1');
    assert.equal(text, 'effect#5 src/app.ts:1:1\n');
  });

  it('reads an inline source map longer than the tail of the script', async () => {
    const big = { ...JSON.parse(MAP), sourcesContent: ['y'.repeat(5000)] };
    const inline = `data:application/json;base64,${Buffer.from(JSON.stringify(big)).toString('base64')}`;
    assert.ok(inline.length > 2000);
    const text = await answerFrom({ '/dist/bundle.js': `x();\n//# sourceMappingURL=${inline}\n` }, 'effect#5 dist/bundle.js:1:1');
    assert.equal(text, 'effect#5 src/app.ts:1:1\n');
  });

  it('leaves a position alone when its line has no mapping of its own', async () => {
    // Line 1 maps, and line 2 is empty, so line 2 would otherwise borrow line 1's mapping.
    const sparse = MAP.replace('AAAA;AACA', 'AAAA');
    const text = await answerFrom({ '/dist/bundle.js.map': sparse }, 'a dist/bundle.js:1:1 b dist/bundle.js:2:5');
    assert.equal(text, 'a src/app.ts:1:1 b dist/bundle.js:2:5\n');
  });

  it('applies the sourceRoot of the map', async () => {
    const rooted = JSON.stringify({ ...JSON.parse(MAP), sourceRoot: '../lib/', sources: ['app.ts'] });
    const text = await answerFrom({ '/dist/bundle.js.map': rooted }, 'effect#5 dist/bundle.js:2:1');
    assert.equal(text, 'effect#5 lib/app.ts:2:1\n');
  });

  it('serves a rebuilt map at once', async () => {
    // Line 1 of the bundle maps to line 1 of app.ts. After the rebuild it maps to line 2.
    const maps = [MAP, JSON.stringify({ ...JSON.parse(MAP), mappings: 'AACA' })];
    let version = 0;
    const server = http.createServer((req, res) => {
      res.writeHead(req.url === '/dist/bundle.js.map' ? 200 : 404);
      res.end(req.url === '/dist/bundle.js.map' ? maps[version] : '');
    });
    const devPort = await new Promise(resolve => {
      server.listen(0, '127.0.0.1', () => {
        pages.push({ close() { server.close(); server.closeAllConnections(); } });
        resolve(server.address().port);
      });
    });
    const { port } = await newBridge();
    const answer = () => 'effect#5 dist/bundle.js:1:1';
    await connectPage(port, { url: `http://127.0.0.1:${devPort}/index.html`, title: 'App', answer });
    assert.equal((await get(port, '/inspect')).text, 'effect#5 src/app.ts:1:1\n');
    assert.equal((await get(port, '/inspect')).text, 'effect#5 src/app.ts:1:1\n');
    version = 1;
    assert.equal((await get(port, '/inspect')).text, 'effect#5 src/app.ts:2:1\n');
  });

  it('takes a sourceMappingURL directive with an indent before it', async t => {
    const stale = MAP.replace('../src/app.ts', '../src/stale.ts');
    t.mock.method(globalThis, 'fetch', url => {
      if (url === 'http://localhost/dist/app.js') {
        return Promise.resolve(new Response('x();\n  \t//# sourceMappingURL=current.map\n'));
      }
      return Promise.resolve(new Response(url.endsWith('/current.map') ? MAP : stale));
    });
    const mapper = createSourceMapper();
    assert.equal(await mapper.map('dist/app.js:1:1', 'http://localhost'), 'src/app.ts:1:1');
  });

  it('leaves the text as reported when no map is available', async () => {
    const text = await answerFrom({}, 'effect#5 dist/bundle.js:2:1');
    assert.equal(text, 'effect#5 dist/bundle.js:2:1\n');
  });

  it('gives up on maps from a dev server that hangs once the time for one answer is spent', async () => {
    const server = http.createServer(() => {});
    const devPort = await new Promise(resolve => {
      server.listen(0, '127.0.0.1', () => {
        pages.push({ close() { server.close(); server.closeAllConnections(); } });
        resolve(server.address().port);
      });
    });
    const mapper = createSourceMapper({ budgetMs: 200 });
    const text = Array.from({ length: 5 }, (_, index) => `dist/file${index}.js:1:1`).join('\n');
    const started = Date.now();
    assert.equal(await mapper.map(text, `http://127.0.0.1:${devPort}/index.html`), text);
    assert.ok(Date.now() - started < 1500, 'the answer waited past its budget');
  });

  it('keeps to the time for one answer without AbortSignal.any, as on Node 18', async () => {
    const server = http.createServer(() => {});
    const devPort = await new Promise(resolve => {
      server.listen(0, '127.0.0.1', () => {
        pages.push({ close() { server.close(); server.closeAllConnections(); } });
        resolve(server.address().port);
      });
    });
    const { any } = AbortSignal;
    AbortSignal.any = undefined;
    try {
      const mapper = createSourceMapper({ budgetMs: 200 });
      const started = Date.now();
      assert.equal(await mapper.map('dist/file.js:1:1', `http://127.0.0.1:${devPort}/index.html`), 'dist/file.js:1:1');
      assert.ok(Date.now() - started < 1500, 'the answer waited past its budget');
    } finally {
      AbortSignal.any = any;
    }
  });

  it('does not fetch for a page that is not on this machine', async () => {
    const { port } = await newBridge();
    const answer = () => 'effect#5 dist/bundle.js:2:1';
    await connectPage(port, { url: 'https://example.com/index.html', title: 'App', answer });
    assert.equal((await get(port, '/inspect')).text, 'effect#5 dist/bundle.js:2:1\n');
  });
});

describe('kensington-inspect bridge and Node processes', () => {
  const canRun = typeof process.getBuiltinModule === 'function';
  const SCRIPT = `
    import { signal } from 'kensington';
    import { inspect } from 'kensington/inspect';
    signal(41, 'nodeProbe');
    KEEP_ALIVE
  `;
  const root = fileURLToPath(new URL('../esm/', import.meta.url));

  function runNode(port, keepAlive, prelude = '') {
    const script = prelude + SCRIPT.replace('KEEP_ALIVE', keepAlive ? 'setInterval(() => {}, 1000);' : '');
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      cwd: root,
      env: { ...process.env, KENSINGTON_INSPECT: '1', KENSINGTON_INSPECT_PORT: String(port) },
    });
    pages.push({ close() { child.kill('SIGKILL'); } });
    return child;
  }

  async function waitFor(check) {
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const value = await check();
      if (value) { return value; }
      await new Promise(resolve => { setTimeout(resolve, 100); });
    }
    throw new Error('timed out');
  }

  it('lists a Node process as a tab and answers inspect for it', async t => {
    if (!canRun) { t.skip('process.getBuiltinModule needs Node 20.16 or 22.3'); return; }
    const { port } = await newBridge();
    const child = runNode(port, true);
    const tabs = await waitFor(async () => {
      const text = (await get(port, '/tabs')).text;
      return text.includes('node://') ? text : null;
    });
    assert.match(tabs, new RegExp(`^t1 {2}node://${child.pid}/esm {2}\\S+ \\(esm\\)$`, 'm'));
    const found = await get(port, '/inspect?query=nodeProbe');
    assert.equal(found.status, 200);
    assert.match(found.text, /^signal#\d+ "nodeProbe"/);
    assert.match(found.text, /value {2}41/);
    const why = await get(port, '/why?target=nodeProbe');
    assert.equal(why.status, 200);
    assert.match(why.text, /^why signal#\d+ "nodeProbe"/);
    for (const path of ['/inspect?query=nodeProbe&since=expired', '/why?target=nodeProbe&since=expired']) {
      const expired = await get(port, path);
      assert.equal(expired.status, 400);
      assert.match(expired.text, /unknown or expired checkpoint/);
    }
    const missing = await get(port, '/inspect?id=999999');
    assert.equal(missing.status, 404);
    assert.match(missing.text, /no entity with id 999999/);
    child.kill('SIGKILL');
    await waitFor(async () => (await get(port, '/tabs')).text.includes('No tabs connected'));
  });

  it('answers when the app limits the global HTTP agent to one socket', async t => {
    if (!canRun) { t.skip('process.getBuiltinModule needs Node 20.16 or 22.3'); return; }
    const { port } = await newBridge();
    runNode(port, true, "import http from 'node:http'; http.globalAgent.maxSockets = 1;\n");
    await waitFor(async () => (await get(port, '/tabs')).text.includes('node://'));
    const found = await get(port, '/inspect?query=nodeProbe');
    assert.equal(found.status, 200);
    assert.match(found.text, /^signal#\d+ "nodeProbe"/);
  });

  it('names the format of each runtime, and connects with a DOM such as happy-dom as globals', async t => {
    if (!canRun) { t.skip('process.getBuiltinModule needs Node 20.16 or 22.3'); return; }
    const { port } = await newBridge();
    const script = `
      import { createRequire } from 'node:module';
      globalThis.document = { title: 'shim' };
      globalThis.addEventListener = () => {};
      await import('kensington');
      await import('kensington/inspect');
      const require = createRequire(import.meta.url);
      require('kensington');
      require('kensington/inspect');
      setInterval(() => {}, 1000);
    `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      cwd: root,
      env: { ...process.env, KENSINGTON_INSPECT: '1', KENSINGTON_INSPECT_PORT: String(port), JEST_WORKER_ID: '3' },
    });
    pages.push({ close() { child.kill('SIGKILL'); } });
    const tabs = await waitFor(async () => {
      const text = (await get(port, '/tabs')).text;
      return text.includes('/cjs') && text.includes('/esm') ? text : null;
    });
    assert.match(tabs, new RegExp(`node://${child.pid}/esm {2}\\S+ \\(jest worker 3, esm\\)`));
    assert.match(tabs, new RegExp(`node://${child.pid}/cjs {2}\\S+ \\(jest worker 3, cjs\\)`));
    child.kill('SIGKILL');
  });

  it('waits to connect a Node process while a fake clock replaces node:timers', async t => {
    if (!canRun) { t.skip('process.getBuiltinModule needs Node 20.16 or 22.3'); return; }
    const { port } = await newBridge();
    // Shaped like @sinonjs/fake-timers installed before kensington loaded. Node's sockets clear
    // timers through it, and it warns about each one it did not make.
    const script = `
      import { createRequire } from 'node:module';
      const timers = createRequire(import.meta.url)('node:timers');
      const names = ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval'];
      const clock = { tick() {} };
      const real = {};
      for (const name of names) {
        real[name] = globalThis[name];
        clock['_' + name] = real[name];
        const fake = function fake() { return {}; };
        fake.clock = clock;
        globalThis[name] = fake;
        timers[name] = fake;
      }
      await import('kensington');
      await import('kensington/inspect');
      real.setInterval(() => {}, 1000);
      real.setTimeout(() => {
        process.stdout.write('uninstalled');
        for (const name of names) {
          globalThis[name] = real[name];
          timers[name] = real[name];
        }
      }, 1500);
    `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      cwd: root,
      env: { ...process.env, KENSINGTON_INSPECT: '1', KENSINGTON_INSPECT_PORT: String(port) },
    });
    pages.push({ close() { child.kill('SIGKILL'); } });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    await new Promise(resolve => { setTimeout(resolve, 1200); });
    assert.match((await get(port, '/tabs')).text, /No tabs connected/);
    await waitFor(async () => (await get(port, '/tabs')).text.includes(`node://${child.pid}/esm`));
    assert.equal(output, 'uninstalled');
    child.kill('SIGKILL');
  });

  it('connects soon after a long-installed fake clock is removed, without the slow retry', async t => {
    if (!canRun) { t.skip('process.getBuiltinModule needs Node 20.16 or 22.3'); return; }
    const { port } = await newBridge();
    // Removed after the quick retries would have run out, when a failed attempt waits 30 seconds.
    const script = `
      import { createRequire } from 'node:module';
      const timers = createRequire(import.meta.url)('node:timers');
      const names = ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval'];
      const clock = { tick() {} };
      const real = {};
      for (const name of names) {
        real[name] = globalThis[name];
        clock['_' + name] = real[name];
        const fake = function fake() { return {}; };
        fake.clock = clock;
        globalThis[name] = fake;
        timers[name] = fake;
      }
      await import('kensington');
      await import('kensington/inspect');
      real.setInterval(() => {}, 1000);
      real.setTimeout(() => {
        process.stdout.write('uninstalled');
        for (const name of names) {
          globalThis[name] = real[name];
          timers[name] = real[name];
        }
      }, 9000);
    `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      cwd: root,
      env: { ...process.env, KENSINGTON_INSPECT: '1', KENSINGTON_INSPECT_PORT: String(port) },
    });
    pages.push({ close() { child.kill('SIGKILL'); } });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    await new Promise(resolve => { setTimeout(resolve, 8800); });
    assert.match((await get(port, '/tabs')).text, /No tabs connected/);
    await waitFor(async () => (await get(port, '/tabs')).text.includes(`node://${child.pid}/esm`));
    assert.equal(output, 'uninstalled');
    child.kill('SIGKILL');
  });

  it('renames a Node tab when the test file it runs changes, without an inspect request', async t => {
    if (!canRun) { t.skip('process.getBuiltinModule needs Node 20.16 or 22.3'); return; }
    const { port } = await newBridge();
    // A vitest worker run with --no-isolate moves on to the next file in the same process.
    const script = `
      globalThis.__vitest_worker__ = { filepath: '/app/first.test.js' };
      await import('kensington');
      await import('kensington/inspect');
      setTimeout(() => { globalThis.__vitest_worker__.filepath = '/app/second.test.js'; }, 300);
      setInterval(() => {}, 1000);
    `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      cwd: root,
      env: { ...process.env, KENSINGTON_INSPECT: '1', KENSINGTON_INSPECT_PORT: String(port) },
    });
    pages.push({ close() { child.kill('SIGKILL'); } });
    await waitFor(async () => (await get(port, '/tabs')).text.includes('node://'));
    const tabs = await waitFor(async () => {
      const text = (await get(port, '/tabs')).text;
      return text.includes('second.test.js') ? text : null;
    });
    assert.match(tabs, new RegExp(`node://${child.pid}/esm {2}second\\.test\\.js \\(esm\\)`));
    child.kill('SIGKILL');
  });

  it('renames only node tabs from a title message', async () => {
    const { port } = await newBridge();
    await connectPage(port, { url: 'node://9/esm', title: 'a.test.js', answer: () => '' });
    const post = body => fetch(`http://127.0.0.1:${port}${BASE}/title`, { method: 'POST', body: JSON.stringify(body) });
    assert.equal((await post({ url: 'node://9/esm', title: 'b.test.js' })).status, 204);
    assert.equal((await post({ url: 'http://127.0.0.1/', title: 'x' })).status, 400);
    assert.match((await get(port, '/tabs')).text, /node:\/\/9\/esm {2}b\.test\.js/);
  });

  it('replaces the older connection of the same Node runtime and tells it not to reconnect', async () => {
    const { port } = await newBridge();
    const events = [];
    const old = await new Promise(resolve => {
      const headers = { Accept: 'text/event-stream' };
      const req = http.get(`http://127.0.0.1:${port}${BASE}/events?url=node://7/cjs&title=a.test.cjs`, { headers }, res => {
        res.setEncoding('utf8');
        res.on('data', chunk => { events.push(chunk); });
        res.on('end', () => { events.push('end'); });
        res.once('data', () => { resolve(req); });
      });
    });
    pages.push({ close() { old.destroy(); } });
    await connectPage(port, { url: 'node://7/cjs', title: 'b.test.cjs', answer: () => 'from b' });
    await connectPage(port, { url: 'node://7/esm', title: 'b.test.cjs', answer: () => 'from esm' });
    assert.match(events.join(''), /event: replaced\ndata: \{\}\n\n/);
    assert.equal(events.at(-1), 'end');
    const tabs = (await get(port, '/tabs')).text;
    assert.doesNotMatch(tabs, /a\.test\.cjs/);
    assert.match(tabs, /node:\/\/7\/cjs {2}b\.test\.cjs/);
    assert.match(tabs, /node:\/\/7\/esm {2}b\.test\.cjs/);
  });

  it('stops the client of an older runtime in the process when a newer one takes its slot', async t => {
    if (!canRun) { t.skip('process.getBuiltinModule needs Node 20.16 or 22.3'); return; }
    const { port } = await newBridge();
    // A newer runtime, such as the next test file jest runs in band, takes the slot on node:http,
    // which every runtime in the thread shares, and stops this one's client for good.
    const script = `
      await import('kensington');
      await import('kensington/inspect');
      const http = process.getBuiltinModule('node:http');
      const stop = http[Symbol.for('kensington.inspect.bridge-client.v1 node://' + process.pid + '/esm')];
      setTimeout(() => { stop?.(); }, 500);
      setInterval(() => {}, 1000);
    `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      cwd: root,
      env: { ...process.env, KENSINGTON_INSPECT: '1', KENSINGTON_INSPECT_PORT: String(port) },
    });
    pages.push({ close() { child.kill('SIGKILL'); } });
    await waitFor(async () => (await get(port, '/tabs')).text.includes('node://'));
    await waitFor(async () => !(await get(port, '/tabs')).text.includes('node://'));
    // The first retry would come after one second.
    await new Promise(resolve => { setTimeout(resolve, 1500); });
    assert.doesNotMatch((await get(port, '/tabs')).text, /node:\/\//);
    child.kill('SIGKILL');
  });

  it('never keeps a finished Node process alive while a bridge is running', async t => {
    if (!canRun) { t.skip('process.getBuiltinModule needs Node 20.16 or 22.3'); return; }
    const { port } = await newBridge();
    const child = runNode(port, false);
    const code = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { reject(new Error('the process did not exit')); }, 5000);
      child.on('exit', exitCode => { clearTimeout(timer); resolve(exitCode); });
    });
    assert.equal(code, 0);
  });

  it('exits quietly when no bridge is running', async t => {
    if (!canRun) { t.skip('process.getBuiltinModule needs Node 20.16 or 22.3'); return; }
    const child = runNode(1, false);
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    const code = await new Promise(resolve => { child.on('exit', resolve); });
    assert.equal(code, 0);
    // The development-only warning is expected. Nothing about the missing bridge should follow it.
    assert.equal(stderr.replace(/^Kensington inspect is ON\..*\n/, ''), '');
  });
});
