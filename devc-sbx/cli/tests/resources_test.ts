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
  });
  for (const v of Object.values(n)) assertMatch(v, /^devc-sbx-/);
});

Deno.test('the workspace and herdr-core volumes are one per sandbox', () => {
  assertEquals(workspaceVolumeName('default'), 'devc-sbx-default-workspace');
  assertEquals(herdrVolumeName('acme'), 'devc-sbx-acme-herdr-core');
});

Deno.test('labels carry name, role, mode, profile, and the folder for bind only', () => {
  assertEquals(containerLabels('acme', 'proxy', 'bind', '/f', 'default'), {
    'devc-sbx.name': 'acme',
    'devc-sbx.role': 'proxy',
    'devc-sbx.mode': 'bind',
    'devc-sbx.folder': '/f',
    'devc-sbx.profile': 'default',
  });
  assertEquals(
    containerLabels('default', 'sandbox', 'volume', null, 'default'),
    {
      'devc-sbx.name': 'default',
      'devc-sbx.role': 'sandbox',
      'devc-sbx.mode': 'volume',
      'devc-sbx.profile': 'default',
    },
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
