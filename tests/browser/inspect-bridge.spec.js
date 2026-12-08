import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

import { expect, loadBoth, test, withInspect } from './config/fixtures.js';

const CLI = fileURLToPath(new URL('../../bin/kensington-inspect.js', import.meta.url));

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => { resolve(port); });
    });
  });
}

// Starts the real command and resolves once it prints its address.
function startCli(port) {
  const child = spawn(process.execPath, [CLI, '--port', String(port)], {
    env: { ...process.env, NODE_ENV: 'development' },
  });
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => { reject(new Error(`bridge did not start. Output was ${output}`)); }, 5000);
    child.stdout.on('data', chunk => {
      output += chunk;
      if (output.includes('listening on')) {
        clearTimeout(timer);
        resolve(child);
      }
    });
    child.once('exit', code => { reject(new Error(`bridge exited with ${code}. Output was ${output}`)); });
  });
}

async function waitForTab(port) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const response = await fetch(`http://127.0.0.1:${port}/tabs`);
    const text = await response.text();
    if (!text.includes('No tabs connected')) {
      return text;
    }
    await new Promise(resolve => { setTimeout(resolve, 250); });
  }
  throw new Error('the page never connected to the bridge');
}

test('inspect bridge: a page opened before the bridge connects once the bridge starts', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  test.setTimeout(30000);
  const port = await freePort();
  const url = `http://localhost:3847/?__kensington_inspect__=1&__kensington_inspect_port__=${port}`;
  await page.goto(url);
  await page.evaluate(async ([src, inspectSrc]) => {
    const { signal } = await import(src);
    await import(inspectSrc);
    globalThis.bridgeProbe = signal(7, 'bridgeProbe');
  }, withInspect(bundle));
  // The first connection attempt fails because nothing is listening yet. The page must
  // keep retrying on its own.
  await page.waitForTimeout(500);
  const bridge = await startCli(port);
  try {
    const tabs = await waitForTab(port);
    expect(tabs).toContain(`localhost:3847/?__kensington_inspect__=1&__kensington_inspect_port__=${port}`);

    const summary = await (await fetch(`http://127.0.0.1:${port}/inspect`)).text();
    expect(summary).toMatch(/^kensington inspect {2}tick=\d+\nsignals=/);

    const byQuery = await (await fetch(`http://127.0.0.1:${port}/inspect?query=bridgeProbe`)).text();
    expect(byQuery).toMatch(/^signal#\d+ "bridgeProbe"/);
    expect(byQuery).toContain('value  7');

    const listing = await (await fetch(`http://127.0.0.1:${port}/inspect?kind=signal&limit=0`)).text();
    expect(listing).toMatch(/^signal, since last summary \(\d+\)\n {2}signal#\d+ "bridgeProbe"/);

    const checkpoint = await fetch(`http://127.0.0.1:${port}/checkpoint`);
    const since = (await checkpoint.text()).trim();
    expect(since).toMatch(/^cp-/);
    await page.evaluate(() => { globalThis.bridgeProbe.set(8); });
    const measured = await fetch(`http://127.0.0.1:${port}/inspect?since=${since}&format=json`);
    expect((await measured.json()).sets).toEqual([expect.objectContaining({ label: 'bridgeProbe', count: 1 })]);
    const why = await fetch(`http://127.0.0.1:${port}/why?target=bridgeProbe&since=${since}`);
    expect(await why.text()).toMatch(/^why signal#\d+ "bridgeProbe"/);
    const id = /^signal#(\d+)/.exec(byQuery)[1];
    for (const lookup of [`id=${id}`, 'query=bridgeProbe']) {
      const detail = await fetch(`http://127.0.0.1:${port}/inspect?${lookup}&since=${since}`);
      expect(detail.status).toBe(200);
      expect(await detail.text()).toMatch(/since checkpoint {2}sets=\+1/);
    }
    const byId = await fetch(`http://127.0.0.1:${port}/why?id=${id}&limit=1`);
    expect(await byId.text()).toMatch(/^why signal#\d+ "bridgeProbe"/);
    await page.evaluate(async ([src, label]) => {
      const { signal } = await import(src);
      globalThis.numericLabel = signal(9, label);
    }, [bundle, id]);
    const byLabel = await fetch(`http://127.0.0.1:${port}/why?target=${id}&limit=1`);
    expect(await byLabel.text()).toMatch(new RegExp(`^why signal#\\d+ "${id}"`));

    const badKind = await fetch(`http://127.0.0.1:${port}/inspect?kind=nope`);
    expect(badKind.status).toBe(400);
    expect(await badKind.text()).toMatch(/unknown kind "nope"/);

    const expired = await fetch(`http://127.0.0.1:${port}/inspect?since=expired`);
    const expiredJson = await fetch(`http://127.0.0.1:${port}/inspect?since=expired&format=json`);
    expect(expired.status).toBe(400);
    expect(expiredJson.status).toBe(expired.status);
    expect(await expired.text()).toMatch(/unknown or expired checkpoint/);
    expect((await expiredJson.json()).error).toMatch(/unknown or expired checkpoint/);
  } finally {
    bridge.kill('SIGTERM');
  }
});

test('inspect bridge: a page opened after the bridge connects and answers', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  test.setTimeout(30000);
  const port = await freePort();
  const bridge = await startCli(port);
  try {
    await page.goto(`http://localhost:3847/?__kensington_inspect__=1&__kensington_inspect_port__=${port}`);
    await page.evaluate(loadBoth, withInspect(bundle));
    await waitForTab(port);
    const text = await (await fetch(`http://127.0.0.1:${port}/inspect?tab=3847`)).text();
    expect(text).toMatch(/^kensington inspect /);
  } finally {
    bridge.kill('SIGTERM');
  }
});

test('inspect bridge: a page with inspect off never connects', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  test.setTimeout(30000);
  const port = await freePort();
  const bridge = await startCli(port);
  try {
    await page.goto(`http://localhost:3847/?__kensington_inspect__=0&__kensington_inspect_port__=${port}`);
    await page.evaluate(loadBoth, withInspect(bundle));
    await page.waitForTimeout(1500);
    const tabs = await (await fetch(`http://127.0.0.1:${port}/tabs`)).text();
    expect(tabs).toContain('No tabs connected');
  } finally {
    bridge.kill('SIGTERM');
  }
});

test('inspect bridge: a page with no bridge retries slowly instead of every second', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  test.setTimeout(30000);
  const port = await freePort();
  // The page connects through a WebSocket, which Playwright's request events do not report.
  await page.addInitScript(() => {
    const Native = globalThis.WebSocket;
    globalThis.socketAttempts = [];
    globalThis.WebSocket = class extends Native {
      constructor(...args) {
        super(...args);
        globalThis.socketAttempts.push(String(args[0]));
      }
    };
  });
  const notes = [];
  page.on('console', message => {
    if (message.type() === 'info') { notes.push(message.text()); }
  });
  await page.goto(`http://localhost:3847/?__kensington_inspect__=1&__kensington_inspect_port__=${port}`);
  await page.evaluate(loadBoth, withInspect(bundle));
  await page.waitForTimeout(6500);
  // Attempts at 0s and 2s. The next comes 10s later, and every 10s after that.
  const countAttempts = () => page.evaluate(
    prefix => globalThis.socketAttempts.filter(url => url.startsWith(prefix)).length,
    `ws://127.0.0.1:${port}/`,
  );
  expect(await countAttempts()).toBe(2);
  await expect.poll(countAttempts, { timeout: 12000 }).toBeGreaterThanOrEqual(3);
  const note = notes.find(text => text.includes('the refused connection'));
  expect(note).toContain(`the refused connection to 127.0.0.1:${port} is inspect looking for npx kensington-inspect.`);
});

