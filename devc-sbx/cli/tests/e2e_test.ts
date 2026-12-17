// End to end, against real Docker and GitHub. Skipped unless DEVC_SBX_E2E=1; run on a host
// with Docker and a logged-in `gh`:
//
//   DEVC_SBX_E2E=1 DEVC_SBX_E2E_REPO=<owner>/<repo> deno task test
//
// DEVC_SBX_E2E_REPO must be a repo the logged-in `gh` can push to; the test pushes a branch
// named devc-sbx-e2e-<random> to it and deletes it again. DEVC_SBX_E2E_UNLISTED (default
// octocat/Hello-World) is a public repo the config does not list: under open egress it can be
// cloned without the credential, and a push to it is refused. The config is written to a temp
// home; `docker` and `gh` still use the real one.
//
// The Jira test needs a real Atlassian API token as well, and runs only when every one of
// DEVC_SBX_E2E_JIRA_TOKEN_FILE (a file holding the token, chmod 600), DEVC_SBX_E2E_JIRA_SITE
// (<name>.atlassian.net), DEVC_SBX_E2E_JIRA_EMAIL and DEVC_SBX_E2E_JIRA_PROJECT (a project key
// the account can read; nothing is created in it) is set.

import { assert, assertEquals, assertStringIncludes } from '@std/assert';
import {
  defaultDeps,
  type Deps,
  down,
  execCaptured,
  rm,
  up,
} from '../commands.ts';
import { PROXY_IMAGE, PROXY_PORT, resourceNames } from '../resources.ts';
import { statePaths } from '../paths.ts';
import { git, makeRepo, withTemp } from './helpers.ts';
import { devcontainerArgv } from '../../../devcontainer-selfexec/devcontainer_selfexec.ts';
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

/** Makes `dir` a sandbox home in `mode` (as `devc-sbx init` does); returns its `mount/`. */
async function homeAt(dir: string, mode: 'host' | 'volume'): Promise<string> {
  await Deno.mkdir(`${dir}/.devc-sbx`, { recursive: true });
  await Deno.writeTextFile(
    `${dir}/.devc-sbx/config.jsonc`,
    JSON.stringify({ workspace: { mode } }),
  );
  await Deno.mkdir(`${dir}/mount`, { recursive: true });
  return `${dir}/mount`;
}

const enabled = Deno.env.get('DEVC_SBX_E2E') === '1';
const repo = Deno.env.get('DEVC_SBX_E2E_REPO') ?? '';
const unlisted = Deno.env.get('DEVC_SBX_E2E_UNLISTED') ??
  'octocat/Hello-World';

