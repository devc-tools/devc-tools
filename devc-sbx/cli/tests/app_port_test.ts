// `appPort` through `up`, `status`, `down` and `rm`, against a stateful fake of the Docker calls
// the forwarder makes.

import { assert, assertEquals, assertRejects } from '@std/assert';
import { down, rm, status, up } from '../commands.ts';
import { devcFile, sameDevc } from '../config_diff.ts';
import { statePaths } from '../paths.ts';
import {
  type Call,
  FAKE_PEM,
  fakeDeps,
  FakeDevcontainer,
  FakeRunner,
  makeRepo,
  withTemp,
} from './helpers.ts';

const FWD = 'devc-sbx-work-forward';
const HOST_NET = 'devc-sbx-work-host';

interface Fake {
  id: string;
  name: string;
  role: string;
  state: string;
  labels: Record<string, string>;
}

/** Docker's containers and networks, as far as `up`, `down` and `rm` use them. */
class FakeDocker extends FakeRunner {
  containers: Fake[] = [];
  networks = new Set<string>();
  /** Makes `docker start <forwarder>` fail with this. */
  startFails: string | null = null;
  #next = 1;

  constructor() {
    super();
    this
      .on((c) => c.cmd === 'gh', { stdout: 'gho_x\n' })
      .on((c) => c.cmd === 'docker', (c) => this.#docker(c));
  }

  #add(args: string[], state: string) {
    const labels: Record<string, string> = {};
    args.forEach((a, i) => {
      if (a !== '--label') return;
      const [k, ...v] = args[i + 1].split('=');
      labels[k] = v.join('=');
    });
    this.containers.push({
      id: `c${this.#next++}`,
      name: args[args.indexOf('--name') + 1],
      role: labels['devc-sbx.role'],
      state,
      labels,
    });
  }

  #docker(c: Call) {
    const a = c.args;
    const last = a[a.length - 1];
    if (a.includes('ca-cert')) return { stdout: FAKE_PEM };
    if (a[0] === 'run' && a[1] === '-d') this.#add(a, 'running');
    if (a[0] === 'create') this.#add(a, 'created');
    if (a[0] === 'start') {
      if (this.startFails !== null) return { code: 1, stderr: this.startFails };
      this.containers.find((x) => x.name === last)!.state = 'running';
    }
    if (a[0] === 'rm') {
      const gone = a.slice(2);
      this.containers = this.containers.filter((x) =>
        !gone.includes(x.id) && !gone.includes(x.name)
      );
    }
    if (a[0] === 'ps') {
      return {
        stdout: this.containers.map((x) =>
          `${x.id}\t${x.name}\t${x.role}\t${x.state}\tdefault\n`
        ).join(''),
      };
    }
    if (a[0] === 'network') {
      if (a[1] === 'create') this.networks.add(last);
      if (a[1] === 'rm') this.networks.delete(last);
      if (a[1] === 'inspect') {
        if (!this.networks.has(last)) return { code: 1 };
        if (a.some((x) => x.includes('IPAM'))) {
          return {
            stdout: last === HOST_NET ? '172.30.0.0/16 ' : '172.20.0.0/16 ',
          };
        }
        return { stdout: 'true\n' };
      }
    }
    if (a[0] === 'container' && a[1] === 'inspect') {
      const f = this.containers.find((x) => x.id === last);
      const key = /Labels "([^"]+)"/.exec(a.join(' '))?.[1];
      if (f !== undefined && key !== undefined) {
        return { stdout: (f.labels[key] ?? '<no value>') + '\n' };
      }
    }
    return {};
  }

  forwarder(): Fake | undefined {
    return this.containers.find((x) => x.role === 'forward');
  }
}

/** The devcontainer CLI's `up` adds the sandbox container. */
class FakeCli extends FakeDevcontainer {
  constructor(private readonly docker: FakeDocker) {
    super();
  }
  override run(args: string[]) {
    if (args[0] === 'up') {
      this.docker.containers.push({
        id: 'sandbox123',
        name: 'devc-sbx-work-sandbox',
        role: 'sandbox',
        state: 'running',
        labels: {},
      });
    }
    return super.run(args);
  }
}

