// The sandbox container's devcontainer config, built from devc-sbx's own defaults, the user
// devcontainer file (`~/.config/devc-sbx/devc.jsonc`, guarded) and the sandbox layer only — never
// devc's overlays, never the folder's `.devcontainer/` — and merged with devc-core's
// `mergeConfigs`, as devc layers its own.

import { type ConfigObject, mergeConfigs } from '@devc-tools/core/merge.ts';
import { shellQuote } from '@devc-tools/core/mount_check.ts';
import {
  AGENTS,
  type GcloudService,
  HOST_FOLDER_TARGET,
  type SandboxConfig,
} from './config.ts';
import { GCLOUD_WRAPPER, gcloudEnv } from './gcloud.ts';
import { cloudflareEnv } from './cloudflare.ts';
import type { SandboxMode } from './names.ts';
import type { FolderPlan } from './folder.ts';
import {
  HERDR_STATE_TARGET,
  PROXY_ALIAS,
  PROXY_PORT,
  SANDBOX_CA_PATH,
  SANDBOX_POLICY_TEXT_PATH,
  SANDBOX_SERVICE_DETAILS_DIR,
  SANDBOX_SERVICES_DIR,
} from './resources.ts';
import { CLAUDE_CONFIG_DIR, claudeEnv, placeholderKind } from './claude.ts';
import {
  HOME_CONFIG_DIR,
  HOME_MOUNT_DIR,
  SANDBOX_HOME_TARGET,
} from './paths.ts';

export const AGENTS_FEATURE = 'ghcr.io/devc-tools/features/agents:0';
export const NODE_FEATURE = 'ghcr.io/devcontainers/features/node:1';
/** The GitHub CLI, always installed: `GH_TOKEN` is the placeholder, so its calls go through the proxy. */
export const GH_FEATURE = 'ghcr.io/devcontainers/features/github-cli:1';
/** Agents that install with npm and so need Node in the image. */
const NEEDS_NODE = new Set(['pi']);
/**
 * Claude Code's managed-policy memory file on Linux: read before, and in addition to,
 * `~/.claude/CLAUDE.md`, so the note never shadows the user's own Claude home (their mount).
 */
export const CLAUDE_NOTE_PATH = '/etc/claude-code/CLAUDE.md';
/**
 * The sandbox's environment again, for login shells (`/etc/profile` reads `/etc/profile.d/*.sh`; zsh
 * through the hook {@link dockerfileText} adds to `zshenv`): herdr-core starts terminal programs with
 * only the environment it loads from a login shell, never the container's.
 */
export const LOGIN_ENV_TARGET = '/etc/profile.d/devc-sbx-env.sh';

/**
 * The workspace mount for either mode: in `host` mode the home's `mount/` and its freezes (from
 * its `FolderPlan`); in `volume` mode the volume at the target, and `mount/` and its freezes at
 * `/host`.
 */
export interface WorkspaceSpec {
  mode: SandboxMode;
  /** devcontainer.json's `workspaceMount`. */
  workspaceMount: string;
  /** devcontainer.json's `workspaceFolder`: the workspace's path in the sandbox. */
  workspaceFolder: string;
  /** The folder's other mounts (repos, freezes); in volume mode, the folder at `/host` too. */
  mounts: string[];
}

/** Host mode's workspace: the folder plan's mounts. */
export function hostWorkspace(plan: FolderPlan): WorkspaceSpec {
  return {
    mode: 'host',
    workspaceMount: plan.workspaceMount,
    workspaceFolder: plan.workspaceFolder,
    mounts: plan.mounts,
  };
}

/**
 * A volume sandbox's workspace: `volume` at `target`, and the home's `mount/` (`hostPlan`, planned
 * at `/host`) beside it.
 */
export function volumeWorkspace(
  volume: string,
  target: string,
  hostPlan: FolderPlan | null = null,
): WorkspaceSpec {
  return {
    mode: 'volume',
    workspaceMount: `type=volume,source=${volume},target=${target}`,
    workspaceFolder: target,
    mounts: hostPlan === null
      ? []
      : [hostPlan.workspaceMount, ...hostPlan.mounts],
  };
}

