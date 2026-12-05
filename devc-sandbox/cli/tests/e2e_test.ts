// End to end, against real Docker and GitHub. Skipped unless DEVC_SANDBOX_E2E=1; run on a host
// with Docker and a logged-in `gh`:
//
//   DEVC_SANDBOX_E2E=1 DEVC_SANDBOX_E2E_REPO=<owner>/<repo> deno task test
//
// DEVC_SANDBOX_E2E_REPO must be a repo the logged-in `gh` can push to; the test pushes a branch
// named devc-sandbox-e2e-<random> to it and deletes it again. DEVC_SANDBOX_E2E_UNLISTED (default
// octocat/Hello-World) is a public repo the config does not list. The config is written to a temp
// home; `docker` and `gh` still use the real one.

import { assert, assertEquals, assertStringIncludes } from '@std/assert';
import { defaultDeps, type Deps, down, execCaptured, up } from '../commands.ts';
import { sandboxId } from '../resources.ts';
import { git, makeRepo, withTemp } from './helpers.ts';
import { devcontainerArgv } from '../../../devc/devcontainer_selfexec.ts';
import type { DevcontainerRunner } from '@devc-tools/core/devcontainer.ts';

/**
 * devc's self-exec runner, pointed at main.ts: under `deno test` the main module is this file,
 * so the default runner would re-exec the test instead of the CLI.
 */
const mainRunner: DevcontainerRunner = {
  async run(args) {
    const out = await new Deno.Command(Deno.execPath(), {
      args: devcontainerArgv(args, {
        execPath: Deno.execPath(),
        standalone: false,
        mainModule: new URL('../main.ts', import.meta.url).href,
      }),
      stdout: 'piped',
      stderr: 'inherit',
    }).output();
    return { code: out.code, stdout: new TextDecoder().decode(out.stdout) };
  },
};

const enabled = Deno.env.get('DEVC_SANDBOX_E2E') === '1';
const repo = Deno.env.get('DEVC_SANDBOX_E2E_REPO') ?? '';
const unlisted = Deno.env.get('DEVC_SANDBOX_E2E_UNLISTED') ??
  'octocat/Hello-World';

Deno.test({
  name: 'e2e: up, freezes, clones, pushes, no real token, audit at down',
  ignore: !enabled,
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    assert(repo !== '', 'set DEVC_SANDBOX_E2E_REPO=<owner>/<repo>');
    await withTemp(async (t) => {
      const home = `${t}/home`;
      await Deno.mkdir(`${home}/.config/devc-sandbox`, { recursive: true });
      await Deno.writeTextFile(
        `${home}/.config/devc-sandbox/config.jsonc`,
        JSON.stringify({
          github: {
            repos: {
              [repo]: {
                push: [{ branch: 'devc-sandbox-e2e-*', delete: true }],
              },
            },
          },
          agents: [],
          herdr: false,
        }),
      );
      const folder = `${t}/work`;
      const app = `${folder}/app`;
      await makeRepo(app);
      await git(app, 'remote', 'add', 'origin', `https://github.com/${repo}`);
      await Deno.mkdir(`${folder}/app.worktrees`);
      await git(
        app,
        'worktree',
        'add',
        '-q',
        `${folder}/app.worktrees/wt`,
        '-b',
        'wt',
      );

      const lines: string[] = [];
      const deps: Deps = {
        ...defaultDeps(),
        devcontainer: mainRunner,
        home,
        out: (l) => lines.push(l),
        err: (l) => lines.push(l),
      };
      const sh = (script: string, cwd = app) =>
        execCaptured(deps, folder, [
          'sh',
          '-c',
          `cd "$1" && ${script}`,
          'sh',
          cwd,
        ]);
      const realToken = (await new Deno.Command('gh', {
        args: ['auth', 'token'],
        stdout: 'piped',
      }).output()).stdout;
      const token = new TextDecoder().decode(realToken).trim();
      const rand = crypto.randomUUID().slice(0, 8);

      let downCode = -1;
      assertEquals(await up(deps, folder), 0, lines.join('\n'));
      try {
        // Frozen git metadata.
        for (
          const [what, script] of [
            ['.git/config', 'echo x >> .git/config'],
            ['.git/hooks/pre-push', 'echo x > .git/hooks/pre-push'],
            ['worktree .git', `echo x >> ${folder}/app.worktrees/wt/.git`],
            ['worktree commondir', 'echo x >> .git/worktrees/wt/commondir'],
            ['git init at the top', `git init -q ${folder}/new`],
          ]
        ) {
          const r = await sh(script);
          assert(r.code !== 0, `${what} should not be writable`);
        }

        // Clones: allowed works, unlisted is refused by the proxy.
        const ok = await sh(
          `git clone -q https://github.com/${repo} "$DEVC_SANDBOX_CLONES/e2e-${rand}"`,
        );
        assertEquals(ok.code, 0, ok.stderr);
        const no = await sh(
          `git clone -q https://github.com/${unlisted} "$DEVC_SANDBOX_CLONES/no-${rand}"`,
        );
        assert(no.code !== 0);
        assertStringIncludes(no.stderr, 'devc-sandbox:');

        // Pushes: an allowed branch, a refused one, then delete the allowed one.
        await sh(
          'echo e2e > e2e.txt && git add e2e.txt && git -c user.name=e2e -c user.email=e2e@example.com commit -qm e2e',
        );
        const push = await sh(
          `git push -q origin HEAD:devc-sandbox-e2e-${rand}`,
        );
        assertEquals(push.code, 0, push.stderr);
        const refused = await sh(`git push -q origin HEAD:e2e-refused-${rand}`);
        assert(refused.code !== 0);
        assertStringIncludes(refused.stderr, 'devc-sandbox:');
        const del = await sh(`git push -q origin :devc-sandbox-e2e-${rand}`);
        assertEquals(del.code, 0, del.stderr);

        // No real token anywhere docker inspect can see.
        const inspect = await new Deno.Command('docker', {
          args: ['inspect', `devc-sandbox-${await sandboxId(folder)}-sandbox`],
          stdout: 'piped',
        }).output();
        assertEquals(
          new TextDecoder().decode(inspect.stdout).includes(token),
          false,
        );
        const env = await sh('env');
        assertEquals(env.stdout.includes(token), false);

        // A repo made inside a writable repo shows up in the audit at down.
        assertEquals((await sh('git init -q inner')).code, 0);
      } finally {
        downCode = await down(deps, folder);
        await new Deno.Command('docker', {
          args: [
            'volume',
            'rm',
            `devc-sandbox-${await sandboxId(folder)}-clones`,
          ],
        }).output();
      }
      assertEquals(downCode, 4, lines.join('\n'));
      assertStringIncludes(lines.join('\n'), `new .git: ${app}/inner/.git`);
    });
  },
});
