# Keyed lists and keyed state

> Use this file for `mapWithKey`, updating rows after render, per-row state addressed from outside the row, keys for primitives inside a computed, shared key namespaces, and lazy registries. Signal basics are in [signals.md](signals.md).

## Keyed lists

```javascript
const items = signal([{ id: 1, name: 'Alice' }, { id: 2, name: 'Bob' }]);

const rows = items.mapWithKey('id', item => t.tr(t.td(item.name)));

t.tbody(rows);
```

`signal.mapWithKey(keyOrProp, mapFn)` is a method on `Signal<Item[]>` (and `ReadonlySignal<Item[]>`). The receiver MUST hold the array directly. For an envelope shape like `Signal<{ tabs: Tab[] }>`, project the array first: `presence.transform(p => p.tabs, 'presence-tabs').mapWithKey('id', tab => ...)`. See the "envelope around a list" note below.

`signal.mapWithKey(keyOrProp, mapFn)` returns a `ReadonlySignal<Tag[]>`. The first argument is either a property name string (the common case) or a function that extracts the key. Use a stable key such as the item's ID. `mapFn` receives the item and reruns when any of its own enumerable fields changes (compared with `Object.is`) or a signal the mapper reads changes. A new object with identical fields reuses the previous tag. When the mapper returns a new tag, Kensington updates compatible elements in place and preserves focus when moving a row. Tags that own lifecycle callbacks or use `persist` retain their replacement behavior.

Both forms of the first argument:

```javascript
// Property-name string. Common case. Picks the value at item[prop] as the key.
items.mapWithKey('id', item => t.tr(t.td(item.name)));

// Function extractor. Required for primitive arrays, composite keys, or
// computed keys.
ids.mapWithKey(id => id, id => t.li(getName(id)));               // primitive array
rows.mapWithKey(r => `${r.sheet}:${r.row}`, r => cellRow(r));    // composite key
```

The function form is the right choice when the array elements are strings/numbers (no `id` property to point at), when the key is composed from multiple fields, or when the key depends on a transform of the element.

`mapWithKey` is a method on `Signal` and `ReadonlySignal`. It is not a method on plain arrays. If the source data is a plain array (e.g. lazily-loaded children), wrap it in a `signal()` first, then call `.mapWithKey()` on the wrapped signal.

**The source signal must hold the array, not an object containing the array.** A signal shaped like `Signal<{ tabs: Tab[] }>` cannot call `.mapWithKey('id', ...)` directly. TypeScript reports `this of type 'Signal<{ tabs: Tab[] }>' is not assignable to method's this of type 'Signal<Tab[]>'`, which reads as a generic-inference error but is structural. Project the inner array first via `.transform`: `presence.transform(p => p.tabs, 'tabs').mapWithKey('id', tab => ...)`. The keyed transform is cheap (one extra inner signal, reused across re-runs) and the cache still keys off `id` on the underlying `Tab`. Common pitfall on live signals that hold a single document shape (`{ users: [...] }`, `{ items: [...] }`, `{ rows: [...] }`).

**TypeScript tip. Source element type must be uniform.** `mapWithKey<Item>` infers `Item` from the source signal's element type. A signal that holds a *union* of inlined object shapes (e.g. `Signal<{ kind: 'emp', name: string }[] | { kind: 'proj', label: string }[]>` produced by a `computed(() => mode.get() === 'employee' ? employees : projects)`) is rejected at `.mapWithKey('id', ...)` because the union does not have a single shared `Item` type. Declare a named row type, narrow both branches before returning, and the inference resolves: `type Row = { kind: 'emp', name: string } | { kind: 'proj', label: string }; const rows = computed<Row[]>(() => ...)`.

Calling `.mapWithKey()` on a derived signal works the same way the writable form does. The canonical "derive a slice then list-map" pattern is `const visible = items.transform(list => list.filter(p), 'visible'); visible.mapWithKey('id', row)` or `computed(() => items.get().filter(p), 'visible').mapWithKey('id', row)`. The per-key cache still keys off `id`; the underlying derivation triggers reconciliation when the slice changes.

For recursive structures like trees, call `mapWithKey` inside another `mapWithKey`'s `mapFn`. A nested list belongs to the run that creates it and is stopped when the outer row rerenders or is removed. Create the list at a longer-lived scope if its per-key cache should survive outer rerenders. Calling `mapWithKey` inside an `effect()` still warns.

**Conditional subtrees that contain a keyed list.** With `computed(() => visible.get() ? buildSubtree() : null)`, a list created inside `buildSubtree()` gets a fresh cache each time the subtree opens. If the cache should survive, use one of these patterns:

