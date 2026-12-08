import type { CommentTag, ContentTag, LiteralTag, ReadonlySignal, VoidTag } from '../types.js';

type EffectHandle = {
  pause(): void;
  resume(): void;
  stop(): void;
};

export type InspectKind = 'signal' | 'computed' | 'effect' | 'binding' | 'unused';
export type InspectSort = 'time';
export type InspectGroup = 'source' | 'label';
export type InspectFormat = 'text' | 'json';

/** A Kensington tag. inspect() answers a tag with a note that points to `inspect.why(element)`. */
type InspectTag = ContentTag | VoidTag | LiteralTag | CommentTag;

/** The options of a summary. */
export type InspectSummaryOptions = {
  /** Measure from a checkpoint token. A summary read using a token leaves the rolling baseline alone. Null means the last summary. */
  since?: string | null | undefined;
  kind?: undefined;
  sort?: undefined;
  group?: undefined;
  selector?: undefined;
  times?: never;
  wait?: never;
} & ({
  /** Maximum entries per section. Defaults to 20. `0` means no limit. */
  limit?: number | undefined;
  format?: 'text' | undefined;
} | {
  limit?: undefined;
  /**
   * Choose `'text'` or `'json'` when omitting `limit`. JSON summaries have `version: 1` and `type: 'summary'`.
   * Facts such as `errors`, `warnings`, `pageMismatches`, and `leaks` have their own keys. The
   * heuristic findings are `repeatedInTick`, `asyncRaces`, `churn`, `keyMoves`,
   * `hydrationChanged`, `setBeforeDefine`, and `pageChanged`, and `possibleProblems` lists them in
   * order.
   */
  format?: InspectFormat | undefined;
});

/** The options of a text listing. At least one of kind, sort, group, or selector is required. */
export type InspectListOptions = {
  /** Maximum entities listed. Defaults to 20. `0` means no limit. Another value returns an error. */
  limit?: number | undefined;
  format?: 'text' | undefined;
  times?: never;
  wait?: never;
} & ({
  sort?: undefined;
  group?: undefined;
  /** Measure from a checkpoint token. Null means the last summary. */
  since?: string | null | undefined;
} & ({
  /** Which entities to list. `unused` lists set-but-never-subscribed signals and zero-dependency computeds and effects. */
  kind: InspectKind;
} | {
  selector: string;
}) | {
  kind?: Exclude<InspectKind, 'signal'> | undefined;
  /** Rank by run time. Uses deltas since the last summary when one exists. */
  sort: InspectSort;
  group?: undefined;
  since?: string | null | undefined;
} | {
  kind?: InspectKind | undefined;
  sort?: undefined;
  /** Count entities by creation site or by label. */
  group: InspectGroup;
  since?: undefined;
}) & ({
  selector?: undefined;
} | {
  /** List the bindings whose element matches this CSS selector. Browser only. */
  selector?: string | undefined;
  kind?: 'binding' | undefined;
});

/** The options of a summary or a listing. */
export type InspectOptions = InspectSummaryOptions | InspectListOptions;

type InspectLookupOptions = {
  /** Measure from a checkpoint token. Null means the last summary. */
  since?: string | null | undefined;
  kind?: never;
  sort?: never;
  group?: never;
  selector?: never;
  format?: never;
  times?: never;
  wait?: never;
};

/** The options of a lookup by entity ID or handle. */
export type InspectDetailOptions = InspectLookupOptions & { limit?: never };

/** The options of a query string, as in `inspect('cart', { limit: 0 })`. */
export type InspectQueryOptions = InspectLookupOptions & {
  /** Maximum matches listed. Defaults to 20. `0` means no limit. Another value returns an error. */
  limit?: number | undefined;
};

type InspectLookupTarget = number | string | ReadonlySignal<unknown> | EffectHandle;

/** Arguments for a summary, listing, or lookup. Use this tuple union to forward a call. */
export type InspectArgs =
  | [target?: InspectLookupTarget | Element | InspectTag | InspectOptions]
  | [query: string, options: InspectQueryOptions | undefined]
  | [target: InspectLookupTarget, options: InspectDetailOptions | undefined];

