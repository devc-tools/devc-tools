import { assert, assertEquals, assertMatch, assertThrows } from '@std/assert';
import { VERSION } from '../version.ts';
import { COMMAND_HELP, errorText, parseArgs, run, USAGE } from '../main.ts';
import { SandboxError } from '../errors.ts';

Deno.test('commands, --path, NAME and flags', () => {
  assertEquals(parseArgs(['up']), {
    command: 'up',
    flags: new Set<string>(),
    cmd: [],
  });
  assertEquals(parseArgs(['up', '--path', 'dir', '--name', 'acme']), {
    command: 'up',
    path: 'dir',
    name: 'acme',
    flags: new Set<string>(),
    cmd: [],
  });
  assertEquals(parseArgs(['up', '--name=scratch']), {
    command: 'up',
    name: 'scratch',
    flags: new Set<string>(),
    cmd: [],
  });
  assertEquals(parseArgs(['build', '--name', 'x', '--path=dir']), {
    command: 'build',
    path: 'dir',
    name: 'x',
    flags: new Set<string>(),
    cmd: [],
  });
  assertEquals(parseArgs(['down', 'acme']).name, 'acme');
  assertEquals(parseArgs(['status', 'acme']).name, 'acme');
  assertEquals(parseArgs(['clone', 'acme']).name, 'acme');
  assertEquals(parseArgs(['exec', 'acme', '--', 'ls']), {
    command: 'exec',
    name: 'acme',
    flags: new Set<string>(),
    cmd: ['ls'],
  });
  assertEquals(parseArgs(['exec', '--', 'git', '-v']), {
    command: 'exec',
    flags: new Set<string>(),
    cmd: ['git', '-v'],
  });
  assertEquals(parseArgs(['rm', 'd', '--yes']), {
    command: 'rm',
    name: 'd',
    flags: new Set(['--yes']),
    cmd: [],
  });
  assertEquals(parseArgs(['ls']), {
    command: 'ls',
    flags: new Set<string>(),
    cmd: [],
  });
  assertEquals(parseArgs(['policy']), {
    command: 'policy',
    flags: new Set<string>(),
    cmd: [],
  });
  // SERVICE is the positional argument; the sandbox is --name.
  assertEquals(parseArgs(['policy', 'jira', '--name', 'work', '--json']), {
    command: 'policy',
    service: 'jira',
    name: 'work',
    flags: new Set(['--json']),
    cmd: [],
  });
  assertEquals(parseArgs(['policy', '--config']).flags, new Set(['--config']));
  // init: exactly one of --global, --host, --volume; --path with the last two.
  assertEquals(parseArgs(['init', '--global']).flags, new Set(['--global']));
  assertEquals(parseArgs(['init', '--host', '--path', 'p']), {
    command: 'init',
    path: 'p',
    flags: new Set(['--host']),
    cmd: [],
  });
  assertEquals(parseArgs(['init', '--volume']).flags, new Set(['--volume']));
});

Deno.test('init without a choice, or with two, is exit 2 naming them', () => {
  const msg = (argv: string[]) => {
    const err = assertThrows(() => parseArgs(argv), SandboxError);
    assertEquals(err.code, 2);
    return err.message.split('\n')[0];
  };
  assertEquals(
    msg(['init']),
    'init needs --host or --volume (a sandbox home here), or --global (the global config)',
  );
  assertEquals(
    msg(['init', '--path', 'x']),
    'init needs --host or --volume (a sandbox home here), or --global (the global config)',
  );
  assertEquals(
    msg(['init', '--host', '--volume']),
    '--host and --volume cannot be used together',
  );
  assertEquals(
    msg(['init', '--global', '--host']),
    '--global and --host cannot be used together',
  );
  assertEquals(
    msg(['init', '--global', '--path', 'x']),
    '--global and --path cannot be used together',
  );
  assertEquals(
    msg(['up', 'dir']),
    'up takes no PATH; run it in a sandbox home, or use --path',
  );
  assertEquals(
    msg(['build', '.']),
    'build takes no PATH; run it in a sandbox home, or use --path',
  );
});