test('inspect bridge: a page with inspect on and a bridge running reaches networkidle', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  test.setTimeout(30000);
  const port = await freePort();
  const bridge = await startCli(port);
  try {
    // The page loads inspect while it loads, so it connects before the network can go idle.
    // WebKit resolves an import in an init script against no base, so the URLs are made whole first.
    await page.addInitScript(([src, inspectSrc]) => {
      import(new URL(src, location.href).href).then(() => import(new URL(inspectSrc, location.href).href));
    }, withInspect(bundle));
    // An open EventSource stream kept the page from ever reaching networkidle.
    await page.goto(`http://localhost:3847/?__kensington_inspect__=1&__kensington_inspect_port__=${port}`, {
      waitUntil: 'networkidle',
      timeout: 10000,
    });
    await waitForTab(port);
    const text = await (await fetch(`http://127.0.0.1:${port}/inspect?tab=3847`)).text();
    expect(text).toMatch(/^kensington inspect /);
  } finally {
    bridge.kill('SIGTERM');
  }
});

test('inspect bridge: group and selector reach the page', async ({ page, bundle }) => {
  test.skip(bundle.includes('slim'), 'inspect is stubbed in the slim build');
  test.setTimeout(30000);
  const port = await freePort();
  const bridge = await startCli(port);
  try {
    await page.goto(`http://localhost:3847/?__kensington_inspect__=1&__kensington_inspect_port__=${port}`);
    await page.evaluate(async ([src, inspectSrc]) => {
      const { signal, t } = await import(src);
      await import(inspectSrc);
      document.body.append(t.button({ id: 'save', title: signal('Save') }, 'Save').toElement());
    }, withInspect(bundle));
    await waitForTab(port);
    const grouped = await (await fetch(`http://127.0.0.1:${port}/inspect?group=source&limit=0`)).text();
    expect(grouped).toMatch(/^entities by source \(\d+\)/);
    const bySelector = await (await fetch(`http://127.0.0.1:${port}/inspect?selector=%23save`)).text();
    expect(bySelector).toMatch(/^bindings matching #save, since load \(1\)\n {2}binding#\d+ button#save/);
    const byValue = await (await fetch(`http://127.0.0.1:${port}/inspect?query=Save`)).text();
    // Only the title signal holds "Save", so the query opens its detail. The text that says nothing
    // matches also contains "Save", so the row itself is pinned.
    expect(byValue).toMatch(/^signal#\d+\n {2}value {2}"Save"\n {2}subscribers \(1\) {2}binding#\d+\n/);
  } finally {
    bridge.kill('SIGTERM');
  }
});
