import { installInspect } from './inspect.js';

// This explicit subpath keeps registration when imported for its side effects.
installInspect();

export { default, inspect } from './inspect.js';