export interface SandboxSpec {
  config: SandboxConfig;
  workspace: WorkspaceSpec;
  placeholder: string;
  network: string;
  containerName: string;
  /** The sandbox's name: its hostname, and the devcontainer's `name` is `devc-sbx <name>`. */
  hostname: string;
  labels: Record<string, string>;
  caCertPath: string;
  gitconfigPath: string;
  agentNotePath: string;
  /** The host file devc-core's `loginEnvText` is written to; mounted at {@link LOGIN_ENV_TARGET}. */
  loginEnvPath: string;
  /** The user devcontainer file's layer, already guarded; `{}` when there is none. */
  userLayer?: ConfigObject;
  /** The Claude placeholder, when `services.claude` is configured. */
  claudePlaceholder?: string;
  /** The Cloudflare placeholder, when `services.cloudflare` is configured. */
  cloudflarePlaceholder?: string;
  /** Each custom service's placeholder, by name: its `credential.target.env` names get it. */
  customPlaceholders?: Record<string, string>;
  /** The host dir of the services' placeholder files, mounted at {@link SANDBOX_SERVICES_DIR}. */
  servicePlaceholdersPath: string;
  /** The host file of the policy's text, mounted at {@link SANDBOX_POLICY_TEXT_PATH}. */
  policyTextPath: string;
  /** The host dir of the services' details files, mounted at {@link SANDBOX_SERVICE_DETAILS_DIR}. */
  serviceDetailsPath: string;
  /** The herdr-core state volume. */
  herdrVolume: string;
  /**
   * The freezes of the user file's writable binds that hold repos (`user_mounts.ts`), after the
   * workspace's mounts. Not the user's mounts themselves: those stay in the user layer.
   */
  userMountFreezes?: string[];
  /**
   * The sandbox home, mounted read-only at {@link SANDBOX_HOME_TARGET} with `empty` (an empty
   * state folder) over its `.devc-sbx/` and `mount/`. Always set by `up`.
   */
  homeMount?: { source: string; empty: string };
}

/**
 * The home's read-only mount at {@link SANDBOX_HOME_TARGET} and its two masks, in order: devc-sbx's
 * own mounts, not subject to the user guards.
 */
export function homeMountSpecs(
  homeMount: { source: string; empty: string },
): string[] {
  return [
    `type=bind,source=${homeMount.source},target=${SANDBOX_HOME_TARGET},readonly`,
    `type=bind,source=${homeMount.empty},target=${SANDBOX_HOME_TARGET}/${HOME_CONFIG_DIR},readonly`,
    `type=bind,source=${homeMount.empty},target=${SANDBOX_HOME_TARGET}/${HOME_MOUNT_DIR},readonly`,
  ];
}

/**
 * The sandbox's environment without credentials, its `containerEnv`: the proxy, the CA and
 * `CLAUDE_CONFIG_DIR` (the agents Feature's value, owned so nothing moves the Claude home).
 */
export function baseEnv(): Record<string, string> {
  const proxy = `http://${PROXY_ALIAS}:${PROXY_PORT}`;
  const noProxy = 'localhost,127.0.0.1';
  return {
    HTTPS_PROXY: proxy,
    HTTP_PROXY: proxy,
    https_proxy: proxy,
    http_proxy: proxy,
    NO_PROXY: noProxy,
    no_proxy: noProxy,
    NODE_EXTRA_CA_CERTS: SANDBOX_CA_PATH,
    CLAUDE_CONFIG_DIR,
  };
}

/**
 * The sandbox's credentials, its `remoteEnv`: the placeholders are the only tokens in it,
 * GitHub's, the Claude one (when configured) in the env names the configured agents read for its
 * kind, each custom service's in its `credential.target.env` names (`custom`: name → env
 * names and placeholder), wrangler's (`cloudflare`), and the Google Cloud CLI's settings (`gcloud`: no secret; its stand-in
 * is read from the services dir). Not `containerEnv`: the devcontainer CLI writes that into the image as
 * `ENV` lines, which the build's linter flags as secrets (`SecretsUsedInArgOrEnv`).
 */
