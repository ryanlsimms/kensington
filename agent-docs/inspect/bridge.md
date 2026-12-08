# Inspect from a terminal

> Use this file to query a live browser page from a terminal with `npx kensington-inspect`. Reading the output is in [start.md](start.md).

## From a terminal, against a live page

Start the bridge when you need terminal access during a diagnostic session. Connect a separate tab with Inspect enabled, and close it after verifying the fix. Stop the bridge if you started it for that session. See the [local debugging workflow](../inspect.md#local-debugging-workflow).

`npx kensington-inspect` starts a bridge on `127.0.0.1:4001` that works with any dev server. Open the page with `?__kensington_inspect__=1`, then query it with `curl`. The page must load the inspect entry, as in [start.md](start.md#turn-it-on). Turning inspect on in the URL is not enough. The page connects within about 10 seconds, even if it was opened first, over a WebSocket to `ws://127.0.0.1:<port>/__kensington_inspect__/events`, and sends its answers in POSTs. A Node process uses a Server-Sent Events stream. Playwright does not count the WebSocket as network activity, so `page.goto(url, { waitUntil: 'networkidle' })` and `waitForLoadState('networkidle')` still resolve with inspect on and the bridge running. A page tries when it loads, again 2 seconds later, and then every 10 seconds. A browser logs each failed attempt to its console and cannot be told not to, so after the first failure the page logs one `console.info` note saying the refused connection to `127.0.0.1:<port>` is inspect looking for `npx kensington-inspect`, is harmless, and repeats every 10 seconds until the bridge runs. A page whose bridge went away tries again after a second first. A Node process tries after 1, 2, and 5 seconds, then every 30 seconds. It waits while a fake clock replaces `node:timers` and connects within about a second of it being removed. Reloading the page connects it at once.

```bash
npx kensington-inspect                                   # in one terminal. Use node node_modules/kensington/bin/kensington-inspect.js if npx cannot find it
curl http://127.0.0.1:4001/tabs
curl http://127.0.0.1:4001/inspect
curl 'http://127.0.0.1:4001/inspect?query=cart'
curl 'http://127.0.0.1:4001/inspect?query=cart&limit=0'    # every match
curl 'http://127.0.0.1:4001/inspect?id=57'
curl 'http://127.0.0.1:4001/inspect?kind=effect&sort=time&limit=10'
curl 'http://127.0.0.1:4001/inspect?group=source'
curl 'http://127.0.0.1:4001/inspect?format=json'           # the summary as JSON
curl 'http://127.0.0.1:4001/inspect?selector=%23save'
curl 'http://127.0.0.1:4001/why?target=%23total'           # target=<selector or label>
since=$(curl -fsS http://127.0.0.1:4001/checkpoint)
# Reproduce the issue, then use the same checkpoint in both reads.
curl -fsS "http://127.0.0.1:4001/inspect?since=$since&format=json"
curl -fsS "http://127.0.0.1:4001/why?target=%23total&since=$since"
```

- Quote the URL, because zsh treats an unquoted `?` as a glob and answers `no matches found`.
- `npx` finds the command only in an app installed after the command was added. In an older install, run `node node_modules/kensington/bin/kensington-inspect.js`, or reinstall.
- `?tab=` picks a tab by part of its url or title, or by id from `/tabs`. It is required when more than one tab is connected. An id such as `t48213` matches only that tab. Ids start at a random number below one million each time the bridge starts, so the number in an example varies. After a reload, or a bridge restart, the page connects with a new id, so an old id answers 404 with the current list instead of reaching another page or process. The `X-Kensington-Tab` response header names the tab that answered.
- Each route but `/tabs` calls the in-page function of the same name and takes `tab`. `GET /inspect` calls `inspect()` and takes `id`, `query`, `kind`, `sort`, `group`, `selector`, `limit`, `format`, and `since`. `GET /why` calls `inspect.why()` and takes `id` or `target` plus `limit` and `since`. `GET /checkpoint` calls `inspect.checkpoint()` and returns a token. `GET /tabs` takes no parameters.
- An unknown parameter, such as a misspelled `?qeury=`, answers 400 with `inspect: unknown parameter "qeury". Use ...` and the parameters that route takes. It is never treated as a summary, so it cannot move the baseline by accident. Invalid options and expired checkpoints return 400 in either format. An ID or query that finds no entity returns 404. A checkpoint that cannot be created returns 500.
- On `/inspect`, use `id` with optional `since`, or `query` with optional `limit` and `since`. `limit` is a whole number, 20 by default, and `0` means no limit. Omit `limit` for JSON summaries. `format=text` is valid on summaries and listings. Choose one of grouping or sorting. Grouped counts take no `since`. `sort=time` applies to effects, computeds, and bindings.
- On `/why`, use `id` for an entity ID or `target` for a label or browser CSS selector. For example, `/why?id=57` explains entity 57 and `/why?target=57` looks for the label `"57"`. `limit` is how many matches to explain, from 1 to 5, with a default of 5. When you supply `tab` for a checkpoint, use the same tab for subsequent reads.
- A Node process started with `KENSINGTON_INSPECT=1` also connects, and appears in `/tabs` as `node://<pid>/esm` or `node://<pid>/cjs`, with `/thread-<id>` inside a worker thread. Its title names the script or test file, plus the jest or vitest worker and the format. When a runner moves to another test file in the same process, as with `vitest --no-isolate`, the title follows within about half a second, without an inspect request. Only the newest runtime of each format and thread in a process keeps a client. When jest runs the next test file in band, the previous file's client stops and never reconnects, so it neither keeps that file's environment in memory nor takes the tab back. A process with happy-dom or jsdom globals connects the same way. It connects once it loads `kensington/inspect`. That reaches signals on a server that no browser shows. It needs Node 20.16 or 22.3 or later, and it never keeps a finished process alive. Source maps are fetched again on every request, so a rebuild shows at once.
- Two tabs with one pid are ESM and CommonJS copies (`node://<pid>/esm` and `node://<pid>/cjs`), a worker thread, or a stale tab. Pick one with `?tab=`. A CommonJS tab sees only what was created through `require`, as [start.md](start.md#limits) says.
- Locations in bundled code are shown as the original source when the dev server also serves the source map, as in `src/components/card.ts:62:19` instead of `client.js:8574:17`. The bridge reads `<file>.map`, or the last `sourceMappingURL` comment, including an inline `data:` map. It applies the map's `sourceRoot`. Scripts, external maps, and redirects must share the local page's origin. JSON responses rewrite structured location fields and preserve labels and signal values. A position is rewritten only when its line has a mapping of its own. Otherwise, and when no map is found, the bundle position stays. Maps for one answer are fetched for at most 5 seconds in all, and locations not resolved by then stay as the page reported them.
- Each no-argument `/inspect` call moves the baseline, so two calls around an action give the change between them. Use `?query=`, `?id=`, or a listing for a read that does not move it. Add `since=TOKEN` to an ID or query lookup to keep the checkpoint window when drilling down.
- A page stays listed until its connection drops. A tab whose WebSocket drops without a close frame disappears at once. After a script that drove a browser is killed, an old tab can linger for a while, so pass `?tab=` with the id from `/tabs`.
- From a Node script that drives its own browser, keep the page open while you query the bridge. Playwright example that reads the summary from inside the page.

```js
const page = await browser.newPage();
await page.goto('http://localhost:3000/?__kensington_inspect__=1');
await page.waitForFunction(() => typeof window.__kensington_inspect__ === 'function');
await page.click('#save');
console.log(await page.evaluate(() => window.__kensington_inspect__()));
```

- If `/tabs` says no tab is connected, it explains what a page needs, and says a page connects within about 10 seconds, and a Node process within 30 seconds. Open the page with `?__kensington_inspect__=1`, make sure it loads the inspect entry, or ask the user to reload it. A tab disappears when its page closes, so from a script that drives its own browser, call `__kensington_inspect__()` inside the page, or keep the page open while you query the bridge. A page that runs only the slim build never connects. A page under a paused Playwright `page.clock` still connects.
- Use another port with `npx kensington-inspect --port 4002` and `&__kensington_inspect_port__=4002` in the page URL, or `KENSINGTON_INSPECT_PORT=4002` for a Node process. The bridge also reads `KENSINGTON_INSPECT_PORT` as its default port, so one exported value sets both sides. `--port` overrides it. When several agents or scripts share one machine, give each its own port, because a page without the param connects to whatever bridge holds 4001.
- A page with inspect on tries to reach the bridge even when you only call `__kensington_inspect__()` in the page. With no bridge running, the browser console shows one `WebSocket connection to 'ws://127.0.0.1:4001/...' failed` error per attempt. That is expected and is not an app error.
- Only this machine can connect, and it will not start when `NODE_ENV` is `production`. A page on another site cannot list tabs, register a tab, or send a request to one. A browser request with no `Origin` header, such as from an image or a link on another site, is refused by its `Sec-Fetch-Site` and `Sec-Fetch-Mode` headers. Opening a bridge URL by typing it in the address bar still works.
- The events route answers only `Accept: text/event-stream`, which the Node client sends. A request whose target is not a valid URL gets 400. An unexpected error answers 500, and one that escapes a request is logged while the bridge keeps running.
- A page served over HTTPS cannot connect in WebKit (Safari), which blocks `ws://127.0.0.1` as mixed content. Chromium connects. Serve the page over http on a local host to inspect it in WebKit.
- Only pages on a local host connect. That is `localhost`, `127.0.0.1`, `[::1]`, or a name ending in `.localhost` or `.test`, the same hosts where the URL param turns inspect on. A page on another host that opts in with `globalThis.__kensington_inspect_allow__ = true` does not connect. Call `__kensington_inspect__()` inside that page instead.
- A tab's url and title are updated each time it answers, so after a single-page app navigates, `/tabs` shows the new values once the tab has answered a request.
- `GET /inspect?format=json` returns JSON for errors as well. Errors use the same HTTP status as the text response. A tab's JSON summary with an `error` field keeps its summary fields. Other failures use a body with `version`, `type: "error"`, and `error`.
- An answer over 16 MB is refused with 502. Ask for less with `limit=` or a narrower query.

## Hints in the output

The output names in-page calls, since the page and the bridge share one text. Over the bridge, use the route each one maps to.

| Hint in the output | Route |
|---|---|
| `inspect.why(8)`, `inspect.why('#total')` | `/why?id=8`, `/why?target=%23total` |
| `inspect(57)`, `inspect('cart')` | `/inspect?id=57`, `/inspect?query=cart` |
| `Pass { limit: 0 }`, `inspect('cart', { limit: 0 })` | add `&limit=0` |
| `inspect({ kind: 'effect' })`, `{ sort: 'time' }` | `/inspect?kind=effect`, `&sort=time` |
| `inspect.checkpoint()` | `/checkpoint` |
| `{ since: token }` | add `&since=TOKEN` |
| `{ format: 'json' }` | add `&format=json` |
| `inspect.repeat(action)` | none. Run it in the page or the process |
