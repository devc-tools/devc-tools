import { assertEquals } from 'jsr:@std/assert';
import {
  buildProjects,
  effectiveEnvironment,
  hostFileIn,
  isProjectRepo,
  projectRefusal,
  repoFileFor,
  repoName,
} from '../web/projects_view.ts';
import type { GitReading } from '../web/git_status.ts';
import type { ChangesReading } from '../web/git_changes.ts';

Deno.test('buildProjects merges the list with running and stopped containers', () => {
  const views = buildProjects(
    [
      { localFolder: '/src/blog' },
      {
        localFolder: '/src/api',
      },
    ],
    ['/src/api', '/src/web'],
    ['/src/old', '/src/api'],
    new Set(['/src/blog']),
  );
  assertEquals(views.map(({ repos: _, ...v }) => v), [
    {
      localFolder: '/src/api',
      name: 'api',
      container: 'running',
      starting: false,
      environment: 'container',
      reposLoaded: true,
    },
    {
      localFolder: '/src/blog',
      name: 'blog',
      container: 'missing',
      starting: true,
      environment: 'container',
      reposLoaded: true,
    },
    {
      localFolder: '/src/old',
      name: 'old',
      container: 'stopped',
      starting: false,
      environment: 'container',
      reposLoaded: true,
    },
    {
      localFolder: '/src/web',
      name: 'web',
      container: 'running',
      starting: false,
      environment: 'container',
      reposLoaded: true,
    },
  ]);
});

Deno.test('buildProjects says which projects still have their repos to read', () => {
  const views = buildProjects(
    [{ localFolder: '/src/api' }, { localFolder: '/src/blog' }],
    ['/src/api'],
    [],
    new Set(),
    new Map(),
    new Map(),
    undefined,
    new Map(),
    new Map(),
    (folder) => folder === '/src/api',
  );
  assertEquals(
    views.map((v) => [v.localFolder, v.reposLoaded, v.repos.length]),
    [['/src/api', false, 1], ['/src/blog', true, 1]],
  );
});

Deno.test("buildProjects lists each project's repos with their git state", () => {
  const git = {
    branch: 'main',
    upstream: 'origin/main',
    ahead: 2,
    behind: 0,
    gone: false,
    unfetched: 0,
  };
  const [api, blog] = buildProjects(
    [
      { localFolder: '/src/api' },
      { localFolder: '/src/blog' },
    ],
    ['/src/api'],
    [],
    new Set(),
    new Map([['/src/api', [
      {
        folder: '/src/api',
        worktreeOf: null,
        containerFolder: '/workspaces/src/api',
        primaryFolder: null,
      },
      {
        folder: '/tools/lib',
        worktreeOf: null,
        containerFolder: '/src/lib',
        primaryFolder: null,
        worktreesFolder: '/tools/lib.worktrees',
        worktreesProblem: null,
      },
      {
        folder: '/tools/lib.worktrees/x',
        worktreeOf: '/tools/lib',
        containerFolder: '/workspaces/lib.worktrees/x',
        primaryFolder: null,
      },
      {
        folder: '/tools/lib.worktrees/y',
        worktreeOf: '/tools/lib',
        containerFolder: null,
        primaryFolder: null,
      },
    ]]]),
    new Map<string, GitReading>([
      ['/src/api', git],
      ['/tools/lib', null],
      ['/tools/lib.worktrees/y', { problem: 'git fetch: timed out' }],
    ]),
  );
  assertEquals(api.repos, [
    {
      folder: '/src/api',
      worktreeOf: null,
      containerFolder: '/workspaces/src/api',
      primaryFolder: null,
      worktreesFolder: null,
      worktreesProblem: null,
      name: 'src/api',
      git,
    },
    {
      folder: '/tools/lib',
      worktreeOf: null,
      containerFolder: '/src/lib',
      primaryFolder: null,
      worktreesFolder: '/tools/lib.worktrees',
      worktreesProblem: null,
      name: 'lib',
      git: null,
    },
    {
      folder: '/tools/lib.worktrees/x',
      worktreeOf: '/tools/lib',
      containerFolder: '/workspaces/lib.worktrees/x',
      primaryFolder: null,
      worktreesFolder: null,
      worktreesProblem: null,
      name: 'lib.worktrees/x',
    },
    {
      folder: '/tools/lib.worktrees/y',
      worktreeOf: '/tools/lib',
      containerFolder: null,
      primaryFolder: null,
      worktreesFolder: null,
      worktreesProblem: null,
      name: 'y',
      git: null,
      gitProblem: 'git fetch: timed out',
    },
  ]);
  // No container mounts known: just the folder itself, not read yet.
  assertEquals(blog.repos, [
    {
      folder: '/src/blog',
      worktreeOf: null,
      containerFolder: null,
      primaryFolder: null,
      worktreesFolder: null,
      worktreesProblem: null,
      name: 'blog',
    },
  ]);
});

