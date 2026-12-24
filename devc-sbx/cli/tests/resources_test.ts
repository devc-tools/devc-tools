import { assertEquals, assertMatch } from '@std/assert';
import {
  containerLabels,
  herdrVolumeName,
  labelArgs,
  resourceNames,
  workspaceVolumeName,
} from '../resources.ts';
import { statePaths } from '../paths.ts';

Deno.test('names are keyed by the sandbox name and never start with devc- alone', () => {
  const n = resourceNames('acme');
  assertEquals(n, {
    network: 'devc-sbx-acme-int',
    proxy: 'devc-sbx-acme-proxy',
    sandbox: 'devc-sbx-acme-sandbox',
    forward: 'devc-sbx-acme-forward',
    hostNetwork: 'devc-sbx-acme-host',
  });
  for (const v of Object.values(n)) assertMatch(v, /^devc-sbx-/);
});

Deno.test('the workspace and herdr-core volumes are one per sandbox', () => {
  assertEquals(workspaceVolumeName('default'), 'devc-sbx-default-workspace');
  assertEquals(herdrVolumeName('acme'), 'devc-sbx-acme-herdr-core');
});

Deno.test('labels carry name, role, mode, folder, profile and home', () => {
  assertEquals(
    containerLabels('acme', 'proxy', 'host', '/h/mount', 'default', '/h'),
    {
      'devc-sbx.name': 'acme',
      'devc-sbx.role': 'proxy',
      'devc-sbx.mode': 'host',
      'devc-sbx.folder': '/h/mount',
      'devc-sbx.profile': 'default',
      'devc-sbx.home': '/h',
    },
  );
  assertEquals(
    containerLabels('v', 'sandbox', 'volume', '/v/mount', 'default', '/v')[
      'devc-sbx.mode'
    ],
    'volume',
  );
  assertEquals(labelArgs({ a: 'b' }), ['--label', 'a=b']);
});

Deno.test('host state lives under ~/.cache/devc-sbx/<name>', () => {
  const p = statePaths('/h', 'acme');
  assertEquals(p.record, '/h/.cache/devc-sbx/acme/sandbox.json');
  assertEquals(p.policy, '/h/.cache/devc-sbx/acme/policy.json');
  assertEquals(p.token, '/h/.cache/devc-sbx/acme/secrets/github-token');
  assertEquals(
    p.devcontainerJson,
    '/h/.cache/devc-sbx/acme/devcontainer/devcontainer.json',
  );
});
