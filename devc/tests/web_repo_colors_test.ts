import { assertEquals } from 'jsr:@std/assert';
import {
  isRepoColor,
  parseRepoColors,
  REPO_COLORS,
  withRepoColor,
} from '../web/static/lib/repo_colors.js';

Deno.test('isRepoColor takes only the listed colors', () => {
  for (const c of REPO_COLORS) assertEquals(isRepoColor(c), true);
  assertEquals(isRepoColor('magenta'), false);
  assertEquals(isRepoColor(''), false);
  assertEquals(isRepoColor(null), false);
  assertEquals(isRepoColor(3), false);
});

Deno.test('parseRepoColors keeps known colors by card key', () => {
  const text = JSON.stringify({
    'card\n/a\n/a': 'red',
    'card\n/b\n': 'teal',
    'card\n/c\n/c': 'magenta',
    'card\n/d\n/d': 7,
  });
  assertEquals(
    [...parseRepoColors(text)],
    [['card\n/a\n/a', 'red'], ['card\n/b\n', 'teal']],
  );
});

Deno.test('parseRepoColors reads anything else as none', () => {
  for (const text of [null, '', 'not json', '[]', '"red"', 'null']) {
    assertEquals(parseRepoColors(text).size, 0);
  }
});

Deno.test('withRepoColor marks, changes and clears a repo', () => {
  const colors = parseRepoColors(JSON.stringify({ a: 'red', b: 'blue' }));
  assertEquals(
    JSON.parse(withRepoColor(colors, 'c', 'green')),
    { a: 'red', b: 'blue', c: 'green' },
  );
  assertEquals(
    JSON.parse(withRepoColor(colors, 'a', 'pink')),
    { a: 'pink', b: 'blue' },
  );
  assertEquals(JSON.parse(withRepoColor(colors, 'a', null)), { b: 'blue' });
  // The map it was given is left as it was.
  assertEquals(colors.get('a'), 'red');
});