export function credentialEnv(
  placeholder: string,
  claude?: { placeholder: string; agents: readonly string[] },
  custom: Array<{ env: string[]; placeholder: string }> = [],
  gcloud?: GcloudService,
  cloudflare?: { placeholder: string; account: string },
): Record<string, string> {
  const env: Record<string, string> = {
    ...(gcloud === undefined ? {} : gcloudEnv(gcloud)),
    ...(cloudflare === undefined
      ? {}
      : cloudflareEnv(cloudflare.placeholder, cloudflare.account)),
  };
  for (const c of custom) {
    for (const n of c.env) env[n] = c.placeholder;
  }
  return {
    ...env,
    GH_TOKEN: placeholder,
    DEVC_SBX_TOKEN: placeholder,
    ...(claude === undefined ? {} : claudeEnv(
      placeholderKind(claude.placeholder),
      claude.placeholder,
      claude.agents,
    )),
  };
}

/** {@link credentialEnv} for `spec`. */
export function credentialEnvFor(spec: SandboxSpec): Record<string, string> {
  const custom = Object.entries(spec.customPlaceholders ?? {}).flatMap((
    [name, placeholder],
  ) => {
    const svc = spec.config.services.custom[name];
    return svc === undefined
      ? []
      : [{ env: svc.credential.target.env, placeholder }];
  });
  return credentialEnv(
    spec.placeholder,
    spec.claudePlaceholder === undefined ? undefined : {
      placeholder: spec.claudePlaceholder,
      agents: spec.config.agents,
    },
    custom,
    spec.config.services.gcloud,
    spec.cloudflarePlaceholder === undefined ||
      spec.config.services.cloudflare === undefined
      ? undefined
      : {
        placeholder: spec.cloudflarePlaceholder,
        account: spec.config.services.cloudflare.account,
      },
  );
}

/** The whole environment devc-sbx sets: {@link baseEnv} and {@link credentialEnvFor}. */
export function sandboxEnvFor(spec: SandboxSpec): Record<string, string> {
  return { ...baseEnv(), ...credentialEnvFor(spec) };
}

/**
 * What the login env file holds once the container runs: all a `devc-sbx exec` shell gets, its own
 * environment (`containerEnv`: the image's and Features' `ENV`, `devc.jsonc`'s `containerEnv`)
 * under the resolved `remoteEnv`. devc-sbx's own variables win over both.
 */
export function startedLoginEnv(
  spec: SandboxSpec,
  containerEnv: Record<string, string>,
  remoteEnv: Record<string, string>,
): Record<string, string> {
  return { ...containerEnv, ...remoteEnv, ...sandboxEnvFor(spec) };
}

/**
 * The Features layer: the GitHub CLI always, the agents Feature when `agents` is non-empty, plus
 * Node when one needs it. Nothing for Herdr: the user's `hc` installs herdr-core itself.
 */
export function featuresFor(config: SandboxConfig): Record<string, unknown> {
  const features: Record<string, unknown> = { [GH_FEATURE]: {} };
  if (config.agents.some((a) => NEEDS_NODE.has(a))) {
    features[NODE_FEATURE] = { version: 'lts' };
  }
  if (config.agents.length > 0) {
    const options: Record<string, unknown> = {};
    for (const [name, option] of Object.entries(AGENTS)) {
      options[option] = config.agents.includes(name);
    }
    features[AGENTS_FEATURE] = options;
  }
  return features;
}

/**
 * The merged devcontainer config. Layers: devc-sbx's defaults (the build, Features), then the
 * user devcontainer file, then the sandbox layer (the workspace and its mounts, CA, gitconfig,
 * the services' placeholder files, the policy's text, the agent note, env, network, name and labels). A user mount on a Feature's target (the agents
 * Feature's `~/.claude` volume) replaces it; the sandbox layer's settings always win. Pure.
 */
