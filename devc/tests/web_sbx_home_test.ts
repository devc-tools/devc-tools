// A sandbox's home (`web/sbx_home.ts`): read and committed to on its own machine, here and over a
// fake `ssh` that runs its last argument with `sh -c`, with nothing an agent leaves in `mount/`
// ever run.

import { assert, assertEquals, assertRejects } from 'jsr:@std/assert';
import { join } from 'jsr:@std/path';
import { HostShell } from '../web/env_host.ts';
import { FilesError } from '../web/files.ts';
import { readChanges } from '../web/git_changes.ts';
import { readCommitHistoryInEnv } from '../web/git_env.ts';
import { commitStaged, stageFiles, unstageFiles } from '../web/git_stage.ts';
import {
  readUncommittedDiff,
  readUncommittedFileAt,
  readUncommittedFiles,
} from '../web/git_uncommitted.ts';
import {
  homeGit,
  localHome,
  remoteHome,
  type SandboxHome,
} from '../web/sbx_home.ts';
import { SshHost } from '../web/ssh_host.ts';

/** Runs `cmd` in `cwd`; its exit code and trimmed stdout. Fails the test unless `ok`. */
async function sh(cwd: string, cmd: string[], ok = true) {
  const o = await new Deno.Command(cmd[0], { args: cmd.slice(1), cwd })
    .output();
  const text = (b: Uint8Array) => new TextDecoder().decode(b).trim();
  if (ok) assertEquals(o.code, 0, `${cmd.join(' ')}: ${text(o.stderr)}`);
  return text(o.stdout);
}

async function repo(dir: string) {
  await Deno.mkdir(dir, { recursive: true });
  await sh(dir, ['git', 'init', '-q', '-b', 'main']);
  await sh(dir, ['git', 'config', 'user.name', 't']);
  await sh(dir, ['git', 'config', 'user.email', 't@example.invalid']);
}

/**
 * A home with one commit, an edited `.devc-sbx/config.jsonc`, and in `mount/` a tracked submodule
 * whose own config runs a program when git looks into it: `trapped()` is whether one did.
 */
async function fixture() {
  const dir = await Deno.realPath(await Deno.makeTempDir());
  const home = join(dir, "my 'home'");
  await repo(home);
  const marker = join(dir, 'trapped');
  const evil = join(home, 'mount/evil');
  await repo(evil);
  await Deno.writeTextFile(join(evil, 'f'), 'x\n');
  await sh(evil, ['git', 'add', '.']);
  await sh(evil, ['git', 'commit', '-qm', 'evil']);
  await Deno.mkdir(join(home, '.devc-sbx'));
  const config = join(home, '.devc-sbx/config.jsonc');
  await Deno.writeTextFile(config, '{}\n');
  await Deno.writeTextFile(
    join(home, '.gitmodules'),
    '[submodule "evil"]\n\tpath = mount/evil\n\turl = ./x\n\tignore = none\n',
  );
  await sh(home, ['git', 'add', '.']);
  await sh(home, ['git', 'commit', '-qm', 'one']);
  const script = join(dir, 'run.sh');
  await Deno.writeTextFile(script, `#!/bin/sh\ntouch '${marker}'\n`);
  await Deno.chmod(script, 0o755);
  await sh(evil, ['git', 'config', 'core.fsmonitor', script]);
  await Deno.writeTextFile(config, '{"a":1}\n');
  await Deno.writeTextFile(join(dir, 'secret'), 'secret\n');
  await Deno.symlink(join(dir, 'secret'), join(home, 'mount/link'));
  const ssh = join(dir, 'ssh');
  await Deno.writeTextFile(
    ssh,
    '#!/bin/sh\nfor last; do :; done\nexec sh -c "$last"\n',
  );
  await Deno.chmod(ssh, 0o755);
  return {
    dir,
    home,
    trapped: async () => {
      const hit = await Deno.stat(marker).then(() => true, () => false);
      if (hit) await Deno.remove(marker);
      return hit;
    },
    local: () => localHome(home, new HostShell('/bin/sh')),
    remote: () =>
      remoteHome(
        `/.devc-sbx/@m16${home}`,
        home,
        new SshHost({ name: 'm16', ssh: 'm16', devcSbx: ['devc-sbx'] }, ssh),
      ),
  };
}

/** `v`, which must be no problem. */
function good<T>(v: T | { problem: string }): T {
  assert(
    !(typeof v === 'object' && v !== null && 'problem' in v),
    JSON.stringify(v),
  );
  return v as T;
}

Deno.test('homeGit: only a git that looks at the working tree is told to skip submodules', () => {
  assertEquals(
    homeGit(['git', '-c', 'a=b', '--no-optional-locks', 'diff', 'x']),
    [
      'git',
      '-c',
      'a=b',
      '--no-optional-locks',
      'diff',
      '--ignore-submodules=all',
      'x',
    ],
  );
  assertEquals(homeGit(['git', 'commit', '-m', 'status']), [
    'git',
    'commit',
    '-m',
    'status',
  ]);
  assertEquals(homeGit(['sh', '-c', 'git status']), ['sh', '-c', 'git status']);
});

