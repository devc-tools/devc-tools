import { assertEquals, assertThrows } from '@std/assert';
import {
  appPortLine,
  appPortsText,
  forwardArgs,
  parseAppPorts,
} from '../ports.ts';

const text = (v: unknown) => appPortsText(parseAppPorts(v, 'f'));

Deno.test('appPort: every form; loopback unless an address is given; sorted, no duplicates', () => {
  assertEquals(text(undefined), '');
  assertEquals(text(null), '');
  assertEquals(text([]), '');
  assertEquals(text(3000), '127.0.0.1:3000:3000');
  assertEquals(text('3000'), '127.0.0.1:3000:3000');
  assertEquals(text('8080:3000'), '127.0.0.1:8080:3000');
  assertEquals(text('0.0.0.0:5184:5184'), '0.0.0.0:5184:5184');
  assertEquals(text('[::1]:3000:80'), '[::1]:3000:80');
  assertEquals(
    text([9000, '3000:3000', 3000, '10.0.0.5:3000:1']),
    '10.0.0.5:3000:1,127.0.0.1:3000:3000,127.0.0.1:9000:9000',
  );
});

Deno.test('appPort: anything else is refused, naming the file and the entry', () => {
  for (
    const bad of [
      0,
      65536,
      1.5,
      '',
      'x',
      '3000-3010',
      '3000/udp',
      ':3000',
      '0:3000',
      '127.0.0.1::3000',
      'localhost:3000:3000',
      '::1:3000:3000',
      '[nope]:3000:3000',
      '1:2:3',
      '1.2.3.4:1:2:3',
      true,
      {},
      [3000],
    ]
  ) {
    assertThrows(
      () => parseAppPorts([bad], '/u/devc.jsonc'),
      Error,
      `/u/devc.jsonc: appPort: ${JSON.stringify(bad)} is not PORT`,
    );
  }
});

Deno.test('appPort: two entries for one port of this machine are refused', () => {
  for (
    const pair of [
      ['3000:1', '3000:2'],
      ['0.0.0.0:3000:1', '127.0.0.1:3000:1'],
      ['[::]:3000:1', 3000],
    ]
  ) {
    assertThrows(() => parseAppPorts(pair, 'f'), Error, 'both need port 3000');
  }
  assertEquals(parseAppPorts(['127.0.0.1:1:1', '10.0.0.1:1:1'], 'f').length, 2);
});

Deno.test('appPort: the forwarder listens on ports of its own; the line notes a reachable address', () => {
  const ports = parseAppPorts([80, '0.0.0.0:5184:5185', '[::1]:9000:9'], 'f');
  assertEquals(forwardArgs(ports), {
    publish: [
      '-p',
      '127.0.0.1:80:20000',
      '-p',
      '0.0.0.0:5184:20001',
      '-p',
      '[::1]:9000:20002',
    ],
    pairs: ['20000:80', '20001:5185', '20002:9'],
  });
  assertEquals(ports.map(appPortLine), [
    'port http://localhost:80 → 80',
    'port http://localhost:5184 → 5185 (all interfaces: other devices on your network can reach it)',
    'port http://[::1]:9000 → 9',
  ]);
});