async function setup(t: string) {
  const home = `${t}/home`;
  await Deno.mkdir(`${home}/.config/devc-sbx`, { recursive: true });
  await Deno.writeTextFile(
    `${home}/.config/devc-sbx/config.jsonc`,
    JSON.stringify({ herdr: 'off', services: { github: { repos: {} } } }),
  );
  await Deno.mkdir(`${t}/work/.devc-sbx`, { recursive: true });
  await Deno.writeTextFile(
    `${t}/work/.devc-sbx/config.jsonc`,
    JSON.stringify({ workspace: { mode: 'host' } }),
  );
  await makeRepo(`${t}/work/mount/app`);
  const docker = new FakeDocker();
  const user = (v: unknown) =>
    Deno.writeTextFile(
      `${home}/.config/devc-sbx/devc.jsonc`,
      typeof v === 'string' ? v : JSON.stringify(v),
    );
  const deps = () => fakeDeps(home, docker, new FakeCli(docker));
  const run = async () => {
    const d = deps();
    docker.calls = [];
    assertEquals(await up(d, `${t}/work/mount`), 0, d.errs.join('\n'));
    return { out: d.lines.join('\n'), err: d.errs.join('\n') };
  };
  return { home, docker, user, deps, run };
}

Deno.test('up: appPort starts a forwarder with no mounts, on its own network and the sandbox one', async () => {
  await withTemp(async (t) => {
    const { home, docker, user, run } = await setup(t);
    await user({ appPort: '0.0.0.0:5184:5184' });
    const { out } = await run();
    assert(out.includes('  port http://localhost:5184 → 5184 (all interfaces'));
    const create = docker.find('docker', 'create')[0].args;
    const labels = create.filter((_, i) => create[i - 1] === '--label');
    assert(labels.includes('devc-sbx.ports=0.0.0.0:5184:5184'));
    assert(labels.includes('devc-sbx.role=forward'));
    const image = create.indexOf('forward') - 1;
    assertEquals(
      create.filter((a, i) => a !== '--label' && create[i - 1] !== '--label'),
      [
        'create',
        '--name',
        FWD,
        '--network',
        HOST_NET,
        '-p',
        '0.0.0.0:5184:20000',
        '--sysctl',
        'net.ipv4.ip_forward=0',
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges',
        '--read-only',
        create[image],
        'forward',
        '--listen-net',
        '172.30.0.0/16',
        '--to',
        'devc-sbx-work-sandbox',
        '20000:5184',
      ],
    );
    const seq = docker.calls.map((c) => c.args.join(' '));
    const connect = seq.indexOf(`network connect devc-sbx-work-int ${FWD}`);
    assert(connect > 0 && connect < seq.indexOf(`start ${FWD}`));
    // The proxy and the sandbox stay off the forwarder's network, and it off the default one.
    assertEquals(seq.filter((s) => s.startsWith('network connect')).length, 2);
    assert(seq.includes('network connect bridge devc-sbx-work-proxy'));
    assertEquals(
      seq.filter((s) => s.includes('network create') && s.endsWith(HOST_NET)),
      [`network create --label devc-sbx.name=work ${HOST_NET}`],
    );
    const written = JSON.parse(
      await Deno.readTextFile(statePaths(home, 'work').devcontainerJson),
    );
    assertEquals('appPort' in written, false);
  });
});

