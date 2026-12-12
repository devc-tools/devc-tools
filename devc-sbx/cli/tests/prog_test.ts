import { assertEquals } from '@std/assert';
import { DEFAULT_PROG, progName } from '../prog.ts';

Deno.test('progName: the last part of the name it was started under', () => {
  assertEquals(progName('devc-sbx'), 'devc-sbx');
  assertEquals(progName('sbx'), 'sbx');
  assertEquals(progName('./sbx'), 'sbx');
  assertEquals(progName('/home/me/.local/bin/sbx'), 'sbx');
  assertEquals(progName('C:\\bin\\sbx.exe'), 'sbx.exe');
});

Deno.test('progName: devc-sbx when there is no name, or it is Deno itself', () => {
  for (const argv0 of [undefined, '', '/usr/bin/deno', 'deno', 'deno.exe']) {
    assertEquals(progName(argv0), DEFAULT_PROG, String(argv0));
  }
});
