// devc-sbx sandboxes on another machine (`web/ssh_host.ts`, `web/env_sbx.ts`'s remote half,
// `sbx_via.ts`): a fake `ssh` runs its last argument with `sh -c`, as sshd's login shell would, so
// the quoting is really exercised; fake `docker` and `devc-sbx` are "on the host".

import { readChanges } from '../web/git_changes.ts';
import { readUncommittedFiles } from '../web/git_uncommitted.ts';
import { parseClientMessage } from '../web/protocol.ts';
import { assert, assertEquals, assertRejects } from 'jsr:@std/assert';
import { join } from 'jsr:@std/path';
import type { SandboxHost } from '@devc-tools/core/config.ts';
import {
  FIND_REPOS_SCRIPT,
  onlyInSandbox,
  parseRemoteFolder,
  remoteDeps,
  remoteEnvironmentId,
  remoteFolder,
  remoteMachineName,
  remoteSbxCli,
  SandboxEnvironment,
  sandboxEnvironmentId,
  sandboxFileOps,
  SandboxSource,
  type SbxListed,
} from '../web/env_sbx.ts';
import type { Environment } from '../web/environment.ts';
import {
  HostUnreachable,
  MAX_COMMANDS,
  sshArgv,
  sshFailure,
  SshHost,
  withoutSshNoise,
} from '../web/ssh_host.ts';
import { machineAction } from '../hc_machines.ts';
import { runSbxVia, sbxViaTail } from '../sbx_via.ts';
import { buildProjects } from '../web/projects_view.ts';

const M16: SandboxHost = {
  name: 'm16',
  ssh: 'me@m16',
  devcSbx: ['devc-sbx'],
};
const ID = 'c'.repeat(64);
const HOME = '/home/me/sbx/acme';

const listed: SbxListed = {
  name: 'acme',
  mode: 'volume',
  home: HOME,
  folder: `${HOME}/mount`,
  state: 'running',
  containerId: ID,
};

/**
 * A fake host in `dir`: `<dir>/ssh` logs its command to `calls` and runs it, unless `down` exists
 * (then it fails as ssh does, with that file's text).
 */
async function fakeHost() {
  const dir = await Deno.makeTempDir();
  const bin = join(dir, 'bin');
  await Deno.mkdir(bin);
  const script = async (path: string, lines: string[]) => {
    await Deno.writeTextFile(path, ['#!/bin/sh', ...lines, ''].join('\n'));
    await Deno.chmod(path, 0o755);
  };
  await script(join(dir, 'ssh'), [
    `d='${dir}'`,
    'for last; do :; done',
    'printf "%s\\n" "$last" >> "$d/calls"',
    'if [ -f "$d/down" ]; then cat "$d/down" >&2; exit 255; fi',
    'PATH="$d/bin:$PATH" exec sh -c "$last"',
  ]);
  await script(join(bin, 'devc-sbx'), [
    `d='${dir}'`,
    'case "$1" in',
    'ls) cat "$d/ls.json" ;;',
    'connection) cat "$d/connection.json" ;;',
    'up) if [ -f "$d/up-lost" ]; then echo building >&2; exit 255; fi; echo "up $3" ;;',
    'exec) shift 3; exec "$@" ;;',
    'esac',
  ]);
  // `events` runs until the test removes `events` (or its stdin watcher kills it); `exec` runs
  // the command itself.
  await script(join(bin, 'docker'), [
    `d='${dir}'`,
    'case "$1" in',
    'events) echo $$ > "$d/events.pid"; exec sleep 60 ;;',
    `inspect) cat "$d/mounts.json" ;;`,
    'esac',
  ]);
  const write = (name: string, value: unknown) =>
    Deno.writeTextFile(join(dir, name), JSON.stringify(value));
  await write('ls.json', { version: 1, sandboxes: [listed] });
  await write('connection.json', {
    version: 1,
    name: 'acme',
    mode: 'volume',
    home: HOME,
    folder: `${HOME}/mount`,
    containerId: ID,
    remoteUser: 'vscode',
    remoteWorkspaceFolder: '/workspaces',
    remoteEnv: {},
  });
  await write('mounts.json', [
    { Type: 'volume', Name: 'v', Source: '/x', Destination: '/workspaces' },
    { Type: 'bind', Source: `${HOME}/mount`, Destination: '/host', RW: true },
    { Type: 'bind', Source: HOME, Destination: '/sbx-home', RW: false },
  ]);
  const host = new SshHost(M16, join(dir, 'ssh'));
  return {
    dir,
    host,
    write,
    calls: () => Deno.readTextFile(join(dir, 'calls')),
    down: (text: string) => Deno.writeTextFile(join(dir, 'down'), text),
    up: () => Deno.remove(join(dir, 'down')),
    source: () =>
      new SandboxSource('default', {
        cli: remoteSbxCli(host),
        deps: remoteDeps(host),
        host,
        hostRetryMs: 20,
      }),
    done: () => Deno.remove(dir, { recursive: true }),
  };
}

