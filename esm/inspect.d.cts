// The types of kensington/inspect for a CommonJS consumer. They come from inspect.d.ts, which is
// an ES module, so each import names the resolution mode.
export type {
  InspectArgs,
  InspectDetailOptions,
  InspectFormat,
  InspectGroup,
  InspectKind,
  InspectListOptions,
  InspectOptions,
  InspectQueryOptions,
  InspectRepeatOptions,
  InspectSort,
  InspectSummaryOptions,
  InspectTarget,
  InspectWhyOptions,
} from './inspect.js' with { 'resolution-mode': 'import' };

declare const inspect: typeof import('./inspect.js', { with: { 'resolution-mode': 'import' } }).inspect;

export { inspect };
export default inspect;
