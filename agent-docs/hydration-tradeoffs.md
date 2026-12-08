# Hydration tradeoffs

> Use this file for the known hydration tradeoffs, such as client-only initial state, stateless edge runtimes, asymmetric server and client renderers, and `fn.name` fragility. The hydration setup is in [hydration.md](hydration.md).

## Known tradeoffs

These are deliberate simplicity tradeoffs, not bugs.

**DOM replacement, not true hydration.** `registerComponents` replaces the entire SSR DOM with a fresh `toElement()` call rather than reusing existing nodes. In practice the replacement is imperceptible: `replaceWith()` is synchronous and the visual output is identical. After the client component renders and validates successfully, a transient `<style data-k-ssr>` guard suppresses transitions and animations only for the mount IDs being replaced. Kensington keeps the guard through queued signal updates, connected callbacks, and application mount microtasks, commits all same-frame hydration work in one layout pass, and removes it before paint so later application state changes animate normally. Missing, skipped, and failed mounts retain their SSR DOM without receiving a guard. Dynamically inserted SSR fragments receive their own mount-scoped guard without interrupting motion in components that are already live. If the page's Content Security Policy requires a nonce for inline styles, pass the request's nonce on the client: `registerComponents({ appPage }, { context: env, nonce: cspNonce })`. Kensington applies it to every transient hydration guard created by that registration.

A consequence: **event listeners attached to the SSR DOM do not survive registerComponents.** If you wired a `document.addEventListener` or an `el.addEventListener` directly on an SSR-rendered element, the replaced node is a different element instance and the listener is lost. Two safe places to attach listeners. (1) Inside the component function itself, via `on:` keys or `addConnectedCallback`, so the listener is wired on the freshly-built node. (2) On a parent container that lives outside the renderForHydration mount, so the replacement does not affect it (event delegation works fine because events bubble through the replaced subtree). Document-level handlers (`document.addEventListener('keydown', ...)`) are also safe.

**Non-interactive window.** Between the browser's first paint of the SSR HTML and when the hydration script runs, elements are rendered but not reactive. This is inherent to any SSR-then-hydrate approach.

**Signals created during SSR are not stopped.** `renderForHydration` calls `fn(state)`, which creates signal and computed objects that are never explicitly stopped. They are unreachable after the request and will be garbage collected, but they add memory pressure on high-traffic servers.

