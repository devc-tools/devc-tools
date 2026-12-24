// Test scaffolding: temp dirs, real `git` on fixture repos the tests create, and a fake runner
// for `docker`/`gh` that records every argv and answers from a script.

import type { Runner, RunOptions, RunResult } from '../runner.ts';
import type { Deps } from '../commands.ts';
import type { DevcontainerRunner } from '@devc-tools/core/devcontainer.ts';

/** Runs `fn` with a fresh temp dir (its real path), removing it afterwards. */
export async function withTemp<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await Deno.makeTempDir({ prefix: 'devc-sbx-test-' });
  try {
    return await fn(await Deno.realPath(dir));
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

/** Runs real git in a fixture repo this test made (never in the checkout). */
export async function git(cwd: string, ...args: string[]): Promise<string> {
  const out = await new Deno.Command('git', {
    args: ['-C', cwd, ...args],
    env: {
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@example.com',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@example.com',
    },
    stdout: 'piped',
    stderr: 'piped',
  }).output();
  if (!out.success) {
    throw new Error(
      `git ${args.join(' ')}: ${new TextDecoder().decode(out.stderr)}`,
    );
  }
  return new TextDecoder().decode(out.stdout).trim();
}

/** A repo at `dir` with one commit. */
export async function makeRepo(dir: string): Promise<void> {
  await Deno.mkdir(dir, { recursive: true });
  await git(dir, 'init', '-q', '-b', 'main');
  await Deno.writeTextFile(`${dir}/README`, 'hi\n');
  await git(dir, 'add', 'README');
  await git(dir, 'commit', '-q', '-m', 'init');
}

export interface Call {
  cmd: string;
  args: string[];
}

type Answer = Partial<RunResult> | Error;

/** The host git version {@link FakeRunner} answers `git --version` with by default. */
export const HOST_GIT = '2.50.1';

/**
 * A scripted runner. `rules` are tried in order: the first whose `match` returns true answers
 * (default: exit 0, no output). Every call is recorded.
 */
export class FakeRunner implements Runner {
  calls: Call[] = [];
  constructor(
    public rules: Array<
      { match: (c: Call) => boolean; answer: Answer | ((c: Call) => Answer) }
    > = [],
  ) {}

  on(
    match: (c: Call) => boolean,
    answer: Answer | ((c: Call) => Answer),
  ): this {
    this.rules.push({ match, answer });
    return this;
  }

  run(cmd: string, args: string[], _opts?: RunOptions): Promise<RunResult> {
    const call = { cmd, args };
    this.calls.push(call);
    for (const r of this.rules) {
      if (r.match(call)) {
        const a = typeof r.answer === 'function' ? r.answer(call) : r.answer;
        if (a instanceof Error) return Promise.reject(a);
        return Promise.resolve({ code: 0, stdout: '', stderr: '', ...a });
      }
    }
    // No sandbox has a port forwarder's network, unless a rule says otherwise.
    if (
      cmd === 'docker' && args[0] === 'network' &&
      /^devc-sbx-.*-host$/.test(args[args.length - 1])
    ) {
      return Promise.resolve({ code: 1, stdout: '', stderr: '' });
    }
    // A host git new enough for relative worktrees, unless a rule says otherwise.
    const stdout = cmd === 'git' && args[0] === '--version'
      ? `git version ${HOST_GIT}\n`
      : '';
    return Promise.resolve({ code: 0, stdout, stderr: '' });
  }

  interactive(cmd: string, args: string[]): Promise<number> {
    this.calls.push({ cmd, args });
    return Promise.resolve(0);
  }

  /** Calls whose argv starts with `cmd` and then `prefix`. */
  find(cmd: string, ...prefix: string[]): Call[] {
    return this.calls.filter((c) =>
      c.cmd === cmd && prefix.every((p, i) => c.args[i] === p)
    );
  }
}

/** `starts('docker', 'ps')` — a matcher on the command and its leading args. */
export function starts(cmd: string, ...prefix: string[]) {
  return (c: Call) => c.cmd === cmd && prefix.every((p, i) => c.args[i] === p);
}

/** `read-configuration`'s answer with nothing declared by Features or the image. */
export const EMPTY_READ_CONFIGURATION = JSON.stringify({
  configuration: {},
  featuresConfiguration: { featureSets: [] },
  mergedConfiguration: {},
}) + '\n';

/**
 * A scripted devcontainer CLI: `up` answers `result`, `read-configuration` answers `readConfig`
 * (by default, a merged configuration nothing adds to). Every call is recorded.
 */
export class FakeDevcontainer implements DevcontainerRunner {
  calls: string[][] = [];
  constructor(
    public result: { code: number; stdout: string } = {
      code: 0,
      stdout: JSON.stringify({
        outcome: 'success',
        containerId: 'sandbox123',
        remoteUser: 'vscode',
        remoteWorkspaceFolder: '/x',
      }) + '\n',
    },
    public readConfig: { code: number; stdout: string } = {
      code: 0,
      stdout: EMPTY_READ_CONFIGURATION,
    },
  ) {}
  run(args: string[]): Promise<{ code: number; stdout: string }> {
    this.calls.push(args);
    return Promise.resolve(
      args[0] === 'read-configuration' ? this.readConfig : this.result,
    );
  }
  /** The `up` calls only. */
  get ups(): string[][] {
    return this.calls.filter((a) => a[0] === 'up');
  }
}

export const FAKE_PEM =
  '-----BEGIN CERTIFICATE-----\nMIIBfake\n-----END CERTIFICATE-----\n';

/** The cloud id the stub `fetch` answers a site's `tenant_info` with by default. */
export const FAKE_CLOUD_ID = '0a1b2c3d-4e5f-6789-abcd-ef0123456789';

/** What the stub `fetch` answers: a response, or an error it throws. */
export type FetchAnswer = Response | Error;

/**
 * A stub `fetch`: every URL is recorded in `urls`; `answer` decides the reply (by default a
 * `tenant_info` with {@link FAKE_CLOUD_ID}, and an access token from Google's token endpoint).
 * No network.
 */
export function stubFetch(): {
  fetch: typeof globalThis.fetch;
  urls: string[];
  answer: (url: string) => FetchAnswer;
} {
  const stub = {
    urls: [] as string[],
    answer: (url: string): FetchAnswer =>
      url === 'https://oauth2.googleapis.com/token'
        ? Response.json({ access_token: 'ya29.checked', expires_in: 3599 })
        : new Response(JSON.stringify({ cloudId: FAKE_CLOUD_ID }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    fetch: (input: string | URL | Request): Promise<Response> => {
      const url = input instanceof Request ? input.url : String(input);
      stub.urls.push(url);
      const a = stub.answer(url);
      return a instanceof Error ? Promise.reject(a) : Promise.resolve(a);
    },
  };
  return stub as typeof stub & { fetch: typeof globalThis.fetch };
}

/** Deps over a temp `home`, a fake runner and a fake devcontainer CLI; output collected. */
export function fakeDeps(
  home: string,
  runner: FakeRunner,
  devcontainer = new FakeDevcontainer(),
): Deps & {
  lines: string[];
  errs: string[];
  answers: string[];
  envVars: Record<string, string>;
  fetches: ReturnType<typeof stubFetch>;
} {
  const lines: string[] = [];
  const errs: string[] = [];
  /** What `ask` answers, in order (null once they run out); each question goes to `lines`. */
  const answers: string[] = [];
  /** The terminal's environment variables `env` answers from. */
  const envVars: Record<string, string> = {};
  const fetches = stubFetch();
  return {
    runner,
    devcontainer,
    home,
    // `<home>/../default`: a test that makes a sandbox home there (commands_test's `setup`) gets
    // it as the current folder's sandbox, `default`; elsewhere it is no home at all.
    cwd: `${home.slice(0, home.lastIndexOf('/'))}/default`,
    out: (l) => lines.push(l),
    err: (l) => errs.push(l),
    platform: 'darwin',
    uid: 501,
    gid: 20,
    proxySource: `${home}/proxy-src`,
    standalone: false,
    releasedProxyHash: null,
    self: "'/opt/devc-sbx'",
    isTty: false,
    ask: (q) => {
      lines.push(q);
      return Promise.resolve(answers.shift() ?? null);
    },
    env: (name) => envVars[name],
    fetch: (input, init) => fetches.fetch(input, init),
    lines,
    fetches,
    errs,
    answers,
    envVars,
  };
}
