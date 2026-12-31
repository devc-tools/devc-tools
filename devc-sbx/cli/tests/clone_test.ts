// `workspace.repos`: `devc-sbx clone` and `up`'s hint. `docker exec` runs the command it is given
// here, on temp folders, so the real shell script and real git answer; cloning is faked.

import { assertEquals, assertRejects, assertStringIncludes } from '@std/assert';
import { clone, up } from '../commands.ts';
import { SandboxError } from '../errors.ts';
import { statePaths } from '../paths.ts';
import { githubRepoOf } from '../workspace_repos.ts';
import type { RunOptions, RunResult } from '../runner.ts';
import {
  FAKE_PEM,
  fakeDeps,
  FakeDevcontainer,
  FakeRunner,
  git,
  makeRepo,
  starts,
  withTemp,
} from './helpers.ts';

/** A runner whose sandbox execs run here; `git clone` answers `cloneCode`. */
class LocalExecRunner extends FakeRunner {
  clones: string[][] = [];
  cloneCode: (repo: string) => number = () => 0;

  #clone(args: string[]): number | null {
    const i = args.indexOf('clone');
    if (args[0] !== 'exec' || i < 0) return null;
    this.clones.push(args.slice(args.indexOf('env')));
    return this.cloneCode(args[i + 1]);
  }

  override async run(
    cmd: string,
    args: string[],
    opts?: RunOptions,
  ): Promise<RunResult> {
    const code = this.#clone(args);
    if (code !== null) return { code, stdout: '', stderr: '' };
    const sh = args.indexOf('sh');
    if (cmd === 'docker' && args[0] === 'exec' && sh > 0) {
      const out = await new Deno.Command('sh', {
        args: args.slice(sh + 1),
        env: { LC_ALL: 'C' },
      }).output();
      return {
        code: out.code,
        stdout: new TextDecoder().decode(out.stdout),
        stderr: '',
      };
    }
    return await super.run(cmd, args, opts);
  }

  override interactive(cmd: string, args: string[]): Promise<number> {
    const code = this.#clone(args);
    return code === null ? super.interactive(cmd, args) : Promise.resolve(code);
  }
}

function runner(running: boolean): LocalExecRunner {
  const r = new LocalExecRunner();
  r.on(starts('gh', 'auth', 'token'), { stdout: 'ghp_x\n' })
    .on((c) => c.args.includes('--policy-json'), {
      stdout: JSON.stringify({
        services: [],
        egress: { any: false, public: [], private: [], deny: [] },
      }),
    })
    .on((c) => c.args.some((a) => a.includes('.IPAM.Config')), {
      stdout: '172.20.0.0/16 \n',
    })
    .on(starts('docker', 'network', 'inspect'), { code: 1 })
    .on((c) => c.args.includes('ca-cert'), { stdout: FAKE_PEM });
  if (running) {
    r.on(starts('docker', 'ps'), {
      stdout:
        'p1\tdevc-sbx-box-proxy\tproxy\trunning\tdefault\nsandbox123\tdevc-sbx-box-sandbox\tsandbox\trunning\tdefault\n',
    });
  }
  return r;
}

/**
 * The home `<t>/box` in `mode`, with `repos` as its `workspace.repos`, its sandbox's workspace at
 * the temp folder `ws` (as its target, so the real shell sees it), and `up` run once.
 */
async function box(
  t: string,
  repos: Record<string, string>,
  mode: 'host' | 'volume' = 'volume',
) {
  const home = `${t}/home`;
  const ws = `${t}/ws`;
  await Deno.mkdir(ws);
  await Deno.mkdir(`${home}/.config/devc-sbx`, { recursive: true });
  await Deno.mkdir(`${t}/box/.devc-sbx`, { recursive: true });
  await Deno.mkdir(`${t}/box/mount`);
  const configure = (repos: Record<string, string>, listed = ['acme/*']) =>
    Deno.writeTextFile(
      `${t}/box/.devc-sbx/config.jsonc`,
      JSON.stringify({
        herdr: 'off',
        workspace: { mode, repos },
        services: {
          github: { repos: Object.fromEntries(listed.map((r) => [r, {}])) },
        },
      }),
    );
  await configure(repos);
  const deps = (r = runner(true)) => ({
    ...fakeDeps(
      home,
      r,
      new FakeDevcontainer({
        code: 0,
        stdout: JSON.stringify({
          outcome: 'success',
          containerId: 'sandbox123',
          remoteUser: 'vscode',
          remoteWorkspaceFolder: ws,
        }) + '\n',
      }),
    ),
    cwd: `${t}/box`,
  });
  return { home, ws, configure, deps };
}