**State is plaintext in the page source.** The state passed to `renderForHydration` is embedded as a `<script type="application/json">` tag visible to anyone who views source. Do not pass secrets, tokens, or private data as hydration state. The script tag is removed from the DOM during hydration (each component's tag is deleted right after its SSR target is replaced), so after `registerComponents` runs there is no leftover JSON in the page.

**Client-only initial state. Use `isBrowser` inside the component, not the script tag.** The common need is "render with a value that only the browser knows" — a display name from `localStorage`, the user's preferred timezone via `Intl.DateTimeFormat().resolvedOptions().timeZone`, a draft restored across reload, etc. The right pattern is to read the source-of-truth from inside the component, gated by `isBrowser`. The component runs twice in an SSR flow (once on the server, once on the client after hydration), so the same source code naturally produces the right value on each side:

```javascript
import { t, isBrowser } from 'kensington';

export function header(state) {
  const userName = isBrowser
    ? (localStorage.getItem('userName') ?? state.userName)
    : state.userName;

  return t.div({ class: 'header' }, [
    t.span({ class: 'chip-name' }, userName),
  ]);
}
```

The server SSR sends whatever `state.userName` it knows (often an empty string). The client component sees `isBrowser === true`, reads `localStorage`, and the first reactive render shows the right value. The hydration scope reuses keyed signals/computeds keyed off stable identifiers (a user id from a cookie, a document id from the URL), so component state survives the re-render even though the userName differs between server and client paint.

There is a brief window (tens to a hundred milliseconds, depending on network and JS execution time) where the SSR HTML showing the server's empty/default value is visible before `registerComponents` runs. For a display-name chip this flash is usually acceptable. For theme/dark-mode swap, the standard solution is an inline `<head>` script that sets a CSS class or custom property before the document paints; kensington is not involved.

**Do not query or mutate the SSR state `<script>` tags directly.** The attribute shape (`script[type="application/json"][data-k-component="<name>"][data-k-mount="<id>"]`) is internal kensington plumbing and may change between versions. The `<script>` tags are removed from the DOM during hydration, so they are not a stable place to hang user code anyway. If `isBrowser` inside the component does not cover your case, file an issue describing the use case rather than reading or mutating the script tag.

**Smoke-testing rendered output.** Two different attributes show up in the SSR HTML and they are easy to confuse. The visible element a component renders into carries `data-k-mount-target="<id>"`. The companion `<script type="application/json">` tag (used internally to ship initial state and dispatch hydration) carries `data-k-component="<name>"` and `data-k-mount="<id>"`. For a smoke test that "the page is rendering through kensington's hydration pipeline," look for `data-k-mount-target` on visible elements. The component-name attribute is internal and lives on the script tag only.

**`fn.name` is fragile under aggressive minification.** Server code is typically not minified, so `fn.name` is reliable in practice. If server code is bundled and minified, pass an explicit name as the third argument.

**Module-level computeds that are never subscribed to retain their source subscriptions indefinitely.** `computed()` auto-disposes when its last subscriber is removed, but a computed that never gains a subscriber never enters that cycle. Its internal `update` function stays subscribed to its source signals for the lifetime of the module. This is only a concern for computeds declared at module scope that are intentionally read outside a reactive context (e.g. in route handlers or CLI scripts). The fix is to call `.stop()` explicitly when the computed is no longer needed.

**`renderForHydration` returns a `LiteralTag`.** The return value is content-shaped (acceptable wherever a `Content` slot is acceptable), so it splices into a surrounding tag tree as a child. TypeScript users sometimes expect it to return the component's own tag type; it does not. If you need the type for an intermediate variable, import it:

```typescript
import { renderForHydration, type LiteralTag } from 'kensington';

const header: LiteralTag = renderForHydration(toolbar, state, 'toolbar');
return t.body([header, /* ... */]);
```

**Asymmetric server / client renderers under the same component name.** Sometimes the server's rendering needs to differ from the client's — e.g. the server renders from a plain data object with no reactivity, and the client mounts a reactive version backed by a module-level signal registry. `renderForHydration(serverFn, state, 'name')` accepts any function that takes the state and returns a tag tree; `registerComponents({ name: clientFn })` accepts a separate client function under the same name. The two functions must produce visually identical HTML (so the replacement is imperceptible) and both must accept the same `state` argument shape. Useful pattern for stateless edge runtimes (Workers, Deno Deploy) where server-side module-level signals would leak across requests.

Worked example. The server-side state has plain `Ticket` objects (`{ id, status, comments }`). On the client, each ticket's `status` and `comments` are wrapped as signals so live updates can mutate them in place without rebuilding the card. The server renderer reads plain values; the client renderer reads signals.

```javascript
// shared/ticket-card.js. Same file imported on both sides.
import { t, isBrowser } from 'kensington';

export function ticketCard(ticket) {
  // ticket.status is a string on the server, a Signal<string> on the client.
  // Both forms render the same initial HTML because kensington unwraps signals on .toString().
  return t.article({ class: ['ticket-card', signalOrValue(ticket.status, s => `status-${s}`)] }, [
    t.h3(ticket.title),
    t.div({ class: 'badge' }, signalOrValue(ticket.commentCount ?? 0, n => `${n} comments`)),
  ]);
}

// Helper. On the server, the value is plain; transform it directly. On the client, the value
// is a signal; chain through .transform with a stable key so the derived class is reused.
function signalOrValue(v, fn) {
  if (v && typeof v === 'object' && v._isKensingtonSignal) {
    return v.transform(fn, `${fn.name}-derived`);
  }
  return fn(v);
}
```

```javascript
// server.js. Plain ticket objects flow in; no signals.
import { renderForHydration } from 'kensington';
import { ticketCard } from './shared/ticket-card.js';

function ticketListForSsr(state) {
  return t.section(state.tickets.map(ticketCard));
}
app.get('/', (req, res) => {
  res.send(layoutWith(renderForHydration(ticketListForSsr, { tickets: db.allTickets() }, 'ticketList')));
});
```

```javascript
// client.js. Plain tickets from the SSR snapshot get wrapped; signals flow through ticketCard.
import { registerComponents, signal } from 'kensington';
import { ticketCard } from './shared/ticket-card.js';

function wrapTicket(t) {
  return {
    ...t,
    status: signal(t.status),
    commentCount: signal(t.commentCount ?? 0),
  };
}

function ticketListForClient(state) {
  const tickets = signal(state.tickets.map(wrapTicket));
  startEventSource(tickets);   // SSE handler that mutates per-ticket signals
  return t.section(tickets.mapWithKey('id', ticketCard));
}

registerComponents({ ticketList: ticketListForClient });
```

The card component is shared. The server's `state.tickets` are plain; the client's `state.tickets` get a one-time wrap before being passed to `mapWithKey`. SSE deltas then call `targetTicket.status.set(newStatus)` and the cached card's status binding flips without rebuild. The SSR HTML's status class (`status-open`) matches what the client renderer produces from `signal('open')`, so the replacement is imperceptible.

The wrap-on-client step is the only place where the server and client diverge. `mapWithKey` also handles the plain-object case (SSE deltas that produce a new ticket object at the same id re-run that row's mapFn via the shallow-diff gate), so the per-row-signal wrap is optional. It's useful when you have per-field `.transform()` chains or want independent update granularity per field; skip it if a whole-row replace per SSE frame is fine.

**Server-side mirror of `mapWithKey`: plain `Array.prototype.map`.** The shared `ticketCard` reads either `ticket.status` (string, server) or `ticket.status.get()` (signal, client) via a small `reactive(v, fn, key)` helper. The shared component's list shape, though, is just an iteration. On the server `state.tickets.map(ticketCard)` produces an array of tags directly; on the client `signal.mapWithKey('id', ticketCard)` returns a reactive Tag[] keyed by id. Both feed into the same parent (`t.section(...)`). No special API for "server-side mapWithKey"; the plain `.map()` is correct for the server because the data is immutable for that render.

**Stateless edge runtimes (Cloudflare Workers, Deno Deploy, Vercel edge functions).** These runtimes reuse the module graph across many requests in the same V8 isolate. Module-level mutable state is shared by every request served from that isolate. Concretely. If your module declares `const cellRaw: Map<string, Signal<string>> = new Map()` and the server-side `renderForHydration` code seeds the Map from per-request data, the next request in the same isolate sees the previous request's cells. Two users could cross-contaminate. Rule for SSR on edge runtimes:

- Server-side rendering code must NOT read from or write to module-level signals that hold per-request data. Module-level signals that hold runtime-wide configuration (theme defaults, feature flags) are fine.
- The component function used for SSR should be a pure function of its `state` argument. It builds a tag tree directly from the data and returns it.
- The reactive signal registry lives in the BROWSER only. The client bundle creates and seeds it from the SSR state JSON the server embedded.
- Use the asymmetric pattern above: a pure server function and a reactive client function registered under the same component name.

In a long-lived Node/Bun process, module-level signal registries are fine because the process serves one user (or you've structured the registry per-user). The hazard is specific to runtimes where the same JS context handles many independent requests.
