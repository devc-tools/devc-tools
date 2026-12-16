// The `.env` reader `${localEnv:NAME}` in repo keys uses.

import { assertEquals, assertRejects, assertThrows } from '@std/assert';
import { parseEnvText, readEnvFiles } from '../env_files.ts';
import { SandboxError } from '../errors.ts';
import { withTemp } from './helpers.ts';

Deno.test('parseEnvText: comments, blank lines, export, whitespace, quotes, CRLF, last wins', () => {
  const text = [
    '# a comment',
    '',
    '   ',
    '  # indented comment',
    'A=1',
    'export B=two',
    '  export   C  =  spaced value  ',
    'D="double"',
    "E='single'",
    'F="has \'inner\' and \\n kept"',
    'G="unmatched',
    'H=\'mixed"',
    'I="',
    'J=',
    'K=b # c',
    'A=last',
    'exportL=x',
    'export=y',
  ].join('\r\n');
  assertEquals(
    Object.fromEntries(parseEnvText(text, 'f')),
    {
      A: 'last',
      B: 'two',
      C: 'spaced value',
      D: 'double',
      E: 'single',
      F: "has 'inner' and \\n kept",
      G: '"unmatched',
      H: '\'mixed"',
      I: '"',
      J: '',
      K: 'b # c',
      exportL: 'x',
      export: 'y',
    },
  );
  assertEquals(Object.fromEntries(parseEnvText('X=1\nY=2\n', 'f')), {
    X: '1',
    Y: '2',
  });
});

Deno.test('parseEnvText: a bad line is exit 2 naming the file and line, never its text', () => {
  for (const bad of ['secret-token-value', '1A=x', 'A B=x', 'A.B=x', '=x']) {
    const err = assertThrows(
      () => parseEnvText(`A=1\n# c\n${bad}\n`, '~/.config/devc-sbx/.env'),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertEquals(err.message, '~/.config/devc-sbx/.env:3: not NAME=value');
  }
});

Deno.test('readEnvFiles: in order, a later file replacing; a missing file skipped; an unreadable one exit 2', async () => {
  await withTemp(async (home) => {
    const a = `${home}/a.env`;
    const b = `${home}/b.env`;
    await Deno.writeTextFile(a, 'X=from-a\nY=only-a\n');
    await Deno.writeTextFile(b, 'X=from-b\n');
    const vars = await readEnvFiles([a, `${home}/missing.env`, b], home);
    assertEquals(Object.fromEntries(vars), {
      X: { value: 'from-b', file: b },
      Y: { value: 'only-a', file: a },
    });
    assertEquals((await readEnvFiles([`${home}/none`], home)).size, 0);

    await Deno.mkdir(`${home}/dir.env`);
    const err = await assertRejects(
      () => readEnvFiles([`${home}/dir.env`], home),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertEquals(err.message.startsWith('~/dir.env cannot be read'), true);

    await Deno.writeTextFile(b, 'X=1\nnope\n');
    const bad = await assertRejects(
      () => readEnvFiles([a, b], home),
      SandboxError,
    );
    assertEquals(bad.message, '~/b.env:2: not NAME=value');
  });
});