Deno.test('clone: clones what is missing, leaves the rest, and says what is in the way', async () => {
  await withTemp(async (t) => {
    const b = await box(t, {
      'acme/api': 'tools/api',
      'acme/web': 'web',
      'acme/empty': 'empty',
      'acme/fork': 'fork',
      'acme/bare': 'no-origin',
      'acme/files': 'files',
      'acme/link': 'link',
      'acme/odd': "it's $(odd)",
    });
    assertEquals(await up(b.deps(runner(false)), undefined), 0);
    await makeRepo(`${b.ws}/web`);
    await git(
      `${b.ws}/web`,
      'remote',
      'add',
      'origin',
      'git@github.com:Acme/web.git',
    );
    await Deno.mkdir(`${b.ws}/empty`);
    await makeRepo(`${b.ws}/fork`);
    await git(
      `${b.ws}/fork`,
      'remote',
      'add',
      'origin',
      'https://github.com/me/fork',
    );
    await makeRepo(`${b.ws}/no-origin`);
    await Deno.mkdir(`${b.ws}/files`);
    await Deno.writeTextFile(`${b.ws}/files/x`, 'x');
    await Deno.symlink('/nowhere', `${b.ws}/link`);

    const r = runner(true);
    const deps = b.deps(r);
    assertEquals(await clone(deps, undefined), 1);
    const cmd = (repo: string, path: string) => [
      'env',
      'GIT_TERMINAL_PROMPT=0',
      'git',
      'clone',
      `https://github.com/${repo}`,
      `${b.ws}/${path}`,
    ];
    assertEquals(r.clones, [
      cmd('acme/api', 'tools/api'),
      cmd('acme/empty', 'empty'),
      cmd('acme/odd', "it's $(odd)"),
    ]);
    assertEquals(deps.errs, [
      `Cloning acme/api into ${b.ws}/tools/api…`,
      `Cloning acme/empty into ${b.ws}/empty…`,
      `Cloning acme/odd into ${b.ws}/it's $(odd)…`,
    ]);
    assertEquals(deps.lines, [
      'Repos: box',
      `  cloned acme/api at ${b.ws}/tools/api`,
      `  cloned acme/empty at ${b.ws}/empty`,
      `  left as it is: ${b.ws}/fork (origin https://github.com/me/fork), not acme/fork`,
      `  left as it is: ${b.ws}/no-origin (no origin remote), not acme/bare`,
      `  cloned acme/odd at ${b.ws}/it's $(odd)`,
      `  not cloned: acme/files at ${b.ws}/files (something else is there)`,
      `  not cloned: acme/link at ${b.ws}/link (something else is there)`,
      '  3 repos already there',
    ]);
  });
});

Deno.test('clone: a failure does not stop the others and says why; Ctrl-C stops the rest', async () => {
  await withTemp(async (t) => {
    const repos = { 'acme/a': 'a', 'other/b': 'b', 'late/c': 'c' };
    const b = await box(t, repos);
    assertEquals(await up(b.deps(runner(false)), undefined), 0);
    // Listed since the last `up`: the proxy does not have it yet.
    await b.configure(repos, ['acme/*', 'late/c']);
    const r = runner(true);
    r.cloneCode = () => 128;
    const deps = b.deps(r);
    assertEquals(await clone(deps, undefined), 1);
    assertEquals(deps.lines, [
      'Repos: box',
      `  not cloned: acme/a at ${b.ws}/a (git clone: exit code 128)`,
      `  not cloned: other/b at ${b.ws}/b (git clone: exit code 128; not in services.github.repos, so it must be public)`,
      `  not cloned: late/c at ${b.ws}/c (git clone: exit code 128; "devc-sbx up" applies its services.github.repos entry first)`,
    ]);

    // On a terminal git gets it, and an interrupted clone is the last.
    const tty = runner(true);
    tty.cloneCode = () => 130;
    const ttyDeps = { ...b.deps(tty), isTty: true };
    assertEquals(await clone(ttyDeps, undefined), 1);
    assertEquals(tty.clones.length, 1);
    assertEquals(ttyDeps.lines.slice(1), [
      `  not cloned: acme/a at ${b.ws}/a (interrupted)`,
      `  not cloned: other/b at ${b.ws}/b (interrupted)`,
      `  not cloned: late/c at ${b.ws}/c (interrupted)`,
    ]);
  });
});