Deno.test('buildProjects orders repos by name, the project folder first', () => {
  const repo = (
    folder: string,
    containerFolder: string | null,
    worktreeOf: string | null = null,
  ) => ({ folder, worktreeOf, containerFolder, primaryFolder: null });
  const [p] = buildProjects(
    [{ localFolder: '/src/zed' }],
    ['/src/zed'],
    [],
    new Set(),
    // As mountedRepos lists them: by folder basename.
    new Map([['/src/zed', [
      repo('/src/zed', '/workspaces/zed'),
      repo('/src/zed.worktrees/b', '/workspaces/zed.worktrees/b', '/src/zed'),
      repo('/h/alpha', '/workspaces/x/alpha'),
      repo('/h/alpha.worktrees/m', '/workspaces/a/m', '/h/alpha'),
      repo('/h/alpha.worktrees/n', '/workspaces/0/n', '/h/alpha'),
      repo('/h/beta', '/workspaces/b/beta'),
      repo('/h/orphan.worktrees/o', '/workspaces/c/o', '/h/orphan'),
    ]]]),
  );
  assertEquals(p.repos.map((r) => r.name), [
    'zed',
    'zed.worktrees/b',
    'b/beta',
    'c/o',
    'x/alpha',
    '0/n',
    'a/m',
  ]);
});

Deno.test('buildProjects sorts same-named folders by path', () => {
  const views = buildProjects(
    [],
    ['/b/app', '/a/app'],
    [],
    new Set(),
  );
  assertEquals(views.map((v) => v.localFolder), ['/a/app', '/b/app']);
});

Deno.test('projectRefusal: with starts off, nothing starts or adds for a page', () => {
  const on = { startsAllowed: true, desktopProjects: true };
  const off = { startsAllowed: false, desktopProjects: true };
  for (const type of ['start_project', 'add_project', 'list_host_dir']) {
    assertEquals(projectRefusal({ type }, 'page', on), null);
    assertEquals(typeof projectRefusal({ type }, 'page', off), 'string');
  }
  for (
    const type of ['stop_project', 'down_project', 'remove_project', 'list_dir']
  ) {
    assertEquals(projectRefusal({ type }, 'page', off), null);
  }
});

Deno.test("isProjectRepo: only a listed project's own repo folders are roots", () => {
  const views = buildProjects(
    [],
    ['/src/api'],
    ['/src/web'],
    new Set(),
    new Map([['/src/api', [
      {
        folder: '/src/api',
        worktreeOf: null,
        containerFolder: null,
        primaryFolder: null,
      },
      {
        folder: '/src/shared-lib',
        worktreeOf: null,
        containerFolder: null,
        primaryFolder: null,
      },
      {
        folder: '/src/api.worktrees/fix',
        worktreeOf: '/src/api',
        containerFolder: null,
        primaryFolder: null,
      },
    ]]]),
  );
  assertEquals(isProjectRepo(views, '/src/api', '/src/api'), true);
  assertEquals(isProjectRepo(views, '/src/api', '/src/shared-lib'), true);
  assertEquals(
    isProjectRepo(views, '/src/api', '/src/api.worktrees/fix'),
    true,
  );
  assertEquals(isProjectRepo(views, '/src/web', '/src/web'), true);
  // Another project's folder, a folder no project has, a project not listed.
  assertEquals(isProjectRepo(views, '/src/api', '/src/web'), false);
  assertEquals(isProjectRepo(views, '/src/web', '/src/shared-lib'), false);
  assertEquals(isProjectRepo(views, '/src/api', '/etc'), false);
  assertEquals(isProjectRepo(views, '/src/nope', '/src/nope'), false);
});

