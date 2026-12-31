// What a running sandbox was built and last brought in line with (`applied.json`), and how the
// config differs from it. The one place keys are classified as live (`up` applies them to the
// running proxy) or build (they need a new container: `needs build:`); `up` and `status` share it.

import { CLOUDFLARE_KINDS } from './cloudflare.ts';
import { CONFIG_FILE, type SandboxConfig } from './config.ts';
import { type ClaudeKind, KIND_NAME } from './claude.ts';
import type { FolderPlan } from './folder.ts';
import { checkoutCounts } from './output.ts';
import { loadUserDevcontainer } from './user_devcontainer.ts';

/** `applied.json`: no secrets. */
export interface Applied {
  /** The validated config the sandbox runs with (live keys as last applied). */
  config: SandboxConfig;
  /** The user devcontainer file the container was built with. */
  devc: DevcFile | null;
  /** Bind: every checkout the folder plan found (host paths, sorted); volume: []. */
  checkouts: string[];
  /** How many of `checkouts` are repos and worktrees (the `needs build:` line names them). */
  frozen: { repos: number; worktrees: number };
  /** The Claude credential's kind the sandbox's env was made for. */
  claudeKind: ClaudeKind | null;
  /**
   * True while the acli login `services.jira` needs has not succeeded (it failed after the
   * containers started): the next `up` on the running sandbox logs in again.
   */
  jiraLoginPending?: boolean;
  /**
   * The sandbox mounts its home read-only at `/sbx-home` (true from that change on). Missing:
   * built before it, a `needs build:` item.
   */
  homeMount?: boolean;
  /**
   * The sandbox mounts its policy's text at `/etc/devc-sbx/policy.txt` (true from that change
   * on). Missing: built before it, a `needs build:` item.
   */
  policyFile?: boolean;
  /**
   * The sandbox mounts the services' details at `/etc/devc-sbx/services` (true from that change
   * on). Missing: built before it, a `needs build:` item.
   */
  serviceDetails?: boolean;
  /**
   * The repos of the user's own mounts were frozen at start: the agent note says so. `up` on the
   * running sandbox rewrites the note from this. Missing: recorded before it (the user file's
   * mounts now are used instead).
   */
  userMountsFrozen?: boolean;
}

/**
 * The user devcontainer files a sandbox is built with (the global one and a sandbox home's, in
 * layering order), by content: one file as {@link devcFile} gives it; two as one entry whose path
 * names both (`a + b`) and whose hash covers both. None: null.
 */
export async function devcFiles(
  paths: readonly string[],
): Promise<DevcFile | null> {
  if (paths.length <= 1) return await devcFile(paths[0] ?? null);
  const each = await Promise.all(paths.map((p) => devcFile(p)));
  const joined = new TextEncoder().encode(
    each.map((f) => `${f!.path}\0${f!.sha256}`).join('\n'),
  );
  const settings = each.map((f) => f!.settings);
  return {
    path: paths.join(' + '),
    sha256: await sha256Hex(joined),
    ...(settings.includes(undefined)
      ? {}
      : { settings: settings.filter((s) => s !== '').join(' + ') }),
  };
}

/** A user devcontainer file by its path and content. */
export interface DevcFile {
  path: string;
  sha256: string;
  /**
   * The file's path and a hash of its parsed settings but `appPort`, which `up` applies to a
   * running sandbox; empty when it holds no other. Missing: recorded before `appPort` was read,
   * or not a file that parses.
   */
  settings?: string;
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const sum = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(sum)]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** {@link DevcFile.settings} of the file at `path`. */
async function settingsOf(path: string): Promise<string | undefined> {
  let layer: Record<string, unknown>;
  try {
    layer = { ...await loadUserDevcontainer(path) };
  } catch {
    return undefined;
  }
  delete layer.appPort;
  if (Object.keys(layer).length === 0) return '';
  const text = new TextEncoder().encode(JSON.stringify(layer));
  return `${path}:${await sha256Hex(text)}`;
}

/** Whether two records of the user's files give a container the same settings. */
export function sameDevc(a: DevcFile | null, b: DevcFile | null): boolean {
  const sa = a === null ? '' : a.settings;
  const sb = b === null ? '' : b.settings;
  if (sa !== undefined && sb !== undefined) return sa === sb;
  return a?.path === b?.path && a?.sha256 === b?.sha256;
}

/** The user devcontainer file at `path` (null: none), by content. */
export async function devcFile(path: string | null): Promise<DevcFile | null> {
  if (path === null) return null;
  const bytes = await Deno.readFile(path);
  const settings = await settingsOf(path);
  return {
    path,
    sha256: await sha256Hex(bytes),
    ...(settings === undefined ? {} : { settings }),
  };
}

