// Docker and `gh` on the host, through a {@link Runner}. Errors are written for someone who
// does not know containers: what is wrong and what to do.

import { EXIT, SandboxError } from './errors.ts';
import { isMissingBinary, type Runner, type RunOptions } from './runner.ts';
import {
  type CredentialHost,
  type CredentialSource,
  readCredential,
} from './credential.ts';
import { DEFAULT_GITHUB_CREDENTIAL } from './config.ts';
import {
  LABEL_NAME,
  LABEL_PROFILE,
  LABEL_ROLE,
  labelArgs,
} from './resources.ts';

export interface ContainerRow {
  id: string;
  name: string;
  role: string;
  state: string;
  profile: string;
}

function firstLine(text: string): string {
  return text.trim().split('\n')[0] ?? '';
}

export class Docker {
  constructor(private readonly runner: Runner) {}

  private async docker(args: string[], opts?: RunOptions) {
    try {
      return await this.runner.run('docker', args, opts);
    } catch (err) {
      if (isMissingBinary(err)) {
        throw new SandboxError(
          'Docker is not installed. Install Docker Desktop (https://www.docker.com/products/docker-desktop/), start it, and try again.',
          EXIT.missing,
        );
      }
      throw err;
    }
  }

  /** Runs `docker <args>`; a non-zero exit throws (exit 1) with `what` and Docker's message. */
  async must(args: string[], what: string): Promise<string> {
    const res = await this.docker(args);
    if (res.code !== 0) {
      throw new SandboxError(
        `${what} failed: ${
          firstLine(res.stderr) || `docker exited ${res.code}`
        }`,
      );
    }
    return res.stdout;
  }

  /** Docker installed and running, else exit 3. */
  async assertRunning(): Promise<void> {
    const res = await this.docker([
      'version',
      '--format',
      '{{.Server.Version}}',
    ]);
    if (res.code !== 0) {
      throw new SandboxError(
        'Docker is installed but not running. Start Docker Desktop and try again.',
        EXIT.missing,
      );
    }
  }

  /** True for Docker Desktop (a VM, whose file sharing ignores host file owners). */
  async isDesktop(): Promise<boolean> {
    const res = await this.docker(['info', '--format', '{{.OperatingSystem}}']);
    return res.code === 0 && /Docker Desktop/i.test(res.stdout);
  }

  /**
   * The value of `label` on image `tag`: null when the image is missing, '' when it has no such
   * label.
   */
  async imageLabel(tag: string, label: string): Promise<string | null> {
    const res = await this.docker([
      'image',
      'inspect',
      '--format',
      `{{index .Config.Labels ${JSON.stringify(label)}}}`,
      tag,
    ]);
    if (res.code !== 0) return null;
    const v = res.stdout.trim();
    return v === '<no value>' ? '' : v;
  }

  /** A container's label: null when the container cannot be inspected, '' when unset. */
  async containerLabel(id: string, label: string): Promise<string | null> {
    const res = await this.docker([
      'container',
      'inspect',
      '--format',
      `{{index .Config.Labels ${JSON.stringify(label)}}}`,
      id,
    ]);
    if (res.code !== 0) return null;
    const v = res.stdout.trim();
    return v === '<no value>' ? '' : v;
  }

  async imageExists(tag: string): Promise<boolean> {
    return (await this.docker(['image', 'inspect', '--format', '{{.Id}}', tag]))
      .code === 0;
  }

  /**
   * Pulls image `ref`, its progress on stderr. A failed pull is exit 1 naming the ref (a
   * released proxy image not published yet, no network, or a ref that does not exist).
   */
  async pull(ref: string): Promise<void> {
    const res = await this.docker(['pull', ref], { inherit: 'stderr' });
    if (res.code !== 0) {
      throw new SandboxError(
        `pulling the proxy image ${ref} failed${
          firstLine(res.stderr) ? `: ${firstLine(res.stderr)}` : ''
        }; check your network connection, or set DEVC_SBX_PROXY_IMAGE to an image you have`,
      );
    }
  }

