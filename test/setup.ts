import { expect, afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import * as matchers from '@testing-library/jest-dom/matchers';

// extends Vitest's expect method with methods from react-testing-library
expect.extend(matchers);

// runs a cleanup after each test case (e.g. clearing jsdom)
afterEach(() => {
  cleanup();
});

// Node 25+ has its own localStorage/sessionStorage globals, undefined unless
// node runs with --localstorage-file, and they hide jsdom's. Put jsdom's back.
// A no-op on Node 22 (CI), where jsdom's are already in place.
const jsdomWindow = (globalThis as unknown as { jsdom?: { window: Window } })
  .jsdom?.window;
for (const key of ['localStorage', 'sessionStorage'] as const) {
  if (jsdomWindow && typeof globalThis[key] === 'undefined') {
    Object.defineProperty(globalThis, key, {
      value: jsdomWindow[key],
      configurable: true,
    });
  }
}

// jsdom has no matchMedia. Answer "no match" unless a test overrides it.
if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}
