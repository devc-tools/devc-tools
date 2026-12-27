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
  MachineBackoff,
  machineFolder,
  projectMachine,
  runMachineAction,
} from '../hc_machines.ts';
import { hcViaCommand } from '../hc_via.ts';

const FOLDER = '/Users/me/code/proj';
const TARGET = projectMachine(FOLDER);
const NAME = hcMachineName(FOLDER);
const VIA = hcViaCommand(['/usr/local/bin/devc'], FOLDER);

function machine(over: Partial<HcMachine> = {}): HcMachine {
  return { name: NAME, target: VIA, via: true, state: 'connected', ...over };
}

Deno.test('absent: added on discovery and start, not on a listing', () => {
  assertEquals(machineAction([], TARGET, 'discovered'), { kind: 'add' });
  assertEquals(machineAction([], TARGET, 'started'), { kind: 'add' });
  assertEquals(machineAction([], TARGET, 'listing'), { kind: 'none' });
});

Deno.test('present: updated after a start, left alone otherwise', () => {
  assertEquals(machineAction([machine()], TARGET, 'started'), {
    kind: 'update',
  });
  assertEquals(machineAction([machine()], TARGET, 'discovered'), {
    kind: 'none',
  });
  assertEquals(machineAction([machine()], TARGET, 'listing'), {
    kind: 'none',
  });
});

Deno.test('a moved devc binary still matches: the target is matched by its tail', () => {
  const moved = machine({ target: hcViaCommand(['/opt/devc'], FOLDER) });
  assertEquals(machineAction([moved], TARGET, 'listing'), { kind: 'none' });
});

Deno.test('needs_update: updated on any listing', () => {
  assertEquals(
    machineAction([machine({ state: 'needs_update' })], TARGET, 'listing'),
    { kind: 'update' },
  );
});

Deno.test('unreachable because a different core answers: rm then add', () => {
  const m = machine({
    state: 'unreachable',
    why: 'a different core answers there ("abc")',
  });
  assertEquals(machineAction([m], TARGET, 'listing'), { kind: 'readd' });
  // Merely unreachable (stopped container): nothing.
  assertEquals(
    machineAction(
      [machine({ state: 'unreachable', why: 'container is not running' })],
      TARGET,
      'listing',
    ),
    { kind: 'none' },
  );
});

Deno.test('unreachable because hc is gone (a rebuilt container): updated on any trigger', () => {
  const m = machine({
    state: 'unreachable',
    why: `hc is not installed on ${VIA}`,
  });
  for (const trigger of ['discovered', 'started', 'listing'] as const) {
    assertEquals(machineAction([m], TARGET, trigger), { kind: 'update' });
  }
});

Deno.test('MachineBackoff: a run holds listings back, not discoveries or starts', () => {
  let now = 1_000;
  const b = new MachineBackoff(60_000, () => now);
  const update = { kind: 'update' } as const;
  assertEquals(b.held(FOLDER, update, 'listing'), null);
  // A failure: held, reporting it again.
  b.record(FOLDER, update, 'hc machine update x: boom');
  assertEquals(b.held(FOLDER, update, 'listing'), {
    error: 'hc machine update x: boom',
  });
  assertEquals(b.held(FOLDER, update, 'discovered'), null);
  assertEquals(b.held(FOLDER, update, 'started'), null);
  // Another folder is not held.
  assertEquals(b.held('/other', update, 'listing'), null);
  // Nothing to run: never held.
  assertEquals(b.held(FOLDER, { kind: 'none' }, 'listing'), null);
  // The hold ends with time.
  now += 60_000;
  assertEquals(b.held(FOLDER, update, 'listing'), null);
  // A success holds too (the core still lists the old state until it reconnects), no error.
  b.record(FOLDER, update, null);
  assertEquals(b.held(FOLDER, update, 'listing'), { error: null });
  now += 60_000;
  assertEquals(b.held(FOLDER, update, 'listing'), null);
  // A conflict ran nothing: no hold.
  b.record(FOLDER, { kind: 'conflict', message: 'taken' }, 'taken');
  assertEquals(b.held(FOLDER, update, 'listing'), null);
});

Deno.test('the name taken by another target: a conflict, no action', () => {
  for (
    const other of [
      machine({ target: 'ssh vps', via: false }),
      machine({ target: hcViaCommand(['/devc'], '/elsewhere/proj') }),
    ]
  ) {
    const action = machineAction([other], TARGET, 'discovered');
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
    await runMachineAction(f.cli, { kind: 'add' }, TARGET.name, VIA),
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
  await runMachineAction(f.cli, { kind: 'update' }, TARGET.name, VIA);
  assertEquals(f.calls, [['machine', 'update', NAME]]);
  f = fakeCli();
  await runMachineAction(f.cli, { kind: 'readd' }, TARGET.name, VIA);
  assertEquals(f.calls.map((c) => c[1]), ['rm', 'add']);
  f = fakeCli();
  assertEquals(
    await runMachineAction(f.cli, { kind: 'none' }, TARGET.name, VIA),
    null,
  );
  assertEquals(f.calls, []);
  f = fakeCli({ update: 1 });
  assertEquals(
    await runMachineAction(f.cli, { kind: 'update' }, TARGET.name, VIA),
    `hc machine update ${NAME}: boom`,
  );
  f = fakeCli({ rm: 1 });
  await runMachineAction(f.cli, { kind: 'readd' }, TARGET.name, VIA);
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