/** A bind sandbox's checkouts, as `applied.json` keeps them. */
export interface Checkouts {
  checkouts: string[];
  repos: number;
  worktrees: number;
}

/** The folder plan's checkouts: repos are `primary` and `bare`, worktrees `worktree`. */
export function checkoutsOf(plan: FolderPlan | null): Checkouts {
  if (plan === null) return { checkouts: [], repos: 0, worktrees: 0 };
  const count = (...kinds: string[]) =>
    plan.checkouts.filter((c) => kinds.includes(c.kind)).length;
  return {
    checkouts: plan.checkouts.map((c) => c.path).sort(),
    repos: count('primary', 'bare'),
    worktrees: count('worktree'),
  };
}

/** The record of what was just started. */
export function appliedAtStart(
  config: SandboxConfig,
  devc: DevcFile | null,
  plan: FolderPlan | null,
  claudeKind: ClaudeKind | null,
): Applied {
  const c = checkoutsOf(plan);
  return {
    config,
    devc,
    checkouts: c.checkouts,
    frozen: { repos: c.repos, worktrees: c.worktrees },
    claudeKind,
    homeMount: true,
    policyFile: true,
    serviceDetails: true,
  };
}

/** `applied.json`, or null when it is missing or not readable. */
export async function readApplied(path: string): Promise<Applied | null> {
  try {
    const raw = JSON.parse(await Deno.readTextFile(path));
    if (
      typeof raw !== 'object' || raw === null ||
      typeof raw.config !== 'object' || raw.config === null ||
      !Array.isArray(raw.checkouts) || typeof raw.frozen !== 'object'
    ) {
      return null;
    }
    return raw as Applied;
  } catch {
    return null;
  }
}