Deno.test('clone: a host sandbox is told to build; nothing configured is exit 2; not running is exit 1', async () => {
  await withTemp(async (t) => {
    const b = await box(t, { 'acme/a': 'a' }, 'host');
    assertEquals(await up(b.deps(runner(false)), undefined), 0);
    const deps = b.deps();
    assertEquals(await clone(deps, undefined), 0);
    assertEquals(deps.lines, [
      'Repos: box',
      `  cloned acme/a at ${b.ws}/a`,
      '',
      "  devc-sbx build        make the new repos' git settings read-only in the sandbox",
    ]);

    const stopped = await assertRejects(
      () => clone(b.deps(runner(false)), undefined),
      SandboxError,
    );
    assertEquals(stopped.code, 1);
    assertStringIncludes(stopped.message, 'box is not running');

    await b.configure({});
    const none = await assertRejects(
      () => clone(b.deps(), undefined),
      SandboxError,
    );
    assertEquals(none.code, 2);
    assertStringIncludes(none.message, 'workspace.repos is not set');
  });
});

Deno.test('up: says how many repos are not cloned, on a start and on a running sandbox; never fails for it', async () => {
  await withTemp(async (t) => {
    // The workspace target is /workspaces: answers come from a rule, not the real shell.
    const b = await box(t, { 'acme/a': 'a', 'acme/b': 'tools/b' });
    const answering = (running: boolean, code: number, stdout: string) => {
      const r = runner(running);
      const run = r.run.bind(r);
      r.run = (cmd, args, opts) => {
        if (args[0] !== 'exec' || !args.includes('sh')) {
          return run(cmd, args, opts);
        }
        assertEquals(args.slice(-2), [
          '/workspaces/a',
          '/workspaces/tools/b',
        ]);
        return Promise.resolve({ code, stdout, stderr: '' });
      };
      return b.deps(r);
    };
    const start = answering(false, 0, 'missing\nmissing\n');
    assertEquals(await up(start, undefined), 0);
    const hint = [
      '  devc-sbx clone        clone the missing repos',
    ];
    assertStringIncludes(
      start.lines.join('\n'),
      '\n  workspace.repos: 2 of 2 not cloned\n',
    );
    assertEquals(start.lines.filter((l) => l.includes('clone the')), hint);
    // The list replaces the hint to clone one by hand.
    assertEquals(start.lines.some((l) => l.includes('git clone')), false);

    const one = answering(
      true,
      0,
      'repo\thttps://github.com/acme/a\nmissing\n',
    );
    assertEquals(await up(one, undefined), 0);
    assertEquals(one.lines.slice(2), [
      '  workspace.repos: 1 of 2 not cloned',
      '',
      ...hint,
    ]);

    for (
      const quiet of [
        answering(true, 0, 'repo\t\nrepo\t\n'),
        answering(true, 1, ''),
        answering(true, 0, 'missing\n'),
      ]
    ) {
      assertEquals(await up(quiet, undefined), 0);
      assertEquals(quiet.lines.length, 2, quiet.lines.join('\n'));
    }

    // An edit of the list alone is no build item, and is recorded.
    await b.configure({ 'acme/a': 'x' });
    const edited = b.deps();
    assertEquals(await up(edited, undefined), 0);
    assertEquals(edited.lines.some((l) => l.includes('needs build')), false);
    const applied = JSON.parse(
      await Deno.readTextFile(statePaths(b.home, 'box').applied),
    );
    assertEquals(applied.config.workspace.repos, { 'acme/a': 'x' });
  });
});

Deno.test('githubRepoOf: https and ssh remotes of github.com only', () => {
  for (
    const url of [
      'https://github.com/acme/api',
      'https://github.com/acme/api.git',
      'https://user:x@github.com/acme/api/',
      'git@github.com:acme/api.git',
      'ssh://git@github.com/acme/api.git',
      'ssh://git@github.com:22/acme/api',
    ]
  ) assertEquals(githubRepoOf(url), 'acme/api', url);
  for (
    const url of [
      '',
      '/tmp/acme/api',
      'https://gitlab.com/acme/api',
      'https://github.com.evil.example/acme/api',
      'https://github.com/acme',
    ]
  ) assertEquals(githubRepoOf(url), null, url);
});
