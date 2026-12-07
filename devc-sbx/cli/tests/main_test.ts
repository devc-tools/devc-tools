import { assertEquals, assertThrows } from '@std/assert';
import { parseArgs } from '../main.ts';
import { SandboxError } from '../errors.ts';

Deno.test('commands, folders and flags', () => {
  assertEquals(parseArgs(['up']), {
    command: 'up',
    flags: new Set<string>(),
    cmd: [],
  });
  assertEquals(parseArgs(['up', 'dir', '--max-repos', '900']), {
    command: 'up',
    folder: 'dir',
    flags: new Set<string>(),
    maxRepos: 900,
    cmd: [],
  });
  assertEquals(parseArgs(['up', '--max-repos=20']).maxRepos, 20);
  assertEquals(
    parseArgs(['down', '--accept-audit']).flags,
    new Set(['--accept-audit']),
  );
  assertEquals(
    parseArgs(['audit', 'd', '--accept']).flags,
    new Set(['--accept']),
  );
  assertEquals(parseArgs(['exec', 'd', '--', 'git', '-v']), {
    command: 'exec',
    folder: 'd',
    flags: new Set<string>(),
    cmd: ['git', '-v'],
  });
  assertEquals(parseArgs(['exec', '--', 'ls']).cmd, ['ls']);
  assertEquals(parseArgs(['rm', 'd', '--yes']), {
    command: 'rm',
    folder: 'd',
    flags: new Set(['--yes']),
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
      ['up', '--max-repos', '0'],
      ['down', '--accept'],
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
