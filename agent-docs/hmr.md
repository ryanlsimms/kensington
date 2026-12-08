# HMR

> Use this file to wire `kensington/vite` for hot module reload in development. Hydration setup is in [hydration.md](hydration.md).

## HMR (`kensington/vite`)

Component HMR is opt-in via the `kensington/vite` subpath export. Add the plugin to a Vite config and matching files get transparent hot-swap of live elements with signal state preserved.

```javascript
// vite.config.js
import { defineConfig } from 'vite';
import { kensingtonHmr } from 'kensington/vite';

export default defineConfig({
  plugins: [
    kensingtonHmr({ include: 'src/components/**/*.{js,ts}' }),
  ],
});
```

`include` accepts a glob, an array of globs, or a callback `(server) => glob | globs | null`. The callback form receives the Vite dev-server reference, which lets adapters like `kensington-dev-server` read globs from runtime config (stashed on the dev-server reference after `vite.config.js` has already run).

```bash
npm install --save-dev acorn magic-string
```

`acorn` and `magic-string` are optional peer dependencies. They are loaded only when `kensington/vite` is used; the rest of the library does not depend on them.

The plugin parses each matched file, finds component exports, wraps each one with `__kInstrument(name, fn)`, and appends an `import.meta.hot.accept` block calling `hmrReplaceComponent(name, mod.<access>.__kFn)`. Detected export forms (others silently keep no-HMR behaviour):

- `export function NAME(...)`
- `export const NAME = function|()=>`
- `export default function NAME(...)`
- `export default function(...)`              (anonymous, name = file basename)
- `export default () => ...`                  (name = file basename)
- `export default NAME`                       (re-export of a local declaration)
- `export { NAME, NAME2, ... }`               (specifier list of local declarations)

Hot-swaps preserve state through three mechanisms:

1. **Keyed signals and computeds persist across the swap.** A component re-rendered into the same mount keeps its existing per-mount registry. Any `signal(initial, key)` or `computed(fn, key)` call inside the component reuses the existing instance, so user-visible reactive state survives.
2. **User-visible DOM state is captured and restored.** Focus, text selection, scroll positions, input values, checked/indeterminate, `<select>` value, and `<details>`/`<dialog>` open state all carry over via `preserve-state.js`.
3. **Effects on the discarded DOM are stopped automatically.** `dom-tracker`'s `MutationObserver` catches the node swap and stops the old element's signal effects without any explicit cleanup.

HMR works for both SSR-hydrated components (registered via `registerComponents`) and client-only components (mounted directly via `.toElement()`). The Vite plugin's apply mode is `'serve'` only, so `vite build` ships the user's original source with no instrumentation.

For Express and Fastify projects there is also a separate package, `kensington-dev-server`, that wires this plugin together with view-morph and CSS HMR through one CLI. See its `AGENTS.md` for usage. Building an HMR setup against `kensington/vite` directly is also fully supported.