Deno.test({
  name:
    'e2e: up, freezes, a writable top (worktree, git init, clone), pushes, no real token; what the agent made lands in the folder',
  ignore: !enabled,
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    assert(repo !== '', 'set DEVC_SBX_E2E_REPO=<owner>/<repo>');
    await withTemp(async (t) => {
      const home = `${t}/home`;
      await Deno.mkdir(`${home}/.config/devc-sbx`, { recursive: true });
      await Deno.writeTextFile(
        `${home}/.config/devc-sbx/config.jsonc`,
        JSON.stringify({
          agents: [],
          // The contract's egress and credential keys, written out at their defaults.
          egress: { public: ['*'], private: [], deny: [] },
          // Host layout: this test's worktree has git's default absolute links.
          workspace: { target: 'host' },
          services: {
            github: {
              credential: { source: { command: ['gh', 'auth', 'token'] } },
              repos: {
                [repo]: {
                  push: [{ branch: 'devc-sbx-e2e-*', delete: true }],
                },
              },
            },
          },
        }),
      );
      const folder = await homeAt(`${t}/work`, 'host');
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

      // A unique name: Docker's resources are this machine's, beside the user's own sandboxes.
      const sbx = `e2e-${crypto.randomUUID().slice(0, 8)}`;
      const lines: string[] = [];
      const deps: Deps = {
        ...defaultDeps(),
        devcontainer: mainRunner,
        home,
        out: (l) => lines.push(l),
        err: (l) => lines.push(l),
      };
      const sh = (script: string, cwd = app) =>
        execCaptured(deps, sbx, [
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
      assertEquals(
        await up(deps, folder, { name: sbx }),
        0,
        lines.join('\n'),
      );
      try {
        // Frozen git metadata.
        for (
          const [what, script] of [
            ['.git/config', 'echo x >> .git/config'],
            ['.git/hooks/pre-push', 'echo x > .git/hooks/pre-push'],
            ['worktree .git', `echo x >> ${folder}/app.worktrees/wt/.git`],
            ['worktree commondir', 'echo x >> .git/worktrees/wt/commondir'],
          ]
        ) {
          const r = await sh(script);
          assert(r.code !== 0, `${what} should not be writable`);
        }

        // The folder's top level is writable: a worktree beside the repo, a new repo.
        const feat = await sh(
          `git worktree add -q ../app.worktrees/feat -b feat-${rand}`,
        );
        assertEquals(feat.code, 0, feat.stderr);
        assertEquals((await sh(`git init -q ${folder}/new`)).code, 0);

        // Clones into the top level: a listed repo works; a public one not listed follows egress
        // (open here), so it clones without the credential, and the proxy refuses a push to it.
        const ok = await sh(
          `git clone -q https://github.com/${repo} ${folder}/e2e-${rand}`,
        );
        assertEquals(ok.code, 0, ok.stderr);
        const anon = await sh(
          `git clone -q https://github.com/${unlisted} ${folder}/anon-${rand}`,
        );
        assertEquals(anon.code, 0, anon.stderr);
        const no = await sh(
          `git push -q origin HEAD:devc-sbx-e2e-${rand}`,
          `${folder}/anon-${rand}`,
        );
        assert(no.code !== 0);
        assertStringIncludes(no.stderr, 'devc-sbx:');

        // Pushes: an allowed branch, a refused one, then delete the allowed one.
        await sh(
          'echo e2e > e2e.txt && git add e2e.txt && git -c user.name=e2e -c user.email=e2e@example.com commit -qm e2e',
        );
        const push = await sh(
          `git push -q origin HEAD:devc-sbx-e2e-${rand}`,
        );
        assertEquals(push.code, 0, push.stderr);
        const refused = await sh(`git push -q origin HEAD:e2e-refused-${rand}`);
        assert(refused.code !== 0);
        assertStringIncludes(refused.stderr, 'devc-sbx:');
        const del = await sh(`git push -q origin :devc-sbx-e2e-${rand}`);
        assertEquals(del.code, 0, del.stderr);

        // No real token anywhere docker inspect can see.
        const inspect = await new Deno.Command('docker', {
          args: ['inspect', `devc-sbx-${sbx}-sandbox`],
          stdout: 'piped',
        }).output();
        assertEquals(
          new TextDecoder().decode(inspect.stdout).includes(token),
          false,
        );
        const env = await sh('env');
        assertEquals(env.stdout.includes(token), false);

        // The proxy is not reachable on the default bridge network it joins for internet
        // access: nothing answers on its bridge address (busybox nc in the proxy image).
        const id = sbx;
        const bridgeIp = new TextDecoder().decode(
          (await new Deno.Command('docker', {
            args: [
              'inspect',
              '--format',
              '{{.NetworkSettings.Networks.bridge.IPAddress}}',
              `devc-sbx-${id}-proxy`,
            ],
            stdout: 'piped',
          }).output()).stdout,
        ).trim();
        assert(bridgeIp !== '', 'the proxy has no bridge address');
        const probe = await new Deno.Command('docker', {
          args: [
            'run',
            '--rm',
            '--network',
            'bridge',
            '--entrypoint',
            'sh',
            PROXY_IMAGE,
            '-c',
            `printf 'GET / HTTP/1.0\\r\\n\\r\\n' | nc -w 3 ${bridgeIp} ${PROXY_PORT}`,
          ],
          stdout: 'piped',
          stderr: 'piped',
        }).output();
        assertEquals(
          new TextDecoder().decode(probe.stdout).includes('HTTP/'),
          false,
          'the proxy answered on the bridge network',
        );

        // A repo made inside a writable repo.
        assertEquals((await sh('git init -q inner')).code, 0);
      } finally {
        downCode = await down(deps, sbx);
        // The herdr-core state volume every sandbox gets: down keeps it.
        await rm(deps, sbx, { yes: true });
      }
      assertEquals(downCode, 0, lines.join('\n'));
      // Bind mode: what the agent made is on this machine (the accepted trade-off).
      for (
        const made of [
          `${app}/inner/.git`,
          `${folder}/new/.git`,
          `${folder}/app.worktrees/feat/.git`,
          `${folder}/e2e-${rand}/.git`,
        ]
      ) {
        await Deno.lstat(made);
      }
    });
  },
});

Deno.test({
  name:
    'e2e: workspace.target "/workspaces" (the default): the folder is /workspaces, nested repos, relative worktree, push',
  ignore: !enabled,
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    assert(repo !== '', 'set DEVC_SBX_E2E_REPO=<owner>/<repo>');
    await withTemp(async (t) => {
      const home = `${t}/home`;
      await Deno.mkdir(`${home}/.config/devc-sbx`, { recursive: true });
      await Deno.writeTextFile(
        `${home}/.config/devc-sbx/config.jsonc`,
        JSON.stringify({
          agents: [],
          // No workspace key: the default target, /workspaces.
          services: {
            github: {
              repos: {
                [repo]: {
                  push: [{ branch: 'devc-sbx-e2e-*', delete: true }],
                },
              },
            },
          },
        }),
      );
      const folder = await homeAt(`${t}/code-sbx`, 'host');
      const app = `${folder}/app`;
      await makeRepo(app);
      // A nested repo: /workspaces/tools/lib.
      await makeRepo(`${folder}/tools/lib`);
      await git(app, 'remote', 'add', 'origin', `https://github.com/${repo}`);
      await Deno.mkdir(`${folder}/app.worktrees`);
      await git(
        app,
        'worktree',
        'add',
        '-q',
        '--relative-paths',
        `${folder}/app.worktrees/wt`,
        '-b',
        'wt',
      );
      const W = '/workspaces';

      // A unique name: Docker's resources are this machine's, beside the user's own sandboxes.
      const sbx = `e2e-${crypto.randomUUID().slice(0, 8)}`;
      const lines: string[] = [];
      const deps: Deps = {
        ...defaultDeps(),
        devcontainer: mainRunner,
        home,
        out: (l) => lines.push(l),
        err: (l) => lines.push(l),
      };
      const sh = (script: string, cwd = `${W}/app`) =>
        execCaptured(deps, sbx, [
          'sh',
          '-c',
          `cd "$1" && ${script}`,
          'sh',
          cwd,
        ]);
      const rand = crypto.randomUUID().slice(0, 8);

      let downCode = -1;
      assertEquals(
        await up(deps, folder, { name: sbx }),
        0,
        lines.join('\n'),
      );
      try {
        assertStringIncludes(lines.join('\n'), `the folder is ${W}`);
        const pwd = await execCaptured(deps, sbx, ['pwd']);
        assertEquals(pwd.stdout.trim(), W);
        // The host path does not exist in the sandbox.
        assert((await sh(`test -e ${folder}`)).code !== 0);
        // The nested repo is at its path in the folder, its config frozen.
        const lib = await sh('git rev-parse --show-toplevel', `${W}/tools/lib`);
        assertEquals(lib.stdout.trim(), `${W}/tools/lib`, lib.stderr);
        assert(
          (await sh('echo x >> .git/config', `${W}/tools/lib`)).code !== 0,
          'tools/lib .git/config should not be writable',
        );

        // Frozen git metadata at the mapped paths.
        for (
          const [what, script] of [
            ['.git/config', 'echo x >> .git/config'],
            ['worktree .git', `echo x >> ${W}/app.worktrees/wt/.git`],
            ['worktree gitdir', 'echo x >> .git/worktrees/wt/gitdir'],
          ]
        ) {
          const r = await sh(script);
          assert(r.code !== 0, `${what} should not be writable`);
        }

        // The relative worktree works in the sandbox: commit and push from it.
        const wt = `${W}/app.worktrees/wt`;
        const list = await sh('git worktree list --porcelain');
        assertEquals(list.code, 0, list.stderr);
        assertStringIncludes(list.stdout, `worktree ${wt}`);
        assertEquals(list.stdout.includes('prunable'), false, list.stdout);
        await sh(
          'echo e2e > e2e.txt && git add e2e.txt && git -c user.name=e2e -c user.email=e2e@example.com commit -qm e2e',
          wt,
        );
        const push = await sh(
          `git push -q origin HEAD:devc-sbx-e2e-${rand}`,
          wt,
        );
        assertEquals(push.code, 0, push.stderr);
        const del = await sh(`git push -q origin :devc-sbx-e2e-${rand}`, wt);
        assertEquals(del.code, 0, del.stderr);
      } finally {
        downCode = await down(deps, sbx);
        // The herdr-core state volume every sandbox gets: down keeps it.
        await rm(deps, sbx, { yes: true });
      }
      assertEquals(downCode, 0, lines.join('\n'));
      // The host's own git still reads the worktree after the sandbox (relative links).
      assertStringIncludes(
        await git(app, 'worktree', 'list'),
        `${folder}/app.worktrees/wt`,
      );
    });
  },
});