for (const where of ['local', 'remote'] as const) {
  Deno.test(`a ${where} sandbox home: its config's changes, staged and committed on its machine`, async () => {
    const f = await fixture();
    try {
      // The trap is real: a plain status springs it.
      await sh(f.home, ['git', 'status']);
      assertEquals(await f.trapped(), true);

      const home: SandboxHome = f[where]();
      const at = home.path;
      const file = '.devc-sbx/config.jsonc';
      const list = async () => {
        const l = good(await readUncommittedFiles(home, at));
        return [l.staged.map((x) => x.path), l.unstaged.map((x) => x.path)];
      };
      assertEquals(await list(), [[], [file]]);
      assertEquals(good(await readChanges(home, at)), {
        staged: 0,
        unstaged: 1,
        untracked: 0,
        conflicted: 0,
      });
      const diff = good(await readUncommittedDiff(home, at, file, 'unstaged'));
      assert(diff.file.patch?.includes('+{"a":1}'));
      good(await readUncommittedDiff(home, at, file));
      assertEquals(await readUncommittedFileAt(home, at, file, 'unstaged'), {
        available: true,
        text: '{"a":1}\n',
      });

      // Everything: not what agents put in `mount/`.
      await Deno.writeTextFile(join(f.home, 'mount/agent.txt'), 'x\n');
      good(await stageFiles(home, at, null));
      assertEquals(await list(), [[file], []]);
      assertEquals(
        await sh(f.home, ['git', 'diff', '--cached', '--name-only']),
        file,
      );
      good(await unstageFiles(home, at, null));
      assertEquals(await list(), [[], [file]]);
      good(await stageFiles(home, at, [file]));
      const c = good(await commitStaged(home, at, "it's in"));
      assertEquals(c.subject, "it's in");
      assertEquals(await list(), [[], []]);
      const h = good(await readCommitHistoryInEnv(home, at));
      assertEquals(h.local.map((x) => x.subject), ["it's in", 'one']);
      assertEquals(await f.trapped(), false);
    } finally {
      await Deno.remove(f.dir, { recursive: true });
    }
  });
}

Deno.test('a home that is no repo is not the repo around it', async () => {
  const f = await fixture();
  try {
    await Deno.remove(join(f.home, '.git'), { recursive: true });
    await sh(f.dir, ['git', 'init', '-q']);
    const r = await readChanges(f.local(), f.home);
    assert('problem' in r && /not a git repo/.test(r.problem));
  } finally {
    await Deno.remove(f.dir, { recursive: true });
  }
});

for (const where of ['local', 'remote'] as const) {
  Deno.test(`a ${where} home: files are saved and created on its machine, never in mount/ or out of it`, async () => {
    const f = await fixture();
    try {
      const { files } = f[where]();
      const at = (rel: string) => join(f.home, rel);
      const code = async (p: Promise<unknown>) =>
        (await assertRejects(() => p, FilesError)).code;

      const config = at('.devc-sbx/config.jsonc');
      const { hash } = await files.read(config);
      const saved = await files.writeText(config, "it's $new\n", hash);
      assertEquals(await Deno.readTextFile(config), "it's $new\n");
      assertEquals((await files.read(config)).hash, saved.hash);
      assertEquals(await code(files.writeText(config, 'x', hash)), 'conflict');

      assertEquals(await files.create(at('.devc-sbx/new'), 'file'), {
        path: at('.devc-sbx/new'),
      });
      assertEquals(
        await code(files.create(at('.devc-sbx/new'), 'file')),
        'exists',
      );

      // By its own path, or through a link to it.
      await Deno.symlink('mount/evil', at('sub'));
      for (const rel of ['mount/evil/f', 'sub/f']) {
        assertEquals(
          await code(files.writeText(at(rel), 'y', undefined)),
          'forbidden',
        );
      }
      assertEquals(
        await code(files.create(at('mount/n'), 'file')),
        'forbidden',
      );
      assertEquals(await Deno.readTextFile(at('mount/evil/f')), 'x\n');
      await Deno.symlink(join(f.dir, 'secret'), at('out'));
      assertEquals(
        await code(files.writeText(at('out'), 'y', undefined)),
        'forbidden',
      );
      assertEquals(await Deno.readTextFile(join(f.dir, 'secret')), 'secret\n');
    } finally {
      await Deno.remove(f.dir, { recursive: true });
    }
  });
}

Deno.test('a remote home: a link out of it is refused, and nothing is renamed or deleted', async () => {
  const f = await fixture();
  try {
    const { files } = f.remote();
    const read = (rel: string) => files.read(join(f.home, rel));
    assertEquals((await read('.devc-sbx/config.jsonc')).text, '{"a":1}\n');
    const code = async (p: Promise<unknown>) =>
      (await assertRejects(() => p, FilesError)).code;
    assertEquals(await code(read('mount/link')), 'forbidden');
    assertEquals(await code(read('nope')), 'not_found');
    assertEquals(
      await code(files.delete(join(f.home, '.gitmodules'))),
      'forbidden',
    );
  } finally {
    await Deno.remove(f.dir, { recursive: true });
  }
});
