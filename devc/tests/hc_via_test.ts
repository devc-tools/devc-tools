// `devc __hc-via`: the herdr-core relay's `--via` command, its docker argv, and its failure lines.

import { assert, assertEquals } from 'jsr:@std/assert@^1';
import {
  hcViaCommand,
  type HcViaDeps,
  hcViaDockerArgv,
  hcViaTail,
  runHcVia,
} from '../hc_via.ts';
import type { ContainerInfo } from '@devc-tools/core/container.ts';
import { COMMAND_HELP, COMMANDS } from '../help.ts';

const INFO: ContainerInfo = {
  containerId: 'abc123',
  remoteUser: 'vscode',
  remoteWorkspaceFolder: '/workspaces/p',
  remoteEnv: { CLAUDE_CONFIG_DIR: '/home/vscode/.claude' },
};

function deps(over: Partial<HcViaDeps> = {}) {
  const errs: string[] = [];
  const ran: string[][] = [];
  const d: HcViaDeps = {
    runningId: () => Promise.resolve('abc123'),
    connection: () => Promise.resolve(INFO),
    docker: (args) => {
      ran.push(args);
      return Promise.resolve(7);
    },
    err: (line) => errs.push(line),
    ...over,
  };
  return { d, errs, ran };
}

Deno.test('hcViaCommand quotes every word; its tail is what a listing matches', () => {
  const cmd = hcViaCommand(
    ['/opt/deno', 'run', '--allow-read', '/x/main.ts'],
    "/Users/me/it's here",
  );
  assertEquals(
    cmd,
    "'/opt/deno' 'run' '--allow-read' '/x/main.ts' __hc-via '/Users/me/it'\\''s here'",
  );
  assert(cmd.endsWith(hcViaTail("/Users/me/it's here")));
});

Deno.test('hcViaDockerArgv: docker exec -i, remoteEnv, user, workspace, sh -c line', () => {
  assertEquals(hcViaDockerArgv(INFO, 'exec herdr-core connect'), [
    'exec',
    '-i',
    '-e',
    'CLAUDE_CONFIG_DIR=/home/vscode/.claude',
    '-u',
    'vscode',
    '-w',
    '/workspaces/p',
    'abc123',
    'sh',
    '-c',
    'exec herdr-core connect',
  ]);
});

Deno.test("runHcVia runs the line and exits with docker's code", async () => {
  const { d, errs, ran } = deps();
  assertEquals(await runHcVia(['/p', 'echo hi'], d), 7);
  assertEquals(ran, [hcViaDockerArgv(INFO, 'echo hi')]);
  assertEquals(errs, []);
});

Deno.test('runHcVia: one stderr line and exit 1 when it cannot reach the container', async () => {
  const stopped = deps({ runningId: () => Promise.resolve(null) });
  assertEquals(await runHcVia(['/p', 'x'], stopped.d), 1);
  assertEquals(stopped.errs, ['devc: /p: container is not running']);
  assertEquals(stopped.ran, []);

  const broken = deps({
    connection: () =>
      Promise.reject(new Error('read-configuration failed\nmore')),
  });
  assertEquals(await runHcVia(['/p', 'x'], broken.d), 1);
  assertEquals(broken.errs, [
    'devc: /p: cannot reach the container: read-configuration failed',
  ]);

  const docker = deps({
    runningId: () => Promise.reject(new Error('docker ps failed')),
  });
  assertEquals(await runHcVia(['/p', 'x'], docker.d), 1);
  assertEquals(docker.errs, ['devc: /p: docker ps failed']);

  const usage = deps();
  assertEquals(await runHcVia(['/p'], usage.d), 2);
  assertEquals(usage.errs.length, 1);
});

Deno.test('__hc-via is hidden from help', () => {
  assert(!JSON.stringify([COMMANDS, COMMAND_HELP]).includes('__hc-via'));
});
