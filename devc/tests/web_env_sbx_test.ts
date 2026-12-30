// devc web's sandbox kind (`web/env_sbx.ts`, `web/git_env.ts`): devc-sbx's JSON, a fake devc-sbx
// (a script printing fixture JSON) behind `SandboxSource`, exec argv from `devc-sbx connection`,
// the in-sandbox PR backend, and the in-environment git reads against real repos (run locally in
// place of `docker exec`).

import { assert, assertEquals, assertRejects } from 'jsr:@std/assert';
import { join } from 'jsr:@std/path';
import type { ContainerMount } from '@devc-tools/core/container.ts';
import { parsePolicy } from '@devc-tools/core/bridge.ts';
import {
  envPathUnder,
  findDevcSbx,
  listEnvRepoFiles,
  parsePin,
  parseSandboxRepos,
  parseSbxConnection,
  parseSbxList,
  probeSandboxes,
  SANDBOX_PR_DIR,
  SandboxEnvironment,
  sandboxEnvironmentId,
  sandboxFolderPath,
  sandboxMounts,
  sandboxPrBackend,
  SandboxSource,
  sandboxVolumeFolder,
  sbxCli,
  SbxError,
  type SbxListed,
} from '../web/env_sbx.ts';
import type {
  EnvExec,
  Environment,
  ExecOutput,
  RunLimits,
} from '../web/environment.ts';
import { runCapped } from '../web/proc.ts';
import {
  fetchInEnv,
  moveInEnv,
  parseEnvStatus,
  pushInEnv,
  readCommitHistoryInEnv,
  readGitStateInEnv,
} from '../web/git_env.ts';

const ID = 'c'.repeat(64);

const listJson = (sandboxes: unknown[], version = 1) =>
  JSON.stringify({ version, sandboxes });

const running: SbxListed = {
  name: 'acme',
  mode: 'host',
  home: '/Users/me/sbx/acme',
  folder: '/Users/me/sbx/acme/mount',
  state: 'running',
  containerId: ID,
};

const connectionJson = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    version: 1,
    name: 'acme',
    mode: 'host',
    home: '/Users/me/sbx/acme',
    folder: '/Users/me/sbx/acme/mount',
    containerId: ID,
    remoteUser: 'vscode',
    remoteWorkspaceFolder: '/workspaces',
    remoteEnv: { FOO: 'bar' },
    ...over,
  });

// ---------------------------------------------------------------------------------------------
// The JSON
// ---------------------------------------------------------------------------------------------

Deno.test('parseSbxList: sandboxes, an older record and a malformed one left out', () => {
  const list = parseSbxList(listJson([
    running,
    { name: 'old', older: true },
    { name: 'bad', mode: 'host', home: 'relative', folder: '/x' },
    { ...running, name: 'off', state: 'stopped', containerId: null },
  ]));
  assertEquals(list.map((s) => [s.name, s.state, s.containerId]), [
    ['acme', 'running', ID],
    ['off', 'stopped', null],
  ]);
});

Deno.test('parseSbxList: a version it does not know is a version error', () => {
  try {
    parseSbxList(listJson([], 2));
    throw new Error('no error');
  } catch (e) {
    assert(e instanceof SbxError);
    assert(e.version);
    assert(e.message.includes('version 2'));
  }
  try {
    parseSbxList('not json');
    throw new Error('no error');
  } catch (e) {
    assert(e instanceof SbxError);
    assert(!e.version);
  }
});

Deno.test('parseSbxConnection: what dockerExecArgv needs', () => {
  const c = parseSbxConnection(connectionJson());
  assertEquals(c.containerId, ID);
  assertEquals(c.remoteUser, 'vscode');
  assertEquals(c.remoteWorkspaceFolder, '/workspaces');
  assertEquals(c.remoteEnv, { FOO: 'bar' });
  // A damaged record: mode, home and folder null, as devc-sbx prints them.
  const d = parseSbxConnection(
    connectionJson({ mode: null, home: null, folder: null }),
  );
  assertEquals([d.mode, d.home, d.folder], [null, null, null]);
  for (const bad of [{ containerId: '' }, { remoteUser: 1 }, { version: 2 }]) {
    let threw = false;
    try {
      parseSbxConnection(connectionJson(bad));
    } catch (e) {
      threw = e instanceof SbxError;
    }
    assert(threw, JSON.stringify(bad));
  }
});

