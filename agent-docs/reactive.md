# Reactive data

> Index for reactive data. Open only the file that matches the task. Each file starts with a line saying what it covers. Debugging is in [inspect.md](inspect.md).

| Task | Read |
|---|---|
| Imports, core operations, and the Signal API | [reactive/signals.md](reactive/signals.md) |
| Choosing `.get()` or `.subscribe()` | [reactive/signals.md](reactive/signals.md#reading-signals) |
| Signals as content, attribute, or whole-object values | [reactive/signals.md](reactive/signals.md#as-content-and-option-values) |
| Binding `value`, `checked`, or `<select>` to a signal | [reactive/dom-properties.md](reactive/dom-properties.md) |
| Inline-edit cell that keeps the cursor while typing | [reactive/dom-properties.md](reactive/dom-properties.md) |
| Side effects, timers, fetches | [reactive/effects.md](reactive/effects.md#effect) |
| Coalescing several writes, or applying updates immediately | [reactive/effects.md](reactive/effects.md#automatic-batching-and-immediate-updates) |
| Choosing between `applyPendingReactiveUpdates()`, `queueMicrotask` and `await Promise.resolve()` | [reactive/effects.md](reactive/effects.md#choosing-how-to-wait) |
| Cleanup, `persist: true`, drag and drop | [reactive/effects.md](reactive/effects.md#cleanup) |
| Effects that live only while a tag is mounted | [reactive/effects.md](reactive/effects.md#tag-owned-effects) |
| Mount and unmount lifetime | [reactive/effects.md](reactive/effects.md#addconnectedcallback--adddisconnectedcallback) |
| Loading spinners, view replacement | [reactive/effects.md](reactive/effects.md#loading-state) |
| Rendering a list | [reactive/lists.md](reactive/lists.md#keyed-lists) |
| Row contents that update from outside the row | [reactive/lists.md](reactive/lists.md#updating-a-row-after-its-been-rendered) |
| External code driving per-row state | [reactive/lists.md](reactive/lists.md#addressing-per-row-state-from-outside-the-row) |
| State inside a computed that should survive a rerun | [reactive/lists.md](reactive/lists.md#reactive-primitives-inside-a-computed-need-a-key-to-persist) |
| Unique keys across shared helper instances | [reactive/lists.md](reactive/lists.md#shared-helper-key-namespaces) |
| Lazy module-level signal registry | [reactive/lists.md](reactive/lists.md#lazy-registries-called-from-reactive-callbacks) |
| A runtime warning or lint rule fired | [reactive/pitfalls.md](reactive/pitfalls.md) |
| Something does not update or reruns too often | [inspect/symptoms.md](inspect/symptoms.md) |
| Something leaks, checked with `inspect.repeat()` | [inspect/repeat.md](inspect/repeat.md) |
