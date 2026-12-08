// Resolves the user source location that created a signal, computed, or effect.
// hook.js stores an Error per entity at construction and this module parses its
// stack the first time inspect() needs it. Engines format a stack lazily, so the parse
// cost is paid at inspection time and construction stays cheap.

const SELF_SUFFIX = 'lib/inspect/source.js';

// An error's stack, best-effort, as shared.js's stackOf reads it. A test copies this module alone
// to stand in for a bundle, so it imports nothing.
function stackOf(err) {
  try {
    const stack = err?.stack;
    return typeof stack === 'string' ? stack : undefined;
  } catch {
    return undefined;
  }
}

// The query string or hash at the end of a file URL.
const FILE_QUERY = /[?#][^/]*$/;

// Cache-busting query strings and hashes are noise in a source location, and a dev server
// adds them to this module's own URL as well, such as ?v=1a2b from a Vite dependency cache.
function stripQuery(file) {
  return file.replace(FILE_QUERY, '');
}

// Node prints an ES module frame as a file URL and a CommonJS frame as a plain path. Both
// become a plain path here, so a directory with a space in it compares equal either way. On
// Windows the URL file:///C:/app/x.js becomes C:\app\x.js, as a CommonJS frame prints it.
function normalizeFile(file) {
  const bare = stripQuery(file);
  if (!bare.startsWith('file://')) {
    return bare;
  }
  let path;
  try {
    path = decodeURIComponent(bare.slice('file://'.length));
  } catch {
    path = bare.slice('file://'.length);
  }
  return /^\/[A-Za-z]:\//.test(path) ? path.slice(1).replace(/\//g, '\\') : path;
}

const selfFile = normalizeFile((typeof import.meta !== 'undefined' && import.meta.url) || '');

// Unbundled source (Node, or a dev server that serves the package files) loads this module
// from its own path, so every kensington frame shares one directory prefix.
const packageRoot = selfFile.replace(/\\/g, '/').endsWith(SELF_SUFFIX)
  ? selfFile.slice(0, -SELF_SUFFIX.length)
  : null;

// Files that hold kensington and other packages, never app code. A Vite dev server serves its
// prebundled dependencies from .vite/deps.
const PACKAGE_FILE = /[\\/]node_modules[\\/](?:kensington[\\/]|\.vite[\\/]deps[\\/])/;

// Kensington's own dist files, wherever they are served from. A page that uses one loads
// kensington-inspect.js beside it, so each sees the other's frames.
const DIST_FILE = /[\\/]kensington(?:-inspect|\.slim)?(?:\.min)?\.js$/;

// A file whose name only kensington's own source tree has. When one shows up in a stack, the
// folder above it holds kensington's source, served as it is, such as by a dev server beside a
// dist inspect file, or a second copy of the package. Generic names like lib/util/indent.js
// are never markers, so an app with its own esm/lib folders is not mistaken for kensington.
const SOURCE_MARKER = /^(.*[\\/](?:esm|cjs)[\\/])lib[\\/](?:inspect[\\/]hook|reactive[\\/](?:signal|shared-state|runtime-guard|map-with-key|signal-render))\.js$/;

// The files under such a folder that hold kensington code. A CommonJS build may hold some directly
// under lib/.
const SOURCE_FILE = /^(?:lib[\\/](?:(?:reactive|render|util|inspect)[\\/])?[\w-]+\.js|tag-classes[\\/][\w-]+\.js|live[\\/].+\.js|index\.js|kensington[\w.-]*\.js|inspect(?:-register)?\.js|reactive\.js|attributes\.js|tag-info\.js)$/;

// Folders found to hold kensington source, learned from the stacks parsed so far.
const sourceRoots = new Set();

function learnSourceRoot(path) {
  const root = SOURCE_MARKER.exec(path)?.[1];
  if (root !== undefined && root !== packageRoot) {
    sourceRoots.add(root);
  }
}

function isSourceTreeFile(file) {
  for (const root of sourceRoots) {
    if (file.startsWith(root) && SOURCE_FILE.test(file.slice(root.length))) {
      return true;
    }
  }
  return false;
}

function isPackageFile(file) {
  return (packageRoot !== null && file.startsWith(packageRoot))
    || PACKAGE_FILE.test(file)
    || DIST_FILE.test(file)
    || isSourceTreeFile(file);
}

// The runtime's own functions, matched by name only where a frame's file cannot tell kensington
// from app code. That is a bundle that holds both, or a build where this module cannot know its
// own file. Engines print a frame name as `new Signal`, `Signal.set`, `Object.run`, `Signal`,
// `set`, or `flush/<`, and a bundler may rename a function to `signal2`.
const INTERNAL_NAMES = new Set([
  'createSignalMeta',
  'createEffectMeta',
  'Signal',
  'signal',
  'computed',
  'effect',
  'createEffect',
  'resumeRun',
  'transform',
  'mapWithKey',
  '_internalComputed',
  '_internalEffect',
  '_bindingEffect',
  '_ownRunResource',
  'noteSet',
  'noteNoopSet',
  'noteSameValue',
  'checkRate',
  '_setFromRemote',
  'set',
  'recordWarning',
  'pushWarning',
  'throttledError',
  'throttledWarn',
  'warnKeyedInitialMismatch',
  'flush',
  'scheduleFlush',
  'notifySubscribers',
  'track',
  'run',
  'createLifecycle',
  'callSafely',
  'setInterval',
  'setTimeout',
  'addEventListener',
  'inspectOrigin',
  'recordTagOrigin',
]);
// The tag classes, whose constructors and methods make a tag. A bundler may rename a class to
// `_ContentTag` or `ContentTag2`, and may give the old name to an app class instead, so the names
// are learned from the live classes. Each tag with a signal is recorded when it is made, which
// adds its class and the classes it extends. Before any is recorded, these names match exactly.
const TAG_CLASSES = new Set(['ContentTag', 'VoidTag', 'CommentTag', 'LiteralTag', 'HtmlWithDoctypeTag']);
const liveTagClasses = new Set();
const seenPrototypes = new WeakSet();

// A tag class name without a bundler's prefix or suffix, such as ContentTag for _ContentTag2.
const DECORATED_CLASS = /^_*([A-Za-z]+?)(?:\$?\d+)?$/;

/**
 * Learns the exact names of a tag's class and the classes it extends, as this build names them.
 * The root class is always kensington's. A class between it and the tag may be an app's own
 * subclass, passed to createTag(), so it is learned only when it is named like a tag class.
 * @param {object} tag
 */
export function noteInternalClass(tag) {
  for (let proto = Object.getPrototypeOf(tag); proto !== null && proto !== Object.prototype;) {
    if (seenPrototypes.has(proto)) {
      return;
    }
    seenPrototypes.add(proto);
    const name = proto.constructor?.name;
    const root = Object.getPrototypeOf(proto) === Object.prototype;
    if (typeof name === 'string' && name !== '' && (root || TAG_CLASSES.has(DECORATED_CLASS.exec(name)?.[1]))) {
      liveTagClasses.add(name);
    }
    proto = Object.getPrototypeOf(proto);
  }
}

// The Kensington class makes tags through arrow methods, which V8 prints as
// `Kensington.<anonymous>`. No tag leads back to it, so it is matched by name, allowing a bundler's
// `_Kensington` or `Kensington2`. An app module that imports Kensington cannot declare its own.
const KENSINGTON_CLASS = /^_*Kensington\d*$/;
// The inspect hook's own functions, which describeFrames leaves out.
const HOOK_NAMES = new Set(['noteSet', 'noteNoopSet', 'checkRate', 'pushWarning', 'recordWarning']);

// V8 prints `    at name (file:line:col)` or `    at file:line:col`. Firefox and WebKit print
// `name@file:line:col` or `@file:line:col`. A path may contain spaces, and an @ as in Vite's
// /@fs/ or a src/@components folder, so the file is everything after the first separator.
// An awaited frame with no function name prints as `at async file:line:col`.
const V8_FRAME = /^\s*at\s+(?:async\s+(?=[^(]*$))?(?:(.*?)\s+\()?(.+?):(\d+):(\d+)\)?\s*$/;
const AT_FRAME = /^\s*([^@]*)@(.+?):(\d+):(\d+)\s*$/;

// Code run through eval has no file to open. Firefox names it `debugger eval code line 3 > eval`
// or `page.js line 3 > eval`, and V8 names it `<anonymous>` or `eval at fn (...)`.
const EVAL_FILE = / > eval$|^debugger eval code\b|^<anonymous>$|^eval at /;

/**
 * Splits one stack line into its function name and location, or returns null when the line
 * names no file position, such as the `Error: message` header, a native frame, or eval code.
 * Exported because tests import it.
 * @param {string} line
 * @returns {{ name: string, file: string, line: string, column: string } | null}
 */
export function parseFrame(line) {
  const match = V8_FRAME.exec(line) ?? AT_FRAME.exec(line);
  if (match === null || EVAL_FILE.test(match[2])) {
    return null;
  }
  return { name: (match[1] ?? '').trim(), file: match[2], line: match[3], column: match[4] };
}

function baseName(name) {
  const plain = name.replace(/^(?:async|new)\s+/, '').replace(/[/<*]+$/, '');
  const last = plain.slice(plain.lastIndexOf('.') + 1);
  return last.replace(/\d+$/, '');
}

// The class part of a frame name, such as ContentTag2 for `new ContentTag2` or Kensington for
// `Kensington.<anonymous>`.
function className(name) {
  const plain = name.replace(/^(?:async|new)\s+/, '');
  const dot = plain.indexOf('.');
  return dot === -1 ? plain : plain.slice(0, dot);
}

function isInternalClass(name) {
  if (KENSINGTON_CLASS.test(name)) {
    return true;
  }
  return liveTagClasses.size > 0 ? liveTagClasses.has(name) : TAG_CLASSES.has(name);
}

function isInternalName(name) {
  return INTERNAL_NAMES.has(baseName(name)) || isInternalClass(className(name));
}

function isNodeInternal(file) {
  return file.startsWith('node:') || file.includes('node:internal');
}

// True when every app-facing frame sits in the same file as this module, which means the app
// and kensington were bundled together and only names can tell them apart.
function isCombinedBundle(frames) {
  return frames.every(frame => isNodeInternal(frame.path) || isPackageFile(frame.path) || frame.path === selfFile);
}

function isInternalFrame(frame, combined) {
  if (isNodeInternal(frame.path) || isPackageFile(frame.path)) {
    return true;
  }
  if (selfFile === '') {
    return isInternalName(frame.name);
  }
  if (frame.path !== selfFile) {
    return false;
  }
  return !combined || isInternalName(frame.name);
}

function currentBase() {
  try {
    if (typeof globalThis.process?.cwd === 'function') {
      const cwd = globalThis.process.cwd();
      // A Windows folder such as C:\app holds paths that use backslashes.
      return `${cwd}${/^[A-Za-z]:\\/.test(cwd) ? '\\' : '/'}`;
    }
    if (globalThis.location?.origin) {
      return `${globalThis.location.origin}/`;
    }
  } catch {
    // Sandboxed contexts can deny both. An absolute location is still useful.
  }
  return '';
}

// An inline script in a page served at the site root has the root itself for its file, so it is
// named rather than left blank.
function relativize(path) {
  const base = currentBase();
  if (base === '' || !path.startsWith(base)) {
    return path;
  }
  const rest = path.slice(base.length);
  return rest === '' ? '/ (inline script)' : rest;
}

function framesOf(stack) {
  const frames = [];
  for (const text of stack.split('\n')) {
    const frame = parseFrame(text);
    if (frame !== null) {
      frame.path = normalizeFile(frame.file);
      // Every kensington stack starts in the hook or the core, so the first parse learns the folder.
      learnSourceRoot(frame.path);
      frames.push(frame);
    }
  }
  return frames;
}

/**
 * Returns the first stack frame outside kensington, or undefined when the stack holds no such
 * frame, for example when the default 10-frame limit was used up by runtime frames.
 * @param {string | undefined} stack
 * @returns {{ name: string, file: string, path: string, line: string, column: string } | undefined}
 */
function appFrame(stack) {
  if (typeof stack !== 'string') {
    return undefined;
  }
  const frames = framesOf(stack);
  const combined = selfFile !== '' && isCombinedBundle(frames);
  return frames.find(frame => !isInternalFrame(frame, combined));
}

// A frame from appFrame as `file:line:col`, or an empty string for no frame.
function locationOf(frame) {
  return frame === undefined ? '' : `${relativize(frame.path)}:${frame.line}:${frame.column}`;
}

/**
 * Returns `file:line:col` for the first stack frame outside kensington, or an empty string
 * when the stack holds no such frame.
 * @param {string | undefined} stack
 * @returns {string}
 */
export function parseSource(stack) {
  return locationOf(appFrame(stack));
}

/**
 * Returns up to `count` stack frames as short text, skipping the inspect hook's own frames.
 * Leading kensington frames are dropped too, so the list starts at the app frame that
 * parseSource names. When no frame is app code, as for a setter driven by the live transport
 * or the scheduler, the kensington frames are kept, since they are what makes it recognizable.
 * Every engine's frames come out in one shape, `at name (file:line:col)`.
 * @param {string | undefined} stack
 * @param {number} count
 * @returns {string[]}
 */
export function describeFrames(stack, count) {
  if (typeof stack !== 'string') {
    return [];
  }
  const all = framesOf(stack);
  const combined = selfFile !== '' && isCombinedBundle(all);
  const shown = all.filter(frame => (
    !frame.path.endsWith('/lib/inspect/hook.js') && !HOOK_NAMES.has(baseName(frame.name))
  ));
  const start = Math.max(shown.findIndex(frame => !isInternalFrame(frame, combined)), 0);
  return shown.slice(start, start + count).map(frame => {
    const where = locationOf(frame);
    return frame.name === '' ? `at ${where}` : `at ${frame.name} (${where})`;
  });
}

// Resolves and caches the source on an entity meta, then drops the stored Error.
export function sourceOf(meta) {
  if (meta.source === undefined) {
    const found = appFrame(stackOf(meta.origin));
    meta.source = locationOf(found);
    // The query the module was loaded with, such as a hot reload's ?t=. The location drops it,
    // but two signals from one line with different queries come from two copies of the module.
    meta.sourceQuery = found === undefined ? undefined : (FILE_QUERY.exec(found.file)?.[0] ?? '');
    meta.origin = undefined;
  }
  return meta.source;
}

/**
 * Where an effect or computed was stopped, as the tick and the app line that called stop(). The
 * line is parsed once and kept, and the Error that recorded it is dropped after that. Undefined
 * when inspect did not see it stop, or for a binding, which stops when its element leaves the page.
 * @param {object} meta
 * @returns {{ tick: number, seq: number, source: string } | undefined}
 */
export function stopSiteOf(meta) {
  const origin = meta?.stopOrigin;
  if (origin === undefined) {
    return undefined;
  }
  if (origin.source === undefined) {
    origin.source = parseSource(stackOf(origin.error));
    origin.error = undefined;
  }
  return { tick: origin.tick, seq: origin.seq, source: origin.source };
}
