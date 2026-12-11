// `devc-web/…` and `devc-core/…` for the tests, as `build.mjs`'s esbuild aliases resolve them for
// the app: devc web's page modules (`../devc/web/static/`) and devc-core (`../devc-core/`).
// Loaded with `node --import` before the tests.

import { registerHooks } from 'node:module';

const BASES = {
  'devc-web/': new URL('../../devc/web/static/', import.meta.url),
  'devc-core/': new URL('../../devc-core/', import.meta.url),
};

registerHooks({
  resolve(specifier, context, next) {
    for (const [prefix, base] of Object.entries(BASES)) {
      if (specifier.startsWith(prefix)) {
        return next(
          new URL(specifier.slice(prefix.length), base).href,
          context,
        );
      }
    }
    return next(specifier, context);
  },
});
