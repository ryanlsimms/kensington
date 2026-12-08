// Names, limits, and small text helpers that kensington/inspect, its hook, and the
// kensington-inspect bridge in bin/ all agree on. This module has no side effects. Importing
// it never decides activation, so the bridge can load it in a plain Node process.

// The global that holds inspect() in a page, and the URL param that turns inspect on.
export const GLOBAL_NAME = '__kensington_inspect__';
export const ACTIVE_PARAM = '__kensington_inspect__';
// Names the port of the kensington-inspect bridge, when it is not DEFAULT_BRIDGE_PORT.
export const PORT_PARAM = '__kensington_inspect_port__';
// A page may opt in on any host by setting this global to true before kensington loads.
export const ALLOW_FLAG = '__kensington_inspect_allow__';
export const DEFAULT_BRIDGE_PORT = 4001;
// The path prefix of the bridge routes that pages and processes connect to.
export const BRIDGE_BASE = '/__kensington_inspect__';
// Starts every console warning that inspect writes.
export const WARNING_PREFIX = 'kensington/inspect:';

// The keys each call form accepts. A key outside its list is reported, never ignored.
export const LIST_OPTIONS = ['kind', 'sort', 'group', 'selector', 'limit', 'format', 'since'];
export const DETAIL_OPTIONS = ['since'];
export const QUERY_OPTIONS = ['limit', ...DETAIL_OPTIONS];
export const WHY_OPTIONS = ['limit', 'since'];
export const REPEAT_OPTIONS = ['times', 'wait', 'format'];
export const FORMATS = ['text', 'json'];
// How many targets one inspect.why() call explains at most, and its default.
export const MAX_WHY_MATCHES = 5;
// The text for a listing, summary, or query limit that is not a whole number of 0 or more.
export const LIMIT_PROBLEM = 'limit must be a whole number. 0 means no limit.';
export const WHY_LIMIT_PROBLEM = `limit must be a whole number from 1 to ${MAX_WHY_MATCHES}.`;

// The option combinations inspect and the bridge both accept.
export function inspectCombinationProblem({ kind, sort, group, selector, limit, format, since }) {
  if (format === 'json') {
    if (kind !== undefined || sort !== undefined || group !== undefined || selector !== undefined) {
      return "format 'json' returns the summary only. Omit kind, sort, group, and selector.";
    }
    if (limit !== undefined) {
      return "limit only applies to text output. Omit it with format 'json'.";
    }
  }
  if (group !== undefined && since !== undefined) {
    return 'group and since cannot be combined.';
  }
  if (sort !== undefined) {
    if (group !== undefined) {
      return 'group and sort cannot be combined.';
    }
    if (kind === 'signal') {
      return "sort 'time' cannot be combined with kind 'signal'.";
    }
  }
  if (selector !== undefined && kind !== undefined && kind !== 'binding') {
    return 'selector lists bindings, so it cannot be combined with another kind.';
  }
  return undefined;
}

export const JSON_VERSION = 1;

export function jsonError(message) {
  return JSON.stringify({ version: JSON_VERSION, type: 'error', error: message });
}

// Public calls return the text. The bridge also needs the status of a failed call.
export function inspectFailure(text, status = 400) {
  return { text, status };
}

// How many writers a why verdict names, and how many lines of one kind of writer a listing names.
export const MAX_WRITERS_NAMED = 3;

// The DOM node types inspect reads, as the platform's Node constants hold them. Node.js has no DOM Node
// global, so they are written out.
export const ELEMENT_NODE = 1;
export const TEXT_NODE = 3;
export const FRAGMENT_NODE = 11;

// The names of this machine. The bridge accepts a Host header from these only.
export const LOOPBACK_NAMES = ['localhost', '127.0.0.1', '[::1]', '::1'];

/**
 * The one rule for a local development host. A page activates inspect from its URL only on
 * such a host, and the bridge accepts pages from exactly these hosts.
 * @param {unknown} name A hostname.
 * @returns {boolean}
 */
export function isLocalHostName(name) {
  if (typeof name !== 'string') {
    return false;
  }
  const host = name.toLowerCase();
  return LOOPBACK_NAMES.includes(host) || host.endsWith('.localhost') || host.endsWith('.test');
}

