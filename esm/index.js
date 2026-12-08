import Kensington from './kensington.js';

export { Kensington };

export default Kensington;

// The pure annotation and package sideEffects metadata let bundlers drop `t` and the
// Kensington class for consumers who only import reactive primitives.
export const t = /* @__PURE__ */ new Kensington();

export {
  applyPendingReactiveUpdates,
  computed,
  effect,
  isKensingtonSignal,
  default as Signal,
  signal,
} from './lib/reactive/signal.js';
export const isBrowser = typeof window !== 'undefined';

export { __kInstrument, hmrReplaceComponent, registerComponents, renderForHydration } from './lib/render/hydration.js';
