import { assertEquals } from 'jsr:@std/assert';
import { osc52Text } from '../web/static/lib/osc52.js';

const b64 = (s: string) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(s)));

Deno.test('osc52Text decodes the clipboard target', () => {
  assertEquals(osc52Text(`c;${b64('hello')}`), 'hello');
});

Deno.test('osc52Text decodes UTF-8 and any target list', () => {
  assertEquals(osc52Text(`pc;${b64('héllo ✓\nline 2')}`), 'héllo ✓\nline 2');
  assertEquals(osc52Text(`;${b64('x')}`), 'x');
});

Deno.test('osc52Text sets nothing for a query, a clear or bad data', () => {
  assertEquals(osc52Text('c;?'), null);
  assertEquals(osc52Text('c;'), null);
  assertEquals(osc52Text('c'), null);
  assertEquals(osc52Text('c;not base64!'), null);
  assertEquals(osc52Text(`c;${btoa('\xff\xfe')}`), null);
});
