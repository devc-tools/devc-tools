// Names and labels of a sandbox's Docker resources. Every name starts `devc-sbx-`, never
// `devc-` alone, and every container carries `devc-sbx.id`: devc's own commands, which find
// their containers by `devcontainer.local_folder`, never see these.

export const LABEL_ID = 'devc-sbx.id';
export const LABEL_ROLE = 'devc-sbx.role';
export const LABEL_FOLDER = 'devc-sbx.folder';
export const LABEL_PROFILE = 'devc-sbx.profile';

/** The check-clone and CA volume every proxy shares, at {@link PROXY_STATE_DIR}. */
export const PROXY_CACHE_VOLUME = 'devc-sbx-proxy-cache';
export const PROXY_STATE_DIR = '/var/lib/devc-sbx';
export const PROXY_IMAGE = 'devc-sbx-proxy:dev';
/** The proxy's network alias on the internal network, and its port. */
export const PROXY_ALIAS = 'devc-sbx-proxy';
export const PROXY_PORT = 3128;
/** Where the proxy container sees the policy and the credential directory. */
export const PROXY_POLICY_PATH = '/etc/devc-sbx/policy.json';
export const PROXY_SECRETS_DIR = '/run/devc-sbx';
/** Where the sandbox sees the proxy's CA certificate. */
export const SANDBOX_CA_PATH = '/etc/devc-sbx/ca.crt';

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
    network: `devc-sbx-${id}-int`,
    proxy: `devc-sbx-${id}-proxy`,
    sandbox: `devc-sbx-${id}-sandbox`,
  };
}

/** Volume mode's workspace volume: one per sandbox, labelled {@link LABEL_ID}. */
export function workspaceVolumeName(id: string): string {
  return `devc-sbx-${id}-workspace`;
}

/** `herdr: true`'s herdr-core state volume: one per sandbox, labelled {@link LABEL_ID}. */
export function herdrVolumeName(id: string): string {
  return `devc-sbx-${id}-herdr-core`;
}

/** Where the herdr-core state volume is mounted: the remote user's core state directory. */
export const HERDR_STATE_TARGET = '/home/vscode/.local/state/herdr-core';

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
