import { libraryThen, libraryTimeout } from '../inspect/hook.js';
import { clearPendingUpgrade, connectTracked, hasLostBrowsingContext, isConnectedToDom,
  observeDomRoot, stopLostBrowsingContext, stopTracked } from '../reactive/dom-tracker.js';
import { getSharedReactiveState } from '../reactive/shared-state.js';
import { HTML_NAMESPACE } from './namespaces.js';

// A node can move to an unobserved tree. Use one timer to discover new roots
// for pending assignments and live bindings that depend on removal tracking.
const state = getSharedReactiveState('custom-element-props', () => ({
  watchedNodes: new Map(),
  registrations: new WeakMap(),
  timer: undefined,
}));
const { watchedNodes, registrations } = state;

function scheduleCheck() {
  if (state.timer !== undefined || watchedNodes.size === 0) { return; }
  // kensington's own timer and promise callbacks are never async work of the app's running effect.
  state.timer = libraryTimeout(() => {
    state.timer = undefined;
    for (const [ref, listeners] of watchedNodes) {
      const binding = ref.deref();
      if (binding) { binding.check(); }
      else {
        listeners?.delete(ref);
        watchedNodes.delete(ref);
      }
    }
    scheduleCheck();
  }, 32);
  state.timer.unref?.();
}

function onDefinition(registry, name, ref) {
  let names = registrations.get(registry);
  if (!names) {
    names = new Map();
    registrations.set(registry, names);
  }
  let listeners = names.get(name);
  if (!listeners) {
    listeners = new Set();
    names.set(name, listeners);
    libraryThen(registry.whenDefined(name), () => {
      names.delete(name);
      // Let same-turn removal reach the DOM tracker before replaying properties.
      queueMicrotask(() => {
        for (const listener of listeners) { listener.deref()?.check(); }
        listeners.clear();
      });
    });
  }
  listeners.add(ref);
  return listeners;
}

function registryFor(element) {
  return element.customElementRegistry ?? element.ownerDocument.defaultView?.customElements;
}

function cannotUpgrade(element) {
  const view = element.ownerDocument.defaultView;
  return view && element instanceof view.HTMLUnknownElement;
}

export function trackCustomElementProps(element, lifecycle, bind = null) {
  if (element.namespaceURI !== HTML_NAMESPACE || cannotUpgrade(element)) { return null; }
  const name = element.localName;
  let initialDocument = bind && element.ownerDocument.defaultView && element.ownerDocument;
  let initialRegistry = bind && registryFor(element);
  let watchedRegistry;
  let root;
  let mounted = false;
  let watching = true;
  let applying = false;

  const binding = {
    ref: null,
    lostUnobservedContext() {
      if (!element.matches(':defined')) { return false; }
      // An upgrade in the original registry can follow a move to an inert staging document.
      return element.ownerDocument === initialDocument
        || Object.getPrototypeOf(element) !== initialRegistry?.get(name)?.prototype;
    },
    watchDefinition(currentRegistry) {
      if (watchedRegistry === currentRegistry) { return; }
      watchedNodes.get(binding.ref)?.delete(binding.ref);
      watchedRegistry = currentRegistry;
      const listeners = currentRegistry && onDefinition(currentRegistry, name, binding.ref);
      watchedNodes.set(binding.ref, listeners);
    },
    connect() {
      if (!bind || applying || !lifecycle.isActive()) { return; }
      const connected = isConnectedToDom(element);
      mounted ||= connected;
      if (!connected && (mounted || hasLostBrowsingContext(element))) { return; }
      applying = true;
      try {
        const currentRegistry = registryFor(element);
        if (!element.matches(':defined') && currentRegistry?.get(name)) {
          currentRegistry.upgrade(element);
          if (!element.matches(':defined') && registryFor(element) === currentRegistry) {
            binding.finish();
            return;
          }
        }
        if (element.matches(':defined') || cannotUpgrade(element)) {
          if (bind && lifecycle.isActive() && bind()) { binding.finish(); }
        } else {
          binding.watchDefinition(currentRegistry);
        }
      } catch (error) {
        binding.finish();
        queueMicrotask(() => { throw error; });
      } finally {
        applying = false;
      }
    },
    check() {
      if (!watching) { return; }
      const currentRoot = element.getRootNode();
      const moved = root !== currentRoot;
      if (moved) {
        root = currentRoot;
        observeDomRoot(element);
      }
      if (hasLostBrowsingContext(element)) {
        if (lifecycle.isActive()) { stopLostBrowsingContext(element); }
      } else if (element.isConnected) {
        const reconnect = !mounted || moved || !lifecycle.isActive();
        mounted = true;
        if (reconnect) { connectTracked(element); }
      } else if (mounted && lifecycle.isActive()) {
        stopTracked(element);
      }
      binding.connect();
    },
    pause() {},
    resume() { binding.connect(); },
    finish() {
      bind = null;
      clearPendingUpgrade(element);
      initialDocument = null;
      initialRegistry = null;
      binding.watchDefinition();
      if (!lifecycle.needsRootTracking()) {
        binding.stop();
        lifecycle.releaseBinding(binding);
      }
    },
    stop() {
      bind = null;
      watching = false;
      clearPendingUpgrade(element);
      initialDocument = null;
      initialRegistry = null;
      binding.watchDefinition();
      watchedNodes.delete(binding.ref);
    },
  };
  const ref = new WeakRef(binding);
  binding.ref = ref;
  watchedNodes.set(ref, undefined);
  // Subscribe synchronously so a definition from this turn still triggers replay.
  if (bind) { binding.watchDefinition(initialRegistry); }
  queueMicrotask(() => {
    // An initial check can precede observation of a same-turn removal.
    if (isConnectedToDom(element)) { ref.deref()?.check(); }
  });
  scheduleCheck();
  return binding;
}

export function deferCustomElementProps(element, bind, ensureLifecycle) {
  if (element.namespaceURI !== HTML_NAMESPACE || element.matches(':defined') || cannotUpgrade(element)) { return null; }

  const registry = registryFor(element);
  if (registry?.get(element.localName)) {
    registry.upgrade(element);
    if (element.matches(':defined')) { return null; }
  }

  return trackCustomElementProps(element, ensureLifecycle(), bind);
}