Deno.test('repoFileFor: the innermost repo of that project holding the path', () => {
  const views = buildProjects(
    [],
    ['/src/api'],
    ['/src/web'],
    new Set(),
    new Map([['/src/api', [
      {
        folder: '/src/api',
        worktreeOf: null,
        containerFolder: null,
        primaryFolder: null,
      },
      {
        folder: '/src/shared-lib',
        worktreeOf: null,
        containerFolder: null,
        primaryFolder: null,
      },
      {
        folder: '/src/api/vendor/lib',
        worktreeOf: null,
        containerFolder: null,
        primaryFolder: null,
      },
    ]]]),
  );
  assertEquals(repoFileFor(views, '/src/api', '/src/api/src/a.ts'), {
    root: '/src/api',
    path: 'src/a.ts',
  });
  assertEquals(repoFileFor(views, '/src/api', '/src/shared-lib/x.go'), {
    root: '/src/shared-lib',
    path: 'x.go',
  });
  assertEquals(repoFileFor(views, '/src/api', '/src/api/vendor/lib/b.ts'), {
    root: '/src/api/vendor/lib',
    path: 'b.ts',
  });
  assertEquals(repoFileFor(views, '/src/api', '/src/api'), {
    root: '/src/api',
    path: '',
  });
  // A sibling sharing a prefix, another project's repo, a path in no repo.
  assertEquals(repoFileFor(views, '/src/api', '/src/api2/a.ts'), null);
  assertEquals(repoFileFor(views, '/src/api', '/src/web/a.ts'), null);
  assertEquals(repoFileFor(views, '/src/api', '/etc/passwd'), null);
});

Deno.test('hostFileIn: the first project whose repos hold a host path', () => {
  const views = buildProjects(
    [{ localFolder: '/src/notes' }],
    ['/src/api'],
    [],
    new Set(),
    new Map([
      ['/src/api', [{
        folder: '/src/api',
        worktreeOf: null,
        containerFolder: null,
        primaryFolder: null,
      }, {
        folder: '/src/shared-lib',
        worktreeOf: null,
        containerFolder: null,
        primaryFolder: null,
      }]],
      ['/src/notes', [{
        folder: '/src/notes',
        worktreeOf: null,
        containerFolder: null,
        primaryFolder: null,
      }]],
    ]),
  );
  // A container project's repo is a host folder too (its bind mount's source).
  assertEquals(hostFileIn(views, '/src/api/src/a.ts'), {
    localFolder: '/src/api',
    root: '/src/api',
    path: 'src/a.ts',
  });
  assertEquals(hostFileIn(views, '/src/shared-lib/x.go'), {
    localFolder: '/src/api',
    root: '/src/shared-lib',
    path: 'x.go',
  });
  assertEquals(hostFileIn(views, '/src/notes/README.md'), {
    localFolder: '/src/notes',
    root: '/src/notes',
    path: 'README.md',
  });
  assertEquals(hostFileIn(views, '/etc/hosts'), null);
  assertEquals(hostFileIn(views, '/src/api2/a.ts'), null);
});

Deno.test('repoName: the path under /workspaces, else the basename', () => {
  const cases: [string, string | null, string][] = [
    ['/h/devc-tools', '/workspaces/tools/devc-tools', 'tools/devc-tools'],
    ['/h/app', '/workspaces/app/', 'app'],
    ['/h/a.worktrees/fix', '/workspaces/a.worktrees/fix', 'a.worktrees/fix'],
    ['/h/ws', '/workspaces', 'ws'],
    ['/h/app', '/src/app', 'app'],
    ['/h/app', null, 'app'],
    ['/', null, '/'],
    ['/h/x', '/workspacesx/y', 'x'],
  ];
  for (const [folder, containerFolder, want] of cases) {
    assertEquals(repoName(folder, containerFolder), want, folder);
  }
});

Deno.test('effectiveEnvironment: a container wins, then the entry, then Docker or the host', () => {
  const both = ['container', 'host'] as const;
  // Rule 1: a devcontainer (running or stopped) carries the folder.
  assertEquals(
    effectiveEnvironment({ environment: 'host' }, true, both),
    'container',
  );
  assertEquals(effectiveEnvironment(undefined, true, ['host']), 'container');
  // Rule 2: the entry's, when this server has that kind.
  assertEquals(
    effectiveEnvironment({ environment: 'host' }, false, both),
    'host',
  );
  assertEquals(
    effectiveEnvironment({ environment: 'container' }, false, both),
    'container',
  );
  assertEquals(
    effectiveEnvironment({ environment: 'host' }, false, ['container']),
    'container',
  );
  // Rule 3: a container when Docker is here, else this machine.
  assertEquals(effectiveEnvironment({}, false, both), 'container');
  assertEquals(effectiveEnvironment(undefined, false, ['host']), 'host');
  assertEquals(
    effectiveEnvironment({ environment: 'container' }, false, ['host']),
    'host',
  );
});