Deno.test({
  name:
    "e2e: a volume home's sandbox (up --name): only mount/ mounted, at /host; clone + push inside, down keeps the work, rm removes it",
  ignore: !enabled,
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    assert(repo !== '', 'set DEVC_SBX_E2E_REPO=<owner>/<repo>');
    await withTemp(async (t) => {
      const home = `${t}/home`;
      await Deno.mkdir(`${home}/.config/devc-sbx`, { recursive: true });
      await Deno.writeTextFile(
        `${home}/.config/devc-sbx/config.jsonc`,
        JSON.stringify({
          agents: [],
          services: {
            github: {
              repos: {
                [repo]: {
                  push: [{ branch: 'devc-sbx-e2e-*', delete: true }],
                },
              },
            },
          },
        }),
      );
      // A volume home, the current folder: its sandbox mounts only its empty mount/, at /host.
      const folder = await homeAt(`${t}/vol-sbx`, 'volume');
      const W = '/workspaces';
      // A unique name: Docker's resources are this machine's, beside the user's own sandboxes.
      const sbx = `e2e-${crypto.randomUUID().slice(0, 8)}`;
      const id = sbx;
      const volume = `devc-sbx-${id}-workspace`;

      const lines: string[] = [];
      const deps: Deps = {
        ...defaultDeps(),
        devcontainer: mainRunner,
        home,
        cwd: folder,
        out: (l) => lines.push(l),
        err: (l) => lines.push(l),
      };
      const sh = (script: string, cwd = W) =>
        execCaptured(deps, sbx, [
          'sh',
          '-c',
          `cd "$1" && ${script}`,
          'sh',
          cwd,
        ]);
      const volumeExists = async () =>
        (await new Deno.Command('docker', {
          args: ['volume', 'inspect', volume],
          stdout: 'null',
          stderr: 'null',
        }).output()).code === 0;
      const rand = crypto.randomUUID().slice(0, 8);
      const name = repo.split('/')[1];

      let removed = false;
      assertEquals(
        await up(deps, undefined, { name: sbx }),
        0,
        lines.join('\n'),
      );
      try {
        assertStringIncludes(lines.join('\n'), `volume ${volume} at ${W}`);
        // On a real engine: the volume is the workspace mount and the home's mount/ is at
        // /host, nothing else of it.
        const mounts = JSON.parse(
          new TextDecoder().decode(
            (await new Deno.Command('docker', {
              args: [
                'inspect',
                '--format',
                '{{json .Mounts}}',
                `devc-sbx-${id}-sandbox`,
              ],
              stdout: 'piped',
            }).output()).stdout,
          ),
        ) as Array<
          { Type: string; Name?: string; Source: string; Destination: string }
        >;
        assert(
          mounts.some((m) =>
            m.Type === 'volume' && m.Name === volume && m.Destination === W
          ),
          JSON.stringify(mounts),
        );
        assertEquals(
          mounts.filter((m) => m.Source.startsWith(`${t}/vol-sbx`)).map((
            m,
          ) => [m.Source, m.Destination]),
          [[folder, '/host']],
          JSON.stringify(mounts),
        );

        // Clone, commit and push from inside the volume.
        const clone = await sh(
          `git clone -q https://github.com/${repo} ${W}/${name}`,
        );
        assertEquals(clone.code, 0, clone.stderr);
        await sh(
          'echo e2e > e2e.txt && git add e2e.txt && git -c user.name=e2e -c user.email=e2e@example.com commit -qm e2e',
          `${W}/${name}`,
        );
        const push = await sh(
          `git push -q origin HEAD:devc-sbx-e2e-${rand}`,
          `${W}/${name}`,
        );
        assertEquals(push.code, 0, push.stderr);
        const del = await sh(
          `git push -q origin :devc-sbx-e2e-${rand}`,
          `${W}/${name}`,
        );
        assertEquals(del.code, 0, del.stderr);
        // Nothing landed in the host folder.
        assertEquals([...Deno.readDirSync(folder)], []);

        // down keeps the volume; up again finds the work.
        lines.length = 0;
        assertEquals(await down(deps, sbx), 0, lines.join('\n'));
        assert(await volumeExists(), 'down removed the workspace volume');
        assertEquals(
          await up(deps, undefined, { name: sbx }),
          0,
          lines.join('\n'),
        );
        const kept = await sh('cat e2e.txt', `${W}/${name}`);
        assertEquals(kept.stdout.trim(), 'e2e', kept.stderr);

        // rm removes the containers, the volume and the state.
        assertEquals(await rm(deps, sbx, { yes: true }), 0);
        removed = true;
        assertEquals(await volumeExists(), false);
      } finally {
        if (!removed) await rm(deps, sbx, { yes: true });
      }
    });
  },
});

