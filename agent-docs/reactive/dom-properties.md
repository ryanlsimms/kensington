# DOM properties with `prop`

> Use this file for binding `value`, `checked`, `selectedIndex`, and other DOM properties to signals with `prop`, opt-in DOM events after property updates, and the inline-edit cell pattern. Plain signal reads and writes are in [signals.md](signals.md).

## DOM properties with `prop`

HTML attributes and DOM properties diverge after user interaction. For example, `input.value` reflects what the user typed, while `getAttribute('value')` still returns the original default. Use the `prop` key to assign directly to DOM properties via `el[name] = value`, bypassing `setAttribute`:

```javascript
const userInput = signal('');

// Assigns el.value = ''. Syncs the live property, not the HTML attribute
t.input({ type: 'text', prop: { value: userInput } }).toElement();

// Resetting a controlled input
userInput.set('');  // el.value resets immediately via the live effect
```

`prop` also works for properties with no HTML attribute equivalent:

```javascript
const vid = t.video({ src: '/intro.mp4', prop: { muted: true, playbackRate: 1.5 } });
```

### Opt-in DOM events after property updates

Property assignment normally does not dispatch DOM events. Use the boolean `dispatchOnPropChange` option when an existing form listener needs to observe signal-driven field updates:

```javascript
const amount = signal('10');
const field = t.input({
  name: 'amount',
  type: 'number',
  prop: { value: amount },
  dispatchOnPropChange: true,
  oninput: e => amount.set(e.currentTarget.value),
});
const form = t.form({ oninput: e => recalculate(new FormData(e.currentTarget)) }, field);
```

The default is `false`. Only booleans are supported; no event-name strings or maps.

| Element/property | Dispatched event |
|---|---|
| Editable input `value` (text, search, tel, url, email, password, number, range, date, datetime-local, month, time, week, color) | `input` |
| Textarea `value` | `input` |
| Select `value` | `change` |
| Checkbox or radio `checked` | `change` |

**Validation and supported controls**

- Hidden, file and button inputs are excluded. Unknown input types follow the browser's text fallback.
- Checkbox/radio `value`, `disabled`, `selectedIndex`, and arbitrary custom-element properties do not trigger notifications.
- A combination with no supported property uses `validationLevel`: `off` ignores it, `warn` reports it, and `error` throws.
- Validation checks the initial input type. Dispatch uses the final DOM type after the batch settles, regardless of write order.

**Notification timing**

- Events run after pending effects and DOM bindings settle, including when calling `applyPendingReactiveUpdates()`.
- Each handler's signal writes settle before the next field notification, with normal loop protection. Handlers run outside reactive dependency tracking.
- Notifications coalesce per binding. Events use the standard `Event` interface with `bubbles: true`, `composed: true`, and `isTrusted: false`.

**Events are suppressed for**

- Initial rendering, hydration, and static property assignments.
- A final DOM property equal to its pre-update value, including browser coercion that leaves it unchanged. Selects compare the complete selected option state, including option indices and values.
- Elements disconnected before dispatch.
- Ordinary typing reflected back through a signal when the DOM already holds that value; the original user event already bubbles.

**Radio groups:** only the property explicitly written by the binding is reported. A radio button implicitly unchecked by the browser does not emit an additional event. Form listeners should read the resulting group state.

The option never appears in serialized HTML. For custom elements, use their documented event API or explicit `dispatchEvent()` calls. To observe application state regardless of DOM changes, observe the signals directly.

Select `value` assignments always run to preserve native selection behavior, including multiple selections and duplicate option values. A selection change can dispatch `change` even when the scalar `select.value` remains the same.

Initial property assignments always run to preserve native form default/reset behavior. Subsequent equivalent input and textarea form-value writes are skipped even without this option, reducing caret disruption. Number-valued signals on number inputs preserve equivalent numeric spellings such as `2.0`; deliberate formatting changes can still move the caret. A string draft remains the recommended way to preserve intermediate edits.

