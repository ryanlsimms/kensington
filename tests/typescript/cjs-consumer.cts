// A CommonJS consumer of kensington/inspect, checked with module node16, where a require of a
// specifier whose types are an ES module fails.
import kensingtonInspect = require('kensington/inspect');
import type { InspectArgs, InspectOptions, InspectWhyOptions } from 'kensington/inspect';

const options: InspectOptions = { kind: 'signal', limit: 5 };
const whyOptions: InspectWhyOptions = { limit: 1 };
const summary: string = kensingtonInspect.inspect(options);
const why: string = kensingtonInspect.default.why('cart', whyOptions);
const token: string | null = kensingtonInspect.inspect.checkpoint();
const args: InspectArgs = ['cart', { since: token }];
const lookup: string = kensingtonInspect.inspect(...args);
const globalSummary: string | undefined = globalThis.__kensington_inspect__?.();
const repeated: Promise<string> = kensingtonInspect.inspect.repeat(() => {});

export { globalSummary, lookup, repeated, summary, token, why };