/**
 * Names an entity or its meta as `kind#id`.
 * @param {{ kind: string, id: number }} entity
 * @returns {string}
 */
export function entityRef(entity) {
  return `${entity.kind}#${entity.id}`;
}

/**
 * Names an entity or its meta as `kind#id`, followed by its label in quotes when it has one.
 * @param {{ kind: string, id: number, label: string }} entity
 * @returns {string}
 */
export function entityName(entity) {
  const ref = entityRef(entity);
  return entity.label === '' ? ref : `${ref} "${entity.label}"`;
}

/**
 * The inspect meta of a signal or computed, or undefined when it has none. A signal from an older
 * runtime copy of kensington has no _inspectMeta, and inspect treats it as untracked.
 * @param {unknown} sig
 * @returns {object | undefined}
 */
export function metaOfSignal(sig) {
  return typeof sig?._inspectMeta === 'function' ? sig._inspectMeta() : undefined;
}

/**
 * True for a kensington signal or computed, from this runtime copy or another.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isSignal(value) {
  return value !== null && typeof value === 'object' && value._isKensingtonSignal === true;
}

/**
 * The inspect meta of what the registry holds, a signal, a computed, an effect handle, or a run
 * function. Undefined when it has none.
 * @param {unknown} handle
 * @returns {object | undefined}
 */
export function metaOf(handle) {
  return isSignal(handle) ? metaOfSignal(handle) : handle?._inspect;
}

/**
 * True for a kind whose value is derived from others, a computed or a transform.
 * @param {string} kind
 * @returns {boolean}
 */
export function isDerived(kind) {
  return kind === 'computed' || kind === 'transform';
}

/**
 * True for kensington's own copy of a signal, such as a derived signal or a live transport copy.
 * It mirrors a write inspect already recorded on the app's signal.
 * @param {{ derived?: boolean, transportCopy?: boolean }} meta
 * @returns {boolean}
 */
export function isPlumbing(meta) {
  return meta.derived === true || meta.transportCopy === true;
}

/**
 * The text for keys an options object does not accept, naming the keys it does.
 * @param {string[]} keys
 * @param {string[]} allowed
 * @param {string} [word] What a key is called, `option` in a page and `parameter` on the bridge.
 * @returns {string}
 */
export function unknownOptions(keys, allowed, word = 'option') {
  const named = keys.map(key => JSON.stringify(key)).join(', ');
  return `unknown ${keys.length === 1 ? word : `${word}s`} ${named}. Use ${allowed.join(', ')}.`;
}

/**
 * The text for an option value outside its list, or undefined when it is in the list or not given.
 * @param {string} name
 * @param {unknown} value
 * @param {string[]} allowed
 * @returns {string | undefined}
 */
export function oneOfProblem(name, value, allowed) {
  if (value === undefined || allowed.includes(value)) {
    return undefined;
  }
  const use = allowed.length === 1 ? allowed[0] : `one of ${allowed.join(', ')}`;
  return `unknown ${name} ${JSON.stringify(value)}. Use ${use}.`;
}

/**
 * The text for a since token that names no checkpoint. `checkpoint` is how the caller makes one,
 * `inspect.checkpoint()` in a page and `/checkpoint` on the bridge.
 * @param {string} checkpoint
 * @returns {string}
 */
export function expiredCheckpoint(checkpoint) {
  return `inspect: unknown or expired checkpoint. Start a new one with ${checkpoint}.`;
}

/**
 * Adds a value to the array a map holds under a key, creating the array on first use.
 * @param {Map<unknown, unknown[]>} map
 * @param {unknown} key
 * @param {unknown} value
 */
export function pushTo(map, key, value) {
  const list = map.get(key);
  if (list === undefined) {
    map.set(key, [value]);
  } else {
    list.push(value);
  }
}

/**
 * A count and a word, with the word in the plural unless the count is 1.
 * @param {number} count
 * @param {string} word
 * @returns {string}
 */
export function plural(count, word) {
  return `${count} ${count === 1 ? word : `${word}s`}`;
}

let proxyTest;