**Editing a number through a text input.** `HTMLInputElement.value` is typed `string` in `lib.dom`, so a `Signal<number>` can't bind to `prop: { value: ... }` directly. The canonical pattern is a string draft signal plus a numeric source signal, with a commit step that parses on blur or Enter:

```javascript
const hours = signal(0);                          // numeric source of truth
const draft = signal(String(hours.get()));        // string scratch, bound to el.value

function commit() {
  // commit() runs from event handlers (blur, keydown), not inside a reactive
  // callback. .get() here is a plain read with no tracking.
  const n = Number(draft.get().trim());
  if (Number.isFinite(n)) {
    hours.set(n);
  } else {
    draft.set(String(hours.get()));               // reset draft on bad input
  }
}

t.input({
  type: 'number',
  prop: { value: draft },
  on: {
    input: e => draft.set(e.target.value),
    blur: commit,
    keydown: e => { if (e.key === 'Enter') { commit(); } },
  },
});
```

The same shape works for any "edit-and-commit" field where the on-screen text and the in-model value need different types. Two signals avoid the value-must-be-string typing constraint without forcing the rest of the app to deal in strings.

**Spreadsheet-style inline-edit cell.** A pattern that combines several of the above pieces. Click the cell to enter edit mode, type a value, press Enter or blur to commit, Escape to cancel. The cell starts in read mode showing the current value; it swaps to an input on click; on commit it goes back to read mode displaying the new value.

```javascript
import { t, signal, computed } from 'kensington';

function cell(weekSig, dayIso, myEdit, empId, projId, commit, cancel) {
  // Boolean signal: "is THIS cell the one being edited?" Shared via the keyed
  // registry so reading it elsewhere (cellClass below) returns the same
  // instance.
  const editing = myEdit.transform(
    e => e !== null && e.empId === empId && e.projId === projId && e.dayIso === dayIso,
    `is-editing:${empId}:${projId}:${dayIso}`,
  );

  // Class string reacts to editing state AND to the underlying cell value
  // (for the heatmap class). Use .get() for both so the class attribute
  // re-renders when either changes. (The week-map entry shape is `{ hours }`;
  // .hours is a plain object property, not a signal read.)
  const cellClass = computed(() => {
    const map = weekSig.get();
    const hours = map[dayIso]?.hours ?? 0;
    return ['cell', `hrs-${Math.min(8, Math.round(hours))}`, editing.get() ? 'cell-editing' : '']
      .filter(Boolean)
      .join(' ');
  }, `cell-class:${empId}:${projId}:${dayIso}`);

  // Body. Read-mode shows the number; edit-mode renders an input that is
  // focused and selected on mount. CRITICAL points marked with [!].
  const body = editing.transform(isEd => {
    if (isEd) {
      const input = t.input({
        type: 'number',
        // [!] Read .value (untracked) here. We want the CURRENT draft at the
        // moment of render. If we read draft.get(), every keystroke would
        // trigger this transform to re-run and rebuild the input element,
        // destroying the user's selection and cursor position.
        prop: { value: myEdit.value ? myEdit.value.draft : '' },
        oninput: e => {
          // Event handler is imperative scope; .get() is a plain read here.
          const cur = myEdit.get();
          if (cur === null) { return; }
          myEdit.set({ ...cur, draft: e.target.value });
        },
        onkeydown: e => {
          if (e.key === 'Enter') { commit(); }
          else if (e.key === 'Escape') { cancel(); }
        },
        onblur: () => commit(),
      });
      // [!] Focus and select after mounting. queueMicrotask lets the current
      // connection callback finish before moving focus.
      input.addConnectedCallback(el => {
        queueMicrotask(() => {
          el.focus();
          // [!] <input type="number">.select() throws InvalidStateError in
          // Safari but no-ops in Chrome. Wrap in try/catch.
          try { el.select(); } catch { /* Safari type=number */ }
        });
      });
      return input;
    }
    // [!] Read mode uses .get() (tracked). When the underlying week-map
    // signal changes (e.g., from a remote write), the cell text refreshes.
    // Using .value here would make the text stale.
    const map = weekSig.get();
    const entry = map[dayIso];
    return t.div({ class: 'cell-inner' },
      entry ? String(entry.hours) : '',
    );
  }, `cell-body:${empId}:${projId}:${dayIso}`);

  // The onclick handler runs in imperative scope (event dispatch), not
  // inside a reactive callback. .get() here is a plain read with no tracking.
  return t.div({
    class: cellClass,
    onclick: () => {
      if (myEdit.get() === null) {
        const cur = weekSig.get()[dayIso];
        myEdit.set({
          empId, projId, dayIso,
          draft: cur ? String(cur.hours) : '',
        });
      }
    },
  }, body);
}
```

