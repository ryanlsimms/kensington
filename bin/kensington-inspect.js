#!/usr/bin/env node
import { ACTIVE_PARAM, DEFAULT_BRIDGE_PORT, PORT_PARAM } from '../esm/lib/inspect/shared.js';
import { startBridge } from './lib/inspect-bridge.js';

const HELP = `kensington-inspect

Lets a terminal read the inspect() output of a page running in a browser, or of a Node
process. Works with any dev server. Start it, then open the page with ?${ACTIVE_PARAM}=1 in the URL.

The page must load kensington/inspect, or dist/kensington-inspect.js beside a dist build.
The URL param alone turns inspect on but does not connect the page.
A Node process connects when it starts with KENSINGTON_INSPECT=1 and imports kensington/inspect.
A page or process that runs only the slim build cannot be inspected. Use dist/kensington.js
instead of kensington.slim.js.

Usage
  npx kensington-inspect [--port N]

Options
  --port N   Port to listen on. Defaults to KENSINGTON_INSPECT_PORT when it is set, else ${DEFAULT_BRIDGE_PORT}.
             When it is not ${DEFAULT_BRIDGE_PORT}, open the page with &${PORT_PARAM}=N, or start a Node
             process with KENSINGTON_INSPECT_PORT=N.
  --help     Show this text.

Routes
  Each route but /tabs calls the in-page function of the same name and takes tab.
  GET /tabs         The connected tabs.
  GET /inspect      inspect(). Takes id, query, kind, sort, group, selector, limit, format, and since.
  GET /why          inspect.why(). Takes id or target, plus limit and since.
  GET /checkpoint   inspect.checkpoint(). Returns a token to pass as since.

Queries (each is one curl)
  curl http://127.0.0.1:${DEFAULT_BRIDGE_PORT}/tabs
  curl http://127.0.0.1:${DEFAULT_BRIDGE_PORT}/inspect
  curl 'http://127.0.0.1:${DEFAULT_BRIDGE_PORT}/inspect?query=cart&limit=0'
  curl 'http://127.0.0.1:${DEFAULT_BRIDGE_PORT}/inspect?id=57'
  curl 'http://127.0.0.1:${DEFAULT_BRIDGE_PORT}/inspect?kind=effect&sort=time&limit=10'
  curl 'http://127.0.0.1:${DEFAULT_BRIDGE_PORT}/inspect?group=source'
  curl 'http://127.0.0.1:${DEFAULT_BRIDGE_PORT}/inspect?selector=%23save'
  curl 'http://127.0.0.1:${DEFAULT_BRIDGE_PORT}/why?target=%23total'
  curl http://127.0.0.1:${DEFAULT_BRIDGE_PORT}/checkpoint
  curl 'http://127.0.0.1:${DEFAULT_BRIDGE_PORT}/why?target=%23total&since=TOKEN'

Parameters
  tab       Part of a tab's url or title, or a tab id from /tabs. Needed when several tabs are open.
            A tab id such as t3 matches only that tab. The X-Kensington-Tab response header names the tab that answered.
  id        Entity id.
  query     Exact label, else any label or source path that contains it, else any signal whose value contains it.
  kind      signal, computed, effect, binding, or unused.
  sort      time. Omit group and kind=signal when sorting.
  group     source or label. Counts entities instead of listing them.
  selector  CSS selector. Lists the bindings whose element matches, browser tabs only.
  limit     For /inspect text output, defaults to 20 and 0 means no limit. For /why, 1 to 5, default 5.
  format    text (the default) or json. json returns the full summary. Only since and tab can be combined with it.
  since     A token from /checkpoint. Measures a summary, ungrouped listing, entity lookup, or why from that point.
  target    For /why. A label or browser CSS selector. Use id for a numeric entity ID. Walks back to the signals
            it reads and names the first place a change could have stopped. For a signal, walks forward.
  On /inspect, use either id with optional since, or query with optional limit and since.
  Grouped counts take no since. With format=json, errors are JSON too.
  An unknown parameter is refused, so a misspelled one never turns into a summary that moves the baseline.

Bundled code is shown as the original source when the dev server also serves the source map.
Pages and Node processes started with KENSINGTON_INSPECT=1 both appear in /tabs.
inspect.repeat() takes a function, so it is not available here. Run it in the page or the process.

Only this machine can connect, and only pages on a local host. That is localhost, 127.0.0.1, [::1],
or a name ending in .localhost or .test. The bridge refuses to start when NODE_ENV is production.
`;

const args = process.argv.slice(2);

if (args.includes('--help') || args.includes('-h')) {
  process.stdout.write(HELP);
  process.exit(0);
}

function fail(message) {
  process.stderr.write(`${message}\nRun with --help for usage.\n`);
  process.exit(1);
}

if (process.env.NODE_ENV === 'production') {
  fail('kensington-inspect is a development tool and will not start while NODE_ENV is production.');
}

// A port number from 0 to 65535, or undefined for any other text.
function parsePort(value) {
  if (value === undefined || !/^\d+$/.test(value) || Number(value) > 65535) {
    return undefined;
  }
  return Number(value);
}

let port;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--port') {
    port = parsePort(args[i + 1]);
    if (port === undefined) {
      fail('--port needs a number from 0 to 65535.');
    }
    i++;
  } else {
    fail(`Unknown option ${JSON.stringify(args[i])}. Use --port N or --help.`);
  }
}

// --port wins over KENSINGTON_INSPECT_PORT, which is read only when --port is not given.
const envPort = process.env.KENSINGTON_INSPECT_PORT;
if (port === undefined && envPort !== undefined && envPort !== '') {
  port = parsePort(envPort);
  if (port === undefined) {
    fail('KENSINGTON_INSPECT_PORT needs a number from 0 to 65535.');
  }
}
port ??= DEFAULT_BRIDGE_PORT;

// The bridge answers every request without throwing. Should one slip through anyway, it is logged
// and the bridge keeps serving the tabs that are connected.
process.on('uncaughtException', err => {
  process.stderr.write(`kensington-inspect hit an error and keeps running. ${err instanceof Error ? err.stack : String(err)}\n`);
});

try {
  const bridge = await startBridge({ port });
  process.stdout.write(`kensington-inspect listening on http://127.0.0.1:${bridge.port}\n`);
  const portParam = bridge.port === DEFAULT_BRIDGE_PORT ? '' : `&${PORT_PARAM}=${bridge.port}`;
  process.stdout.write(`Open the page with ?${ACTIVE_PARAM}=1${portParam} in the URL.\n`);
  function stop() {
    bridge.close().then(() => process.exit(0));
  }
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
} catch (err) {
  if (err?.code === 'EADDRINUSE') {
    fail(`Port ${port} is already in use. Stop whatever is using it, or pick another with --port.`);
  }
  fail(`kensington-inspect could not start. ${err instanceof Error ? err.message : String(err)}`);
}
