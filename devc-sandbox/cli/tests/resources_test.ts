import { assertEquals, assertMatch } from '@std/assert';
import {
  clonesVolumeName,
  containerLabels,
  labelArgs,
  resourceNames,
  sandboxId,
} from '../resources.ts';
import { statePaths } from '../paths.ts';

Deno.test('the id is the first 12 hex of sha256 of the real path', async () => {
  // sha256("/home/me/code/app")
  const id = await sandboxId('/home/me/code/app');
  assertMatch(id, /^[0-9a-f]{12}$/);
  const digest = new Uint8Array(
    await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode('/home/me/code/app'),
    ),
  );
  assertEquals(
    id,
    Array.from(digest).map((b) => b.toString(16).padStart(2, '0')).join('')
      .slice(0, 12),
  );
  assertEquals(await sandboxId('/home/me/code/app'), id);
  assertEquals(id === await sandboxId('/home/me/code/App'), false);
});

Deno.test('names never start with devc- alone', () => {
  const n = resourceNames('abc123abc123');
  assertEquals(n, {
    network: 'devc-sandbox-abc123abc123-int',
    proxy: 'devc-sandbox-abc123abc123-proxy',
    sandbox: 'devc-sandbox-abc123abc123-sandbox',
  });
  for (const v of Object.values(n)) assertMatch(v, /^devc-sandbox-/);
});

Deno.test('clones volume per config', () => {
  assertEquals(
    clonesVolumeName('per-sandbox', 'abc', 'default'),
    'devc-sandbox-abc-clones',
  );
  assertEquals(
    clonesVolumeName('shared', 'abc', 'default'),
    'devc-sandbox-default-clones',
  );
  assertEquals(clonesVolumeName('mine', 'abc', 'default'), 'mine');
});

Deno.test('labels carry id, role, folder and profile', () => {
  const labels = containerLabels('abc', 'proxy', '/f', 'default');
  assertEquals(labels, {
    'devc-sandbox.id': 'abc',
    'devc-sandbox.role': 'proxy',
    'devc-sandbox.folder': '/f',
    'devc-sandbox.profile': 'default',
  });
  assertEquals(labelArgs({ a: 'b' }), ['--label', 'a=b']);
});

Deno.test('host state lives under ~/.cache/devc-sandbox/<id>', () => {
  const p = statePaths('/h', 'abc');
  assertEquals(p.policy, '/h/.cache/devc-sandbox/abc/policy.json');
  assertEquals(p.token, '/h/.cache/devc-sandbox/abc/secrets/github-token');
  assertEquals(p.audit, '/h/.cache/devc-sandbox/abc/git-audit.json');
  assertEquals(
    p.devcontainerJson,
    '/h/.cache/devc-sandbox/abc/devcontainer/devcontainer.json',
  );
});
