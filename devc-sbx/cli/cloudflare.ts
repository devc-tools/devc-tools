// The Cloudflare service (`services.cloudflare`): the user's Cloudflare API token, read on the
// host by the shared credential-source module; the one account; and the listed resources (workers,
// KV namespaces, D1 databases, R2 buckets, queues, Pages projects), each with its own groups. Its
// `credentials` entry carries them in a `cloudflare` block of its own, which the proxy judges every
// api.cloudflare.com request by (`proxy/internal/cfapi`). The real token goes only to the proxy's
// `secrets/services/cloudflare`; wrangler in the sandbox gets the stand-in in
// CLOUDFLARE_API_TOKEN (the devc-sbx-cloudflare-capture pass: wrangler does not check its format).
//
// Agents never manage DNS: there is no zones kind.

import type { CredentialHost, CredentialSource } from './credential.ts';
import { readCredential } from './credential.ts';
import cloudflareCatalog from '../proxy/catalog/cloudflare.json' with {
  type: 'json',
};
import type {
  BuiltinCredential,
  PathRule,
  PolicyCredential,
} from './services.ts';

/** The config key every credential message names. */
export const CLOUDFLARE_KEY = 'services.cloudflare.credential.source';

/** The only host the stand-in is swapped on. Never refused by egress. */
export const CLOUDFLARE_HOST = 'api.cloudflare.com';

/** Where `wrangler tail` streams from: under an allowlist, added when a worker has `worker.tail`. */
export const CLOUDFLARE_TAIL_HOST = 'tail.developers.workers.dev';

/** `services.cloudflare.account`, as the policy schema has it. */
export const CLOUDFLARE_ACCOUNT_RE = /^[0-9a-f]{32}$/;

/** The kinds of resources, in the proxy's order: each a key of `services.cloudflare`. */
export const CLOUDFLARE_KINDS = [
  'workers',
  'kv',
  'd1',
  'r2',
  'queues',
  'pages',
] as const;
export type CloudflareKind = typeof CLOUDFLARE_KINDS[number];

/** Each kind's listed resources: a name or `<prefix>*` → its groups ([]: listed, no access). */
export type CloudflareResources = Record<
  CloudflareKind,
  Record<string, string[]>
>;

/** The Cloudflare service block (`services.cloudflare`). */
export interface CloudflareService {
  /** Where `up` reads the Cloudflare API token (no default). */
  credential: BuiltinCredential;
  /** The account ID; no other account's requests pass. */
  account: string;
  /** Account groups: identity, and the lists of every resource of a kind (default none). */
  allow: string[];
  resources: CloudflareResources;
}

/** The catalog: the very file the proxy embeds. A group without a kind is an account group. */
export const CLOUDFLARE_CATALOG: {
  groups: Record<string, { kind?: string; rules: PathRule[] }>;
  descriptions: Record<string, string>;
} = cloudflareCatalog;

/** The groups of a kind (null: the account groups), in the file's order. */
export function cloudflareGroups(kind: CloudflareKind | null): string[] {
  return Object.entries(CLOUDFLARE_CATALOG.groups)
    .filter(([, g]) => (g.kind ?? null) === kind)
    .map(([n]) => n);
}

/** Why `g` is not a group of `kind` (null: an account group), or null. */
export function cloudflareGroupProblem(
  g: unknown,
  kind: CloudflareKind | null,
): string | null {
  const known = cloudflareGroups(kind);
  if (typeof g === 'string' && known.includes(g)) return null;
  const name = typeof g === 'string' ? g : JSON.stringify(g);
  if (typeof g === 'string' && Object.hasOwn(CLOUDFLARE_CATALOG.groups, g)) {
    const its = CLOUDFLARE_CATALOG.groups[g].kind;
    return its === undefined
      ? `${name} is an account group: name it in services.cloudflare.allow`
      : `${name} is a group of ${its}: name it on a resource in services.cloudflare.${its}`;
  }
  return `unknown group ${name} (groups: ${known.join(', ')})`;
}

/** The names a kind's resources may have; KV's and D1's are free text. */
const NAME_RE: Partial<Record<CloudflareKind, RegExp>> = {
  workers: /^[a-z0-9_][a-z0-9_-]*$/,
  pages: /^[a-z0-9][a-z0-9-]*$/,
  r2: /^[a-z0-9][a-z0-9-]*$/,
  queues: /^[A-Za-z0-9][A-Za-z0-9_-]*$/,
};
const ID_RE =
  /^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

function nameOk(kind: CloudflareKind, s: string): boolean {
  const re = NAME_RE[kind];
  if (re !== undefined) return re.test(s) && !ID_RE.test(s);
  return s !== '' && new TextEncoder().encode(s).length <= 512 &&
    !s.includes('*') && s.trim() === s &&
    !/[^\p{L}\p{M}\p{N}\p{P}\p{S} ]/u.test(s);
}

/**
 * Why `key` cannot name resources of `kind`, or null: a name, or a prefix and one final `*` (the
 * proxy's `cloudflareKeyOK`).
 */
export function cloudflareKeyProblem(
  kind: CloudflareKind,
  key: string,
): string | null {
  const ok = key.endsWith('*')
    ? nameOk(kind, key.slice(0, -1) + 'x')
    : nameOk(kind, key);
  if (ok) return null;
  return ID_RE.test(key)
    ? "is an ID; use the resource's name"
    : 'is not a name, or a prefix with one * at the end';
}