Deno.test('bad arguments are exit 2; -p/--profile is not taken', () => {
  for (
    const argv of [
      [],
      ['nope'],
      ['up', '-p', 'work'],
      ['up', '--profile', 'work'],
      ['up', 'a'],
      ['up', '--path'],
      ['up', '--host'],
      ['up', '--volume'],
      ['up', '--mount'],
      ['init', '--global=1'],
      ['up', '--max-repos', '10'],
      ['build', '--max-repos=10'],
      ['up', '--name'],
      ['down', '--name', 'x'],
      ['down', 'a', 'b'],
      ['ls', 'x'],
      ['clone', 'a', 'b'],
      ['clone', '--path', 'x'],
      ['ls', '--yes'],
      ['down', '--accept'],
      ['down', '--accept-audit'],
      ['audit'],
      ['audit', 'd', '--accept'],
      ['init', 'x'],
      ['status', '--accept-audit=1'],
      ['reload'],
      ['version', 'x'],
      ['rm', '--accept'],
      ['rm', '--yes=1'],
      ['policy', 'jira', 'github'],
      ['policy', '--yes'],
      ['policy', '--name'],
      ['policy', '--json=1'],
      ['service'],
      ['service', 'jira'],
    ]
  ) {
    const err = assertThrows(() => parseArgs(argv), SandboxError);
    assertEquals(err.code, 2, argv.join(' '));
  }
});

/** `run` with `argv`: what it printed on stdout, the stderr text of a failure, and the exit code. */
async function cli(
  argv: string[],
): Promise<{ out: string[]; err: string; code: number }> {
  const out: string[] = [];
  try {
    const code = await run(argv, undefined, { out: (l) => out.push(l) });
    return { out, err: '', code };
  } catch (e) {
    const { text, code } = errorText(e);
    return { out, err: text, code };
  }
}

/** The surface doc's `devc-sbx --help` block. */
const DOC_HELP =
  `devc-sbx — a sandbox for coding agents; a proxy holds the credentials for the services
they use (GitHub, Jira, Claude) and applies your rules to every request

Usage: devc-sbx <command> [options]

Commands:
  init    --global                    write starter config files to ~/.config/devc-sbx/
  init    (--host | --volume) [--path P]
                                      make the current folder (or P) a sandbox home
  up      [--path P] [--name NAME]
                                      start the home's sandbox, or bring a running one in
                                      line with the config
  build   [--path P] [--name NAME]
                                      rebuild a sandbox (up, replacing a running one)
  clone   [NAME]                      clone the repos in workspace.repos a sandbox lacks
  down    [NAME]                      stop a sandbox (its volumes and state are kept)
  rm      [NAME] [--yes]              remove a sandbox with its volumes and state
  status  [NAME]                      show a sandbox, its workspace and its policy
  ls      [--json]                    list sandboxes
  policy  [SERVICE] [--name NAME] [--config] [--json]
                                      show the rules the proxy enforces (SERVICE: every
                                      group it has, the applied ones marked)
  exec    [NAME] [-- cmd…]            open a shell (or run a command) in a sandbox
  connection [NAME]                   how to reach a running sandbox, as JSON (for programs)
  pull                                get the proxy image this devc-sbx uses
  version                             print the version (also --version)

Options for every command:
  -h, --help                          show the command's help

NAME defaults to the sandbox of the sandbox home holding the current folder.
Run "devc-sbx help <command>" or "devc-sbx <command> --help" for details.

Exit codes: 0 ok, 1 failure, 2 bad arguments, config or folder,
3 Docker or gh missing, not running or not logged in.`;

Deno.test("help: --help, -h and help print the doc's block on stdout", async () => {
  assertEquals(USAGE, DOC_HELP);
  for (const argv of [['--help'], ['-h'], ['help']]) {
    assertEquals(await cli(argv), { out: [DOC_HELP], err: '', code: 0 });
  }
});