export function buildDevcontainerConfig(spec: SandboxSpec): ConfigObject {
  const { config, workspace } = spec;
  const defaults: ConfigObject = {
    name: `devc-sbx ${spec.hostname}`,
    build: { dockerfile: 'Dockerfile', context: '.' },
    features: featuresFor(config),
  };
  const mounts = [
    ...workspace.mounts,
    ...(spec.userMountFreezes ?? []),
    `type=bind,source=${spec.caCertPath},target=${SANDBOX_CA_PATH},readonly`,
    `type=bind,source=${spec.gitconfigPath},target=/etc/gitconfig,readonly`,
    `type=bind,source=${spec.loginEnvPath},target=${LOGIN_ENV_TARGET},readonly`,
    `type=bind,source=${spec.servicePlaceholdersPath},target=${SANDBOX_SERVICES_DIR},readonly`,
    `type=bind,source=${spec.policyTextPath},target=${SANDBOX_POLICY_TEXT_PATH},readonly`,
    `type=bind,source=${spec.serviceDetailsPath},target=${SANDBOX_SERVICE_DETAILS_DIR},readonly`,
    ...(spec.homeMount === undefined ? [] : homeMountSpecs(spec.homeMount)),
  ];
  if (config.agents.includes('claude')) {
    mounts.push(
      `type=bind,source=${spec.agentNotePath},target=${CLAUDE_NOTE_PATH},readonly`,
    );
  }
  mounts.push(
    `type=volume,source=${spec.herdrVolume},target=${HERDR_STATE_TARGET}`,
  );
  const sandbox: ConfigObject = {
    workspaceMount: workspace.workspaceMount,
    workspaceFolder: workspace.workspaceFolder,
    mounts,
    containerEnv: baseEnv(),
    remoteEnv: credentialEnvFor(spec),
    runArgs: [
      `--network=${spec.network}`,
      `--name=${spec.containerName}`,
      `--hostname=${spec.hostname}`,
      ...Object.entries(spec.labels).map(([k, v]) => `--label=${k}=${v}`),
    ],
  };
  const merged = mergeConfigs([defaults, spec.userLayer ?? {}, sandbox]);
  // The forwarder opens these (ports.ts); Docker publishes nothing on the internal network.
  delete merged.appPort;
  return merged;
}

/**
 * The sandbox image: `image`, with the proxy's CA in the system trust store (so it is trusted
 * before any process in the container runs). In volume mode, also the workspace target open to
 * every user: a new volume takes the mode of the directory it is first mounted on, and without
 * this it would be root-owned and the agent could not clone into it. Always, the herdr-core
 * state directory (and its missing parents) owned by `/home/vscode`'s owner, mode 700, for the
 * same reason: the volume copies the mount point's owner and mode on first use; and, when zsh is
 * installed, its `zshenv` sourcing {@link LOGIN_ENV_TARGET}.
 */
export function dockerfileText(
  image: string,
  volumeTarget: string | null = null,
  opts: { acli?: boolean; gcloud?: boolean } = {},
): string {
  const mkdir = volumeTarget === null
    ? ''
    : ` \\\n && mkdir -p ${volumeTarget} && chmod 1777 ${volumeTarget}`;
  const herdrDirs =
    ` \\\n && if [ -d /home/vscode ]; then o=$(stat -c %u:%g /home/vscode); for d in /home/vscode/.local /home/vscode/.local/state ${HERDR_STATE_TARGET}; do [ -d "$d" ] || { mkdir "$d" && chown "$o" "$d"; }; done; chmod 700 ${HERDR_STATE_TARGET}; fi`;
  // zsh reads no /etc/profile.d: hook the file into the zshenv it reads on every start (Debian's
  // /etc/zsh/zshenv, else /etc/zshenv). The image is rebuilt from `image`, so this runs once.
  const zshHook =
    ` \\\n && if command -v zsh >/dev/null 2>&1; then f=/etc/zshenv; [ -d /etc/zsh ] && f=/etc/zsh/zshenv; echo '[ -r ${LOGIN_ENV_TARGET} ] && . ${LOGIN_ENV_TARGET}' >> "$f"; fi`;
  return `# Written by devc-sbx up; rewritten on every up.
FROM ${image}
USER root
COPY ca.crt /usr/local/share/ca-certificates/devc-sbx-proxy.crt
RUN if command -v update-ca-certificates >/dev/null 2>&1; then update-ca-certificates; \\
    else echo "devc-sbx: the image has no update-ca-certificates, so the proxy's CA cannot be trusted" >&2; exit 1; fi${mkdir}${herdrDirs}${zshHook}
${opts.acli ? ACLI_STEP : ''}${opts.gcloud ? GCLOUD_STEP : ''}`;
}

