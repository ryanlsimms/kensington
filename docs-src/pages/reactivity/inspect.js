import { t } from 'kensington';

import { code } from '../../components/ui.js';

export function reactivityInspect() {
  return t.section({ id: 'inspect' }, [
    t.h2('Inspect'),
    t.p([
      'Inspect is built for AI agents. Its output is plain text written for an agent to read and act on, ',
      'its calls work from a test, Playwright, or ',
      t.code('curl'),
      ', and ',
      t.code('AGENTS.md'),
      ' tells agents when to reach for it. People can use it too, from the browser console or a terminal, ',
      'but it is designed around what an agent needs rather than an interactive panel.',
    ]),
    t.p([
      t.code('inspect()'),
      ' returns a plain-text view of the reactive graph. It is read-only. It never subscribes, wakes a sleeping computed, or runs pending effects, so calling it cannot change what it reports. Use it from a test or the browser console to diagnose a misbehaving page, and to check a change for leaks and wasted work.',
    ]),
    code('javascript', `import { inspect } from 'kensington/inspect';

console.log(inspect());`),
    t.p('Make Inspect available in the local dev entry point and keep recording off in everyday development. '
      + 'While it is off, the returned text explains how to turn it on.'),

    t.h3({ id: 'inspect-on' }, 'Turn it on'),
    t.ul([
      t.li([
        t.strong('Node or a test.'),
        ' Set ',
        t.code('KENSINGTON_INSPECT=1'),
        ' on the command for the repro or test, for example ',
        t.code('KENSINGTON_INSPECT=1 node --test tests/foo-test.js'),
        '. It is read once, when kensington is first imported. A test runner alone does not turn it on. ',
        t.code('KENSINGTON_INSPECT_PORT=4002'),
        ' connects to a bridge on a port other than 4001.',
      ]),
      t.li([
        t.strong('A browser tab.'),
        ' Open a separate diagnostic tab with ',
        t.code('?__kensington_inspect__=1'),
        ' in the URL. It stays on for that tab across reloads. ',
        t.code('?__kensington_inspect__=0'),
        ' turns it off, and closing the tab does too. While it is on, ',
        t.code('__kensington_inspect__()'),
        ' is available as a global for the console or a browser automation tool. The URL param only works on ',
        t.code('localhost'),
        ', ',
        t.code('127.0.0.1'),
        ', ',
        t.code('[::1]'),
        ', ',
        t.code('*.localhost'),
        ' and ',
        t.code('*.test'),
        '. On any other host, such as staging, set ',
        t.code('globalThis.__kensington_inspect_allow__ = true'),
        ' before kensington loads.',
      ]),
      t.li([
        t.strong('Safety.'),
        ' Whenever inspect turns on, it logs one console warning that it is for development only, so an accidental enable shows up in the first log line. A URL param on a non-local host is ignored and logs a warning too.',
      ]),
      t.li([
        t.strong('Quiet.'),
        ' Set ',
        t.code('KENSINGTON_INSPECT_QUIET=1'),
        ' in Node, or ',
        t.code('globalThis.__kensington_inspect_quiet__ = true'),
        ' before kensington loads in a page, to silence the notice that inspect is on and the warnings that the inspect module is not loaded or that the page runs the slim build. Runtime warnings still print.',
      ]),
      t.li([
        t.strong('Slim build.'),
        ' Inspect is never available, because the slim core records nothing. ',
        t.code('inspect()'),
        ' returns a message saying so.',
      ]),
    ]),
    t.p('Only signals, computeds, and effects created after it is on are tracked.'),
    t.p('Take a checkpoint, reproduce the issue, and use the same checkpoint for the summary and drill-down. '
      + 'After verifying the fix, close the diagnostic tab or end the Node process started for the repro. '
      + 'Use the normal dev session for performance measurements.'),
    t.p([
      'Kensington cannot see variable names, so a signal or computed has a label only when you pass a key, as in ',
      t.code("signal([], 'todos')"),
      '. Pass keys to the state you want to be able to ask about.',
    ]),
    t.p([
      'Inspect is a separate entry. Add ',
      t.code("import 'kensington/inspect';"),
      ' to the dev entry point, or load ',
      t.code('dist/kensington-inspect.js'),
      ' beside a dist build. When inspect is on and the entry was never loaded, the page or Node process logs a warning. Rebuild the client bundle after updating kensington.',
    ]),
    t.h4('Node-side debugging'),
    t.p([
      'Load ',
      t.code('kensington/inspect'),
      ' in the server’s local dev entry point. Add an opt-in script to your project’s ',
      t.code('package.json'),
      '. This example uses POSIX shell syntax. Keep your existing ',
      t.code('dev'),
      ' command.',
    ]),
    code('json', `{
  "scripts": {
    "dev": "node server.js",
    "dev:inspect": "KENSINGTON_INSPECT=1 npm run dev"
  }
}`),
    t.p([t.code('npm run dev:inspect'), ' enables recording for that server process.']),
    t.h4('Browser-only debugging'),
    t.p([
      'Load ',
      t.code('kensington/inspect'),
      ' in the client’s local dev entry point and start the regular server with ',
      t.code('npm run dev'),
      '. Open a separate diagnostic tab with ',
      t.code('http://localhost:3000/?__kensington_inspect__=1'),
      ', using your server’s port. Close that tab when you’re done.',
    ]),

    t.h3({ id: 'inspect-summary' }, 'Read the summary'),
    t.p([
      t.code('inspect()'),
      ' with no argument returns counts, then only the sections that have something to report. Every entity line carries an id, a label, and the source location that created it. The label is the ',
      t.code('key'),
      ' argument, else the function name, so name your effects and computeds to make the output readable.',
    ]),
    code('text', `kensington inspect  tick=812
signals=412 computeds=88 effects=31 bindings=1904 pending=2
since last summary  effects=31(+15) runs=+14 sets=+3

errors (1)
  effect#57 "syncCart" src/cart.js:42:3  TypeError: Cannot read properties of undefined (reading 'id')  thrown at src/cart.js:44:20  tick=811

page differs from state (1)
  binding#1201 span.total [(content)] reading computed#90  last wrote "12.00", but it now holds "15.00" and no update is waiting for the flush, so the binding missed a change

leaks (1)
  effects grew by 15 since last summary. src/toast.js:12:3 made all 15 new ones

possible problems (1)
  signal#2 "selectedId" src/people.js:11:20  written 3 times in one task, in tick 810, by src/list.js:16:5.
    Several handlers for one action, such as listeners added again, is a common cause.
    Separate network or I/O callbacks that land in one task can also do this.

sets since last summary (1, newest first)
  signal#2 "selectedId" src/people.js:11:20  set 3 times
    last 3  write 13 "102" by src/list.js:16:5, write 14 "102" by src/list.js:16:5, write 15 101 by src/people.js:17:3

hot since last summary (top 3 by time)
  effect#12 "renderChart" src/chart.js:30:1  runs=40 time=212ms
  computed#44 "filteredRows" src/table.js:8:1  runs=40 time=31ms wastedReruns=38/40

drill down  inspect.why(57)`),
    t.p([
      'The ',
      t.code('drill down'),
      ' line suggests ',
      t.code('inspect.why()'),
      ' on a problem the report can explain. Confirmed problems take priority. The hint can also point to a binding whose element changed after it wrote.',
    ]),
    t.p([
      'The sections before ',
      t.code('possible problems'),
      ' report facts read from the state. They are ',
      t.code('runaway'),
      ', ',
      t.code('cycles'),
      ', ',
      t.code('errors'),
      ', ',
      t.code('warnings'),
      ', ',
      t.code('noop sets'),
      ', ',
      t.code('stopped but back on the page'),
      ', ',
      t.code('page differs from state'),
      ', ',
      t.code('timers and listeners piling up'),
      ', ',
      t.code('set but unread'),
      ', ',
      t.code('pending'),
      ', ',
      t.code('orphaned'),
      ', ',
      t.code('no dependencies'),
      ', ',
      t.code('stale'),
      ', and ',
      t.code('leaks'),
      '. ',
      t.code('possible problems'),
      ' holds guesses. Each line says what was seen, such as a signal written several times in one task, results written several times after the input they answer last changed, signals rebuilt from one line, a list key whose item changed while its row kept state, text that hydration replaced, a custom element property set before its element was defined, or an element that the user, the browser, or other code changed after its binding wrote it, and what may cause it. ',
      t.code('sets'),
      ' and ',
      t.code('hot'),
      ' come last and list what was written and what ran most since the last summary.',
    ]),
    t.p([
      t.code('tick'),
      ' counts actions that changed reactive state. One browser event is one tick, and each timer callback starts a new one. Errors, warnings, and writes carry their tick, so two things with the same tick came from the same action. ',
      t.code('wastedReruns=38/40'),
      ' means a computed produced the value it already had on 38 of 40 reruns, so it reads more than it needs.',
    ]),
    t.p([
      'Listing headers name the measurement window. Counters show a lifetime total with the change in that window in parentheses, for example ',
      t.code('runs=28(+22)'),
      '. Hot lines show only the window, so their numbers agree with each other.',
    ]),

    t.h3({ id: 'inspect-measure' }, 'Measure one action'),
    t.p([
      'Each no-argument ',
      t.code('inspect()'),
      ' saves a baseline, and the next one reports changes since then. Before the first summary the baseline is the moment inspect turned on. To see what one action costs, call ',
      t.code('inspect()'),
      ', do the action, and call ',
      t.code('inspect()'),
      ' again. For several reads of the same action, use a checkpoint.',
    ]),
    code('javascript', `const since = inspect.checkpoint();
// Reproduce the issue.
console.log(inspect({ since }));
console.log(inspect.why('#total', { since }));`),
    t.p('Checkpoint reads leave the rolling baseline alone. Each tab or process keeps its eight newest checkpoints.'),

    t.h3({ id: 'inspect-drill' }, 'Drill down'),
    code('javascript', `inspect(57, { since });               // the entity with that id, measured from the checkpoint
inspect('cart');                      // label is exactly "cart", else label or path contains it, else a printed value does
inspect('cart', { limit: 0 });        // every match of a query
inspect(someSignalOrEffect);          // a signal, computed, effect handle, or mapWithKey handle
inspect({ kind: 'effect' });          // signal, computed, effect, binding, or unused
inspect({ sort: 'time' });            // rank by run time. Uses the change since the last summary
inspect({ group: 'source' });         // count current entities by source or label
inspect({ selector: '#save' });       // bindings whose element matches a CSS selector. Browser only
inspect.why('#total', { limit: 2 });  // explain up to two matches. A selector, id, label, element, or handle
await inspect.repeat(action);         // what an action leaves behind when it runs again and again
inspect({ limit: 0 });                // text summary with no limit. The default is 20 per section
inspect({ format: 'json' });          // the summary as a JSON string, for tests and tooling`),
    t.p([
      'Listings require at least one of ',
      t.code('kind'),
      ', ',
      t.code('sort'),
      ', ',
      t.code('group'),
      ', or ',
      t.code('selector'),
      '. Use ',
      t.code('inspect({ format })'),
      ' with a runtime choice of text or JSON for a summary. An unset format defaults to text. A numeric limit requires text. In TypeScript, use ',
      t.code('InspectArgs'),
      ' to forward calls to ',
      t.code('inspect()'),
      '.',
    ]),
    t.p([
      t.code('inspect.why()'),
      ' prints a verdict, then the chain from the target back to the signals it reads, or from a signal forward to what reads it. The verdict names the first break it finds, such as a step that threw, a ',
      t.code('.value'),
      ' read that missed a change, or a binding that missed a change. With no break it says whether the target is asleep, waiting for the next flush, or reads nothing that changed.',
    ]),
    t.p([
      t.code('inspect.repeat(action, { times, wait, format })'),
      ' runs the action once to warm up, then several more times, and reports what the action made that grew on every repeat or in some runs without going down, such as effects, bindings, intervals, and listeners. What the action made is marked when it is made, in its synchronous part, in timers and promise callbacks it starts, and in the updates its writes cause, so background work that runs during the repeat is listed apart and never blamed on the action. It counts only what something from before the repeat or an element in the page still holds. Inspect cannot see plain JS references such as arrays, maps, and closures, so an entity held only that way is not counted. Where ',
      t.code('gc()'),
      ' is exposed, as in Node with ',
      t.code('--expose-gc'),
      ', the report also lists new ones that are still alive after garbage collection. Only one repeat runs at a time, and a run that has not settled after 5 seconds, or 20 times ',
      t.code('wait'),
      ' when that is longer, ends it. Under fake timers, an action that awaits a faked timer cannot settle by itself, so advance the clock inside the action, as with ',
      t.code('mock.timers.tick(ms)'),
      ' or ',
      t.code('vi.advanceTimersByTime(ms)'),
      '. Omit the options for defaults, or pass an object such as ',
      t.code('{ times: 3 }'),
      '. The action can return any value. Inspect waits for a returned promise to settle and discards its result.',
    ]),
    t.p([
      t.code("kind: 'unused'"),
      ' lists signals that were set but never subscribed to, plus computeds and effects with no dependencies. Treat it as a list of questions, because some of that state is intentional.',
    ]),

    t.h3({ id: 'inspect-terminal' }, 'From a terminal, against a live page'),
    t.p([
      t.code('npx kensington-inspect'),
      ' starts a bridge on ',
      t.code('127.0.0.1:4001'),
      ' that works with any dev server. Open the page with ',
      t.code('?__kensington_inspect__=1'),
      ', then query it with ',
      t.code('curl'),
      '. The page must load the inspect entry. It connects within about 10 seconds, even if it was opened first.',
    ]),
    code('bash', `npx kensington-inspect                                   # in one terminal
curl http://127.0.0.1:4001/tabs
curl http://127.0.0.1:4001/inspect
curl 'http://127.0.0.1:4001/inspect?query=cart&limit=0'
curl 'http://127.0.0.1:4001/inspect?id=57'
curl 'http://127.0.0.1:4001/inspect?kind=effect&sort=time&limit=10'
curl 'http://127.0.0.1:4001/inspect?group=source'
curl 'http://127.0.0.1:4001/inspect?format=json'           # the summary as JSON
curl 'http://127.0.0.1:4001/inspect?selector=%23save'
since=$(curl -fsS http://127.0.0.1:4001/checkpoint)
# Reproduce the issue.
curl -fsS "http://127.0.0.1:4001/why?target=%23total&since=$since"`),
    t.ul([
      t.li([
        t.code('?tab='),
        ' picks a tab by part of its url or title, or by id from ',
        t.code('/tabs'),
        '. It is required when more than one tab is connected.',
      ]),
      t.li([
        'Each route but ',
        t.code('/tabs'),
        ' calls the in-page function of the same name and takes ',
        t.code('tab'),
        '. ',
        t.code('/inspect'),
        ' calls ',
        t.code('inspect()'),
        ', ',
        t.code('/why'),
        ' calls ',
        t.code('inspect.why()'),
        ' with ',
        t.code('id'),
        ' for a numeric entity ID or ',
        t.code('target'),
        ' for a label or CSS selector, plus ',
        t.code('limit'),
        ' from 1 to 5, and ',
        t.code('since'),
        ', and ',
        t.code('/checkpoint'),
        ' calls ',
        t.code('inspect.checkpoint()'),
        '.',
      ]),
      t.li([
        'On ',
        t.code('/inspect'),
        ', ',
        t.code('id'),
        ', ',
        t.code('query'),
        ', and listing options are separate views. Both lookups accept ',
        t.code('since'),
        ', and a query also accepts ',
        t.code('limit'),
        '. Grouped counts take no checkpoint. Requests with ',
        t.code('format=json'),
        ' also receive JSON error bodies. Both formats return HTTP 400 for invalid options and expired checkpoints.',
      ]),
      t.li([
        'A Node process started with ',
        t.code('KENSINGTON_INSPECT=1'),
        ' also connects and appears in ',
        t.code('/tabs'),
        ' as ',
        t.code('node://<pid>/esm'),
        ' or ',
        t.code('node://<pid>/cjs'),
        ', with ',
        t.code('/thread-<id>'),
        ' added inside a worker thread, once it loads ',
        t.code('kensington/inspect'),
        '. That reaches signals on a server. A newer connection from the same process, thread, and format replaces the older one. It never keeps a finished process alive.',
      ]),
      t.li([
        'Locations in bundled code are shown as the original source ',
        'when the dev server also serves the source map.',
      ]),
      t.li([
        'A page that cannot reach the bridge tries when it loads, again 2 seconds later, and then every 10 seconds. ',
        'After the first failure it logs one console note saying the refused connection is inspect looking for the bridge, and that it is harmless. ',
        'Reloading the page connects it at once.',
      ]),
      t.li([
        'The page listens on a WebSocket, so tools that wait for the network to go idle, such as Playwright\'s ',
        t.code('networkidle'),
        ', still work.',
      ]),
      t.li([
        'Use another port with ',
        t.code('npx kensington-inspect --port 4002'),
        ' and ',
        t.code('&__kensington_inspect_port__=4002'),
        ' in the page URL. A Node process uses ',
        t.code('KENSINGTON_INSPECT_PORT=4002'),
        ', and the bridge reads it as its default port too. ',
        t.code('--port'),
        ' overrides it.',
      ]),
      t.li([
        t.code('npx'),
        ' finds the command only in an app installed after the command was added. In an older install run ',
        t.code('node node_modules/kensington/bin/kensington-inspect.js'),
        ' or reinstall.',
      ]),
      t.li('Only this machine can connect, and the bridge refuses to start when NODE_ENV is production.'),
      t.li('Pages on other sites cannot reach the bridge, even through an image or a link.'),
      t.li([
        'Safari blocks a page served over HTTPS from connecting, because it treats the bridge address as mixed content. ',
        'Serve the page over http on a local host to inspect it there.',
      ]),
      t.li([
        'A tab\'s url and title are updated each time it answers, so after a single-page app navigates, ',
        t.code('/tabs'),
        ' shows the new values once the tab has answered a request.',
      ]),
    ]),

    t.h3({ id: 'inspect-limits' }, 'Limits'),
    t.ul([
      t.li([
        'Inspect is a separate entry, so production code that never imports kensington/inspect never loads it. ',
        'A page that does load it exposes truncated values, subscription shape, and source paths to anyone who turns it on. ',
        'Leave the import out of production builds.',
      ]),
      t.li([
        'The CommonJS build has its own inspect that sees only signals created through ',
        t.code('require'),
        '. ESM and CommonJS graphs do not see each other, and the summary says when another runtime is loaded.',
      ]),
      t.li([
        'Timings include inspect\'s own overhead. ',
        'Compare entities to each other instead of reading them as absolute.',
      ]),
    ]),
  ]);
}
