import { inspect, type InspectFormat } from 'kensington/inspect';

declare const since: string | null | undefined;
declare const limit: number | undefined;
declare const times: number | undefined;
declare const wait: number | undefined;
declare const format: InspectFormat | undefined;
declare const textFormat: 'text' | undefined;
declare const rankedKind: 'binding' | 'effect' | undefined;
declare const selector: string | undefined;

inspect({ since, format });
inspect({ since, limit, format: textFormat });
inspect({ format: 'json', limit: undefined });
inspect({ kind: 'effect', since, limit, format: textFormat });
inspect({ kind: 'binding', selector, since, limit });
inspect({ sort: 'time', kind: rankedKind, since, limit });
inspect({ group: 'label', since: undefined, limit });
inspect(57, { since });
inspect('cart', { since, limit });
inspect.why('cart', { since, limit });
inspect.repeat(() => {}, { times, wait, format });

// @ts-expect-error a numeric limit still requires text output
inspect({ format, limit: 1 });
// @ts-expect-error grouped counts do not accept a checkpoint token
inspect({ group: 'label', since });
// @ts-expect-error ID lookups reject the limit key
inspect(57, { limit: undefined });
// @ts-expect-error repeat rejects the since key
inspect.repeat(() => {}, { since: undefined });
