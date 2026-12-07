import { assertEquals, assertRejects, assertStringIncludes } from '@std/assert';
import {
  type CredentialHost,
  expandHome,
  readCredential,
} from '../credential.ts';
import { SandboxError } from '../errors.ts';
import { FakeRunner, starts, withTemp } from './helpers.ts';

const KEY = 'services.x.credential';
const SECRET = 'sk_SECRETsecret0123456789';

function host(
  runner = new FakeRunner(),
  vars: Record<string, string> = {},
  home = '/h',
): CredentialHost {
  return { runner, home, env: (n) => vars[n] };
}

async function refused(
  p: Promise<unknown>,
  code: number,
  needle: string,
): Promise<SandboxError> {
  const err = await assertRejects(() => p, SandboxError);
  assertEquals(err.code, code, err.message);
  assertStringIncludes(err.message, KEY);
  assertStringIncludes(err.message, needle);
  assertEquals(err.message.includes(SECRET), false, err.message);
  return err;
}

Deno.test('expandHome expands a leading ~ only', () => {
  assertEquals(expandHome('~', '/h'), '/h');
  assertEquals(expandHome('~/a/b', '/h'), '/h/a/b');
  assertEquals(expandHome('/a/~/b', '/h'), '/a/~/b');
});

Deno.test('env: the variable, trimmed; unset, empty or several words is an error', async () => {
  assertEquals(
    await readCredential(
      { env: 'T' },
      KEY,
      host(undefined, { T: ` ${SECRET}\n` }),
    ),
    SECRET,
  );
  await refused(readCredential({ env: 'T' }, KEY, host()), 3, 'T is not set');
  await refused(
    readCredential({ env: 'T' }, KEY, host(undefined, { T: '  ' })),
    3,
    'T is empty',
  );
  await refused(
    readCredential(
      { env: 'T' },
      KEY,
      host(undefined, { T: `${SECRET} extra` }),
    ),
    3,
    'more than one word',
  );
});

Deno.test('file: ~ expands; 0600 read; missing, empty, too open or several words refused', async () => {
  await withTemp(async (home) => {
    const path = `${home}/tok`;
    await Deno.writeTextFile(path, SECRET + '\n', { mode: 0o600 });
    await Deno.chmod(path, 0o600);
    assertEquals(
      await readCredential({ file: '~/tok' }, KEY, host(undefined, {}, home)),
      SECRET,
    );
    await Deno.chmod(path, 0o400);
    assertEquals(
      await readCredential({ file: path }, KEY, host()),
      SECRET,
    );
    for (const mode of [0o640, 0o604, 0o620, 0o602, 0o644]) {
      await Deno.chmod(path, mode);
      const err = await refused(
        readCredential({ file: path }, KEY, host()),
        2,
        `chmod 600 ${path}`,
      );
      assertStringIncludes(err.message, 'other users');
    }
    await Deno.chmod(path, 0o600);
    await Deno.writeTextFile(path, '\n');
    await refused(readCredential({ file: path }, KEY, host()), 3, 'is empty');
    await Deno.writeTextFile(path, `${SECRET}\nsecond\n`);
    await refused(
      readCredential({ file: path }, KEY, host()),
      3,
      'more than one word',
    );
    await refused(
      readCredential({ file: `${home}/missing` }, KEY, host()),
      3,
      `no file at ${home}/missing`,
    );
    await refused(
      readCredential({ file: home }, KEY, host()),
      2,
      'is not a file',
    );
  });
});

Deno.test('command: argv run without a shell; stdout trimmed; failures name the program', async () => {
  const runner = new FakeRunner().on(starts('pass', 'show'), {
    stdout: SECRET + '\n',
  });
  assertEquals(
    await readCredential(
      { command: ['pass', 'show', 'gh token'] },
      KEY,
      host(runner),
    ),
    SECRET,
  );
  assertEquals(runner.calls, [{ cmd: 'pass', args: ['show', 'gh token'] }]);

  await refused(
    readCredential(
      { command: ['nope'] },
      KEY,
      host(
        new FakeRunner().on(
          starts('nope'),
          new Error('nope not found on PATH — install it'),
        ),
      ),
    ),
    3,
    '"nope" is not installed',
  );
  const failed = await refused(
    readCredential(
      { command: ['pass', 'show'] },
      KEY,
      host(
        new FakeRunner().on(starts('pass'), {
          code: 1,
          stdout: SECRET,
          stderr: 'no such entry\nmore',
        }),
      ),
    ),
    3,
    '"pass" failed (exit code 1)',
  );
  assertStringIncludes(failed.message, 'no such entry');
  await refused(
    readCredential(
      { command: ['pass'] },
      KEY,
      host(new FakeRunner().on(starts('pass'), { stdout: ' \n' })),
    ),
    3,
    'printed nothing',
  );
  await refused(
    readCredential(
      { command: ['pass'] },
      KEY,
      host(new FakeRunner().on(starts('pass'), { stdout: `${SECRET} x\n` })),
    ),
    3,
    'printed more than one word',
  );
});
