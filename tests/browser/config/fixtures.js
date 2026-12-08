import { test as base } from '@playwright/test';

export const test = base.extend({
  bundle: ['/esm/index.js', { option: true }],
});

export { expect } from '@playwright/test';

// The core bundles leave inspect out, so a page loads it beside them. Source modules use the
// kensington/inspect entry, and every dist file uses dist/kensington-inspect.js.
export function withInspect(bundle) {
  return [bundle, bundle.startsWith('/dist/') ? '/dist/kensington-inspect.js' : '/esm/inspect-register.js'];
}

// Runs in the page through page.evaluate, so it must not use anything from this module.
export async function loadBoth([src, inspectSrc]) {
  await import(src);
  await import(inspectSrc);
}