// ---------------------------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------------------------

const bind = (source: string, destination: string): ContainerMount => ({
  type: 'bind',
  source,
  destination,
  rw: true,
});

Deno.test('sandboxMounts: binds as they are; a volume workspace as its synthetic folder', () => {
  const raw: ContainerMount[] = [
    bind('/Users/me/sbx/acme/mount', '/host'),
    {
      type: 'volume',
      source: '/var/lib/docker/volumes/devc-sbx-acme-workspace/_data',
      destination: '/workspaces',
      rw: true,
    },
    {
      type: 'volume',
      source: '/var/lib/docker/volumes/devc-sbx-acme-herdr/_data',
      destination: '/home/vscode/.local/state',
      rw: true,
    },
  ];
  assertEquals(sandboxMounts(raw, 'acme', 'volume', '/workspaces'), [
    bind('/Users/me/sbx/acme/mount', '/host'),
    bind(sandboxVolumeFolder('acme'), '/workspaces'),
  ]);
  // Host mode: the volumes are no workspace.
  assertEquals(sandboxMounts(raw, 'acme', 'host', '/workspaces'), [
    bind('/Users/me/sbx/acme/mount', '/host'),
  ]);
});

Deno.test('parseSandboxRepos: the home first, repos by name, worktrees after their repo', () => {
  const mounts = [
    bind('/Users/me/sbx/acme/mount', '/host'),
    bind(sandboxVolumeFolder('acme'), '/workspaces'),
  ];
  const out = [
    '/workspaces/web\t/workspaces/web/.git',
    '/workspaces/api\t/workspaces/api/.git',
    '/workspaces/api.worktrees/fix\t/workspaces/api/.git',
    '/host/notes\t/host/notes/.git',
    '/elsewhere/x\t/elsewhere/x/.git',
    'garbage',
  ].join('\n');
  const repos = parseSandboxRepos(out, '/Users/me/sbx/acme', mounts);
  const vol = sandboxVolumeFolder('acme');
  assertEquals(
    repos.map((r) => [r.folder, r.worktreeOf, r.containerFolder]),
    [
      ['/Users/me/sbx/acme', null, null],
      [`${vol}/api`, null, '/workspaces/api'],
      [
        `${vol}/api.worktrees/fix`,
        `${vol}/api`,
        '/workspaces/api.worktrees/fix',
      ],
      ['/Users/me/sbx/acme/mount/notes', null, '/host/notes'],
      [`${vol}/web`, null, '/workspaces/web'],
    ],
  );
});

Deno.test('envPathUnder: relative paths under the repo; never out of it', () => {
  assertEquals(envPathUnder('/workspaces/api', ''), '/workspaces/api');
  assertEquals(
    envPathUnder('/workspaces/api', 'src/./a.ts'),
    '/workspaces/api/src/a.ts',
  );
  assertEquals(envPathUnder('/workspaces/api', '../x'), null);
  assertEquals(envPathUnder('/workspaces/api', '/etc/passwd'), null);
});