Deno.test("help: each command's block with <cmd> --help, -h and help <cmd>; --help wins", async () => {
  assertEquals(
    COMMAND_HELP.down,
    'Usage: devc-sbx down [NAME]\n\nStops a sandbox and removes its containers. Volumes and state are kept;\n"devc-sbx up" starts it again.',
  );
  assertEquals(
    COMMAND_HELP.exec,
    'Usage: devc-sbx exec [NAME] [-- cmd…]\n\nOpens a login shell in a sandbox. With "-- cmd…", runs cmd and exits with its exit code.',
  );
  assertEquals(
    COMMAND_HELP.policy.split('\n').slice(0, 3),
    [
      'Usage: devc-sbx policy [SERVICE] [--name NAME] [--config] [--json]',
      '',
      "Shows the rules the sandbox's proxy enforces, in each API's own terms: per service, the",
    ],
  );
  assertEquals(
    COMMAND_HELP.pull,
    [
      'Usage: devc-sbx pull',
      '',
      'Gets the proxy image this devc-sbx uses, so the next "devc-sbx up" need not: pulls the',
      'released image when it is missing (from a checkout, builds the local one when its',
      'source changed). The installer runs it.',
    ].join('\n'),
  );
  assertEquals(
    COMMAND_HELP.version,
    'Usage: devc-sbx version\n\nPrints the version (also devc-sbx --version).',
  );
  for (
    const cmd of [
      'init',
      'up',
      'build',
      'clone',
      'down',
      'rm',
      'status',
      'ls',
      'policy',
      'exec',
      'connection',
      'pull',
      'version',
    ]
  ) {
    const block = COMMAND_HELP[cmd];
    assertEquals(block.startsWith(`Usage: devc-sbx ${cmd}`), true, cmd);
    for (const argv of [[cmd, '--help'], [cmd, '-h'], ['help', cmd]]) {
      assertEquals(await cli(argv), { out: [block], err: '', code: 0 });
    }
  }
  assertEquals((await cli(['up', '--force', 'a', 'b', '--help'])).out, [
    COMMAND_HELP.up,
  ]);
  // exec's command after "--" is the command's own.
  assertEquals(
    parseArgs(['exec', '--', 'ls', '--help']).cmd,
    ['ls', '--help'],
  );
});

Deno.test('version and --version print the version', async () => {
  for (const argv of [['version'], ['--version']]) {
    const r = await cli(argv);
    assertEquals({ ...r, out: [] }, { out: [], err: '', code: 0 });
    assertEquals(r.out.length, 1);
    // From source: `devc-sbx <VERSION>[+<git describe>] (source)`.
    assert(r.out[0].startsWith(`devc-sbx ${VERSION}`), r.out[0]);
    assertMatch(
      r.out[0].slice(`devc-sbx ${VERSION}`.length),
      /^(\+\S+)? \(source\)$/,
    );
  }
});

Deno.test('usage errors: three lines on stderr, exit 2', async () => {
  const general = [
    'Usage: devc-sbx <command> [options]',
    'Run "devc-sbx --help" for the list of commands.',
  ];
  assertEquals(await cli(['start']), {
    out: [],
    err: ['devc-sbx: unknown command "start"', ...general].join('\n'),
    code: 2,
  });
  assertEquals(
    (await cli(['help', 'start'])).err,
    [
      'devc-sbx: unknown command "start"',
      ...general,
    ].join('\n'),
  );
  assertEquals(await cli([]), {
    out: [],
    err: general.join('\n'),
    code: 2,
  });
  const up = (first: string) =>
    [
      first,
      'Usage: devc-sbx up [--path P] [--name NAME]',
      'Run "devc-sbx up --help" for details.',
    ].join('\n');
  assertEquals(await cli(['up', '--force']), {
    out: [],
    err: up('devc-sbx: unknown option "--force" for up'),
    code: 2,
  });
  assertEquals(
    (await cli(['up', 'a'])).err,
    up('devc-sbx: up takes no PATH; run it in a sandbox home, or use --path'),
  );
  assertEquals(
    (await cli(['up', '--name'])).err,
    up('devc-sbx: --name needs a value'),
  );
  assertEquals(
    (await cli(['rm', '--yes=1'])).err,
    [
      'devc-sbx: --yes takes no value',
      'Usage: devc-sbx rm [NAME] [--yes]',
      'Run "devc-sbx rm --help" for details.',
    ].join('\n'),
  );
  assertEquals(
    (await cli(['ls', 'x'])).err,
    [
      'devc-sbx: unexpected argument "x" for ls',
      'Usage: devc-sbx ls [--json]',
      'Run "devc-sbx ls --help" for details.',
    ].join('\n'),
  );
  assertEquals((await cli(['reload'])).code, 2);
});
