# Inspect

> Index for `inspect()` from `kensington/inspect`, a read-only view of the reactive graph built for AI agents. Open only the file that matches the task.

## Local debugging workflow

Add `import 'kensington/inspect';` to the local dev entry point so agents can use it without editing the app. Keep recording off in the regular dev session. Loading the module makes Inspect available. Activation starts recording.

1. When investigating a reactive problem, open a separate browser tab or automation context with `?__kensington_inspect__=1` from the first load. For a Node script, server repro, or test, set `KENSINGTON_INSPECT=1` on just the command you start, for example `KENSINGTON_INSPECT=1 node --test tests/foo-test.js`.
2. Take a checkpoint, reproduce the problem, then read `inspect({ since })`. Follow its drill-down with the same `since`. For leaks, use `inspect.repeat()`. Start the bridge when you need terminal access to the live page.
3. Reproduce the action again with Inspect enabled to verify the fix. Then close the diagnostic tab or end the process you started for the repro. To reuse the tab, load the page with `?__kensington_inspect__=0` to clear its remembered activation. Use the regular dev session to measure performance.

### Node-side debugging with `dev:inspect`

Import `kensington/inspect` in the server's local dev entry point. Add an opt-in script to your project's `package.json`. This example uses POSIX shell syntax.

```json
{
  "scripts": {
    "dev": "node server.js",
    "dev:inspect": "KENSINGTON_INSPECT=1 npm run dev"
  }
}
```

Keep your existing `dev` command. Run `npm run dev:inspect` for the server repro and stop that process when you're done.

### Browser-only debugging with the regular dev server

Import `kensington/inspect` in the client's local dev entry point and start the regular server with `npm run dev`. In a separate diagnostic tab or Playwright context, open the app with `?__kensington_inspect__=1` on the first load, for example `http://localhost:3000/?__kensington_inspect__=1`. Use the port printed by your dev server. This records the browser's reactive state. Close the tab or context when you're done.

| Task | Read |
|---|---|
| Turn inspect on and read its summary | [inspect/start.md](inspect/start.md) |
| Silence the notice that inspect is on | [inspect/start.md](inspect/start.md#turn-it-on) |
| What one summary section means and how to fix it | [inspect/start.md](inspect/start.md#sections-that-report-facts) |
| Measure one action with a checkpoint, or drill into one entity | [inspect/start.md](inspect/start.md#measure-one-action) |
| Something does not update | [inspect/symptoms.md](inspect/symptoms.md#when-something-does-not-update) |
| Look for problems nobody has reported | [inspect/symptoms.md](inspect/symptoms.md#find-problems-nobody-has-reported) |
| Set up a DOM for a Node test | [inspect/testing.md](inspect/testing.md#a-dom-in-a-node-test) |
| Ask why one element or signal does not update | [inspect/symptoms.md](inspect/symptoms.md#ask-why-one-thing-does-not-update) |
| Every `inspect.why()` verdict, break text, and walk limit | [inspect/reference-why.md](inspect/reference-why.md) |
| A warning code that only inspect reports | [inspect/symptoms.md](inspect/symptoms.md#warnings-only-inspect-reports) |
| Look for leaks with `inspect.repeat()` | [inspect/repeat.md](inspect/repeat.md) |
| Repeat an action in a test, or with fake timers | [inspect/repeat.md](inspect/repeat.md#in-a-node-test) |
| Use inspect in Node or Playwright tests | [inspect/testing.md](inspect/testing.md) |
| Timer mocks, open handles, or network mocks in a test | [inspect/testing.md](inspect/testing.md#timer-mocks-open-handles-and-network-mocks) |
| JSON keys of the summary | [inspect/testing.md](inspect/testing.md#in-automated-tests) |
| JSON fields of a repeat | [inspect/repeat.md](inspect/repeat.md#json-fields) |
| Query a live browser page from a terminal | [inspect/bridge.md](inspect/bridge.md) |
| Turn a hint such as `inspect.why(8)` into a bridge route | [inspect/bridge.md](inspect/bridge.md#hints-in-the-output) |
| Ticks, error replacement, the page check, leak growth, possible-problem thresholds, what inspect wraps, memory and timing, source locations | [inspect/reference.md](inspect/reference.md) |
| What inspect cannot see | [inspect/start.md](inspect/start.md#limits) |