/** The Cloudflare `credentials` entry. */
export function cloudflareEntry(
  placeholder: string,
  service: CloudflareService,
): PolicyCredential {
  return {
    service: 'cloudflare',
    placeholder,
    hosts: [CLOUDFLARE_HOST],
    auth: 'bearer',
    cloudflare: {
      account: service.account,
      allow: [...service.allow],
      resources: Object.fromEntries(
        CLOUDFLARE_KINDS.map((k) => [
          k,
          Object.fromEntries(
            Object.entries(service.resources[k]).map(([n, g]) => [n, [...g]]),
          ),
        ]),
      ),
    },
  };
}

/** Reads `services.cloudflare.credential.source` on the host. Never echoed. */
export async function readCloudflareCredential(
  source: CredentialSource,
  host: CredentialHost,
): Promise<string> {
  return await readCredential(source, CLOUDFLARE_KEY, host);
}

/** wrangler's environment in the sandbox: the stand-in, the account, no usage metrics. */
export function cloudflareEnv(
  placeholder: string,
  account: string,
): Record<string, string> {
  return {
    CLOUDFLARE_API_TOKEN: placeholder,
    CLOUDFLARE_ACCOUNT_ID: account,
    WRANGLER_SEND_METRICS: 'false',
  };
}

/** The policy's `cloudflare` block. */
export type CloudflareBlock = NonNullable<PolicyCredential['cloudflare']>;

/** Whether some worker has `worker.tail`. */
export function cloudflareTails(b: CloudflareBlock): boolean {
  return Object.values(b.resources.workers ?? {}).some((g) =>
    g.includes('worker.tail')
  );
}

/** `1 worker, 2 kv, account.read`; `no access` with nothing listed or allowed. */
export function cloudflareAccess(b: {
  allow: string[];
  resources: Partial<Record<string, Record<string, string[]>>>;
}): string {
  const parts = CLOUDFLARE_KINDS.flatMap((k) => {
    const n = Object.keys(b.resources[k] ?? {}).length;
    if (n === 0) return [];
    const one = k === 'workers' ? 'worker' : k === 'queues' ? 'queue' : k;
    return [`${n} ${n === 1 ? one : k}`];
  });
  return [...parts, ...b.allow].join(', ') || 'no access';
}

/** What changed between two blocks, one line per resource, as `up` prints it. */
export function cloudflareChanges(
  old: CloudflareBlock,
  now: CloudflareBlock,
): string[] {
  const out: string[] = [];
  const same = (a: unknown, b: unknown) =>
    JSON.stringify(a) === JSON.stringify(b);
  if (old.account !== now.account) {
    out.push(`services.cloudflare account: ${now.account}`);
  }
  if (!same(old.allow, now.allow)) {
    out.push(
      `services.cloudflare now allows ${now.allow.join(', ') || 'nothing'}`,
    );
  }
  for (const kind of CLOUDFLARE_KINDS) {
    const a = new Map(Object.entries(old.resources[kind] ?? {}));
    const b = new Map(Object.entries(now.resources[kind] ?? {}));
    for (const key of [...new Set([...a.keys(), ...b.keys()])].sort()) {
      const groups = b.get(key);
      const at = `services.cloudflare.${kind}.${JSON.stringify(key)}`;
      if (groups === undefined) out.push(`${at} removed`);
      else if (!same(a.get(key), groups)) {
        out.push(
          `${at} ${a.has(key) ? 'now allows' : 'added:'} ${
            groups.join(', ') || 'only binding it'
          }`,
        );
      }
    }
  }
  return out;
}

/** The entry's hand checks (the proxy's `validateCloudflare`); empty when valid. */
export function cloudflareProblems(c: Record<string, unknown>): string[] {
  const hosts = Array.isArray(c.hosts) ? c.hosts : [];
  if (c.cloudflare === undefined) {
    if (c.service === 'cloudflare') return ['.cloudflare: missing'];
    return hosts.includes(CLOUDFLARE_HOST)
      ? [`.hosts: "${CLOUDFLARE_HOST}" is Cloudflare's`]
      : [];
  }
  const out: string[] = [];
  if (c.service !== 'cloudflare') {
    out.push('.cloudflare: only the cloudflare entry has it');
  }
  if (hosts.length !== 1 || hosts[0] !== CLOUDFLARE_HOST) {
    out.push(
      `.hosts: the cloudflare entry's only host is "${CLOUDFLARE_HOST}"`,
    );
  }
  if (c.auth !== 'bearer') {
    out.push('.auth: the cloudflare entry\'s is "bearer"');
  }
  for (const k of ['catalog', 'groups', 'params', 'rules', 'mint']) {
    if (c[k] !== undefined) out.push(`.${k}: the cloudflare entry has none`);
  }
  const b = c.cloudflare as { allow?: unknown; resources?: unknown } | null;
  const groups = (v: unknown, at: string, kind: CloudflareKind | null) => {
    if (!Array.isArray(v)) return;
    v.forEach((g, i) => {
      const why = cloudflareGroupProblem(g, kind);
      if (why !== null) out.push(`${at}[${i}]: ${why}`);
    });
  };
  groups(b?.allow, '.cloudflare.allow', null);
  if (typeof b?.resources === 'object' && b.resources !== null) {
    for (const kind of CLOUDFLARE_KINDS) {
      const m = (b.resources as Record<string, unknown>)[kind];
      if (typeof m !== 'object' || m === null) continue;
      for (const [key, g] of Object.entries(m)) {
        const at = `.cloudflare.resources.${kind}[${JSON.stringify(key)}]`;
        const why = cloudflareKeyProblem(kind, key);
        if (why !== null) out.push(`${at}: ${why}`);
        groups(g, at, kind);
      }
    }
  }
  return out;
}