/**
 * The `RUN` that installs Atlassian's acli from its apt repository (`services.jira`), as the
 * devc-sbx-jira capture pass did (devc-sbx/capture/jira/Dockerfile). An image without `apt-get`
 * is refused with a message.
 */
export const ACLI_STEP =
  `RUN if ! command -v apt-get >/dev/null 2>&1; then echo "devc-sbx: services.jira installs acli with apt-get; the image has none (use a Debian or Ubuntu image)" >&2; exit 1; fi \\
 && apt-get update \\
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ca-certificates curl gnupg \\
 && mkdir -p -m 755 /etc/apt/keyrings \\
 && curl -fsSL https://acli.atlassian.com/gpg/public-key.asc | gpg --dearmor -o /etc/apt/keyrings/acli-archive-keyring.gpg \\
 && chmod go+r /etc/apt/keyrings/acli-archive-keyring.gpg \\
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/acli-archive-keyring.gpg] https://acli.atlassian.com/linux/deb stable main" > /etc/apt/sources.list.d/acli.list \\
 && apt-get update \\
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends acli \\
 && rm -rf /var/lib/apt/lists/*
`;

/**
 * The `RUN` that installs the Google Cloud CLI from Google's apt repository
 * (`services.gcloud`), as the devc-sbx-gcloud-capture pass did
 * (devc-sbx/capture/gcloud/Dockerfile), then {@link GCLOUD_WRAPPER} in front of it. An image
 * without `apt-get` is refused with a message.
 */
export const GCLOUD_STEP =
  `RUN if ! command -v apt-get >/dev/null 2>&1; then echo "devc-sbx: services.gcloud installs the Google Cloud CLI with apt-get; the image has none (use a Debian or Ubuntu image)" >&2; exit 1; fi \\
 && apt-get update \\
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ca-certificates curl gnupg \\
 && mkdir -p -m 755 /etc/apt/keyrings \\
 && curl -fsSL https://packages.cloud.google.com/apt/doc/apt-key.gpg | gpg --dearmor -o /etc/apt/keyrings/cloud.google.gpg \\
 && chmod go+r /etc/apt/keyrings/cloud.google.gpg \\
 && echo "deb [signed-by=/etc/apt/keyrings/cloud.google.gpg] https://packages.cloud.google.com/apt cloud-sdk main" > /etc/apt/sources.list.d/google-cloud-sdk.list \\
 && apt-get update \\
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends google-cloud-cli \\
 && rm -rf /var/lib/apt/lists/* \\
 && rm -f /usr/local/bin/gcloud \\
 && printf '%s\\n' ${
    GCLOUD_WRAPPER.trimEnd().split('\n').map(shellQuote).join(' ')
  } > /usr/local/bin/gcloud \\
 && chmod 755 /usr/local/bin/gcloud
`;