Deno.test('buildProjects says where each project runs: entry host plus a stopped container is container', () => {
  const views = buildProjects(
    [
      {
        localFolder: '/src/h',
        environment: 'host',
      },
      {
        localFolder: '/src/s',
        environment: 'host',
      },
      { localFolder: '/src/n' },
    ],
    ['/src/h'],
    ['/src/s'],
    new Set(),
    new Map(),
    new Map(),
    { containers: new Set(['/src/s']), available: ['container', 'host'] },
  );
  assertEquals(
    views.map((v) => [v.localFolder, v.environment, v.container]),
    [
      ['/src/h', 'host', 'running'],
      ['/src/n', 'container', 'missing'],
      ['/src/s', 'container', 'stopped'],
    ],
  );
});

Deno.test('projectRefusal: set_project_environment is off with --live', () => {
  assertEquals(
    projectRefusal({ type: 'set_project_environment' }, 'page', {
      startsAllowed: true,
      desktopProjects: true,
    }),
    null,
  );
  assertEquals(
    projectRefusal({ type: 'set_project_environment' }, 'page', {
      startsAllowed: false,
      desktopProjects: true,
    }),
    'changing where projects run is off while devc web runs with --live',
  );
});

Deno.test('buildProjects adds each running project repo’s changes to commit, or why there are none', () => {
  const repo = (folder: string) => ({
    folder,
    worktreeOf: null,
    containerFolder: null,
    primaryFolder: null,
  });
  const changes = { staged: 1, unstaged: 0, untracked: 2, conflicted: 0 };
  const [p] = buildProjects(
    [{ localFolder: '/src/app' }],
    ['/src/app'],
    [],
    new Set(),
    new Map([['/src/app', [repo('/src/app'), repo('/src/lib'), repo('/x')]]]),
    new Map(),
    undefined,
    new Map([[
      '/src/app',
      new Map<string, ChangesReading>([
        ['/src/app', changes],
        ['/src/lib', { problem: 'git status: timed out' }],
      ]),
    ]]),
  );
  assertEquals(p.repos.map((r) => [r.changes, r.changesProblem]), [
    [changes, undefined],
    [undefined, 'git status: timed out'],
    // Not read yet: neither field.
    [undefined, undefined],
  ]);
  assertEquals('changes' in p.repos[2], false);
});

Deno.test("buildProjects spreads each repo's push route", () => {
  const repos = (folder: string) => [{
    folder,
    worktreeOf: null,
    containerFolder: null,
    primaryFolder: null,
  }];
  const [a, b, c] = buildProjects(
    [
      { localFolder: '/src/a' },
      { localFolder: '/src/b' },
      { localFolder: '/src/c' },
    ],
    ['/src/a'],
    ['/src/b'],
    new Set(),
    new Map([
      ['/src/a', repos('/src/a')],
      ['/src/b', repos('/src/b')],
      ['/src/c', repos('/src/c')],
    ]),
    new Map(),
    undefined,
    new Map(),
    new Map([
      ['/src/a', { push: 'now' as const }],
      ['/src/b', { pushUnavailable: 'start the container to push' }],
    ]),
  );
  assertEquals(a.repos[0].push, 'now');
  assertEquals('pushUnavailable' in a.repos[0], false);
  assertEquals(b.repos[0].pushUnavailable, 'start the container to push');
  assertEquals('push' in b.repos[0], false);
  assertEquals('push' in c.repos[0] || 'pushUnavailable' in c.repos[0], false);
});

Deno.test("effectiveEnvironment: a sandbox's home runs in its sandbox, when this server has sandboxes", () => {
  const all = ['container', 'sandbox', 'host'] as const;
  assertEquals(effectiveEnvironment({}, false, all, true), 'sandbox');
  assertEquals(
    effectiveEnvironment({ environment: 'host' }, false, all, true),
    'sandbox',
  );
  // A devcontainer still wins; no devc-sbx here, and the home is an ordinary folder.
  assertEquals(effectiveEnvironment({}, true, all, true), 'container');
  assertEquals(
    effectiveEnvironment({}, false, ['container', 'host'], true),
    'container',
  );
  // An entry saying `sandbox` for a folder with no sandbox falls back.
  assertEquals(
    effectiveEnvironment({ environment: 'sandbox' }, false, all),
    'container',
  );
});
