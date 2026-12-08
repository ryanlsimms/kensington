// Check both CommonJS entry points under module node16, where require cannot use ESM declarations.
import kensington = require('kensington');
import kensingtonAttributes = require('kensington/attributes');
import type { Content } from 'kensington';

const instance: InstanceType<typeof kensington.default> = new kensington.default();
const shared: InstanceType<typeof kensington.default> = kensington.t;
const content: Content = shared.p({ class: 'intro' }, 'Hello');
const markup: string = instance.div(content).toString();
const divAttributes: Record<string, unknown> = kensingtonAttributes.divAttributes;
const globalAttributes: Record<string, unknown> = kensingtonAttributes.globalAttributes;

export { divAttributes, globalAttributes, markup };
