import { assertEquals } from 'jsr:@std/assert';
import {
  parseDevcontainerPsLine,
  parseEventLine,
  parsePsLine,
} from '../web/containers.ts';

Deno.test('parsePsLine splits id, state and local folder on the first two tabs', () => {
  assertEquals(parsePsLine('abc123\trunning\t/Users/me/src/my app'), {
    id: 'abc123',
    running: true,
    localFolder: '/Users/me/src/my app',
  });
  assertEquals(parsePsLine('abc123\texited\t/src/a\tb'), {
    id: 'abc123',
    running: false,
    localFolder: '/src/a\tb',
  });
  assertEquals(parsePsLine('abc123\tpaused\t/src/a')?.running, false);
  assertEquals(parsePsLine(''), null);
  assertEquals(parsePsLine('no-tab'), null);
  assertEquals(parsePsLine('abc123\t/src/a'), null);
});

Deno.test('parseEventLine reads start, die and destroy, and ignores everything else', () => {
  const line = (Action: string) =>
    JSON.stringify({
      Action,
      Actor: {
        ID: 'f00d',
        Attributes: { 'devcontainer.local_folder': '/src/app' },
      },
    });
  assertEquals(parseEventLine(line('start')), {
    action: 'start',
    id: 'f00d',
    localFolder: '/src/app',
  });
  assertEquals(parseEventLine(line('die'))?.action, 'die');
  assertEquals(parseEventLine(line('destroy'))?.action, 'destroy');
  assertEquals(
    parseEventLine(line('exec_start: sh -lc command -v herdr')),
    null,
  );
  assertEquals(parseEventLine(line('exec_die')), null);
  assertEquals(parseEventLine(line('kill')), null);
  assertEquals(parseEventLine('garbage'), null);
  assertEquals(parseEventLine(JSON.stringify({ Action: 'start' })), null);
});

Deno.test('a devc-sbx container is never a devcontainer, even with a local folder (its home)', () => {
  // listDevcontainers' rows: the devc-sbx role first, empty for a devcontainer.
  assertEquals(parseDevcontainerPsLine('\tabc123\trunning\t/src/app'), {
    id: 'abc123',
    running: true,
    localFolder: '/src/app',
  });
  // Two sandboxes from one home: neither is a devcontainer of the home.
  assertEquals(
    parseDevcontainerPsLine('sandbox\tabc123\trunning\t/sbx/acme'),
    null,
  );
  assertEquals(
    parseDevcontainerPsLine('sandbox\tdef456\trunning\t/sbx/acme'),
    null,
  );
  assertEquals(parseDevcontainerPsLine('abc123\trunning'), null);
  const event = JSON.stringify({
    Action: 'start',
    Actor: {
      ID: 'f00d',
      Attributes: {
        'devcontainer.local_folder': '/sbx/acme',
        'devc-sbx.role': 'sandbox',
      },
    },
  });
  assertEquals(parseEventLine(event), null);
});
