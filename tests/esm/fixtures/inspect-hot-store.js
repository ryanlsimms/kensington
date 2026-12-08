// A module-level signal. inspect-why-test.js loads this file twice under different queries, the
// way a hot reload does, to make two copies of it.
import { signal } from 'kensington';

export const tasks = signal(0);
