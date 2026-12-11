// A devc container's herdr-core machine (`hc_machines.ts`): C4's decision table case by case, the
// CLI calls that carry it out, and `devc prune`'s plan.

import { assertEquals } from 'jsr:@std/assert@^1';
import type { HcMachine } from '@devc-tools/core/hc.ts';
import { hcMachineName } from '@devc-tools/core/hc_names.ts';
import { hcStateVolumeName } from '@devc-tools/core/login_env.ts';
import { projectKey } from '@devc-tools/core/merged_config.ts';
import {
  type HcCli,
  hcPrunePlan,
  machineAction,
  machineFolder,
  runMachineAction,
} from '../hc_machines.ts';
import { hcViaCommand } from '../hc_via.ts';

const FOLDER = '/Users/me/code/proj';
const NAME = hcMachineName(FOLDER);
const VIA = hcViaCommand(['/usr/local/bin/devc'], FOLDER);

function machine(over: Partial<HcMachine> = {}): HcMachine {
  return { name: NAME, target: VIA, via: true, state: 'connected', ...over };
}

Deno.test('absent: added on discovery and start, not on a listing', () => {
  assertEquals(machineAction([], FOLDER, 'discovered'), { kind: 'add' });
  assertEquals(machineAction([], FOLDER, 'started'), { kind: 'add' });
  assertEquals(machineAction([], FOLDER, 'listing'), { kind: 'none' });
});

Deno.test('present: updated after a start, left alone otherwise', () => {
  assertEquals(machineAction([machine()], FOLDER, 'started'), {
    kind: 'update',
  });
  assertEquals(machineAction([machine()], FOLDER, 'discovered'), {
    kind: 'none',
  });
  assertEquals(machineAction([machine()], FOLDER, 'listing'), {
    kind: 'none',
  });
});

Deno.test('a moved devc binary still matches: the target is matched by its tail', () => {
  const moved = machine({ target: hcViaCommand(['/opt/devc'], FOLDER) });
  assertEquals(machineAction([moved], FOLDER, 'listing'), { kind: 'none' });
});

Deno.test('needs_update: updated on any listing', () => {
  assertEquals(
    machineAction([machine({ state: 'needs_update' })], FOLDER, 'listing'),
    { kind: 'update' },
  );
});

Deno.test('unreachable because a different core answers: rm then add', () => {
  const m = machine({
    state: 'unreachable',
    why: 'a different core answers there ("abc")',
  });
  assertEquals(machineAction([m], FOLDER, 'listing'), { kind: 'readd' });
  // Merely unreachable (stopped container): nothing.
  assertEquals(
    machineAction(
      [machine({ state: 'unreachable', why: 'container is not running' })],
      FOLDER,
      'listing',
    ),
    { kind: 'none' },
  );
});

Deno.test('the name taken by another target: a conflict, no action', () => {
  for (
    const other of [
      machine({ target: 'ssh vps', via: false }),
      machine({ target: hcViaCommand(['/devc'], '/elsewhere/proj') }),
    ]
  ) {
    const action = machineAction([other], FOLDER, 'discovered');
    assertEquals(action.kind, 'conflict');
  }
});

function fakeCli(codes: Record<string, number> = {}) {
  const calls: string[][] = [];
  const cli: HcCli = (args) => {
    calls.push(args);
    const code = codes[args[1]] ?? 0;
    return Promise.resolve({
      code,
      stdout: '',
      stderr: code === 0 ? '' : 'first\nboom',
    });
  };
  return { cli, calls };
}

Deno.test('runMachineAction: the CLI calls for each action', async () => {
  let f = fakeCli();
  assertEquals(
    await runMachineAction(f.cli, { kind: 'add' }, FOLDER, VIA),
    null,
  );
  assertEquals(f.calls, [[
    'machine',
    'add',
    '--name',
    NAME,
    '--install',
    '--via',
    VIA,
  ]]);
  f = fakeCli();
  await runMachineAction(f.cli, { kind: 'update' }, FOLDER, VIA);
  assertEquals(f.calls, [['machine', 'update', NAME]]);
  f = fakeCli();
  await runMachineAction(f.cli, { kind: 'readd' }, FOLDER, VIA);
  assertEquals(f.calls.map((c) => c[1]), ['rm', 'add']);
  f = fakeCli();
  assertEquals(
    await runMachineAction(f.cli, { kind: 'none' }, FOLDER, VIA),
    null,
  );
  assertEquals(f.calls, []);
  f = fakeCli({ update: 1 });
  assertEquals(
    await runMachineAction(f.cli, { kind: 'update' }, FOLDER, VIA),
    `hc machine update ${NAME}: boom`,
  );
  f = fakeCli({ rm: 1 });
  await runMachineAction(f.cli, { kind: 'readd' }, FOLDER, VIA);
  assertEquals(f.calls.map((c) => c[1]), ['rm']);
});

Deno.test("machineFolder reads the folder back out of a devc target, and only devc's", () => {
  const odd = "/Users/me/it's here";
  assertEquals(
    machineFolder(machine({
      name: hcMachineName(odd),
      target: hcViaCommand(['/devc'], odd),
    })),
    odd,
  );
  assertEquals(
    machineFolder({
      name: 'devc-sbx-x',
      target: "'/devc-sbx' exec x -- sh -c",
      via: true,
    }),
    null,
  );
  assertEquals(machineFolder({ name: 'vps', target: 'vps', via: false }), null);
});

Deno.test('hcPrunePlan: machines and volumes of folders with no container', async () => {
  const gone = '/Users/me/code/gone';
  const plan = await hcPrunePlan(
    [
      machine(),
      machine({
        name: hcMachineName(gone),
        target: hcViaCommand(['/d'], gone),
      }),
      { name: 'devc-sbx-a', target: 'x', via: true },
      { name: 'vps', target: 'vps', via: false },
    ],
    [
      hcStateVolumeName(await projectKey(FOLDER)),
      hcStateVolumeName(await projectKey(gone)),
      'devc-sbx-a-herdr-core',
      'devc-sbx-a-hc',
      'unrelated',
    ],
    [FOLDER],
  );
  assertEquals(plan, {
    machines: [hcMachineName(gone)],
    volumes: [hcStateVolumeName(await projectKey(gone))],
  });
});
