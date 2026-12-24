// Names and labels of a sandbox's Docker resources, keyed by the sandbox's name. Every name starts
// `devc-sbx-`, never `devc-` alone, and every container carries `devc-sbx.name`: devc's own
// commands, which find their containers by `devcontainer.local_folder`, never see these.

import type { SandboxMode } from './names.ts';

/** The sandbox's name, on its containers, network and volumes. */
export const LABEL_NAME = 'devc-sbx.name';
export const LABEL_ROLE = 'devc-sbx.role';
/** `host` or `volume`. */
export const LABEL_MODE = 'devc-sbx.mode';
/** The sandbox's folder: its home's `mount/`. */
export const LABEL_FOLDER = 'devc-sbx.folder';
export const LABEL_PROFILE = 'devc-sbx.profile';
/** The sandbox home it was made from. */
export const LABEL_HOME = 'devc-sbx.home';
/** On a forwarder: the ports it opens, as ports.ts's `appPortsText`. */
export const LABEL_PORTS = 'devc-sbx.ports';
/**
 * On a proxy started for the GitHub API capture pass ({@link CAPTURE_ENV}): `github-api`. Absent
 * otherwise.
 */
export const LABEL_CAPTURE = 'devc-sbx.capture';
/**
 * The environment variable `up` reads to start the proxy in the GitHub API capture mode
 * (devc-sbx-gh-api's step 0, `devc-sbx/capture/github/capture.sh`): `1` turns it on. Not a config
 * setting, and never applied to a running sandbox.
 */
export const CAPTURE_ENV = 'DEVC_SBX_CAPTURE_GITHUB_API';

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
/** The service credentials inside {@link PROXY_SECRETS_DIR}: the proxy's `--service-credentials-dir`. */
export const PROXY_SERVICES_DIR = `${PROXY_SECRETS_DIR}/services`;
/** Where the sandbox sees each service's placeholder: a read-only file per service. */
export const SANDBOX_SERVICES_DIR = '/run/devc-sbx/services';
/**
 * Where the sandbox sees what it may do: the text `up` writes beside `policy.json`, rewritten in
 * place on every policy change, read-only.
 */
export const SANDBOX_POLICY_TEXT_PATH = '/etc/devc-sbx/policy.txt';
/**
 * Where the sandbox sees how to call each service: one text file per service
 * (`<name>.txt`), rewritten by `up` with the policy's text, read-only (a directory mount).
 */
export const SANDBOX_SERVICE_DETAILS_DIR = '/etc/devc-sbx/services';
/** Where the sandbox sees the proxy's CA certificate. */
export const SANDBOX_CA_PATH = '/etc/devc-sbx/ca.crt';

export interface ResourceNames {
  network: string;
  proxy: string;
  sandbox: string;
  /** The `appPort` forwarder, and the network Docker publishes its ports on. */
  forward: string;
  hostNetwork: string;
}

export function resourceNames(name: string): ResourceNames {
  return {
    network: `devc-sbx-${name}-int`,
    proxy: `devc-sbx-${name}-proxy`,
    sandbox: `devc-sbx-${name}-sandbox`,
    forward: `devc-sbx-${name}-forward`,
    hostNetwork: `devc-sbx-${name}-host`,
  };
}

/** A volume sandbox's workspace volume, labelled {@link LABEL_NAME}. */
export function workspaceVolumeName(name: string): string {
  return `devc-sbx-${name}-workspace`;
}

/** The sandbox's herdr-core state volume, labelled {@link LABEL_NAME}. */
export function herdrVolumeName(name: string): string {
  return `devc-sbx-${name}-herdr-core`;
}

/** Where the herdr-core state volume is mounted: the remote user's core state directory. */
export const HERDR_STATE_TARGET = '/home/vscode/.local/state/herdr-core';

export type Role = 'proxy' | 'sandbox' | 'forward';

/** The labels every container of a sandbox carries. */
export function containerLabels(
  name: string,
  role: Role,
  mode: SandboxMode,
  folder: string,
  profile: string,
  sandboxHome: string,
): Record<string, string> {
  return {
    [LABEL_NAME]: name,
    [LABEL_ROLE]: role,
    [LABEL_MODE]: mode,
    [LABEL_FOLDER]: folder,
    [LABEL_PROFILE]: profile,
    [LABEL_HOME]: sandboxHome,
  };
}

/** `--label k=v` pairs. */
export function labelArgs(labels: Record<string, string>): string[] {
  return Object.entries(labels).flatMap(([k, v]) => ['--label', `${k}=${v}`]);
}
