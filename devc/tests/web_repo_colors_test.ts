import { assertEquals } from 'jsr:@std/assert';
import {
  autoMark,
  autoRepoColor,
  isAutoMark,
  isRepoColor,
  markColor,
  NO_REPO_COLOR,
  parseRepoClaims,
  parseRepoColors,
  REPO_COLORS,
  withoutUnclaimedAuto,
  withRepoColor,
  withRepoColors,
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

Deno.test('parseRepoColors keeps a cleared repo as none', () => {
  assertEquals(
    [...parseRepoColors(JSON.stringify({ a: 'none', b: 'red' }))],
    [['a', NO_REPO_COLOR], ['b', 'red']],
  );
});

Deno.test('withRepoColor marks a repo cleared, and withRepoColors several', () => {
  const colors = parseRepoColors(JSON.stringify({ a: 'red', b: 'none' }));
  assertEquals(
    JSON.parse(withRepoColor(colors, 'a', NO_REPO_COLOR)),
    { a: 'none', b: 'none' },
  );
  assertEquals(
    JSON.parse(withRepoColors(colors, [['b', null], ['c', 'teal']])),
    { a: 'red', c: 'teal' },
  );
});

Deno.test('autoRepoColor takes the color fewest repos have, first in menu order', () => {
  assertEquals(autoRepoColor(new Map()), 'red');
  assertEquals(
    autoRepoColor(parseRepoColors(JSON.stringify({ a: 'red', b: 'none' }))),
    'orange',
  );
  const all = Object.fromEntries(REPO_COLORS.map((c) => [c, c]));
  assertEquals(autoRepoColor(parseRepoColors(JSON.stringify(all))), 'red');
  assertEquals(
    autoRepoColor(
      parseRepoColors(JSON.stringify({ ...all, x: 'red', y: 'orange' })),
    ),
    'yellow',
  );
});

Deno.test('parseRepoColors keeps colors Auto gave, apart from chosen ones', () => {
  assertEquals(
    [...parseRepoColors(
      JSON.stringify({ a: 'auto:teal', b: 'auto:magenta', c: 'auto:' }),
    )],
    [['a', 'auto:teal']],
  );
});

Deno.test('markColor reads a chosen color and one Auto gave; none for No color', () => {
  assertEquals(markColor('red'), 'red');
  assertEquals(markColor(autoMark('blue')), 'blue');
  assertEquals(isAutoMark(autoMark('blue')), true);
  assertEquals(isAutoMark('blue'), false);
  assertEquals(markColor(NO_REPO_COLOR), null);
  assertEquals(markColor(null), null);
});

Deno.test('autoRepoColor counts colors Auto gave as used', () => {
  assertEquals(
    autoRepoColor(
      parseRepoColors(JSON.stringify({ a: 'auto:red', b: 'orange' })),
    ),
    'yellow',
  );
});

Deno.test('parseRepoClaims keeps each page’s string keys', () => {
  assertEquals(
    parseRepoClaims(JSON.stringify({ main: ['a', 3, 'b'], w1: 'x', w2: [] })),
    new Map([['main', ['a', 'b']], ['w2', []]]),
  );
  assertEquals(parseRepoClaims('nope'), new Map());
  assertEquals(parseRepoClaims(null), new Map());
  assertEquals(parseRepoClaims('[1]'), new Map());
});

Deno.test('withoutUnclaimedAuto drops only unclaimed Auto colors', () => {
  const colors = new Map(
    [
      ['open', autoMark('red')],
      ['gone', autoMark('blue')],
      ['chosen', 'teal'],
      ['none', NO_REPO_COLOR],
    ] as const,
  );
  assertEquals(
    withoutUnclaimedAuto(new Map(colors), new Set(['open'])),
    [['gone', null]],
  );
  assertEquals(
    withoutUnclaimedAuto(new Map(colors), new Set(['open', 'gone'])),
    [],
  );
});