/**
 * Returns a plain-text view of the reactive graph. Always returns a string and never throws.
 * Inspection is read-only. It never subscribes, wakes a sleeping computed, or runs pending work.
 *
 * Inspect is off by default. In Node, set `KENSINGTON_INSPECT=1` before the process starts.
 * When it is off, the returned string explains how to turn it on.
 *
 * - `inspect()` returns a summary and saves the baseline that later deltas are measured from.
 * - `inspect.checkpoint()` returns a token for the current state. Pass it as `since`
 *   to summaries, ungrouped listings, lookups, or `why` to keep measuring against that state.
 * - `inspect(57)` returns the entity with that id.
 * - `inspect('cart')` returns the entity labeled exactly `cart`, or else every entity whose
 *   label or source path contains it, or else every signal whose printed value contains it.
 *   `inspect('cart', { limit: 0 })` lists every match.
 * - `inspect(entity)` accepts a signal, computed, effect handle, or mapWithKey handle.
 *   Each lookup accepts `{ since }` as a second argument.
 * - `inspect(element)` and `inspect(tag)` return a note that points to `inspect.why(element)`.
 * - `inspect({ kind, sort, limit })` lists entities. `group` counts them by source or label,
 *   and `selector` lists the bindings of matching elements. `limit` defaults to 20, `0` means no
 *   limit. Omit it for a JSON summary.
 * - `inspect.why('#total')` names the first place a change could have stopped on its way to
 *   that element, computed, or effect.
 * - `inspect({ format: 'json' })` returns the summary as a JSON string. Parse it with `JSON.parse`.
 * - `await inspect.repeat(action)` reports what an action leaves behind when it runs again and again.
 *
 * The summary lists facts read from the state first, then a `possible problems` section of
 * heuristic findings, where each line says what was seen and what may cause it.
 */
export function inspect(...args: InspectArgs): string;

export type InspectRepeatOptions = {
  kind?: never;
  sort?: never;
  group?: never;
  selector?: never;
  limit?: never;
  since?: never;
  /** How many times to repeat after one warm-up run, from 2 to 50. Defaults to 5. Another value returns an error. */
  times?: number | undefined;
  /**
   * Milliseconds to wait after each run, for timers or requests the action starts, before counting.
   * Defaults to 0, and at most 107374182, so 20 times `wait` still fits in a timer. A run that has
   * not settled after 5000 ms, or 20 times `wait` when that is longer, ends the repeat, so a larger
   * `wait` also raises that limit.
   */
  wait?: number | undefined;
  /** `'json'` returns the result as a JSON string with `type: 'repeat'`, or `type: 'error'` when it could not run. Defaults to `'text'`. */
  format?: InspectFormat | undefined;
};

/** What inspect.why() can explain. */
export type InspectTarget = InspectLookupTarget | Element;

export type InspectWhyOptions = InspectLookupOptions & {
  /** How many matches to explain, from 1 to 5. Defaults to 5. */
  limit?: number | undefined;
};

export namespace inspect {
  /**
   * Explains why something does not update. Takes an id, a label, a signal or effect handle, a DOM
   * element, or in a browser a CSS selector. A string is matched as an exact label first, then as a
   * selector, then as part of a label. Walks back to the signals it reads and names the first place
   * a change could have stopped, or says it is asleep, waiting for the next flush, or that nothing
   * it reads changed. For a signal it walks forward to what reads it. A walk describes at most 40
   * steps and says how many it checked when it stops early.
   */
  function why(target: InspectTarget, options?: InspectWhyOptions): string;
  /**
   * Capture the current state and return a token. Returns null when Inspect is off or the
   * checkpoint cannot be created, which `since` accepts.
   */
  function checkpoint(): string | null;
  /**
   * Runs `action` once to warm up, then `times` more times, and reports what the action made that
   * grew on every repeat, that grew in at least two runs and never went down, and that a timer or
   * promise callback the action started made after it had settled. Waits for a returned promise
   * and ignores the action's return value. Everything made during the repeat
   * is marked when it is made, with the run of the action that made it or as made by other code. The
   * action is followed through its synchronous part, the timers, immediates, microtasks, animation
   * frames, and promise callbacks it starts, code after an await of those, the effect runs its writes
   * queue, and connected callbacks of elements it makes. Code after an await of work it did not start,
   * such as a fetch response, is not followed. What other code made and is still alive is listed
   * apart and never counted as the action's. It counts effects, bindings, and signals or computeds
   * with subscribers that something from before the repeat or an element in the page still holds,
   * rows the action added to mapWithKey lists, intervals, and window or document listeners. Plain JS
   * references such as arrays, maps, and closures are invisible to it. Where `gc()` is exposed, it
   * also lists what the action made that is still alive after garbage collection though nothing it
   * follows holds it. Also lists errors and warnings the repeats raised, and timers the action
   * started that had not fired. Only one repeat runs at a time, and a run of the action that has not
   * settled after 5 seconds, or 20 times `wait`, ends it. Never moves the baseline. Resolves to text,
   * or JSON with `format: 'json'`.
   */
  function repeat(action: (index: number) => unknown, options?: InspectRepeatOptions): Promise<string>;
}

export default inspect;

declare global {
  /** Installed by the Inspect entry point when inspection is enabled. */
  var __kensington_inspect__: typeof inspect | undefined;
  /** Set to true before Kensington loads to allow browser inspection on other hosts. */
  var __kensington_inspect_allow__: boolean | undefined;
  /** Set to true before Kensington loads to silence Inspect setup notices. */
  var __kensington_inspect_quiet__: boolean | undefined;
}
