// Names and labels of a sandbox's Docker resources. Every name starts `devc-sandbox-`, never
// `devc-` alone, and every container carries `devc-sandbox.id`: devc's own commands, which find
// their containers by `devcontainer.local_folder`, never see these.

import type { SandboxConfig } from './config.ts';

export const LABEL_ID = 'devc-sandbox.id';
export const LABEL_ROLE = 'devc-sandbox.role';
export const LABEL_FOLDER = 'devc-sandbox.folder';
export const LABEL_PROFILE = 'devc-sandbox.profile';

/** The check-clone and CA volume every proxy shares, at {@link PROXY_STATE_DIR}. */
export const PROXY_CACHE_VOLUME = 'devc-sandbox-proxy-cache';
export const PROXY_STATE_DIR = '/var/lib/devc-sandbox';
export const PROXY_IMAGE = 'devc-sandbox-proxy:dev';
/** The proxy's network alias on the internal network, and its port. */
export const PROXY_ALIAS = 'devc-sandbox-proxy';
export const PROXY_PORT = 3128;
/** Where the proxy container sees the policy and the credential directory. */
export const PROXY_POLICY_PATH = '/etc/devc-sandbox/policy.json';
export const PROXY_SECRETS_DIR = '/run/devc-sandbox';
/** Where the sandbox sees the proxy's CA certificate. */
export const SANDBOX_CA_PATH = '/etc/devc-sandbox/ca.crt';

/** First 12 hex of sha256 of the folder's real path. */
export async function sandboxId(realPath: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(realPath),
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 12);
}

export interface ResourceNames {
  network: string;
  proxy: string;
  sandbox: string;
}

export function resourceNames(id: string): ResourceNames {
  return {
    network: `devc-sandbox-${id}-int`,
    proxy: `devc-sandbox-${id}-proxy`,
    sandbox: `devc-sandbox-${id}-sandbox`,
  };
}

/** The clones volume for `config.clones.volume`. */
export function clonesVolumeName(
  volume: SandboxConfig['clones']['volume'],
  id: string,
  profile: string,
): string {
  if (volume === 'per-sandbox') return `devc-sandbox-${id}-clones`;
  if (volume === 'shared') return `devc-sandbox-${profile}-clones`;
  return volume;
}

export type Role = 'proxy' | 'sandbox';

/** The labels every container of a sandbox carries. */
export function containerLabels(
  id: string,
  role: Role,
  folder: string,
  profile: string,
): Record<string, string> {
  return {
    [LABEL_ID]: id,
    [LABEL_ROLE]: role,
    [LABEL_FOLDER]: folder,
    [LABEL_PROFILE]: profile,
  };
}

/** `--label k=v` pairs. */
export function labelArgs(labels: Record<string, string>): string[] {
  return Object.entries(labels).flatMap(([k, v]) => ['--label', `${k}=${v}`]);
}