Deno.test('up on a running sandbox: an appPort change replaces the forwarder alone, and is no build item', async () => {
  await withTemp(async (t) => {
    const { docker, user, deps, run } = await setup(t);
    // No user file at first: adding one with only appPort is no build item either.
    await run();
    assertEquals(docker.forwarder(), undefined);
    const kept = () =>
      docker.containers.filter((c) => c.role !== 'forward').map((c) => c.id);
    const before = kept();

    await user({ appPort: 3000 });
    let r = await run();
    assert(r.out.includes('port http://localhost:3000 → 3000'), r.out);
    assert(!r.out.includes('needs build'), r.out);
    const first = docker.forwarder()!.id;

    // Again: nothing to do.
    r = await run();
    assert(!r.out.includes('port http'), r.out);
    assertEquals(docker.find('docker', 'create'), []);
    assertEquals(docker.forwarder()!.id, first);

    // status: what is open, and what `up` would change.
    await user({ appPort: [3000, 4000] });
    const s = deps();
    await status(s, 'work');
    const text = s.lines.join('\n');
    assert(text.includes(`  ports: running (${FWD})`), text);
    assert(
      text.includes(
        'appPort is 127.0.0.1:3000:3000,127.0.0.1:4000:4000; open now: 127.0.0.1:3000:3000',
      ),
      text,
    );
    assert(text.includes('update the open ports'), text);
    assert(!text.includes('needs build'), text);

    await run();
    assert(docker.forwarder()!.id !== first);

    // A stopped forwarder is replaced.
    docker.forwarder()!.state = 'exited';
    await run();
    assertEquals(docker.forwarder()!.state, 'running');

    await user({});
    r = await run();
    assert(r.out.includes('ports closed'), r.out);
    assertEquals(docker.forwarder(), undefined);
    assertEquals(docker.networks.has(HOST_NET), false);
    assertEquals(kept(), before);

    // Another setting is still a build item.
    await user({ appPort: 3000, postCreateCommand: 'true' });
    r = await run();
    assert(r.out.includes('devc.jsonc changed since'), r.out);
  });
});

Deno.test('up: a port in use is a warning, leaves nothing half-made, and is tried again', async () => {
  await withTemp(async (t) => {
    const { docker, user, run } = await setup(t);
    await user({ appPort: 3000 });
    docker.startFails =
      'Bind for 127.0.0.1:3000 failed: port is already allocated';
    let r = await run();
    assert(r.err.includes('appPort: no port is open'), r.err);
    assert(r.err.includes('port is already allocated'), r.err);
    assert(!r.out.includes('port http'), r.out);
    assertEquals(docker.forwarder(), undefined);
    assertEquals(docker.networks.has(HOST_NET), false);
    docker.startFails = null;
    r = await run();
    assert(r.out.includes('port http://localhost:3000'), r.out);
  });
});

Deno.test('down and rm remove the forwarder and its network', async () => {
  await withTemp(async (t) => {
    const { docker, user, deps, run } = await setup(t);
    await user({ appPort: 3000 });
    await run();
    assertEquals(await down(deps(), 'work'), 0);
    assertEquals([docker.containers.length, docker.networks.size], [0, 0]);
    await run();
    const ask = deps();
    ask.isTty = true;
    ask.answers.push('y');
    assertEquals(await rm(ask, 'work'), 0);
    const listed = ask.lines.join('\n');
    assert(listed.includes(FWD) && listed.includes(HOST_NET), listed);
    assertEquals([docker.containers.length, docker.networks.size], [0, 0]);
  });
});

Deno.test('up: a bad appPort or a raw publish flag is refused before Docker', async () => {
  await withTemp(async (t) => {
    const { docker, user, deps } = await setup(t);
    const refused = async (v: unknown, msg: string) => {
      await user(v);
      await assertRejects(() => up(deps(), `${t}/work/mount`), Error, msg);
      assertEquals(docker.find('docker'), []);
    };
    await refused({ appPort: 'x:1' }, 'appPort: "x:1" is not PORT');
    for (
      const flags of [
        ['-p', '3000:3000'],
        ['-p3000:3000'],
        ['-dp', '3000:3000'],
        ['--publish', '3000:3000'],
        ['--publish=3000:3000'],
        ['-P'],
        ['--publish-all'],
      ]
    ) {
      await refused({ runArgs: flags }, 'use "appPort"');
    }
  });
});

Deno.test('sameDevc: appPort and comments do not count; an old record compares by bytes', async () => {
  await withTemp(async (t) => {
    const file = `${t}/devc.jsonc`;
    const at = async (text: string) => {
      await Deno.writeTextFile(file, text);
      return (await devcFile(file))!;
    };
    const a = await at('{ "remoteUser": "x" }');
    assert(sameDevc(a, await at('{ "remoteUser": "x", "appPort": 1 } // c')));
    assert(!sameDevc(a, await at('{ "remoteUser": "y" }')));
    assert(!sameDevc(a, null));
    assert(sameDevc(null, await at('{ "appPort": 1 }')));
    const old = { path: a.path, sha256: a.sha256 };
    assert(sameDevc(old, a));
    assert(!sameDevc(old, await at('{ "remoteUser": "x", "appPort": 1 }')));
  });
});