Deno.test({
  name:
    'e2e: services.claude: a placeholder in the sandbox, swapped only on api.anthropic.com',
  ignore: !enabled,
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    // A fake setup token by default: Anthropic answers 401, which shows the swap reached it.
    // DEVC_SBX_E2E_CLAUDE_TOKEN (a real one) makes the call succeed instead.
    const token = Deno.env.get('DEVC_SBX_E2E_CLAUDE_TOKEN') ??
      'sk-ant-oat01-devcsbxE2EfakeTOKENdevcsbxE2EfakeTOKEN';
    await withTemp(async (t) => {
      const home = `${t}/home`;
      await Deno.mkdir(`${home}/.config/devc-sbx`, { recursive: true });
      const file = `${home}/.config/devc-sbx/claude-token`;
      await Deno.writeTextFile(file, token + '\n', { mode: 0o600 });
      await Deno.chmod(file, 0o600);
      await Deno.writeTextFile(
        `${home}/.config/devc-sbx/config.jsonc`,
        JSON.stringify({
          agents: ['claude'],
          services: {
            github: { repos: {} },
            claude: { credential: { source: { file } } },
          },
        }),
      );
      const folder = await homeAt(`${t}/work`, 'host');
      // A unique name: Docker's resources are this machine's, beside the user's own sandboxes.
      const sbx = `e2e-${crypto.randomUUID().slice(0, 8)}`;
      const lines: string[] = [];
      const deps: Deps = {
        ...defaultDeps(),
        devcontainer: mainRunner,
        home,
        out: (l) => lines.push(l),
        err: (l) => lines.push(l),
      };
      const sh = (script: string) =>
        execCaptured(deps, sbx, ['sh', '-c', script]);
      assertEquals(
        await up(deps, folder, { name: sbx }),
        0,
        lines.join('\n'),
      );
      try {
        const env = await sh('env');
        assertEquals(env.stdout.includes(token), false, 'the token is in env');
        const ph = env.stdout.match(
          /^CLAUDE_CODE_OAUTH_TOKEN=(sk-ant-oat01-DEVCSBX_[0-9A-Za-z]{40})$/m,
        )?.[1];
        assert(ph !== undefined, env.stdout);
        // No login file: the sandbox never sees the real value (never put on its command line).
        const creds = await sh('test -e ~/.claude/.credentials.json');
        assert(creds.code !== 0, 'a .credentials.json exists');

        const status = (extra: string) =>
          sh(
            `curl -s -o /dev/null -w '%{http_code}' ${extra} https://api.anthropic.com/v1/models`,
          );
        // The placeholder as a bearer is swapped: Anthropic answers (200 for a real token,
        // 401 for the fake one), never devc-sbx.
        const swapped = await status(
          `-H "Authorization: Bearer ${ph}" -H "anthropic-beta: oauth-2025-04-20" -H "anthropic-version: 2023-06-01"`,
        );
        assert(['200', '401'].includes(swapped.stdout), swapped.stdout);
        // In another form it is refused by the proxy.
        const mangled = await status(`-H "x-api-key: ${ph}"`);
        assertEquals(mangled.stdout, '403');
      } finally {
        assertEquals(await down(deps, sbx), 0, lines.join('\n'));
        await rm(deps, sbx, { yes: true });
      }
    });
  },
});

