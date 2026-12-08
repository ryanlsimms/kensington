import { SourceMap } from 'node:module';

import { isLocalHostName } from '../../esm/lib/inspect/shared.js';

// Turns bundle positions in inspect output back into original source positions. A page
// reports a location like client.js:8574:17. When the dev server also serves the matching
// source map, the bridge fetches it and rewrites the location to src/components/card.ts:62:19.
// Anything that cannot be resolved is left exactly as the page reported it.

const MAX_FILES = 20;
const FETCH_TIMEOUT_MS = 2000;
// How long one answer may wait for maps in all, so a dev server that hangs cannot hold an answer
// for every fetch of every file. Locations not resolved by then are left as the page reported them.
const MAP_BUDGET_MS = 5000;
// A parsed map takes far more memory than its text, about 22 times as much in Node's SourceMap, so
// parsed maps are counted apart. Each counts as 24 times its text, a little over that estimate. A
// map too large for the limit on its own is parsed for the answer that needs it and not kept.
const MAX_PARSED_MAPS = 8;
const PARSED_WEIGHT = 24;
const PARSED_MEMORY_LIMIT = 256 * 1024 * 1024;
// A relative path ending in a script extension, then :line:col. A path segment may hold percent
// escapes, as a page reports `my%20bundle.js`, and keeps them, since that is how the server serves
// it. The lookbehind keeps it from matching inside a URL, a longer path that begins elsewhere, or a
// segment after an escape, as `20bundle.js` in `my%20bundle.js`.
const LOCATION = /(?<![\w/.:@%-])((?:(?:[\w@.-]|%[\dA-Fa-f]{2})+\/)*(?:[\w@.-]|%[\dA-Fa-f]{2})+\.(?:m?[jt]sx?|cjs|vue|svelte)):(\d+):(\d+)/g;
const LOCATION_FIELDS = new Set(['source', 'site', 'sites', 'at', 'by', 'writer']);
// How many redirects one fetch follows, and the statuses that are one.
const MAX_REDIRECTS = 20;
const REDIRECT_STATUSES = [301, 302, 303, 307, 308];
const DATA_URL = /^data:application\/json(?:;charset=[^;,]+)?(;base64)?,(.*)$/s;

function parseMapText(text) {
  try {
    const payload = JSON.parse(text);
    const map = new SourceMap(payload);
    return { map, sourceRoot: typeof payload.sourceRoot === 'string' ? payload.sourceRoot : '' };
  } catch {
    return null;
  }
}

// The map's sourceRoot is prefixed to every relative source, as the source map spec says.
function withSourceRoot(source, sourceRoot) {
  if (sourceRoot === '' || /^[a-z][\w+.-]*:/i.test(source) || source.startsWith('/')) {
    return source;
  }
  return `${sourceRoot.endsWith('/') ? sourceRoot : `${sourceRoot}/`}${source}`;
}

