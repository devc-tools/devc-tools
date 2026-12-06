// The proxy image `devc-sbx-proxy:dev`, built from the checkout. It carries a label with a hash
// of its source, so `up` rebuilds it when the proxy or the policy schema changed (an older proxy
// refuses a policy with keys it does not know).

import { dirnamePosix } from '@devc-tools/core/posix.ts';

/** The label holding the source hash on the proxy image. */
export const LABEL_SOURCE = 'devc-sbx.source';

/** Where the policy schema sits beside the proxy source (`devc-sbx/proxy` → `devc-sbx/schema`). */
export function schemaPathFor(proxySource: string): string {
  return `${dirnamePosix(proxySource)}/schema/policy.schema.json`;
}

async function regularFiles(root: string, rel = ''): Promise<string[]> {
  const out: string[] = [];
  for await (const e of Deno.readDir(rel === '' ? root : `${root}/${rel}`)) {
    const path = rel === '' ? e.name : `${rel}/${e.name}`;
    if (e.isDirectory) out.push(...await regularFiles(root, path));
    else if (e.isFile) out.push(path);
  }
  return out;
}

/**
 * The image's source hash: sha256 (hex) over every regular file under `proxySource` (symlinks
 * and other non-regular entries skipped, directories walked without following links) named
 * `proxy/<relative path>`, plus the schema named `schema/policy.schema.json`, sorted by name
 * (string order); each contributes `<name>\0<byte length>\0<bytes>`. A missing schema
 * contributes `schema/policy.schema.json\0-\0`.
 */
export async function proxySourceHash(proxySource: string): Promise<string> {
  const enc = new TextEncoder();
  const entries: [string, Uint8Array | null][] = [];
  for (const rel of await regularFiles(proxySource)) {
    entries.push([
      `proxy/${rel}`,
      await Deno.readFile(`${proxySource}/${rel}`),
    ]);
  }
  let schema: Uint8Array | null = null;
  try {
    schema = await Deno.readFile(schemaPathFor(proxySource));
  } catch (err) {
    if (!(err instanceof Deno.errors.NotFound)) throw err;
  }
  entries.push(['schema/policy.schema.json', schema]);
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const parts: Uint8Array[] = [];
  for (const [name, bytes] of entries) {
    parts.push(
      enc.encode(`${name}\0${bytes === null ? '-' : bytes.length}\0`),
    );
    if (bytes !== null) parts.push(bytes);
  }
  const total = parts.reduce((n, p) => n + p.length, 0);
  const buf = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    buf.set(p, at);
    at += p.length;
  }
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
