import commonjs from '@rollup/plugin-commonjs';
import nodeResolve from '@rollup/plugin-node-resolve';
import terser from '@rollup/plugin-terser';
import { rollup } from 'rollup';

const entry = new URL('../../esm/index.js', import.meta.url).pathname;
const attributesId = new URL('../../esm/attributes.js', import.meta.url).pathname;
const attributesHref = new URL('../../esm/attributes.js', import.meta.url).href;
const kensingtonId = new URL('../../esm/kensington.js', import.meta.url).pathname;
const kensingtonSlimId = new URL('../../esm/kensington-slim.js', import.meta.url).pathname;
const inspectHookId = new URL('../../esm/lib/inspect/hook.js', import.meta.url).pathname;
const inspectEntry = new URL('../../esm/inspect-register.js', import.meta.url).pathname;
const sharedStateId = new URL('../../esm/lib/reactive/shared-state.js', import.meta.url).pathname;
const runtimeGuardId = new URL('../../esm/lib/reactive/runtime-guard.js', import.meta.url).pathname;
const signalId = new URL('../../esm/lib/reactive/signal.js', import.meta.url).pathname;
const filterStackId = new URL('../../esm/lib/util/filter-stack.js', import.meta.url).pathname;

const attributesModule = await import(attributesHref);
const camelCaseNames = JSON.stringify([...new Set(
  Object.values(attributesModule)
    .flatMap(v => (v && typeof v === 'object' && !Array.isArray(v)) ? Object.keys(v) : [])
    .filter(k => /[A-Z]/.test(k)),
)]);

// The slim bundle swaps these source files inside rollup:
// - esm/kensington.js (huge generated class) -> esm/kensington-slim.js (small Proxy class)
// - esm/attributes.js -> a stub with the tag naming data and a no-op for name-only validation
// - esm/lib/inspect/hook.js -> a stub of no-op exports (inspect is a dev-only feature)
// - esm/lib/util/filter-stack.js -> an identity stub (stack filtering is a dev-only DX feature)
// - esm/lib/reactive/runtime-guard.js -> an off scope wrapper without diagnostic code
// Together these eliminate the bulk of the full bundle for slim consumers.
// createSignalMeta and createEffectMeta return undefined, which is the same value the real
// hook returns while inspect is off, so every instrumented call site takes its off path.
// The stub also leaves a marker in the shared state, so dist/kensington-inspect.js loaded beside the
// slim build says so instead of showing an empty graph.
const slimInspectHookStub = `
import { getSharedReactiveState } from ${JSON.stringify(sharedStateId)};
getSharedReactiveState('inspect:slim-core', () => true);
export const inspectState = { active: false };
export function setInspectContext() {}
export function createSignalMeta() {}
export function createEffectMeta() {}
export function registerInspectRun() {}
export function describeSignal() {}
export function describeComputed() {}
export function hideHandle() {}
export function noteApplied() {}
export function noteBindingSlot() {}
export function noteLiveRejected() {}
export function labelMapRow() {}
export function markMetaInternal() {}
export function markMetaStopped() {}
export function setMetaState() {}
export function setMetaSleeping() {}
export function noteSubscribed() {}
export function noteSet() {}
export function depsBeforeRun() {}
export function noteDroppedDeps() {}
export function noteOwner() {}
export function noteUntrackedRead() {}
export function noteNoopSet() {}
export function noteSameValue() {}
export function attachHandleElement() {}
export function describeNextEffect(fn) { return fn; }
export function noteStopReads() {}
export function attachSignalRows() {}
export function noteRunError() {}
export function resumeRun(run) { run(); }
export function runStart() { return 0; }
export function runEnd() {}
export function noteError() {}
export function noteFailedReads() {}
export function runDepIds() { return []; }
export function noteFlush() {}
export function noteExplicitFlush() {}
export function recordWarning() {}
export function noteKeyedPatch() {}
export function linkLiveCopy() {}
export function libraryThen(promise, onFulfilled, onRejected) { return promise.then(onFulfilled, onRejected); }
export function libraryTimeout(callback, ms) { return setTimeout(callback, ms); }
export function recordTagOrigin() {}
export function tagOriginOf() {}
export function followCallback(callback) { return callback; }
export function noteScheduled() {}
export function noteHydrated() {}
`;

const slimPlugin = {
  name: 'slim-build',
  resolveId(id) {
    if (id === attributesId) { return '\0slim-attributes'; }
    if (id === kensingtonId) { return kensingtonSlimId; }
    if (id === inspectHookId) { return '\0slim-inspect-hook'; }
    if (id === runtimeGuardId) { return '\0slim-runtime-guard'; }
    if (id === filterStackId) { return '\0slim-filter-stack'; }
    return null;
  },
  load(id) {
    if (id === '\0slim-attributes') {
      return `
export const __slim__ = true;
export const camelCaseNames = new Set(${camelCaseNames});
export function isNameOnlyAttribute() { return false; }
`;
    }
    if (id === '\0slim-inspect-hook') { return slimInspectHookStub; }
    if (id === '\0slim-runtime-guard') {
      return `import { _reactiveRuntime } from ${JSON.stringify(signalId)};
export function withRuntimeValidation(_level, _logger, fn) {
  return _reactiveRuntime.run(undefined, fn);
}`;
    }
    if (id === '\0slim-filter-stack') { return 'export default function filterStack(e) { return e; }'; }
    return null;
  },
};

// Both browser builds include their reactive modules so every dist file is
// self-contained. Their mutable runtime state is shared with source ESM and
// other same-major dist copies through shared-state.js's versioned global registry.
const bundle = await rollup({
  input: entry,
  onwarn(warning, warn) {
    if (warning.code === 'MISSING_EXPORT') {return;}
    warn(warning);
  },
  plugins: [nodeResolve(), commonjs()],
});

await bundle.write({
  file: new URL('../../dist/kensington.js', import.meta.url).pathname,
  format: 'esm',
  generatedCode: { constBindings: true },
  sourcemap: true,
});

await bundle.write({
  file: new URL('../../dist/kensington.min.js', import.meta.url).pathname,
  format: 'esm',
  plugins: [terser()],
  sourcemap: true,
});

const slimBundle = await rollup({
  input: entry,
  onwarn(warning, warn) {
    if (warning.code === 'MISSING_EXPORT') {return;}
    warn(warning);
  },
  plugins: [nodeResolve(), commonjs(), slimPlugin],
});

const slimJsPath = new URL('../../dist/kensington.slim.js', import.meta.url).pathname;
const slimMinPath = new URL('../../dist/kensington.slim.min.js', import.meta.url).pathname;

await slimBundle.write({
  file: slimJsPath,
  format: 'esm',
  generatedCode: { constBindings: true },
  sourcemap: true,
});

await slimBundle.write({
  file: slimMinPath,
  format: 'esm',
  plugins: [terser()],
  sourcemap: true,
});

// Inspect is a development tool, so the dist bundles leave it out. A page that uses a dist file
// loads this one beside it to get inspect() and the __kensington_inspect__ global. Its copy of the
// reactive core shares state with the main bundle through shared-state.js.
const inspectBundle = await rollup({
  input: inspectEntry,
  onwarn(warning, warn) {
    if (warning.code === 'MISSING_EXPORT') {return;}
    warn(warning);
  },
  plugins: [nodeResolve(), commonjs()],
});

await inspectBundle.write({
  file: new URL('../../dist/kensington-inspect.js', import.meta.url).pathname,
  format: 'esm',
  generatedCode: { constBindings: true },
  sourcemap: true,
});

console.log('dist/ browser bundle written');