Deno.test('sandboxFolderPath: a repo folder through the mounts, never reading the host', () => {
  // A volume-mode repo: its host folder exists nowhere on this machine.
  const mounts = [bind('/nowhere/sbx/acme/mount', '/workspaces')];
  const root = '/nowhere/sbx/acme/mount/api';
  assertEquals(sandboxFolderPath(root, '', mounts), '/workspaces/api');
  assertEquals(
    sandboxFolderPath(root, 'src/./lib', mounts),
    '/workspaces/api/src/lib',
  );
  assertEquals(sandboxFolderPath(root, '../x', mounts), 'outside');
  assertEquals(sandboxFolderPath(root, '/etc', mounts), 'outside');
  assertEquals(sandboxFolderPath('/elsewhere/api', '', mounts), null);
  // A home is at /sbx-home, but its mount/ is the workspace (/sbx-home/mount is an empty folder).
  const home = [...mounts, bind('/nowhere/sbx/acme', '/sbx-home')];
  assertEquals(
    sandboxFolderPath('/nowhere/sbx/acme', 'mount/api', home),
    '/workspaces/api',
  );
});

// ---------------------------------------------------------------------------------------------
// Finding devc-sbx, and a fake one
// ---------------------------------------------------------------------------------------------

/** A fake devc-sbx: prints `<dir>/<command>.json` and exits with `<dir>/<command>.code` (0). */
async function fakeSbx(): Promise<{ dir: string; argv: string[] }> {
  const dir = await Deno.makeTempDir();
  const script = join(dir, 'devc-sbx');
  await Deno.writeTextFile(
    script,
    [
      '#!/bin/sh',
      `d=${JSON.stringify(dir)}`,
      'echo "$@" >> "$d/calls"',
      'cmd=$1',
      '[ -f "$d/$cmd.json" ] && cat "$d/$cmd.json"',
      '[ -f "$d/$cmd.err" ] && cat "$d/$cmd.err" >&2',
      'exit "$(cat "$d/$cmd.code" 2>/dev/null || echo 0)"',
      '',
    ].join('\n'),
  );
  await Deno.chmod(script, 0o755);
  return { dir, argv: [script] };
}