/** Hooks that keep what they are told, and wait for a condition. */
function hooksOf(source: SandboxSource) {
  const added: Environment[] = [];
  const removed: string[] = [];
  const states: string[] = [];
  const errors: string[] = [];
  source.start({
    onAdd: (e) => added.push(e),
    onRemove: (id) => removed.push(id),
    onStoppedChange: () => {},
    onError: (m) => errors.push(m),
    onHostStatus: () => states.push(source.status!.state),
  });
  return { added, removed, states, errors };
}

async function until(what: string, f: () => boolean): Promise<void> {
  const end = Date.now() + 60_000;
  while (!f()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

// ---------------------------------------------------------------------------------------------
// ssh
// ---------------------------------------------------------------------------------------------

Deno.test('sshArgv: options, then the host after --, then one remote command', () => {
  const argv = sshArgv(M16, ['docker', 'ps']);
  assertEquals(argv[0], 'ssh');
  assertEquals(argv.slice(-3), ['--', 'me@m16', "'docker' 'ps'"]);
  assert(argv.includes('BatchMode=yes'));
  assert(!argv.some((a) => /StrictHostKeyChecking|UserKnownHosts/.test(a)));
});

Deno.test('sshArgv: words survive the remote shell as they are', async () => {
  const h = await fakeHost();
  try {
    const words = [
      'two words',
      `it's "quoted"`,
      '$HOME `id` $(id) \\ * ~',
      'line one\nline two',
      '',
      '-x',
      'last',
    ];
    const out = await h.host.text(
      ['sh', '-c', 'for a; do printf "%s\\0" "$a"; done', 'sh', ...words],
      10_000,
    );
    assertEquals(out.stdout.split('\0').slice(0, -1), words);
    const fed = await h.host.run(
      ['cat'],
      10_000,
      new TextEncoder().encode('in'),
    );
    assertEquals(new TextDecoder().decode(fed.stdout), 'in');
  } finally {
    await h.done();
  }
});

Deno.test('sshFailure: ssh saying why, or saying nothing, with 255; never another failure', () => {
  assertEquals(
    sshFailure(255, 'ssh: connect to host m16 port 22: Connection refused\r\n'),
    'ssh: connect to host m16 port 22: Connection refused',
  );
  assertEquals(
    sshFailure(255, 'me@m16: Permission denied (publickey,password).'),
    'me@m16: Permission denied (publickey,password).',
  );
  // An open connection that was lost (Step 0).
  assertEquals(sshFailure(255, ''), 'the connection was lost');
  assertEquals(sshFailure(255, 'my own error'), null);
  assertEquals(sshFailure(1, 'ssh: x'), null);
  assertEquals(sshFailure(null, ''), null);
  assertEquals(
    withoutSshNoise(
      'mux_client_request_session: session request failed: Session open refused by peer\n' +
        'ControlSocket /x already exists, disabling multiplexing\nreal\n',
    ),
    'real\n',
  );
});

Deno.test('SshHost: unreachable is an error, a failed command is its result', async () => {
  const h = await fakeHost();
  try {
    let trouble = 0;
    h.host.onTrouble = () => trouble++;
    assertEquals((await h.host.text(['false'], 10_000)).code, 1);
    assertEquals(trouble, 0);
    await h.down('ssh: connect to host m16 port 22: Operation timed out\n');
    const e = await assertRejects(
      () => h.host.text(['true'], 10_000),
      HostUnreachable,
    );
    assert(e.message.startsWith('cannot reach m16: ssh: connect'));
    await assertRejects(
      () => h.host.capped(['true'], { timeoutMs: 10_000, maxOutput: 100 }),
      HostUnreachable,
    );
    assertEquals(trouble, 2);
    // Known to be down: it fails without asking.
    const before = (await h.calls()).length;
    h.host.down = 'gone';
    await assertRejects(
      () => h.host.text(['true'], 10_000),
      HostUnreachable,
      'cannot reach m16: gone',
    );
    assertEquals((await h.calls()).length, before);
  } finally {
    await h.done();
  }
});

Deno.test('SshHost: at most MAX_COMMANDS one-shots at once, all of them run', async () => {
  const h = await fakeHost();
  try {
    const live = join(h.dir, 'live');
    await Deno.mkdir(live);
    const script = 'touch "$1/$$"; ls "$1" | wc -l; sleep 0.1; rm "$1/$$"';
    const outs = await Promise.all(
      Array.from(
        { length: MAX_COMMANDS * 2 },
        () => h.host.text(['sh', '-c', script, 'sh', live], 20_000),
      ),
    );
    const most = Math.max(...outs.map((o) => Number(o.stdout.trim())));
    assertEquals(outs.length, MAX_COMMANDS * 2);
    assert(most > 1 && most <= MAX_COMMANDS, String(most));
  } finally {
    await h.done();
  }
});

// ---------------------------------------------------------------------------------------------
// Names and folders
// ---------------------------------------------------------------------------------------------

Deno.test('remote folders, ids and machines: apart from a local sandbox of the same name', () => {
  const folder = remoteFolder('m16', HOME);
  assertEquals(folder, `/.devc-sbx/@m16${HOME}`);
  assert(onlyInSandbox(folder));
  assertEquals(parseRemoteFolder(folder), { host: 'm16', path: HOME });
  assertEquals(parseRemoteFolder(HOME), null);
  assertEquals(parseRemoteFolder('/.devc-sbx/acme/workspace'), null);

  assertEquals(remoteEnvironmentId('m16', 'acme'), 'sbx-acme@m16');
  assert(remoteEnvironmentId('m16', 'acme') !== sandboxEnvironmentId('acme'));

  const machine = remoteMachineName('m16', 'acme');
  assert(/^sbxr-acme-[0-9a-f]{6}$/.test(machine), machine);
  assert(machine !== remoteMachineName('m17', 'acme'));
  const long = 'a'.repeat(23);
  assertEquals(remoteMachineName('m16', long).length, 32);
  assert(
    remoteMachineName('m16', long) !== remoteMachineName('m16', `${long}b`),
  );
});

Deno.test('a remote sandbox machine is devc web to add; an unrelated one is a conflict', () => {
  const target = {
    name: remoteMachineName('m16', 'acme'),
    tail: sbxViaTail('m16', 'acme'),
  };
  assertEquals(target.tail, " __sbx-via 'm16' 'acme'");
  assertEquals(machineAction([], target, 'discovered').kind, 'add');
  const m = { name: target.name, via: true, state: 'connected' };
  assertEquals(
    machineAction(
      [{ ...m, target: `/x/devc${target.tail}` }],
      target,
      'listing',
    )
      .kind,
    'none',
  );
  assertEquals(
    machineAction([{ ...m, target: 'other' }], target, 'discovered').kind,
    'conflict',
  );
});

Deno.test('buildProjects: a remote sandbox carries its host, before the host has answered too', () => {
  const folder = remoteFolder('m16', HOME);
  const projects = buildProjects(
    [{ localFolder: folder }, { localFolder: '/src/app' }],
    [],
    [],
    new Set(),
    new Map(),
    new Map(),
    {
      containers: new Set(),
      available: ['container', 'sandbox', 'host'],
      sandboxes: { has: (f) => parseRemoteFolder(f) !== null },
    },
  );
  assertEquals(
    projects.map((p) => [p.name, p.environment, p.host]),
    [['acme', 'sandbox', 'm16'], ['app', 'container', undefined]],
  );
});

// ---------------------------------------------------------------------------------------------
// The source
// ---------------------------------------------------------------------------------------------

Deno.test('a remote source: listed over ssh, away and back with nothing removed', async () => {
  const h = await fakeHost();
  const source = h.source();
  try {
    const t = hooksOf(source);
    await until('connected', () => t.states.at(-1) === 'connected');
    const folder = remoteFolder('m16', HOME);
    assertEquals(t.added.map((e) => [e.id, e.localFolder, e.sandboxHost]), [
      ['sbx-acme@m16', folder, 'm16'],
    ]);
    assertEquals(t.added[0].hc, {
      session: 'default',
      machine: remoteMachineName('m16', 'acme'),
      via: sbxViaTail('m16', 'acme'),
    });
    assertEquals(source.homes(), new Set([folder]));
    assertEquals((await t.added[0].mounts()).map((m) => m.source), [
      '/.devc-sbx/@m16/.devc-sbx/acme/workspace',
      `/.devc-sbx/@m16${HOME}/mount`,
      folder,
    ]);
    assertEquals(t.added[0].homePath, '/sbx-home');

    await h.down('ssh: connect to host m16 port 22: No route to host\n');
    await assertRejects(
      () => t.added[0].run({ cmd: ['true'] }),
      HostUnreachable,
    );
    await until('unreachable', () => t.states.at(-1) === 'unreachable');
    assert(source.status!.error!.includes('No route to host'));
    assertEquals(t.removed, []);
    assertEquals(source.homes(), new Set([folder]));
    await assertRejects(
      () => source.stopProject(folder),
      HostUnreachable,
      'cannot reach m16',
    );
    await assertRejects(
      () => source.startProject(folder, () => {}),
      HostUnreachable,
    );

    await h.up();
    await until('connected again', () => t.states.at(-1) === 'connected');
    assertEquals(t.removed, []);
    assertEquals(t.added.length, 1);
    // The synthetic folder means nothing on the host.
    assert(!(await h.calls()).includes('/.devc-sbx/@'));
  } finally {
    source.stop();
    await h.done();
  }
});

Deno.test('a remote source: ending the stream here ends docker events there', async () => {
  const h = await fakeHost();
  const source = h.source();
  try {
    const t = hooksOf(source);
    await until('connected', () => t.states.at(-1) === 'connected');
    let pid = '';
    await until('docker events', () => {
      try {
        pid = Deno.readTextFileSync(join(h.dir, 'events.pid')).trim();
      } catch { /* not yet */ }
      return pid !== '';
    });
    const alive = async () =>
      (await new Deno.Command('kill', {
        args: ['-0', pid],
        stderr: 'null',
      }).output()).success;
    assert(await alive());
    source.stop();
    for (let i = 0; i < 200 && await alive(); i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert(!(await alive()));
  } finally {
    source.stop();
    await h.done();
  }
});

Deno.test('a remote source: an unknown version is one message, until a retry', async () => {
  const h = await fakeHost();
  const source = h.source();
  try {
    await h.write('ls.json', { version: 2, sandboxes: [] });
    const t = hooksOf(source);
    await until('unreachable', () => t.states.at(-1) === 'unreachable');
    assert(source.status!.error!.includes('version 2'));
    await new Promise((r) => setTimeout(r, 200));
    assertEquals(t.errors.length, 1);
    assert(t.errors[0].startsWith('m16: '));
    await h.write('ls.json', { version: 1, sandboxes: [listed] });
    source.retryHost();
    await until('connected', () => t.states.at(-1) === 'connected');
    assertEquals(t.added.length, 1);
  } finally {
    source.stop();
    await h.done();
  }
});

Deno.test('a remote start: the path on the host, and a lost connection is not a failed up', async () => {
  const h = await fakeHost();
  const source = h.source();
  try {
    const t = hooksOf(source);
    await until('connected', () => t.states.at(-1) === 'connected');
    const folder = remoteFolder('m16', HOME);
    const lines: string[] = [];
    await source.startProject(folder, (l) => lines.push(l));
    assert(lines.includes(`up ${HOME}`), lines.join('\n'));
    await Deno.writeTextFile(join(h.dir, 'up-lost'), '');
    await assertRejects(
      () => source.startProject(folder, () => {}),
      Error,
      'lost the connection to m16',
    );
  } finally {
    source.stop();
    await h.done();
  }
});

Deno.test('a remote sandbox: its repos scripts reach the sandbox whole', async () => {
  const h = await fakeHost();
  try {
    const env = new SandboxEnvironment(listed, 'default', {
      cli: remoteSbxCli(h.host),
      ...remoteDeps(h.host),
    }, 'm16');
    await env.envRepos();
    const calls = await h.calls();
    assert(calls.includes(FIND_REPOS_SCRIPT.replaceAll("'", `'\\''`)));
    assert(!calls.includes('/.devc-sbx/@'));
  } finally {
    await h.done();
  }
});

Deno.test('sandboxFileOps: a file keeps its stamp while its host is away', async () => {
  let away: 'lost' | 'silent' | null = null;
  const env = {
    sandboxHost: 'm16',
    runLimited: () =>
      away === 'lost'
        ? Promise.reject(new HostUnreachable('m16', 'gone'))
        : away === 'silent'
        ? Promise.resolve({ kind: 'timeout' } as const)
        : Promise.resolve(
          { kind: 'exit', code: 0, stdout: '5 7\n', stderr: '' } as const,
        ),
    files: {} as Environment['files'],
  };
  const none = () => Promise.reject(new Error('the host was read'));
  const ops = sandboxFileOps(
    {
      resolve: none,
      stat: none,
      hash: none,
      watch: () => {
        throw new Error('the host was watched');
      },
    },
    () => ({ env, path: '/workspaces/app' }),
  );
  const real = (await ops.resolve('/.devc-sbx/@m16/x', 'a.ts'))!;
  const stamp = { mtimeMs: 5000, size: 7 };
  assertEquals(await ops.stat(real), stamp);
  for (const how of ['silent', 'lost'] as const) {
    away = how;
    assertEquals(await ops.stat(real), stamp);
  }
});

// ---------------------------------------------------------------------------------------------
// devc __sbx-via
// ---------------------------------------------------------------------------------------------

Deno.test('runSbxVia: devc-sbx exec on the host, its exit code; 1 and 2 with one line', async () => {
  const ran: string[][] = [];
  const errs: string[] = [];
  const deps = {
    hosts: () => Promise.resolve([{ ...M16, devcSbx: ['/opt/devc-sbx'] }]),
    exec: (argv: string[]) => {
      ran.push(argv);
      return Promise.resolve(7);
    },
    err: (l: string) => errs.push(l),
  };
  assertEquals(await runSbxVia(['m16', 'acme', "echo 'a b'"], deps), 7);
  assertEquals(
    ran[0].at(-1),
    `'/opt/devc-sbx' 'exec' 'acme' '--' 'sh' '-c' 'echo '\\''a b'\\'''`,
  );
  assertEquals(await runSbxVia(['m17', 'acme', 'x'], deps), 1);
  assertEquals(await runSbxVia(['m16', 'acme'], deps), 2);
  assertEquals(errs.length, 2);
  assertEquals(ran.length, 1);
});

Deno.test('parseClientMessage: retry_sandbox_host names a host', () => {
  const msg = { type: 'retry_sandbox_host', host: 'm16' } as const;
  assertEquals(parseClientMessage(JSON.stringify(msg)), { ok: true, msg });
  const bad = parseClientMessage('{"type":"retry_sandbox_host"}');
  assertEquals(bad.ok, false);
});

Deno.test('a sandbox home: the folders its sandbox covers are no deleted files', async () => {
  const dir = await Deno.makeTempDir();
  // As in the sandbox: git runs at the home's path there, here in `dir`.
  const run = async (cmd: string[]) => {
    const o = await new Deno.Command(cmd[0], { args: cmd.slice(1), cwd: dir })
      .output();
    const text = (b: Uint8Array) => new TextDecoder().decode(b);
    return {
      kind: 'exit' as const,
      code: o.code,
      stdout: text(o.stdout),
      stderr: text(o.stderr),
    };
  };
  const env = {
    kind: 'sandbox' as const,
    files: {} as Environment['files'],
    // macOS has no `timeout`: git alone.
    runLimited: ({ cmd }: { cmd: string[] }) =>
      run(cmd.slice(cmd.indexOf('git'))),
  };
  try {
    await Deno.mkdir(join(dir, '.devc-sbx'));
    await Deno.writeTextFile(join(dir, '.devc-sbx/config.jsonc'), '{}\n');
    await Deno.writeTextFile(join(dir, 'devc.jsonc'), '{}\n');
    await run(['git', 'init', '-q']);
    await run(['git', 'add', '.']);
    const id = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid'];
    const c = await run(['git', ...id, 'commit', '-qm', 'one']);
    assertEquals(c.code, 0, c.stderr);
    await Deno.remove(join(dir, '.devc-sbx/config.jsonc'));
    await Deno.writeTextFile(join(dir, 'devc.jsonc'), '{"a":1}\n');

    const at = async (path: string) => {
      const files = await readUncommittedFiles(env, path);
      const changes = await readChanges(env, path);
      assert(!('problem' in files) && !('problem' in changes));
      return [files.unstaged.map((f) => f.path), changes.unstaged];
    };
    assertEquals(await at('/sbx-home'), [['devc.jsonc'], 1]);
    // Any other repo's own deleted file is one.
    assertEquals(await at('/workspaces/x'), [
      ['.devc-sbx/config.jsonc', 'devc.jsonc'],
      2,
    ]);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