- **Display toggle.** Always build the subtree once. Toggle its visibility with `style: { display: visible.transform(v => v ? 'block' : 'none', 'subtree-display') }`. The DOM stays mounted; the per-key cache stays warm; CSS handles the hide. Costs the initial mount but avoids rebuild churn on every toggle.
- **Lift the mapWithKey out.** Build the keyed list once at component scope: `const rows = items.mapWithKey('id', mapFn)`. Pass `rows` into the conditional: `computed(() => visible.get() ? t.div(rows) : null)`. The list is constructed once; the conditional just decides whether to render the wrapper around it.

Display toggle is the right choice when the subtree includes form fields whose unsaved state you want to preserve across toggles. Lifting the mapWithKey is the right choice when the wrapper itself differs across branches (e.g. a tabbed view where each tab renders a different `mapWithKey` source).

A recursive component called from its own `mapWithKey` body runs in the per-key computed. Give its local state a key if the state should survive a rerender of that row.

In TypeScript, a recursive component function that returns a tag and is also called from inside its own `mapWithKey` body needs an explicit return-type annotation. Without one, `tsc` reports TS7023 ("implicitly has return type 'any' because it is referenced directly or indirectly in one of its return expressions"). Annotate the return as `ContentTag` (or the more specific tag class) and import the type from `kensington`.

```typescript
import { type ContentTag } from 'kensington';

function nodeRow(node: TreeNode): ContentTag {
  return k.div({ class: 'row' },
    k.div({ class: 'children' },
      node.children.mapWithKey('id', child => nodeRow(child)),
    ),
  );
}
```

For drag-and-drop sortable lists where DOM nodes are moved via `insertBefore`, add `persist: true` to each item tag so signal effects survive the move. See **Cleanup** below.