const jiraEnv = {
  tokenFile: Deno.env.get('DEVC_SBX_E2E_JIRA_TOKEN_FILE') ?? '',
  site: Deno.env.get('DEVC_SBX_E2E_JIRA_SITE') ?? '',
  email: Deno.env.get('DEVC_SBX_E2E_JIRA_EMAIL') ?? '',
  project: Deno.env.get('DEVC_SBX_E2E_JIRA_PROJECT') ?? '',
};

Deno.test({
  name:
    'e2e: services.jira: acli logged in with a placeholder, reads pass, a write is refused by the proxy',
  ignore: !enabled || Object.values(jiraEnv).some((v) => v === ''),
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    const token = (await Deno.readTextFile(jiraEnv.tokenFile)).trim();
    await withTemp(async (t) => {
      const home = `${t}/home`;
      await Deno.mkdir(`${home}/.config/devc-sbx`, { recursive: true });
      await Deno.writeTextFile(
        `${home}/.config/devc-sbx/config.jsonc`,
        JSON.stringify({
          agents: [],
          services: {
            github: { repos: {} },
            // issue.read only: no write group.
            jira: {
              credential: { source: { file: jiraEnv.tokenFile } },
              site: jiraEnv.site,
              email: jiraEnv.email,
              allow: ['issue.read'],
            },
          },
        }),
      );
      const folder = await homeAt(`${t}/work`, 'host');
      // A unique name: Docker's resources are this machine's, beside the user's own sandboxes.
      const sbx = `e2e-${crypto.randomUUID().slice(0, 8)}`;
      const lines: string[] = [];
      const deps: Deps = {
        ...defaultDeps(),
        devcontainer: mainRunner,
        home,
        out: (l) => lines.push(l),
        err: (l) => lines.push(l),
      };
      const sh = (script: string, ...args: string[]) =>
        execCaptured(deps, sbx, ['sh', '-c', script, 'sh', ...args]);
      assertEquals(
        await up(deps, folder, { name: sbx }),
        0,
        lines.join('\n'),
      );
      try {
        const id = sbx;
        const policy = JSON.parse(
          await Deno.readTextFile(statePaths(home, id).policy),
        );
        const ph = policy.credentials.find((
          c: { service: string },
        ) => c.service === 'jira').placeholder as string;

        const st = await sh('acli jira auth status');
        assertEquals(st.code, 0, st.stdout + st.stderr);
        const search = await sh(
          "acli jira workitem search --jql 'order by created DESC' --limit 1 --json",
        );
        assertEquals(search.code, 0, search.stdout + search.stderr);
        const create = await sh(
          'acli jira workitem create --project "$1" --type Task --summary devc-sbx-e2e',
          jiraEnv.project,
        );
        assert(create.code !== 0, create.stdout + create.stderr);
        const logs = await new Deno.Command('docker', {
          args: ['logs', resourceNames(id).proxy],
          stdout: 'piped',
          stderr: 'piped',
        }).output();
        const log = new TextDecoder().decode(logs.stdout) +
          new TextDecoder().decode(logs.stderr);
        assert(
          log.split('\n').some((l) =>
            l.includes('"op":"jira","method":"POST"') &&
            l.includes('"verdict":"refuse"') &&
            l.includes('is not allowed')
          ),
          log,
        );
        assertEquals(log.includes(token), false, 'the token is in the log');

        // The real token nowhere in the sandbox: its home (read out as a tar, so the token is
        // never handed to the sandbox to grep for) and its environment.
        const homeTar = await sh('tar -C /home/vscode -cf - . 2>/dev/null');
        assertEquals(homeTar.stdout.includes(token), false, 'token in home');
        const env = await sh('env');
        assertEquals(env.stdout.includes(token), false, 'token in env');
        const stored = await sh('cat ~/.config/acli/jira_config.yaml');
        assertStringIncludes(stored.stdout, ph);
      } finally {
        assertEquals(await down(deps, sbx), 0, lines.join('\n'));
        await rm(deps, sbx, { yes: true });
      }
    });
  },
});
