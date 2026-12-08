import { assertEquals, assertThrows } from '@std/assert';
import { parseArgs } from '../main.ts';
import { SandboxError } from '../errors.ts';

Deno.test('commands, PATH, NAME and flags', () => {
  assertEquals(parseArgs(['up']), {
    command: 'up',
    flags: new Set<string>(),
    cmd: [],
  });
  assertEquals(parseArgs(['up', 'dir', '--name', 'acme']), {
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
  assertEquals(parseArgs(['build', '--name', 'x', 'dir']), {
    command: 'build',
    path: 'dir',
    name: 'x',
    flags: new Set<string>(),
    cmd: [],
  });
  assertEquals(parseArgs(['down', 'acme']).name, 'acme');
  assertEquals(parseArgs(['status', 'acme']).name, 'acme');
  assertEquals(parseArgs(['reload', 'acme']).name, 'acme');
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
});

Deno.test('bad arguments are exit 2; -p/--profile is not taken', () => {
  for (
    const argv of [
      [],
      ['nope'],
      ['up', '-p', 'work'],
      ['up', '--profile', 'work'],
      ['up', 'a', 'b'],
      ['up', '--max-repos', '10'],
      ['build', '--max-repos=10'],
      ['up', '--name'],
      ['down', '--name', 'x'],
      ['down', 'a', 'b'],
      ['ls', 'x'],
      ['ls', '--yes'],
      ['down', '--accept'],
      ['down', '--accept-audit'],
      ['audit'],
      ['audit', 'd', '--accept'],
      ['init', 'x'],
      ['status', '--accept-audit=1'],
      ['rm', '--accept'],
      ['rm', '--yes=1'],
    ]
  ) {
    const err = assertThrows(() => parseArgs(argv), SandboxError);
    assertEquals(err.code, 2, argv.join(' '));
  }
});