  /**
   * Container `id`'s own environment (`.Config.Env`), what `${containerEnv:NAME}` in `remoteEnv`
   * resolves against. Empty when it cannot be inspected, which leaves those tokens unresolved
   * rather than substituting a wrong value.
   */
  async containerEnv(id: string): Promise<Record<string, string>> {
    const res = await this.docker([
      'container',
      'inspect',
      '--format',
      '{{json .Config.Env}}',
      id,
    ]);
    if (res.code !== 0) return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(res.stdout);
    } catch {
      return {};
    }
    // `.Config.Env` is null, not [], on a container that declares none.
    if (!Array.isArray(parsed)) return {};
    const env: Record<string, string> = {};
    for (const entry of parsed) {
      if (typeof entry !== 'string') continue;
      const eq = entry.indexOf('=');
      if (eq === -1) continue;
      env[entry.slice(0, eq)] = entry.slice(eq + 1);
    }
    return env;
  }

  /** The image ref a container was created from (`.Config.Image`): null when unknown. */
  async containerImage(id: string): Promise<string | null> {
    const res = await this.docker([
      'container',
      'inspect',
      '--format',
      '{{.Config.Image}}',
      id,
    ]);
    const v = res.code === 0 ? res.stdout.trim() : '';
    return v === '' ? null : v;
  }

  async build(
    tag: string,
    contextDir: string,
    labels: Record<string, string> = {},
  ): Promise<void> {
    const res = await this.runner.run(
      'docker',
      [
        'build',
        '-t',
        tag,
        ...Object.entries(labels).flatMap(([k, v]) => ['--label', `${k}=${v}`]),
        contextDir,
      ],
      { inherit: 'stderr' },
    );
    if (res.code !== 0) {
      throw new SandboxError(`building the proxy image ${tag} failed`);
    }
  }

  async networkExists(name: string): Promise<boolean> {
    return (await this.docker([
      'network',
      'inspect',
      '--format',
      '{{.Id}}',
      name,
    ]))
      .code === 0;
  }

  /** Creates the internal network (no route out) unless it exists. */
  async ensureInternalNetwork(
    name: string,
    labels: Record<string, string>,
  ): Promise<void> {
    if (await this.networkExists(name)) {
      const internal = await this.must(
        ['network', 'inspect', '--format', '{{.Internal}}', name],
        `inspecting network ${name}`,
      );
      if (internal.trim() !== 'true') {
        throw new SandboxError(
          `network ${name} exists but is not internal; remove it with "docker network rm ${name}" and run up again`,
        );
      }
      return;
    }
    await this.must(
      ['network', 'create', '--internal', ...labelArgs(labels), name],
      `creating network ${name}`,
    );
  }

  /** Creates an ordinary bridge network (ports can be published on it) unless it exists. */
  async ensureBridgeNetwork(
    name: string,
    labels: Record<string, string>,
  ): Promise<void> {
    if (await this.networkExists(name)) return;
    await this.must(
      ['network', 'create', ...labelArgs(labels), name],
      `creating network ${name}`,
    );
  }

  /** The network's subnets (CIDRs), from its IPAM config. */
  async networkSubnets(name: string): Promise<string[]> {
    const out = await this.must(
      [
        'network',
        'inspect',
        '--format',
        '{{range .IPAM.Config}}{{.Subnet}} {{end}}',
        name,
      ],
      `inspecting network ${name}`,
    );
    const subnets = out.split(/\s+/).filter((s) => s !== '');
    if (subnets.length === 0) {
      throw new SandboxError(`network ${name} has no subnet`);
    }
    return subnets;
  }

  async removeNetwork(name: string): Promise<boolean> {
    if (!(await this.networkExists(name))) return false;
    await this.must(['network', 'rm', name], `removing network ${name}`);
    return true;
  }

  /** `docker volume create` (a no-op for an existing volume). */
  async ensureVolume(
    name: string,
    labels: Record<string, string>,
  ): Promise<void> {
    await this.must(
      ['volume', 'create', ...labelArgs(labels), name],
      `creating volume ${name}`,
    );
  }

  async volumeExists(name: string): Promise<boolean> {
    return (await this.docker([
      'volume',
      'inspect',
      '--format',
      '{{.Name}}',
      name,
    ]))
      .code === 0;
  }

  /** The volumes labelled with sandbox `name` (never an unlabelled one), sorted. */
  async volumes(name: string): Promise<string[]> {
    const out = await this.must(
      [
        'volume',
        'ls',
        '--filter',
        `label=${LABEL_NAME}=${name}`,
        '--format',
        '{{.Name}}',
      ],
      'listing the sandbox volumes',
    );
    return out.split('\n').map((l) => l.trim()).filter(Boolean).sort();
  }

  async removeVolumes(names: string[]): Promise<void> {
    if (names.length === 0) return;
    await this.must(['volume', 'rm', ...names], 'removing the sandbox volumes');
  }

  /** Every container (running or not) labeled with sandbox `name`; ids are full ones. */
  async containers(name: string): Promise<ContainerRow[]> {
    const out = await this.must(
      [
        'ps',
        '-a',
        '--filter',
        `label=${LABEL_NAME}=${name}`,
        '--format',
        `{{.ID}}\t{{.Names}}\t{{.Label "${LABEL_ROLE}"}}\t{{.State}}\t{{.Label "${LABEL_PROFILE}"}}`,
        '--no-trunc',
      ],
      'listing the sandbox containers',
    );
    return out.split('\n').filter(Boolean).map((line) => {
      const [cid, cname, role, state, profile] = line.split('\t');
      return { id: cid, name: cname, role, state, profile };
    });
  }

  async removeContainers(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.must(['rm', '-f', ...ids], 'removing the sandbox containers');
  }

  /** `docker rm -f <name>`; a container that does not exist is not an error. */
  async removeIfExists(name: string): Promise<void> {
    const res = await this.docker(['rm', '-f', name]);
    if (res.code !== 0 && !/no such container/i.test(res.stderr)) {
      throw new SandboxError(
        `removing ${name} failed: ${
          firstLine(res.stderr) || `docker exited ${res.code}`
        }`,
      );
    }
  }

  async inspect(id: string, format: string): Promise<string> {
    return (await this.must(
      ['inspect', '--format', format, id],
      `inspecting ${id}`,
    ))
      .trim();
  }

  async signal(id: string, sig: string): Promise<void> {
    await this.must(['kill', '-s', sig, id], `signaling the proxy`);
  }
}