Use stable keys for per-row state that should survive a rerender. To access per-row state from outside the row, see [Addressing per-row state from outside the row](#addressing-per-row-state-from-outside-the-row).

## Updating a row after it's been rendered

Replace the row in the outer array with a new object containing the updated fields. `mapWithKey` reruns `mapFn` for that row and applies changes to the retained DOM. For example, changing a position label preserves what the user is typing in a separate input. A changed `prop.value` or `prop.checked` writes the new value to that control.

```javascript
const items = signal(initialTickets);

const rows = items.mapWithKey('id', ticket => t.article({ class: `card status-${ticket.status}` }, [
  t.span(ticket.title),
  t.ul(ticket.comments.map(c => t.li(c.body))),
]));

// SSE / WebSocket / polling handler. Immutable-update pattern.
function applyServerUpdate(ticketId, patch) {
  items.set(list => list.map(t => t.id === ticketId ? { ...t, ...patch } : t));
}
```

The shallow diff is field-level by `Object.is`. If a patch touches only a nested-object field (`comments`, for example), splat the parent and the nested field together: `{ ...t, comments: [...t.comments, newComment] }`. The top-level `comments` ref changes → shallow-diff detects it → row re-runs.

Prefer this shape over "wrap each row in per-row signals." The per-row-signal pattern still works if you have separate reasons to hold field-level signal identity (e.g. you want a `.transform()` chained off a specific field), but it is no longer required for row updates to be visible.

### Addressing per-row state from outside the row

A second pattern covers the case where the row's item object is not necessarily available everywhere that wants to drive the row. The canonical example is a recursive tree where a search handler needs to set `expanded = true` on every ancestor of a hit, including ancestors whose parents have never been expanded so the items have never been fetched. The row's `signal(initial, key)` lives in the `mapWithKey` scope and is unreachable from the search handler.

Lift the per-row state into a module-level `Map<id, RowState>` registry. Rows look up (or create) their state on first render. External code (search, drag handlers, hotkeys, broadcast subscribers) reaches the same state by id.

```typescript
type RowState = {
  expanded: Signal<boolean>;
  renaming: Signal<boolean>;
  children: Signal<Node[]>;
  childrenLoaded: Signal<boolean>;
};

const rowRegistry = new Map<string, RowState>();

function getOrCreateRowState(id: string): RowState {
  let s = rowRegistry.get(id);
  if (s) {
    return s;
  }
  s = {
    expanded: signal(false),
    renaming: signal(false),
    children: signal([]),
    childrenLoaded: signal(false),
  };
  rowRegistry.set(id, s);
  return s;
}

function nodeRow(node: Node): ContentTag {
  const { expanded, renaming, children } = getOrCreateRowState(node.id);
  return k.div({ class: ['node-row', expanded.transform(v => v && 'expanded', 'expanded-cls')] }, [
    /* chevron, name, children. All read from the row state */
  ]);
}

// External handler. Walk ancestor ids and flip expanded.
async function expandToReveal(ancestorIds: string[]) {
  for (const id of ancestorIds) {
    const s = getOrCreateRowState(id);
    if (!s.childrenLoaded.get()) {
      const rows = await fetchChildren(id);
      s.children.set(rows);
      s.childrenLoaded.set(true);
    }
    s.expanded.set(true);
  }
}
```

The signals in the registry are not keyed (no second argument). They are owned by the module, not by a `mapWithKey` scope, so the `out-of-scope-reactive-reference` warning does not apply. The trade-off is that the registry is never garbage-collected automatically; remove entries when a node is permanently deleted. Use this pattern only when the registry-keyed lookups are needed from outside the rendering pipeline. For self-contained list rows whose state nobody outside reads or writes, keep using `signal(initial, key)` inside the `mapWithKey` `mapFn`.

## Reactive primitives inside a computed need a key to persist

Unkeyed signals, derived signals, and lists created during a computed run are disposed when the run is replaced or the computed stops. If a render throws, Kensington disposes the unkeyed resources created by the failed run while retaining the previously returned view. Use a distinct stable key for each stateful instance that should persist across runs.

```javascript
const items = signal([{ id: 'a', name: 'Apple' }, { id: 'b', name: 'Bagel' }]);

const list = items.mapWithKey('id', item => {
  // The selection survives row updates.
  const selected = signal(false, 'selected');
  // This binding belongs to the current run.
  const label = selected.transform(on => on ? '★ ' + item.name : item.name);
  return t.li({ onclick: () => selected.set(on => !on) }, label);
});
```

A helper inherits the computed run that calls it. When one renderer calls the same helper multiple times, give the retained state from each helper instance a distinct key.

### Shared helper key namespaces

**When a helper can be called more than once in the same rendering scope, require a stable instance key.** The caller owns instance identity; the helper owns its local suffixes. Thread the key through nested helpers as well.

A literal-only key such as `'price-label'` inside a shared helper can collide when a row renders both subtotal and tax through that helper. Including only the row id still gives those two calls the same key. Use **row identity + field/role + local primitive label**:

```javascript
function priceBadge({ key, amount }) {
  const selected = signal(false, `${key}:selected`);
  const label = amount.transform(n => n.toFixed(2), `${key}:label`);
  const className = computed(
    () => selected.get() ? 'price selected' : 'price',
    `${key}:class`,
  );
  return t.button({
    class: className,
    onclick: () => selected.set(value => !value),
  }, label);
}

// Declared in a one-shot component body. Each amount is a numeric signal.
const rows = signal([{ id: 'a', subtotal: signal(12), tax: signal(2) }]);
const list = rows.mapWithKey('id', row => t.li([
  priceBadge({ key: `row:${row.id}:subtotal`, amount: row.subtotal }),
  priceBadge({ key: `row:${row.id}:tax`, amount: row.tax }),
]));
```

The two instances now have independent local state and derived values. If `priceBadge` delegates to another reactive helper, pass a child namespace such as `${key}:tooltip`; that helper adds its own local suffixes. Do not discard the caller's namespace in a lower-level helper.

When adding or reviewing a shared reactive helper:

- Require `key` (or an equally explicit instance-key parameter); avoid a shared default such as `key = 'price'`.
- Derive each `signal`, `computed`, and `.transform` key from that parameter, with a distinct stable suffix per primitive. `computed` and `.transform` share a registry, so they must not reuse a key even when they read different source signals.
- Check every call site: two instances in one row need different field/role segments. Repeated items in a plain `.map()` inside one computed also need item identity in their instance keys.
- Preserve the same keys across reruns, immutable row updates and reorderings. Avoid array positions, random values, timestamps and newly allocated objects as identities. An intentional identity change resets the keyed state.

**Scope matters.** Keys are unique within the owning computed, not across the whole application. Each `mapWithKey` row has its own computed scope, so a constant local key can be valid when used exactly once per row scope, as in the preceding `row()` example. Passing explicit namespaces is the safer convention when extracting helpers for reuse. These keys do not replace the list's `mapWithKey` identity or make constructing new primitives inside an effect safe.

**Check identity, not template-literal syntax.** A template literal can still collide (`${row.id}` used for both fields), while a stable string/number parameter or stable object/symbol key can be valid. Requiring a template literal everywhere would reject valid keys without proving uniqueness. The documentation convention above is an agent review requirement for shared helpers; it does not imply a new lint rule.

### Lazy registries called from reactive callbacks

A common pattern is a module-level "get-or-create" registry. `getCellRaw(address)` returns an existing signal from a `Map`, or creates one on first access.

```javascript
const cellRaw = new Map();
function getCellRaw(address) {
  let s = cellRaw.get(address);
  if (!s) {
    s = signal('');   // ← lazy creation
    cellRaw.set(address, s);
  }
  return s;
}
```

A module-level registry owns shared state independently of any render. Seed its entries outside reactive callbacks so a renderer can access the registry without creating a run-local signal that will be disposed on the next render.

Passing a key to the lazy `signal()` is the wrong fix here. The key would scope the signal to the surrounding computed's keyed registry, but the whole point of the module-level Map is to be the owner. Scoping to the computed's registry means the signal disappears when the outer computed re-runs and sweeps unaccessed keys.

The right fix is **eager pre-seeding**. Iterate every address the app will ever access and call `getCellRaw(addr)` once at mount time, outside any reactive scope:

```javascript
// At mount, before any reactive code runs.
export function seedAll(sheet) {
  for (let r = 0; r < sheet.rows; r++) {
    for (let c = 0; c < sheet.cols; c++) {
      getCellRaw(toAddress(r, c));   // creates the signal once, here, outside any computed
    }
  }
}
```

After seeding, every later `getCellRaw(addr)` call (from anywhere, including reactive callbacks) is a Map lookup that returns an existing signal. No `signal()` constructor call inside a reactive scope, no warning.

When the addressable space is unbounded or unknown ahead of time, the alternatives are: only seed addresses that exist in the loaded data set (acceptable if non-existent addresses can be treated as "not in registry, return 0 / fall through"), or restructure the helper so the lazy creation is forced to the outermost call site (the consumer ensures the signal exists before reading it).

**Seed BEFORE the `.set()` that triggers the read, not after.** `.set()` notifies subscribers synchronously. A computed subscribed to the signal re-runs *inside* the `.set` call, before any code that runs after the `.set`. This matters for virtualized lists, infinite-scroll grids, and mode toggles where mutating a "window" signal causes a render computed to re-evaluate over a new range of addresses:

```javascript
// Wrong. seedRange runs AFTER .set, but the rowsBody computed already re-ran
// synchronously inside .set(), found a Map miss, and lazily created a signal
// inside the reactive callback.
function scrollRowsBy(delta) {
  visibleRowStart.set(visibleRowStart.get() + delta);
  visibleRowEnd.set(visibleRowEnd.get() + delta);
  seedRange(...);   // too late
}

// Right. Seed for the NEXT window's coordinates before .set fires. By the time
// the rowsBody computed re-evaluates (synchronously inside .set), every
// address it touches is already in the Map.
function scrollRowsBy(delta) {
  const nextStart = visibleRowStart.get() + delta;
  const nextEnd   = visibleRowEnd.get() + delta;
  seedRange(nextStart, nextEnd, ...);
  visibleRowStart.set(nextStart);
  visibleRowEnd.set(nextEnd);
}
```

The same rule applies to mode/grouping toggles (`groupMode.set('project')` reshapes which addresses the render computed reads) and to any other "small mutation that changes the reactive read set's shape." If you find yourself writing `helper(); signal.set(next);` instead of `signal.set(next); helper();`, the helper probably needs to run first.

**Unique keys per keyed call.** `signal()` lives in its own registry, so `signal(0, item.id)` doesn't collide with `computed(fn, item.id)`. But `computed()` and `.transform()` share a registry, so two of them with the same key inside the same outer run collide and silently return the same instance. Use a per-call label: `${item.id}-cls`, `${item.id}-matches`.

**Don't escape the scope.** Don't reference a keyed instance from outside the owning `computed`. The owner can stop it at any time, after which external subscribers silently stop receiving updates. Safe usage: consume inline via method chain (`.get()`, `.transform(...)`), pass directly to a tag as content or an attribute value, or pass to a helper function. The `no-out-of-scope-reactive-reference` lint rule catches escapes (return-from-nested-fn, assign-to-outside-scope-variable) statically.

**Key types.** Any value usable in a `Map`: `string`, `number`, `symbol`, or `object` (exported as `SignalKey`). Object keys require a stable reference across outer re-runs. Immutable-update patterns that clone the item produce a new reference, so prefer `item.id`.

**Duplicates and unkeyed fallback.** Two calls with the same key in one run share an instance and log a diagnostic. An unkeyed call creates a fresh instance for the current run, and Kensington disposes the previous instance when the run is replaced.
