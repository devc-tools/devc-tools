// Prints the proxy source hash (proxySourceHash of ../proxy, see proxy_image.ts) and, given OUT,
// writes `{"hash":"<64 hex>"}` there: the file `deno task build`/`build:release` embeds, so a
// compiled devc-sbx knows which released proxy image (`:src-<16 hex>`) it runs.
//
//   deno run --allow-read [--allow-write=OUT] write_proxy_source.ts [OUT]

import { fromFileUrl } from '@std/path';
import { proxySourceHash } from './proxy_image.ts';

const hash = await proxySourceHash(
  fromFileUrl(new URL('../proxy', import.meta.url)),
);
const out = Deno.args[0];
if (out !== undefined) {
  await Deno.writeTextFile(out, JSON.stringify({ hash }) + '\n');
}
console.log(hash);