The important details are marked `[!]`. (1) The input's `prop: { value: ... }` reads `.value` because you want the draft at the moment the input is rendered, not on every keystroke. (2) `addConnectedCallback` focuses the input after it is mounted. The `queueMicrotask` postpones focus until the current connection callback finishes. If the click handler itself needs to focus the input before returning, use `applyPendingReactiveUpdates()` there instead, as shown in [Choosing how to wait](effects.md#choosing-how-to-wait). (3) Safari throws on `<input type="number">.select()` while Chrome does nothing. Wrap it in try/catch. (4) The display branch uses `.get()` so the cell updates when its source changes. The editing branch does not read that source, so typing does not rebuild the input.

**Do not generalise `.value` from this recipe.** The `.value` here is correct because the same callback writes back to `myEdit` via `oninput`. That self-write is what makes the untracked read necessary. In a `.transform` or `computed` body that does NOT write back to the signal it is reading, `.value` is the silent-failure case from [Reading signals](signals.md#reading-signals). Default to `.get()` and reach for `.value` only when you are pairing it with a same-callback `.set()` on the same signal.

**The same dance applies to every editable element**, not just `<input type="number">`. Swap the edit-mode tag for a `<textarea>` (multi-line sticky notes), `<input type="text">` (free-text fields), `<input type="email">`, `<select>`, `<input type="checkbox">` (with appropriate event), or any custom element that owns a `value` property. The same four footguns apply. `prop: { value: untracked }` for the initial draft. `queueMicrotask` deferred focus. `try/catch` around `.select()` because some elements/browsers throw on it (notably `<input type="number">` in Safari. `<textarea>.select()` is well-supported but harmless to wrap). Tracked-read read-mode vs. untracked-read edit-mode.

```js
// Textarea variant (e.g. sticky note body).
const ta = t.textarea({
  prop: { value: draft.value },          // untracked initial
  oninput: e => draft.set(e.target.value),
  onblur: () => commit(),
  onkeydown: e => { if (e.key === 'Escape') { cancel(); } },
});
ta.addConnectedCallback(el => {
  queueMicrotask(() => {
    el.focus();
    try { el.select(); } catch { /* defensive; textarea.select() works everywhere */ }
  });
});
```

`prop` is silently ignored in `.toString()`. Known writable properties on the element's DOM interface are typed in TypeScript. Expando properties (arbitrary string keys) are also accepted as `unknown`. Property existence and writability are validated at render time via `validationLevel`.

**`<select>` ordering matters.** Assigning a select's value requires its matching option to exist. Kensington builds the initial children before applying `prop` values. If your own callback changes the options through a signal and then assigns `el.value`, call `applyPendingReactiveUpdates()` between those steps so the new options exist before the assignment. Use `queueMicrotask` only when you intentionally want the assignment to happen after the current callback finishes.

**Custom elements and hydration.** Kensington waits for a custom element to upgrade before assigning its `prop` values. Signal bindings start with the latest value. Removing an element cancels pending bindings, or pauses them when `persist: true` applies. A component that connects before its definition loads can run its own `connectedCallback` before the deferred assignment. During hydration, `prop` bindings start on the client, where the custom element registry is available.
