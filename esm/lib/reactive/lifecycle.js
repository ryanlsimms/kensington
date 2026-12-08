import { describeNextEffect, followCallback } from '../inspect/hook.js';
import { hasLostBrowsingContext, isConnectedToDom, stopLostBrowsingContext, trackForConnect,
  trackForStop, untrackForStop } from './dom-tracker.js';
import {
  _bindingEffect,
  _enterConnectedCallback,
  _exitConnectedCallback,
  _internalEffect,
  _reactiveRuntime,
} from './signal.js';

// User failures are reported without skipping other owners' resource cleanup.
function callSafely(fn) {
  try { fn(); } catch (err) { queueMicrotask(() => { throw err; }); }
}

/**
 * Owns the lifecycle of signal effects and connect/disconnect callbacks for a single DOM
 * element, including the persist mechanism that pauses effects on removal and resumes them
 * on re-insertion. The caller wires signal effects via `signalEffect`, then calls `finalize`
 * once with the connect/disconnect callback arrays.
 */
export function createLifecycle({ element, persist, origin }) {
  // Store binding handles directly. One disconnect callback manages all handles,
  // avoiding per-binding lifecycle registrations and teardown closure chains.
  const effects = [];
  const elementRef = new WeakRef(element);
  let stopped = false;
  let paused = false;
  let releaseTracking;
  let hasCallbacks = false;

  const lifecycle = {
    isActive() { return !stopped && !paused; },

    needsRootTracking() { return !stopped && (effects.length > 1 || persist || hasCallbacks); },

    ownBinding(binding) {
      if (stopped) { binding.stop(); }
      else {
        effects.push(binding);
        if (paused) { binding.pause(); }
      }
    },

    releaseBinding(binding) {
      const index = effects.indexOf(binding);
      if (index !== -1) { effects.splice(index, 1); }
      if (effects.length === 0) { releaseTracking?.(); }
    },

    /**
     * Create a signal-tracking effect bound to this element. The effect self-stops if the
     * element is garbage-collected. It pauses on removal and resumes on reconnect when
     * persist is true, otherwise it stops permanently on removal.
     */
    signalEffect(sig, apply, label) {
      // Binding effects subscribe to exactly one signal. The value is sent into `apply`.
      // _bindingEffect skips the track()/_reads/_cleanups machinery, so re-running on
      // signal change avoids an unsubscribe/resubscribe pair per fire.
      // Returns false when it wrote nothing, so inspect does not record a value the page never got.
      // Inspect describes a binding by its element and the attribute, prop, or content
      // slot it writes, from before its first run, so a first run that throws still names
      // them. The meta only exists while kensington/inspect is active. `origin` is where
      // the app created the tag, which names the binding's line.
      const eff = _bindingEffect(sig, describeNextEffect(val => {
        const el = elementRef.deref();
        if (!el) {
          eff.stop();
          return false;
        }
        if (hasLostBrowsingContext(el)) {
          stopLostBrowsingContext(el);
          return false;
        }
        apply(el, val);
        return true;
      }, elementRef, label, undefined, origin));
      lifecycle.ownBinding(eff);
      return eff;
    },

    stopBindings() {
      stopped = true;
      for (const eff of effects) { callSafely(() => eff.stop()); }
    },

    finalize({ effectCallbacks = [], connectCallbacks = [], disconnectCallbacks = [],
      onCleared, onReconnect, onConnect, pendingUpgrade } = {}) {
      const validation = _reactiveRuntime.capture();
      let effectsStarted = false;
      let connected = false;
      let disconnected = false;

      function disconnect() {
        connected = false;
        disconnected = true;
        if (persist) {
          paused = true;
          for (const eff of effects) { callSafely(() => eff.pause()); }
        } else {
          lifecycle.stopBindings();
        }
        if (onCleared) { callSafely(onCleared); }
        for (const fn of disconnectCallbacks) { callSafely(() => fn.call(element, element)); }
        if (persist) {
          trackForStop(element, disconnect);
        }
      }

      hasCallbacks = effectCallbacks.length > 0 || disconnectCallbacks.length > 0 || connectCallbacks.length > 0;
      if (!persist && !hasCallbacks) { releaseTracking = () => untrackForStop(element, disconnect); }

      // Owned effects and connected callbacks can own resources without bindings
      // or explicit disconnected callbacks, so they also need removal tracking.
      if (effects.length > 0 || hasCallbacks) {
        trackForStop(element, disconnect);
      }

      if (persist || effectCallbacks.length > 0 || connectCallbacks.length > 0 || onConnect) {
        // inspect.repeat() counts what the connected callbacks of an element its action made create.
        trackForConnect(element, followCallback(() => {
          // Mutation records can revisit an element moved within the live document.
          // Keep the current resources until an actual disconnect is observed.
          if (connected || !isConnectedToDom(element)) { return; }
          connected = true;
          if (disconnected) {
            paused = false;
            if (onReconnect) { callSafely(onReconnect); }
            for (const eff of [...effects]) {
              if (!isConnectedToDom(element) || !lifecycle.isActive()) { return; }
              callSafely(() => eff.resume());
            }
          }
          if (!isConnectedToDom(element) || !lifecycle.isActive()) { return; }
          if (onConnect) { callSafely(onConnect); }
          if (!isConnectedToDom(element) || !lifecycle.isActive()) { return; }
          if (!effectsStarted) {
            effectsStarted = true;
            for (const fn of effectCallbacks) {
              callSafely(() => {
                const handle = _reactiveRuntime.run(validation, () => _internalEffect(describeNextEffect(() => {
                  const el = elementRef.deref();
                  if (!el) { handle?.stop(); return; }
                  if (hasLostBrowsingContext(el)) { stopLostBrowsingContext(el); return; }
                  fn.call(el, el);
                }, elementRef, '', fn.name, origin)));
                lifecycle.ownBinding(handle);
              });
            }
          }
          for (const fn of connectCallbacks) {
            callSafely(() => {
              _enterConnectedCallback();
              try {
                fn.call(element, element);
              } finally {
                _exitConnectedCallback();
              }
            });
          }
        }), persist, pendingUpgrade);
      }
    },
  };
  return lifecycle;
}