// The last sourceMappingURL directive in the script, a `//# sourceMappingURL=` line that only
// comments follow, such as the debugId comment some bundlers add after it. A comment that only
// mentions the text is passed over for the directive before it, and a string in the code that
// reads like one is never taken. An inline map can be megabytes long, so the whole text is
// searched rather than its tail.
const TRAILING_COMMENTS = /^(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*$/;
const DIRECTIVE = /^\/\/[#@] sourceMappingURL=(\S+)[^\S\n]*(?:\n|$)/;
// Only spaces and tabs may come before a directive on its line, so a comment that mentions one
// after other text is not taken.
const INDENT = /^[^\S\n]*$/;

function mappingReference(script) {
  const NAME = 'sourceMappingURL=';
  for (let at = script.lastIndexOf(NAME); at >= 4; at = script.lastIndexOf(NAME, at - 1)) {
    const start = at - 4;
    const match = DIRECTIVE.exec(script.slice(start, script.indexOf('\n', at) + 1 || undefined));
    // A directive starts its line, after any indent, so one that a comment only mentions is not taken.
    const lineStart = INDENT.test(script.slice(script.lastIndexOf('\n', start - 1) + 1, start));
    if (match !== null && lineStart) {
      return TRAILING_COMMENTS.test(script.slice(start + match[0].length)) ? match[1] : null;
    }
  }
  return null;
}

function mapFromDataUrl(reference, parse) {
  const match = DATA_URL.exec(reference);
  if (match === null) {
    return null;
  }
  const body = match[1] === undefined ? decodeURIComponent(match[2]) : Buffer.from(match[2], 'base64').toString('utf8');
  return parse(body);
}

// The map the script names wins, first by its SourceMap header and then by its last
// sourceMappingURL comment. `file.js.map` is tried only when the script names no map, so a stale
// neighboring map cannot override the one a rebuilt bundle points to. `parseMap` is the mapper's
// cached one.
async function loadMap(origin, path, options = {}) {
  const { parseMap, signal } = options;
  function fetchText(url) {
    return options.fetchText(url, origin, signal).catch(() => null);
  }
  async function mapAt(url) {
    const external = await fetchText(url);
    const parsed = external === null ? null : parseMap(external.url, external.text);
    return parsed === null ? null : { ...parsed, mapUrl: external.url };
  }
  const scriptUrl = `${origin}/${path}`;
  const script = await fetchText(scriptUrl);
  const reference = script === null ? null : script.sourceMap ?? mappingReference(script.text);
  if (reference === null) {
    return mapAt(`${scriptUrl}.map`);
  }
  const inline = mapFromDataUrl(reference, body => parseMap(script.url, body));
  if (inline !== null) {
    return { ...inline, mapUrl: script.url };
  }
  return mapAt(new URL(reference, script.url).href);
}

// A signal that aborts when either one does. AbortSignal.any is missing before Node 20.3, which
// the package's engines still allow, so there a controller follows both.
function eitherSignal(first, second) {
  if (second === undefined) {
    return first;
  }
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([first, second]);
  }
  const controller = new AbortController();
  for (const signal of [first, second]) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      break;
    }
    signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true });
  }
  return controller.signal;
}

function displayPath(source, mapUrl, origin) {
  try {
    const url = new URL(source, mapUrl);
    if (url.origin === origin) {
      return decodeURIComponent(url.pathname.slice(1));
    }
    return url.protocol === 'file:' ? decodeURIComponent(url.pathname) : source;
  } catch {
    return source;
  }
}

/**
 * `budgetMs` exists for tests. The mapper's map() takes `{ json: true }` for text that is the JSON
 * of a summary, whose location fields alone are rewritten.
 * @param {{ budgetMs?: number }} [options]
 * @returns {{ map: (text: string, pageUrl: string, options?: { json?: boolean }) => Promise<string> }}
 */