/**
 * The GitHub token from `services.github.credential.source`. The default (`gh auth token`) keeps its own
 * messages (install `gh`, `gh auth login`); any other source gets {@link readCredential}'s.
 */
export function githubCredential(
  source: CredentialSource,
  host: CredentialHost,
): Promise<string> {
  const def = (DEFAULT_GITHUB_CREDENTIAL as { command: string[] }).command;
  if (
    'command' in source && source.command.length === def.length &&
    source.command.every((a, i) => a === def[i])
  ) {
    return ghToken(host.runner);
  }
  return readCredential(source, 'services.github.credential.source', host);
}

/** The host's GitHub token from `gh auth token`. Exit 3 when `gh` is missing or logged out. */
export async function ghToken(runner: Runner): Promise<string> {
  let res;
  try {
    res = await runner.run('gh', ['auth', 'token']);
  } catch (err) {
    if (isMissingBinary(err)) {
      throw new SandboxError(
        'gh is not installed. Install it (https://cli.github.com), run "gh auth login", and try again.',
        EXIT.missing,
      );
    }
    throw err;
  }
  const token = res.stdout.trim();
  if (res.code !== 0 || token === '' || /\s/.test(token)) {
    throw new SandboxError(
      'gh is not logged in. Run "gh auth login" and try again.',
      EXIT.missing,
    );
  }
  return token;
}

/**
 * The host's own global `user.name` / `user.email` (values only). Run from `cwd`, a directory
 * the sandbox cannot write, so git finds no sandbox-writable repo while it starts up.
 */
export async function hostGitIdentity(
  runner: Runner,
  cwd: string,
): Promise<{ name?: string; email?: string }> {
  const get = async (key: string) => {
    try {
      const res = await runner.run('git', [
        '-C',
        cwd,
        'config',
        '--global',
        '--get',
        key,
      ]);
      const v = res.stdout.trim();
      // deno-lint-ignore no-control-regex
      return res.code === 0 && v !== '' && !/[\x00-\x1f]/.test(v)
        ? v
        : undefined;
    } catch {
      return undefined;
    }
  };
  const out: { name?: string; email?: string } = {};
  const name = await get('user.name');
  if (name !== undefined) out.name = name;
  const email = await get('user.email');
  if (email !== undefined) out.email = email;
  return out;
}