/**
 * True for a Proxy, where the platform can tell without running its traps (Node's
 * util.types.isProxy). Inspect never looks inside a Proxy, since every read can run app code or
 * throw, as a revoked Immer draft does. Browsers cannot tell, so the callers also catch throws.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isProxyValue(value) {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) {
    return false;
  }
  if (proxyTest === undefined) {
    try {
      proxyTest = globalThis.process?.getBuiltinModule?.('node:util')?.types?.isProxy ?? null;
    } catch {
      proxyTest = null;
    }
  }
  return proxyTest !== null && proxyTest(value);
}

// Read a data property without executing application accessors on the object or its prototypes.
export function dataProperty(value, key) {
  if (value === undefined || value === null) {
    return undefined;
  }
  for (let owner = value; owner !== null && !isProxyValue(owner); owner = Object.getPrototypeOf(owner)) {
    const descriptor = Object.getOwnPropertyDescriptor(owner, key);
    if (descriptor !== undefined) {
      return descriptor.value;
    }
  }
  return undefined;
}

/**
 * The name of a value's class, read through data properties only. A constructor or a static name
 * behind a getter gives undefined, so the caller shows something neutral instead.
 * @param {unknown} value
 * @returns {string | undefined}
 */
export function className(value) {
  const name = dataProperty(dataProperty(value, 'constructor'), 'name');
  return typeof name === 'string' && name !== '' ? name : undefined;
}

/**
 * The name and message of an error, read through data properties only, so a getter or a toString
 * on the error never runs. The message is undefined when it cannot be read that way.
 * @param {Error} err
 * @returns {{ name: string, message: string | undefined }}
 */
export function errorParts(err) {
  const name = dataProperty(err, 'name');
  const message = dataProperty(err, 'message');
  const primitive = message === null || (typeof message !== 'object' && typeof message !== 'function');
  return {
    name: typeof name === 'string' ? name : className(err) ?? 'Error',
    message: primitive && message !== undefined ? String(message) : undefined,
  };
}

// Use the built-in size accessors so a collection subclass cannot run code during inspection.
const mapSize = Object.getOwnPropertyDescriptor(Map.prototype, 'size').get;
const setSize = Object.getOwnPropertyDescriptor(Set.prototype, 'size').get;

export function collectionSize(value) {
  return (value instanceof Map ? mapSize : setSize).call(value);
}

// Inspect keeps error text for up to hundreds of errors, and an app error can carry a whole response
// body in its message.
const KEPT_TEXT = 2048;

/**
 * Text that inspect keeps, cut to its first 2 KB and copied, so it holds no larger string alive. A
 * cut or a slice can share the memory of the whole string it came from. A round trip through JSON
 * makes a copy of its own.
 * @param {unknown} text
 * @returns {unknown} The text cut and copied, or any other value as it is.
 */
export function keptText(text) {
  if (typeof text !== 'string') {
    return text;
  }
  const cut = text.length > KEPT_TEXT ? `${text.slice(0, KEPT_TEXT)}...` : text;
  return JSON.parse(JSON.stringify(cut));
}

/**
 * An error's stack, best-effort. Reading it can run Error.prepareStackTrace or a getter an app put
 * on the error, and either can throw. A diagnostic read must never throw into the app, as a write
 * that stored its value would then not notify its readers.
 * @param {unknown} err
 * @returns {string | undefined}
 */
export function stackOf(err) {
  try {
    const stack = err?.stack;
    return typeof stack === 'string' ? stack : undefined;
  } catch {
    return undefined;
  }
}

/**
 * True for an Error. A revoked Proxy throws when asked for its prototype, and is not one.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isErrorObject(value) {
  try {
    return value instanceof Error;
  } catch {
    return false;
  }
}

function thrownText(err) {
  if (err === null || (typeof err !== 'object' && typeof err !== 'function')) {
    return keptText(String(err));
  }
  // Reading an error never runs its getters or toString, since that is application code.
  if (isProxyValue(err)) {
    return '[object Object]';
  }
  if (!isErrorObject(err)) {
    return keptText(`[object ${className(err) ?? 'Object'}]`);
  }
  const { name, message } = errorParts(err);
  return keptText(message === undefined ? name : `${name}: ${message}`);
}

/**
 * An error as `Name: message`, or any other thrown value as text, cut short by keptText. Never
 * throws, since a browser cannot tell a revoked Proxy before reading it.
 * @param {unknown} err
 * @returns {string}
 */
export function errorText(err) {
  try {
    return thrownText(err);
  } catch {
    return '[object Object]';
  }
}