export function createSourceMapper(options = {}) {
  const { budgetMs = MAP_BUDGET_MS } = options;
  // url -> { text, result } of the map parsed from the text at that url. One parsed map is kept per
  // url and replaced when its text changes, so a dev server that rebuilds often does not pile up one
  // parsed map per build.
  const parsed = new Map();
  let parsedMemory = 0;

  function forgetParsed(url) {
    const known = parsed.get(url);
    if (known !== undefined) {
      parsedMemory -= known.text.length * PARSED_WEIGHT;
      parsed.delete(url);
    }
  }

  // The parsed maps used least recently go first.
  function trimParsed() {
    while (parsed.size > 0 && (parsed.size > MAX_PARSED_MAPS || parsedMemory > PARSED_MEMORY_LIMIT)) {
      forgetParsed(parsed.keys().next().value);
    }
  }

  // The map a response names in its SourceMap header, or the older X-SourceMap, or undefined.
  function sourceMapHeader(response) {
    return response.headers.get('sourcemap') || response.headers.get('x-sourcemap') || undefined;
  }

  // Fetched again on every use, so a rebuilt bundle or map is never served stale.
  async function fetchText(url, origin, budget) {
    const signal = eitherSignal(AbortSignal.timeout(FETCH_TIMEOUT_MS), budget);
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
      const target = new URL(url);
      if (!/^https?:$/.test(target.protocol) || target.origin !== origin) {
        return null;
      }
      const response = await fetch(url, { signal, redirect: 'manual' });
      if (REDIRECT_STATUSES.includes(response.status)) {
        const location = response.headers.get('location');
        await response.body?.cancel();
        if (location === null) {
          return null;
        }
        url = new URL(location, url).href;
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        forgetParsed(url);
        return null;
      }
      const text = await response.text();
      return { url, text, sourceMap: sourceMapHeader(response) ?? null };
    }
    return null;
  }

  // A map is parsed again only when the text at its url changed. An inline map is keyed by the
  // url of its script.
  function parseMap(url, text) {
    const known = parsed.get(url);
    if (known !== undefined && known.text === text) {
      parsed.delete(url);
      parsed.set(url, known);
      return known.result;
    }
    const result = parseMapText(text);
    forgetParsed(url);
    parsed.set(url, { text, result });
    parsedMemory += text.length * PARSED_WEIGHT;
    trimParsed();
    return result;
  }

  function resolveFile(origin, path, signal) {
    return loadMap(origin, path, { fetchText, parseMap, signal }).catch(() => null);
  }

  return {
    async map(text, pageUrl, mapOptions = {}) {
      const json = mapOptions.json === true;
      let page;
      try {
        page = new URL(pageUrl);
      } catch {
        return text;
      }
      // Only fetch from the machine the page runs on, so a page cannot aim the bridge elsewhere.
      if (!/^https?:$/.test(page.protocol) || !isLocalHostName(page.hostname)) {
        return text;
      }
      // Only location fields in the summary schema contain source positions. A
      // label, error message or recorded signal value may look like a filename.
      const locations = new Set();
      const data = json ? JSON.parse(text, (key, value) => {
        if (LOCATION_FIELDS.has(key)) {
          for (const location of Array.isArray(value) ? value : [value]) {
            if (typeof location === 'string') {
              locations.add(location);
            }
          }
        }
        return value;
      }) : null;
      const input = json ? [...locations].join('\n') : text;
      const paths = [...new Set([...input.matchAll(LOCATION)].map(match => match[1]))].slice(0, MAX_FILES);
      if (paths.length === 0) {
        return text;
      }
      const maps = new Map();
      const budget = AbortSignal.timeout(budgetMs);
      for (const path of paths) {
        if (budget.aborted) {
          break;
        }
        maps.set(path, await resolveFile(page.origin, path, budget));
      }
      function rewrite(location) {
        return location.replace(LOCATION, (whole, path, line, column) => {
          const loaded = maps.get(path);
          const entry = loaded?.map.findEntry(Number(line) - 1, Number(column) - 1);
          // findEntry falls back to the nearest earlier mapping, even one on another line. A line
          // with no mapping of its own is left as the page reported it rather than guessed.
          if (entry === undefined || entry.originalSource === undefined || entry.generatedLine !== Number(line) - 1) {
            return whole;
          }
          const original = withSourceRoot(entry.originalSource, loaded.sourceRoot);
          const source = displayPath(original, loaded.mapUrl, page.origin);
          return `${source}:${entry.originalLine + 1}:${entry.originalColumn + 1}`;
        });
      }
      if (!json) {
        return rewrite(text);
      }
      return JSON.stringify(data, (key, value) => {
        if (!LOCATION_FIELDS.has(key)) {
          return value;
        }
        if (typeof value === 'string') {
          return rewrite(value);
        }
        return Array.isArray(value) ? value.map(item => typeof item === 'string' ? rewrite(item) : item) : value;
      });
    },
  };
}