/** A git config value, quoted. Validation keeps newlines out. */
function gitValue(value: string): string {
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

/**
 * The sandbox's `/etc/gitconfig`: the placeholder as github.com's credential, SSH remotes
 * rewritten to HTTPS (SSH cannot go through the proxy), every directory safe, and the commit
 * identity.
 */
export function gitconfigText(
  identity: { name?: string; email?: string },
  relativeWorktrees = true,
): string {
  const lines = [
    '# Written by devc-sbx up. The token is a placeholder: the proxy swaps it for the real one.',
    '[credential "https://github.com"]',
    '\thelper =',
    `\thelper = "!f() { test \\"$1\\" = get || exit 0; echo username=x-access-token; echo \\"password=$DEVC_SBX_TOKEN\\"; }; f"`,
    '[url "https://github.com/"]',
    '\tinsteadOf = git@github.com:',
    '\tinsteadOf = ssh://git@github.com/',
    // Docker Desktop shows bind-mounted files as the host user's, not the remote user's, and git
    // refuses such repos ("dubious ownership"). Everything in the sandbox is the agent's anyway;
    // the host's protection is the read-only .git/config and .git/hooks, not this check.
    '[safe]',
    '\tdirectory = *',
  ];
  if (relativeWorktrees) {
    // Relative worktree links: they work at any mount point, on the host and in the sandbox.
    // Not with workspace.target "host": up does not enable them in the repos there, and the
    // host paths absolute links hold are valid in the sandbox.
    lines.push('[worktree]', '\tuseRelativePaths = true');
  }
  if (identity.name !== undefined || identity.email !== undefined) {
    lines.push('[user]');
    if (identity.name !== undefined) {
      lines.push(`\tname = ${gitValue(identity.name)}`);
    }
    if (identity.email !== undefined) {
      lines.push(`\temail = ${gitValue(identity.email)}`);
    }
  }
  return lines.join('\n') + '\n';
}

/**
 * The note the agents read: `target` is the workspace's path in the sandbox; in volume mode the
 * home's `mount/` is at {@link HOST_FOLDER_TARGET}.
 */
export function agentNoteText(
  mode: SandboxMode,
  target: string,
  opts: {
    /** Repos of the user's own mounts are frozen too. */
    userMountsFrozen?: boolean;
    /** The gitconfig sets `worktree.useRelativePaths` (any target but `"host"`). */
    relativeWorktrees?: boolean;
  } = {},
): string {
  const workspace = mode === 'host'
    ? `- The workspace is ${target}. Clone other repos, add worktrees and create new repos
  anywhere in it, e.g. \`git clone https://github.com/<owner>/<repo> ${target}/<repo>\`. Files
  you write here are also in the user's folder on their machine.`
    : `- The workspace is ${target}, a Docker volume: nothing here is on the user's machine.
  Clone repos into it, e.g. \`git clone https://github.com/<owner>/<repo> ${target}/<repo>\`.
  Work leaves only by \`git push\`, so push what should be kept.
- ${HOST_FOLDER_TARGET} is a folder on the user's machine for handing files to them; work in ${target}, not
  in ${HOST_FOLDER_TARGET}.`;
  const here = mode === 'host' ? 'here' : `in ${HOST_FOLDER_TARGET}`;
  const where = opts.userMountsFrozen === true
    ? `the repos that were ${here}, and in the user's own mounts, when\n  the sandbox started`
    : `the repos that were ${here} when\n  the sandbox started`;
  let frozen =
    `\n- \`.git/config\` and \`.git/hooks\` are read-only on purpose in ${where}; a repo you clone or create ${
      mode === 'host' ? 'here' : `in ${target}`
    } is not.`;
  if (opts.relativeWorktrees === true) {
    frozen +=
      '\n- `git worktree add` fails in such a repo until the user enables relative worktrees in it\n' +
      '  on their machine (its read-only `.git/config` needs `extensions.relativeWorktrees`). Tell the\n' +
      '  user; do not try to work around it.';
  }
  return `# devc-sbx

You are in a devc-sbx container.

${workspace}
- ${SANDBOX_HOME_TARGET} is the user's sandbox home, read-only: its \`.devcontainer/\` holds this
  container's settings and scripts. Do not work there.
- git fetch and push, and \`gh\`, go through a proxy that applies the user's rules. The token in
  this container is a placeholder; only the proxy holds the real one.
- What this sandbox may do (GitHub repos, pushes, \`gh\` API groups, other services, websites) is
  in \`${SANDBOX_POLICY_TEXT_PATH}\`, kept current by the user's devc-sbx. Read it before relying on
  some access, and again after a refusal: the user may have changed the rules since you last
  looked. Use \`git clone https://github.com/<owner>/<repo>\`, not \`gh repo clone\`, unless the
  file gives that repo \`repo.read\`.
- To call a service directly (curl, fetch, an SDK) rather than through its CLI, first read its
  file in \`${SANDBOX_SERVICE_DETAILS_DIR}/\` (\`policy.txt\` lists them). It gives the header form, where the
  placeholder is, the base URL and the exact rules. Only the placeholder is accepted on a
  service's hosts: any other credential is refused.
- When the proxy refuses something, the message starts with \`devc-sbx:\`. Report the refusal
  to the user; do not try to work around it.${frozen}
`;
}