Deno.test('findDevcSbx: $DEVC_SBX words, then PATH, then the login shell PATH', async () => {
  assertEquals(
    await findDevcSbx({ override: ' deno run -A /x/main.ts ', path: '' }),
    ['deno', 'run', '-A', '/x/main.ts'],
  );
  const { dir, argv } = await fakeSbx();
  try {
    assertEquals(await findDevcSbx({ path: `/nonexistent:${dir}` }), argv);
    assertEquals(
      await findDevcSbx({ path: '/nonexistent', loginPath: dir }),
      argv,
    );
    assertEquals(await findDevcSbx({ path: '/nonexistent' }), null);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test('probeSandboxes: no devc-sbx is no kind, silently; a new version is one error', async () => {
  assertEquals(await probeSandboxes(null), { cli: null });
  const { dir, argv } = await fakeSbx();
  try {
    await Deno.writeTextFile(join(dir, 'ls.json'), listJson([]));
    const cli = sbxCli(argv);
    assertEquals((await probeSandboxes(cli)).cli, cli);
    await Deno.writeTextFile(join(dir, 'ls.json'), listJson([], 2));
    const off = await probeSandboxes(cli);
    assertEquals(off.cli, null);
    assert(off.error?.includes('version 2'));
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test('SandboxSource: running ones added, stopped ones listed, a stop removes', async () => {
  const { dir, argv } = await fakeSbx();
  try {
    await Deno.writeTextFile(
      join(dir, 'ls.json'),
      listJson([
        running,
        {
          ...running,
          name: 'idle',
          home: '/Users/me/sbx/idle',
          state: 'stopped',
          containerId: null,
        },
        { name: 'old', older: true },
      ]),
    );
    await Deno.writeTextFile(join(dir, 'connection.json'), connectionJson());
    let reconcile: () => Promise<void> = () => Promise.resolve();
    const source = new SandboxSource('default', {
      cli: sbxCli(argv),
      events: (_onLine, r) => {
        reconcile = r;
        return { start: () => {}, stop: () => {} };
      },
    });
    const added: Environment[] = [];
    const removed: string[] = [];
    const errors: string[] = [];
    let stoppedChanges = 0;
    source.start({
      onAdd: (e) => added.push(e),
      onRemove: (id) => removed.push(id),
      onStoppedChange: () => stoppedChanges++,
      onError: (m) => errors.push(m),
    });
    await reconcile();
    assertEquals(added.map((e) => [e.id, e.kind, e.localFolder]), [
      [sandboxEnvironmentId('acme'), 'sandbox', '/Users/me/sbx/acme'],
    ]);
    assertEquals(added[0].hc, { session: 'default', machine: 'devc-sbx-acme' });
    assertEquals(added[0].caps, {
      stop: true,
      down: false,
      containerPaths: true,
    });
    assertEquals([...source.stopped().values()], [
      { id: 'sbx-idle', localFolder: '/Users/me/sbx/idle' },
    ]);
    assertEquals(
      source.homes(),
      new Set(['/Users/me/sbx/acme', '/Users/me/sbx/idle']),
    );
    assertEquals(stoppedChanges, 1);
    // A stopped sandbox's environment runs nothing: its home alone.
    const idle = source.environment({
      id: 'sbx-idle',
      localFolder: '/Users/me/sbx/idle',
    });
    assertEquals((await idle.envRepos!()).map((r) => r.folder), [
      '/Users/me/sbx/idle',
    ]);
    assertEquals(await idle.mounts(), []);

    // `down`: devc-sbx down NAME, and the next listing has it stopped.
    await Deno.writeTextFile(
      join(dir, 'ls.json'),
      listJson([{ ...running, state: 'stopped', containerId: null }]),
    );
    assertEquals(await source.stopProject('/Users/me/sbx/acme'), true);
    assertEquals(removed, ['sbx-acme']);
    assertEquals([...source.stopped().keys()], ['sbx-acme']);
    const calls = await Deno.readTextFile(join(dir, 'calls'));
    assert(calls.includes('down acme\n'));
    assertEquals(await source.stopProject('/Users/me/sbx/acme'), false);

    // A rebuilt sandbox (a new container id) is removed and added again.
    await Deno.writeTextFile(join(dir, 'ls.json'), listJson([running]));
    await reconcile();
    await Deno.writeTextFile(
      join(dir, 'ls.json'),
      listJson([{ ...running, containerId: 'd'.repeat(64) }]),
    );
    await reconcile();
    assertEquals(removed, ['sbx-acme', 'sbx-acme']);
    assertEquals(added.length, 3);

    // A version it does not know: one error, and the kind is off (nothing listed after).
    await Deno.writeTextFile(join(dir, 'ls.json'), listJson([running], 2));
    await reconcile();
    await reconcile();
    assertEquals(errors.length, 1);
    assert(errors[0].includes('version 2'));
    assertEquals(source.homes(), new Set());
    assertEquals(removed.length, 3);
    source.stop();
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test('SandboxSource: a sandbox still starting is stopped until its connection is there', async () => {
  const { dir, argv } = await fakeSbx();
  try {
    await Deno.writeTextFile(join(dir, 'ls.json'), listJson([running]));
    await Deno.writeTextFile(join(dir, 'connection.code'), '1');
    await Deno.writeTextFile(
      join(dir, 'connection.err'),
      'acme is still starting\n',
    );
    let reconcile: () => Promise<void> = () => Promise.resolve();
    const source = new SandboxSource('default', {
      cli: sbxCli(argv),
      retryMs: 20,
      events: (_onLine, r) => {
        reconcile = r;
        return { start: () => {}, stop: () => {} };
      },
    });
    const ready = Promise.withResolvers<Environment>();
    const errors: string[] = [];
    source.start({
      onAdd: (e) => ready.resolve(e),
      onRemove: () => {},
      onStoppedChange: () => {},
      onError: (m) => errors.push(m),
    });
    await reconcile();
    await reconcile();
    assertEquals([...source.stopped().keys()], ['sbx-acme']);
    assertEquals(errors.length, 1);
    assert(errors[0].includes('still starting'));
    // A listing that fails meanwhile does not end the retries.
    await Deno.writeTextFile(join(dir, 'ls.code'), '1');
    await new Promise((r) => setTimeout(r, 300));
    await Deno.remove(join(dir, 'ls.code'));
    // `up` finishes: found with no Docker event, with the new connection.
    await Deno.writeTextFile(
      join(dir, 'connection.json'),
      connectionJson({ remoteEnv: { GH_TOKEN: 'new' } }),
    );
    await Deno.remove(join(dir, 'connection.err'));
    await Deno.remove(join(dir, 'connection.code'));
    const env = await ready.promise as SandboxEnvironment;
    assertEquals((await env.connection()).remoteEnv, { GH_TOKEN: 'new' });
    assertEquals([...source.stopped().keys()], []);
    source.stop();
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test('SandboxSource: two sandboxes from one home are two sandboxes', async () => {
  const { dir, argv } = await fakeSbx();
  try {
    await Deno.writeTextFile(join(dir, 'connection.json'), connectionJson());
    await Deno.writeTextFile(
      join(dir, 'ls.json'),
      listJson([
        running,
        { ...running, name: 'acme-2', containerId: 'd'.repeat(64) },
      ]),
    );
    let reconcile: () => Promise<void> = () => Promise.resolve();
    const source = new SandboxSource('default', {
      cli: sbxCli(argv),
      events: (_onLine, r) => {
        reconcile = r;
        return { start: () => {}, stop: () => {} };
      },
    });
    const added: Environment[] = [];
    source.start({
      onAdd: (e) => added.push(e),
      onRemove: () => {},
      onStoppedChange: () => {},
      onError: () => {},
    });
    await reconcile();
    assertEquals(added.map((e) => [e.id, e.kind, e.localFolder]), [
      [sandboxEnvironmentId('acme'), 'sandbox', '/Users/me/sbx/acme'],
      [sandboxEnvironmentId('acme-2'), 'sandbox', '/Users/me/sbx/acme'],
    ]);
    assertEquals(source.homes(), new Set(['/Users/me/sbx/acme']));
    source.stop();
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test('SandboxEnvironment: execs as devc-sbx connection says, through dockerExecArgv', async () => {
  const { dir, argv } = await fakeSbx();
  try {
    await Deno.writeTextFile(join(dir, 'connection.json'), connectionJson());
    const calls: string[][] = [];
    const env = new SandboxEnvironment(running, 'default', {
      cli: sbxCli(argv),
      run: (args) => {
        calls.push(args);
        return Promise.resolve({
          code: 0,
          stdout: new TextEncoder().encode('ok'),
          stderr: '',
        });
      },
    });
    assertEquals(await env.workspaceFolder(), '/workspaces');
    const out = await env.run({ cmd: ['pwd'], env: { X: '1' } });
    assertEquals(new TextDecoder().decode(out.stdout), 'ok');
    assertEquals(calls, [[
      'exec',
      '-e',
      'FOO=bar',
      '-e',
      'X=1',
      '-u',
      'vscode',
      '-w',
      '/workspaces',
      ID,
      'pwd',
    ]]);
    assert(
      (await Deno.readTextFile(join(dir, 'calls'))).includes('connection acme'),
    );
    // A sandbox that is not running: devc-sbx connection fails, and so does the run.
    await Deno.writeTextFile(join(dir, 'connection.code'), '1');
    await Deno.writeTextFile(
      join(dir, 'connection.err'),
      'sandbox "acme" is not running\n',
    );
    await env.prepare().catch(() => {});
    await assertRejects(
      () => env.run({ cmd: ['pwd'] }),
      SbxError,
      'is not running',
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

// ---------------------------------------------------------------------------------------------
// PR review
// ---------------------------------------------------------------------------------------------

const HEAD_AND_CONFIG = (url: string) =>
  'ref: refs/heads/feat\n\0[core]\n\tbare = false\n[remote "origin"]\n\turl = ' +
  url + '\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n';

Deno.test('parsePin: any GitHub repo is pinned with every PR grant (the proxy decides); others say why', () => {
  const ok = parsePin(
    HEAD_AND_CONFIG('https://github.com/acme/api.git'),
    '/workspaces/api',
  );
  assert('line' in ok);
  assertEquals(ok.line.repo, '/workspaces/api');
  assertEquals(ok.line.target, '/workspaces/api');
  assertEquals(ok.line.branch, 'feat');
  assert(ok.line.grants.includes('gh-pr-read'));
  const other = parsePin(
    HEAD_AND_CONFIG('https://github.com/other/api.git'),
    '/workspaces/api',
  );
  // devc web gates no GitHub repo: the sandbox's proxy alone decides.
  assert('line' in other);
  const gitlab = parsePin(
    HEAD_AND_CONFIG('https://gitlab.com/acme/api.git'),
    '/workspaces/api',
  );
  assert('problem' in gitlab && gitlab.problem.includes('not a GitHub remote'));
  const detached = parsePin(`${'a'.repeat(40)}\n\0`, '/w');
  assert('problem' in detached && detached.problem.includes('detached'));
});

Deno.test('sandboxPrBackend: writes the policy and recipe into the sandbox, then runs it there', async () => {
  const builtins = await Deno.makeTempDir();
  await Deno.writeTextFile(
    join(builtins, 'gh-pr-files'),
    '#!/bin/sh\necho hi\n',
  );
  const runs: { x: EnvExec; input?: string }[] = [];
  const limited: EnvExec[] = [];
  const env = {
    pathOf: (folder: string) =>
      Promise.resolve(
        folder === '/Users/me/sbx/acme/mount/api' ? '/workspaces/api' : null,
      ),
    run: (x: EnvExec, input?: Uint8Array): Promise<ExecOutput> => {
      runs.push({
        x,
        ...(input ? { input: new TextDecoder().decode(input) } : {}),
      });
      return Promise.resolve({ code: 0, stdout: new Uint8Array(), stderr: '' });
    },
    runLimited: (x: EnvExec, _l: RunLimits) => {
      limited.push(x);
      if (x.cmd[0] === 'sh') {
        return Promise.resolve({
          kind: 'exit' as const,
          code: 0,
          stdout: HEAD_AND_CONFIG('git@github.com:acme/api.git'),
          stderr: '',
        });
      }
      return Promise.resolve({
        kind: 'exit' as const,
        code: 0,
        stdout: '{"pr":null}',
        stderr: '',
      });
    },
  };
  try {
    const pr = sandboxPrBackend({
      env,
      builtins: () => Promise.resolve(builtins),
    });
    assertEquals(
      await pr.pin('/elsewhere'),
      { problem: 'the repo is not in this sandbox' },
    );
    const pin = await pr.pin('/Users/me/sbx/acme/mount/api');
    assert('target' in pin);
    assertEquals(pin.target, '/workspaces/api');
    const out = await pr.run('gh-pr-files', pin.target, ['--x'], {
      timeoutMs: 1000,
      maxOutput: 1000,
    });
    assertEquals(out, {
      kind: 'exit',
      code: 0,
      stdout: '{"pr":null}',
      stderr: '',
    });
    // The policy, then the recipe, written in the sandbox.
    assertEquals(runs.length, 2);
    const policy = parsePolicy(runs[0].input ?? '');
    assertEquals(policy?.repos[0].target, '/workspaces/api');
    assertEquals(policy?.repos[0].remote, 'git@github.com:acme/api.git');
    assertEquals(runs[1].input, '#!/bin/sh\necho hi\n');
    assertEquals(runs[1].x.cmd.at(-1), 'gh-pr-files');
    const ran = limited.at(-1)!;
    assertEquals(ran.cmd, [
      `${SANDBOX_PR_DIR}/gh-pr-files`,
      '--repo',
      '/workspaces/api',
      '--x',
    ]);
    assertEquals(ran.env?.DEVC_BRIDGE_POLICY_DIR, SANDBOX_PR_DIR);
    // Only PR recipes run.
    const refused = await pr.run('gh-push', pin.target, [], {
      timeoutMs: 1,
      maxOutput: 1,
    });
    assert(refused.kind === 'exit' && refused.code === 2);
  } finally {
    await Deno.remove(builtins, { recursive: true });
  }
});

// ---------------------------------------------------------------------------------------------
// In-environment git, against real repos (run locally in place of `docker exec`)
// ---------------------------------------------------------------------------------------------

/** An environment whose commands run here, as a sandbox's would run in it. */
const localEnv: Pick<Environment, 'runLimited'> = {
  runLimited: (x, limits) =>
    runCapped(x.cmd[0], x.cmd.slice(1), limits, {
      ...(x.cwd ? { cwd: x.cwd } : {}),
      env: {
        ...x.env,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_AUTHOR_NAME: 't',
        GIT_AUTHOR_EMAIL: 't@t',
        GIT_COMMITTER_NAME: 't',
        GIT_COMMITTER_EMAIL: 't@t',
      },
    }),
};

async function git(cwd: string, ...args: string[]): Promise<string> {
  const out = await new Deno.Command('git', {
    args,
    cwd,
    env: {
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@t',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@t',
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

/** A bare remote, a clone tracking `origin/main`, and a second clone to push from. */
async function repos() {
  const root = await Deno.makeTempDir();
  const remote = join(root, 'remote.git');
  const work = join(root, 'work');
  const other = join(root, 'other');
  await git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  await git(root, 'clone', '-q', remote, work);
  await git(work, 'checkout', '-q', '-b', 'main');
  await git(work, 'commit', '-q', '--allow-empty', '-m', 'one');
  await git(work, 'push', '-q', '-u', 'origin', 'main');
  await git(root, 'clone', '-q', remote, other);
  return { root, remote, work, other };
}

Deno.test('parseEnvStatus: upstream counts, gone, no upstream, and a PR branch', () => {
  assertEquals(parseEnvStatus('B main\nU origin\tmain\nC 2\t1\n'), {
    branch: 'main',
    upstream: 'origin/main',
    ahead: 2,
    behind: 1,
    gone: false,
    unfetched: 0,
  });
  assertEquals(parseEnvStatus('B main\nU origin\tmain\n'), {
    branch: 'main',
    upstream: 'origin/main',
    ahead: 0,
    behind: 0,
    gone: true,
    unfetched: 0,
  });
  assertEquals(parseEnvStatus('B feat\nN 3\n'), {
    branch: 'feat',
    upstream: null,
    ahead: 3,
    behind: 0,
    gone: false,
    unfetched: 0,
    pushCreates: true,
  });
  assertEquals(parseEnvStatus('B feat\nO\nN 0\n'), {
    branch: 'feat',
    upstream: null,
    ahead: 0,
    behind: 0,
    gone: false,
    unfetched: 0,
  });
  const pr = parseEnvStatus('B pr-7\nU fork\tfix\nC 0\t2\n');
  assert(pr !== null && 'branch' in pr && pr.foreign === true);
  assertEquals(parseEnvStatus(''), {
    problem: 'git status: unexpected output',
  });
});

Deno.test("in-environment git: status, fetch, pull, history and push by the repo's own git", async () => {
  const { root, work, other } = await repos();
  try {
    assertEquals(await readGitStateInEnv(localEnv, root), null);
    assertEquals(await readGitStateInEnv(localEnv, work), {
      branch: 'main',
      upstream: 'origin/main',
      ahead: 0,
      behind: 0,
      gone: false,
      unfetched: 0,
    });
    // Someone else pushes: a fetch brings it in, and the status is behind.
    await git(other, 'commit', '-q', '--allow-empty', '-m', 'two');
    await git(other, 'push', '-q');
    const fetched = await fetchInEnv(localEnv, work);
    assert(fetched.ok && fetched.updated);
    const behind = await readGitStateInEnv(localEnv, work);
    assert(behind !== null && 'behind' in behind && behind.behind === 1);
    // Reset to PR refuses a branch that tracks origin/<branch>; Pull fast-forwards.
    const reset = await moveInEnv('reset', localEnv, work, work);
    assert(!reset.ok && reset.problem.includes('not a PR branch'));
    const pulled = await moveInEnv('pull', localEnv, work, work);
    assertEquals(pulled, { ok: true, updated: true });
    // A local commit: ahead, in the history's local list, and pushed by Push.
    await git(work, 'commit', '-q', '--allow-empty', '-m', 'three');
    const history = await readCommitHistoryInEnv(localEnv, work);
    assert('local' in history);
    assertEquals(history.local.map((c) => c.subject), ['three']);
    assertEquals(history.localTotal, 1);
    assertEquals(history.compare, 'origin/main');
    assertEquals(history.pushed.map((c) => c.subject), ['two', 'one']);
    assertEquals(await pushInEnv(localEnv, work, 'other'), {
      ok: false,
      problem: 'other is no longer checked out',
    });
    assertEquals(await pushInEnv(localEnv, work, 'main'), {
      ok: true,
      message: 'pushed main to origin',
    });
    const after = await readGitStateInEnv(localEnv, work);
    assert(after !== null && 'ahead' in after && after.ahead === 0);
    // A new branch with no upstream: its commits are ahead, and a push creates it.
    await git(work, 'checkout', '-q', '-b', 'feat');
    await git(work, 'commit', '-q', '--allow-empty', '-m', 'four');
    const feat = await readGitStateInEnv(localEnv, work);
    assertEquals(feat, {
      branch: 'feat',
      upstream: null,
      ahead: 1,
      behind: 0,
      gone: false,
      unfetched: 0,
      pushCreates: true,
    });
    const noUpstream = await fetchInEnv(localEnv, work);
    assert(!noUpstream.ok && noUpstream.problem.includes('no upstream'));
    // The file list: tracked and untracked, ignored left out.
    await Deno.writeTextFile(join(work, 'a.txt'), 'a');
    await Deno.writeTextFile(join(work, '.gitignore'), 'b.txt\n');
    await Deno.writeTextFile(join(work, 'b.txt'), 'b');
    assertEquals(await listEnvRepoFiles(localEnv, work, 10), {
      files: ['.gitignore', 'a.txt'],
      truncated: false,
    });
    assertEquals(await listEnvRepoFiles(localEnv, work, 1), {
      files: ['.gitignore'],
      truncated: true,
    });
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test('FIND_REPOS_SCRIPT: finds repos and worktrees under the roots', async () => {
  const { root, work } = await repos();
  try {
    await git(
      work,
      'worktree',
      'add',
      '-q',
      join(root, 'work.worktrees', 'x'),
      '-b',
      'x',
    );
    const { FIND_REPOS_SCRIPT } = await import('../web/env_sbx.ts');
    const r = await localEnv.runLimited({
      cmd: ['sh', '-c', FIND_REPOS_SCRIPT, 'repos', root, '/nonexistent'],
      cwd: '/',
    }, { timeoutMs: 15_000, maxOutput: 65_536 });
    assert(r.kind === 'exit' && r.code === 0);
    const real = await Deno.realPath(root);
    const repos = parseSandboxRepos(r.stdout, '/home', [bind('/h', real)]);
    assertEquals(
      repos.map((x) => [x.folder, x.worktreeOf]),
      // A bare repo has no `.git`: no workspace to show.
      [
        ['/home', null],
        ['/h/other', null],
        ['/h/work', null],
        ['/h/work.worktrees/x', '/h/work'],
      ],
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});
