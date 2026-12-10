import { assertEquals, assertRejects, assertThrows } from '@std/assert';
import {
  checkName,
  listSandboxEntries,
  listSandboxes,
  nameFromFolder,
  NO_SANDBOX_HERE,
  OlderRecordError,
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

Deno.test('the record: written, read back, damaged is exit 1, older exit 2; listSandboxes skips dirs without one', async () => {
  await withTemp(async (home) => {
    assertEquals(await readSandboxRecord(home, 'acme'), null);
    assertEquals(await listSandboxes(home), []);
    await writeSandboxRecord(home, {
      name: 'acme',
      mode: 'host',
      home: '/u/acme',
      folder: '/u/acme/mount',
    });
    await writeSandboxRecord(home, {
      name: 'default',
      mode: 'volume',
      home: '/u/default',
      folder: '/u/default/mount',
    });
    const paths = statePaths(home, 'acme');
    assertEquals(
      JSON.parse(await Deno.readTextFile(paths.record)),
      { name: 'acme', mode: 'host', home: '/u/acme', folder: '/u/acme/mount' },
    );
    assertEquals((await Deno.stat(paths.record)).mode! & 0o777, 0o644);
    assertEquals(await readSandboxRecord(home, 'default'), {
      name: 'default',
      mode: 'volume',
      home: '/u/default',
      folder: '/u/default/mount',
    });
    // An old folder-hash state dir, a dir of a damaged record and an older record: skipped by
    // listSandboxes; listSandboxEntries names the older one.
    await Deno.mkdir(`${home}/.cache/devc-sbx/0123456789ab`, {
      recursive: true,
    });
    await Deno.mkdir(`${home}/.cache/devc-sbx/broken`);
    await Deno.writeTextFile(
      statePaths(home, 'broken').record,
      '{"name":"other","mode":"volume"}',
    );
    await Deno.mkdir(`${home}/.cache/devc-sbx/old`);
    await Deno.writeTextFile(
      statePaths(home, 'old').record,
      '{"name":"old","mode":"bind","folder":"/u/old"}',
    );
    assertEquals((await listSandboxes(home)).map((r) => r.name), [
      'acme',
      'default',
    ]);
    assertEquals(
      (await listSandboxEntries(home)).map((e) =>
        'older' in e ? `${e.name} (older)` : e.name
      ),
      ['acme', 'default', 'old (older)'],
    );
    for (
      const text of [
        'not json',
        '{"name":"broken","mode":"clone"}',
        '{"name":"other","mode":"volume"}',
        '{"name":"broken","mode":"host","home":"/h"}',
        '{"name":"broken","mode":"host","folder":"/h/mount"}',
        '{"name":"broken","mode":"volume","home":"h","folder":"/h/mount"}',
      ]
    ) {
      await Deno.writeTextFile(statePaths(home, 'broken').record, text);
      const err = await assertRejects(
        () => readSandboxRecord(home, 'broken'),
        SandboxError,
      );
      assertEquals(err.code, 1, text);
      assertEquals(
        err.message,
        `the sandbox's state is missing or damaged; run "devc-sbx build"`,
      );
    }
    for (
      const text of [
        '{"name":"broken","mode":"bind","folder":"/u/b"}',
        '{"name":"broken","mode":"volume"}',
      ]
    ) {
      await Deno.writeTextFile(statePaths(home, 'broken').record, text);
      const err = await assertRejects(
        () => readSandboxRecord(home, 'broken'),
        OlderRecordError,
      );
      assertEquals(err.code, 2);
      assertEquals(
        err.message,
        'sandbox "broken" was made by an older devc-sbx; "devc-sbx rm broken" removes it',
      );
    }
  });
});

Deno.test('resolveName: explicit; the home holding the cwd (deepest wins); two from one home; else exit 2', async () => {
  await withTemp(async (t) => {
    const home = `${t}/home`;
    const code = `${t}/code`;
    await Deno.mkdir(`${code}/acme/mount/api/src`, { recursive: true });
    await Deno.mkdir(`${t}/elsewhere`);
    const rec = (name: string, h: string) =>
      writeSandboxRecord(home, {
        name,
        mode: 'host',
        home: h,
        folder: `${h}/mount`,
      });
    await rec('code', code);
    await rec('acme', `${code}/acme`);

    assertEquals(
      await resolveName(home, `${t}/elsewhere`, 'scratch'),
      'scratch',
    );
    assertEquals(await resolveName(home, `${code}/acme`, 'x'), 'x');
    assertEquals(await resolveName(home, code), 'code');
    // In a repo inside the home's mount/; nested homes: the deepest.
    assertEquals(await resolveName(home, `${code}/acme/mount/api/src`), 'acme');
    const none = await assertRejects(
      () => resolveName(home, `${t}/elsewhere`),
      SandboxError,
    );
    assertEquals(none.code, 2);
    assertEquals(none.message, NO_SANDBOX_HERE);
    // Through a symlink: the real path.
    await Deno.symlink(`${code}/acme`, `${t}/link`);
    assertEquals(await resolveName(home, `${t}/link/mount`), 'acme');

    await rec('acme-2', `${code}/acme`);
    const err = await assertRejects(
      () => resolveName(home, `${code}/acme/mount/api`),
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
