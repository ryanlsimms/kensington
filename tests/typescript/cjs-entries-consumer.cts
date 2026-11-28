// A CommonJS consumer of the root and attributes entries, checked with module node16, where a
// require of a specifier whose types are an ES module fails.
import kensington = require('kensington');
import kensingtonAttributes = require('kensington/attributes');
import type { Content, Signal } from 'kensington';

const instance: InstanceType<typeof kensington.Kensington> = new kensington.default();
const shared: InstanceType<typeof kensington.Kensington> = kensington.t;
const count: Signal<number> = kensington.signal(0);
const content: Content = shared.p({ class: 'intro' }, 'Hello');
const markup: string = instance.div(content).toString();
const isSignal: boolean = kensington.isKensingtonSignal(count);
const divAttributes: Record<string, unknown> = kensingtonAttributes.divAttributes;
const globalAttributes: Record<string, unknown> = kensingtonAttributes.globalAttributes;

export { divAttributes, globalAttributes, isSignal, markup };