export async function writeApplied(
  path: string,
  applied: Applied,
): Promise<void> {
  await Deno.writeTextFile(path, JSON.stringify(applied, null, 2) + '\n', {
    mode: 0o644,
  });
  await Deno.chmod(path, 0o644);
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The configured services besides GitHub: `claude`, `cloudflare`, `gcloud`, `jira` and the
 * custom ones, sorted.
 */
export function serviceNames(services: SandboxConfig['services']): string[] {
  const out: string[] = [];
  if (services.claude !== undefined) out.push('claude');
  if (services.cloudflare !== undefined) out.push('cloudflare');
  if (services.gcloud !== undefined) out.push('gcloud');
  if (services.jira !== undefined) out.push('jira');
  out.push(...Object.keys(services.custom));
  return out.sort();
}

/**
 * The services (besides GitHub) that are build items: added or removed, a custom service's
 * `credential.target` changed (the sandbox's env), gcloud's first project changed (its
 * `CLOUDSDK_CORE_PROJECT`), Cloudflare's account changed (`CLOUDFLARE_ACCOUNT_ID`), and Claude's credential kind changed (when
 * `claudeKind` is known: `up` reads it, `status` does not). Such a service keeps what the
 * running sandbox has until `devc-sbx build`.
 */
export function serviceBuildItems(
  applied: Applied,
  config: SandboxConfig,
  claudeKind?: ClaudeKind | null,
): Set<string> {
  const was = applied.config.services;
  const now = config.services;
  const a = serviceNames(was);
  const b = serviceNames(now);
  const out = new Set<string>();
  for (const name of new Set([...a, ...b])) {
    if (a.includes(name) !== b.includes(name)) out.add(name);
  }
  for (const [name, c] of Object.entries(now.custom)) {
    const w = was.custom[name];
    if (w !== undefined && !same(w.credential.target, c.credential.target)) {
      out.add(name);
    }
  }
  if (
    was.gcloud !== undefined && now.gcloud !== undefined &&
    was.gcloud.projects[0] !== now.gcloud.projects[0]
  ) {
    out.add('gcloud');
  }
  if (
    was.cloudflare !== undefined && now.cloudflare !== undefined &&
    was.cloudflare.account !== now.cloudflare.account
  ) {
    out.add('cloudflare');
  }
  if (
    claudeKind !== undefined && was.claude !== undefined &&
    now.claude !== undefined && claudeKind !== applied.claudeKind
  ) {
    out.add('claude');
  }
  return out;
}

/**
 * The live keys that differ from what the sandbox runs with, as key paths with quoted map keys
 * (`services.github.repos."acme/api".push`). A service that is a build item is not here.
 */
export function liveChanges(applied: Applied, config: SandboxConfig): string[] {
  const was = applied.config;
  const out: string[] = [];
  for (const k of ['public', 'private', 'deny'] as const) {
    if (!same(was.egress[k], config.egress[k])) out.push(`egress.${k}`);
  }
  const gw = was.services.github;
  const gn = config.services.github;
  if (!same(gw.credential.source, gn.credential.source)) {
    out.push('services.github.credential.source');
  }
  if (!same(gw.allow ?? [], gn.allow)) out.push('services.github.allow');
  const repos = [
    ...new Set([...Object.keys(gw.repos), ...Object.keys(gn.repos)]),
  ].sort();
  for (const repo of repos) {
    const key = `services.github.repos.${JSON.stringify(repo)}`;
    const a = gw.repos[repo];
    const b = gn.repos[repo];
    if (a === undefined || b === undefined) {
      out.push(key);
      continue;
    }
    for (
      const f of [
        'push',
        'pushDefaultBranch',
        'tags',
        'workflows',
        'allow',
      ] as const
    ) {
      if (!same(a[f], b[f])) out.push(`${key}.${f}`);
    }
  }
  const build = serviceBuildItems(applied, config);
  const cw = was.services.claude;
  const cn = config.services.claude;
  if (
    cw !== undefined && cn !== undefined &&
    !same(cw.credential.source, cn.credential.source)
  ) {
    out.push('services.claude.credential.source');
  }
  const jw = was.services.jira;
  const jn = config.services.jira;
  if (jw !== undefined && jn !== undefined) {
    if (!same(jw.credential.source, jn.credential.source)) {
      out.push('services.jira.credential.source');
    }
    for (const f of ['site', 'email', 'allow'] as const) {
      if (!same(jw[f], jn[f])) out.push(`services.jira.${f}`);
    }
  }
  const gcw = was.services.gcloud;
  const gcn = config.services.gcloud;
  if (gcw !== undefined && gcn !== undefined && !build.has('gcloud')) {
    if (!same(gcw.credential.source, gcn.credential.source)) {
      out.push('services.gcloud.credential.source');
    }
    for (const f of ['projects', 'artifacts', 'allow'] as const) {
      // An older applied.json has no artifacts.
      if (!same(gcw[f] ?? [], gcn[f])) out.push(`services.gcloud.${f}`);
    }
  }
  const cfw = was.services.cloudflare;
  const cfn = config.services.cloudflare;
  if (cfw !== undefined && cfn !== undefined && !build.has('cloudflare')) {
    if (!same(cfw.credential.source, cfn.credential.source)) {
      out.push('services.cloudflare.credential.source');
    }
    if (!same(cfw.allow, cfn.allow)) out.push('services.cloudflare.allow');
    for (const kind of CLOUDFLARE_KINDS) {
      const a = cfw.resources[kind];
      const b = cfn.resources[kind];
      for (
        const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()
      ) {
        const at = (m: Record<string, string[]>) =>
          Object.hasOwn(m, key) ? m[key] : undefined;
        if (!same(at(a), at(b))) {
          out.push(`services.cloudflare.${kind}.${JSON.stringify(key)}`);
        }
      }
    }
  }
  for (const [name, c] of Object.entries(config.services.custom)) {
    const w = was.services.custom[name];
    if (w === undefined || build.has(name)) continue;
    if (!same(w.credential.source, c.credential.source)) {
      out.push(`services.${name}.credential.source`);
    }
    for (const f of ['hosts', 'allow'] as const) {
      if (!same(w[f], c[f])) out.push(`services.${name}.${f}`);
    }
  }
  return out;
}

/** What the folder holds now: its checkouts, or why it cannot be walked. */
export type FolderNow = Checkouts | { error: string };

/** A build key's value as `needs build:` writes it. */
function shown(v: string | string[] | undefined): string {
  if (v === undefined) return '(none)';
  return Array.isArray(v) ? (v.join(', ') || '(none)') : v;
}

/**
 * The `needs build:` items: build keys that differ from what the container was built with.
 * `claudeKind` only from `up` (it reads the credential); `folder` for a bind sandbox, labelled
 * `folderLabel` (`~/code/acme`).
 */
export function buildItems(
  applied: Applied,
  now: {
    config: SandboxConfig;
    devc: DevcFile | null;
    folder: FolderNow | null;
    folderLabel?: string;
    claudeKind?: ClaudeKind | null;
  },
): string[] {
  const was = applied.config;
  const cfg = now.config;
  const items: string[] = [];
  const value = (
    key: string,
    a: string | string[] | undefined,
    b: string | string[] | undefined,
  ) => {
    if (!same(a, b)) {
      items.push(
        `${key} is ${shown(b)} in ${CONFIG_FILE}; the sandbox has ${shown(a)}`,
      );
    }
  };
  value('agents', was.agents, cfg.agents);
  value('git.name', was.git.name, cfg.git.name);
  value('git.email', was.git.email, cfg.git.email);
  value('image', was.image, cfg.image);
  value('workspace.target', was.workspace.target, cfg.workspace.target);
  const a = serviceNames(was.services);
  const b = serviceNames(cfg.services);
  for (const svc of [...new Set([...a, ...b])].sort()) {
    if (a.includes(svc) && !b.includes(svc)) {
      items.push(`services.${svc} was removed from ${CONFIG_FILE}`);
    }
    if (!a.includes(svc) && b.includes(svc)) {
      items.push(`services.${svc} was added to ${CONFIG_FILE}`);
    }
    const cw = was.services.custom[svc];
    const cn = cfg.services.custom[svc];
    if (
      cw !== undefined && cn !== undefined &&
      !same(cw.credential.target, cn.credential.target)
    ) {
      items.push(`services.${svc}.credential.target changed`);
    }
  }
  const gw = was.services.gcloud;
  const gc = cfg.services.gcloud;
  if (gw !== undefined && gc !== undefined) {
    value('services.gcloud.projects[0]', gw.projects[0], gc.projects[0]);
  }
  const fw = was.services.cloudflare;
  const fn = cfg.services.cloudflare;
  if (fw !== undefined && fn !== undefined) {
    value('services.cloudflare.account', fw.account, fn.account);
  }
  if (
    now.claudeKind !== undefined && now.claudeKind !== null &&
    applied.claudeKind !== null && now.claudeKind !== applied.claudeKind &&
    was.services.claude !== undefined
  ) {
    items.push(
      `services.claude.credential is now ${
        KIND_NAME[now.claudeKind]
      }; the sandbox has ${KIND_NAME[applied.claudeKind]}`,
    );
  }
  if (!sameDevc(applied.devc, now.devc)) {
    items.push('devc.jsonc changed since the sandbox was built');
  }
  if (applied.homeMount !== true) items.push('home mounted at /sbx-home');
  if (applied.policyFile !== true) {
    items.push('policy file at /etc/devc-sbx/policy.txt');
  }
  if (applied.serviceDetails !== true) {
    items.push('service details at /etc/devc-sbx/services');
  }
  if (now.folder !== null) {
    const label = now.folderLabel ?? 'the folder';
    if ('error' in now.folder) {
      items.push(`${label}: ${now.folder.error}`);
    } else if (!same(now.folder.checkouts, applied.checkouts)) {
      items.push(
        `${label} now holds ${
          checkoutCounts(now.folder.repos, now.folder.worktrees)
        }; the sandbox froze ${
          checkoutCounts(applied.frozen.repos, applied.frozen.worktrees)
        }`,
      );
    }
  }
  return items;
}

/**
 * `applied` after `up` brought the running sandbox in line with `config`: the live keys take
 * the new values; the build keys keep what the container was built with. `herdr` and
 * `workspace.maxRepos` change what `up` does, and `workspace.repos` what `clone` does, not the
 * sandbox: the new values.
 */
export function appliedAfterLive(
  applied: Applied,
  config: SandboxConfig,
): Applied {
  const was = applied.config;
  const now = config.services;
  const claude = was.services.claude !== undefined && now.claude !== undefined
    ? now.claude
    : was.services.claude;
  const jira = was.services.jira !== undefined && now.jira !== undefined
    ? now.jira
    : was.services.jira;
  // gcloud keeps what the container was built with when its first project changed.
  const gcloud =
    was.services.gcloud !== undefined && now.gcloud !== undefined &&
      was.services.gcloud.projects[0] === now.gcloud.projects[0]
      ? now.gcloud
      : was.services.gcloud;
  // Cloudflare too when its account changed.
  const cloudflare =
    was.services.cloudflare !== undefined && now.cloudflare !== undefined &&
      was.services.cloudflare.account === now.cloudflare.account
      ? now.cloudflare
      : was.services.cloudflare;
  // A custom service keeps what the container was built with when it is a build item.
  const custom: SandboxConfig['services']['custom'] = {};
  for (const [name, w] of Object.entries(was.services.custom)) {
    const c = now.custom[name];
    custom[name] =
      c !== undefined && same(c.credential.target, w.credential.target) ? c : w;
  }
  return {
    ...applied,
    config: {
      ...was,
      egress: config.egress,
      herdr: config.herdr,
      workspace: {
        ...was.workspace,
        maxRepos: config.workspace.maxRepos,
        repos: config.workspace.repos,
      },
      services: {
        github: now.github,
        ...(claude === undefined ? {} : { claude }),
        ...(jira === undefined ? {} : { jira }),
        ...(gcloud === undefined ? {} : { gcloud }),
        ...(cloudflare === undefined ? {} : { cloudflare }),
        custom,
      },
    },
  };
}
