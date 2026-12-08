import { assertEquals, assertRejects, assertThrows } from '@std/assert';
import {
  checkName,
  DEFAULT_NAME,
  listSandboxes,
  nameFromFolder,
  readSandboxRecord,
  resolveName,
  writeSandboxRecord,
} from '../names.ts';
import { hintLines } from '../output.ts';
import { statePaths } from '../paths.ts';
import { SandboxError } from '../errors.ts';
import { withTemp } from './helpers.ts';

function refusal(fn: () => unknown): SandboxError {
  const err = assertThrows(fn, SandboxError);
  assertEquals(err.code, 2);
  return err;
}

Deno.test('checkName: valid names; each refusal with its message', () => {
  for (const ok of ['default', 'acme-2', 'a.b', 'a'.repeat(23), '7z']) {
    assertEquals(checkName(ok), ok);
  }
  assertEquals(
    refusal(() => checkName('my box')).message,
    '--name: "my box" may hold only a-z, 0-9, "." and "-"',
  );
  assertEquals(
    refusal(() => checkName('Acme')).message,
    '--name: "Acme" may hold only a-z, 0-9, "." and "-"',
  );
  assertEquals(
    refusal(() => checkName('-x')).message,
    '--name: "-x" must start with a letter or digit',
  );
  assertEquals(
    refusal(() => checkName('.x')).message,
    '--name: ".x" must start with a letter or digit',
  );
  const long = 'a'.repeat(24);
  assertEquals(
    refusal(() => checkName(long)).message,
    `--name: "${long}" is longer than 23 characters`,
  );
});

Deno.test('nameFromFolder: lowercased, other characters to -, leading ones dropped, cut to 23', () => {
  assertEquals(nameFromFolder('/Users/ana/code/acme'), 'acme');
  assertEquals(nameFromFolder('/x/My Project'), 'my-project');
  assertEquals(nameFromFolder('/x/.dotfiles'), 'dotfiles');
  assertEquals(nameFromFolder('/x/__x__'), 'x--');
  assertEquals(nameFromFolder(`/x/${'b'.repeat(40)}`), 'b'.repeat(23));
  assertEquals(
    refusal(() => nameFromFolder('/x/___')).message,
    'cannot name a sandbox after the folder "___"; pass --name NAME',
  );
});

Deno.test('the record: written, read back, damaged is exit 1; listSandboxes skips dirs without one', async () => {
  await withTemp(async (home) => {
    assertEquals(await readSandboxRecord(home, 'acme'), null);
    assertEquals(await listSandboxes(home), []);
    await writeSandboxRecord(home, {
      name: 'acme',
      mode: 'bind',
      folder: '/u/acme',
    });
    await writeSandboxRecord(home, { name: 'default', mode: 'volume' });
    const paths = statePaths(home, 'acme');
    assertEquals(
      JSON.parse(await Deno.readTextFile(paths.record)),
      { name: 'acme', mode: 'bind', folder: '/u/acme' },
    );
    assertEquals((await Deno.stat(paths.record)).mode! & 0o777, 0o644);
    assertEquals(await readSandboxRecord(home, 'default'), {
      name: 'default',
      mode: 'volume',
    });
    // An old folder-hash state dir, and a dir of a damaged record: skipped.
    await Deno.mkdir(`${home}/.cache/devc-sbx/0123456789ab`, {
      recursive: true,
    });
    await Deno.mkdir(`${home}/.cache/devc-sbx/broken`);
    await Deno.writeTextFile(
      statePaths(home, 'broken').record,
      '{"name":"other","mode":"volume"}',
    );
    assertEquals((await listSandboxes(home)).map((r) => r.name), [
      'acme',
      'default',
    ]);
    for (
      const text of [
        'not json',
        '{"name":"broken","mode":"clone"}',
        '{"name":"other","mode":"volume"}',
        '{"name":"broken","mode":"bind"}',
      ]
    ) {
      await Deno.writeTextFile(statePaths(home, 'broken').record, text);
      const err = await assertRejects(
        () => readSandboxRecord(home, 'broken'),
        SandboxError,
      );
      assertEquals(err.code, 1);
      assertEquals(
        err.message,
        `the sandbox's state is missing or damaged; run "devc-sbx build"`,
      );
    }
  });
});

Deno.test('resolveName: explicit; the bind folder holding the cwd (deepest wins); two on one folder; else default', async () => {
  await withTemp(async (t) => {
    const home = `${t}/home`;
    const code = `${t}/code`;
    await Deno.mkdir(`${code}/acme/api/src`, { recursive: true });
    await Deno.mkdir(`${t}/elsewhere`);
    await writeSandboxRecord(home, {
      name: 'code',
      mode: 'bind',
      folder: code,
    });
    await writeSandboxRecord(home, {
      name: 'acme',
      mode: 'bind',
      folder: `${code}/acme`,
    });
    await writeSandboxRecord(home, { name: 'scratch', mode: 'volume' });

    assertEquals(
      await resolveName(home, `${t}/elsewhere`, 'scratch'),
      'scratch',
    );
    assertEquals(await resolveName(home, `${code}/acme`, 'x'), 'x');
    assertEquals(await resolveName(home, code), 'code');
    // In a repo inside the folder; nested bind folders: the deepest.
    assertEquals(await resolveName(home, `${code}/acme/api/src`), 'acme');
    assertEquals(await resolveName(home, `${t}/elsewhere`), DEFAULT_NAME);
    // Through a symlink: the real path.
    await Deno.symlink(`${code}/acme`, `${t}/link`);
    assertEquals(await resolveName(home, `${t}/link/api`), 'acme');

    await writeSandboxRecord(home, {
      name: 'acme-2',
      mode: 'bind',
      folder: `${code}/acme`,
    });
    const err = await assertRejects(
      () => resolveName(home, `${code}/acme/api`),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertEquals(
      err.message,
      'the current folder is in the sandboxes acme and acme-2; name one (devc-sbx ls lists them)',
    );
    // An explicit name is never ambiguous.
    assertEquals(await resolveName(home, `${code}/acme`, 'acme-2'), 'acme-2');
  });
});

Deno.test('hintLines: the note at column 24; a long command puts it on the next line', () => {
  assertEquals(
    hintLines([
      ['devc-sbx up', 'start one'],
      ['devc-sbx up --name acme', 'start it again'],
    ]),
    [
      '',
      '  devc-sbx up           start one',
      '  devc-sbx up --name acme',
      '                        start it again',
    ],
  );
});
