// deno test --allow-read --allow-write --allow-run scripts/plans/
import {
  checkPlans,
  deferOpenBoxes,
  parsePlan,
  relative,
  renderAll,
  rewriteLinks,
  withFrontmatter,
} from './lib.ts';

function eq(actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual, null, 2);
  const e = JSON.stringify(expected, null, 2);
  if (a !== e) throw new Error(`expected\n${e}\ngot\n${a}`);
}
function ok(cond: unknown, msg = 'expected truthy') {
  if (!cond) throw new Error(msg);
}

const plan = (path: string, front: string, body: string) =>
  parsePlan(path, `---\n${front}\n---\n\n${body}`);

Deno.test('parse: frontmatter, title, boxes outside fences', () => {
  const p = plan(
    'archived/a.md',
    'status: done\ndepends_on: [b, c]\ncompleted: 2026-01-02',
    [
      '# a — does a thing',
      '',
      '- [x] one',
      '- [ ] two',
      '  continued',
      '```',
      '- [ ] in a fence',
      '```',
      '  * [~] three',
      '- [-] four — waived: no host',
      '## Validation',
    ].join('\n'),
  );
  eq(p.slug, 'a');
  eq(p.archived, true);
  eq(p.front?.status, 'done');
  eq(p.front?.depends_on, ['b', 'c']);
  eq(p.summary, 'does a thing');
  eq(p.boxes.map((b) => [b.state, b.text]), [
    ['x', 'one'],
    [' ', 'two'],
    ['~', 'three'],
    ['-', 'four — waived: no host'],
  ]);
  eq(p.boxes[1].line, 9); // 0-based, counting the frontmatter and its blank line
  eq(p.hasValidation, true);
});

Deno.test('defer: [ ] → [~] only outside fences; frontmatter replaced', () => {
  const t = '# x\n\n- [ ] a\n```\n- [ ] b\n```\n- [x] c\n';
  const d = deferOpenBoxes(t);
  eq(d.count, 1);
  eq(d.text, '# x\n\n- [~] a\n```\n- [ ] b\n```\n- [x] c\n');
  const w = withFrontmatter(
    `---\nstatus: ready\n---\n\n${d.text}`,
    { status: 'done', completed: '2026-02-03', depends_on: [], unknown: [] },
  );
  ok(w.startsWith('---\nstatus: done\ncompleted: 2026-02-03\n---\n\n# x\n'));
});

Deno.test('links: relative and rewrite', () => {
  eq(relative('', 'archived/a.md'), 'archived/a.md');
  eq(relative('archived', 'a.md'), '../a.md');
  eq(relative('archived', 'archived/a.md'), 'a.md');
  eq(relative('archived', '../devc/README.md'), '../../devc/README.md');
  const moved = rewriteLinks(
    'see [b](b.md#x), [d](design/d.md), `[c](c.md)`, [w](https://x.y/z.md)',
    '',
    () => null,
    'archived',
  );
  eq(
    moved,
    'see [b](../b.md#x), [d](../design/d.md), `[c](c.md)`, [w](https://x.y/z.md)',
  );
  const inbound = rewriteLinks(
    '[a](../a.md) [b](../b.md)',
    'archived',
    (r) => (r === 'a.md' ? 'archived/a.md' : null),
  );
  eq(inbound, '[a](a.md) [b](../b.md)');
});

Deno.test('check: the contract', () => {
  const plans = [
    plan('a.md', 'status: ready\ndepends_on: [b, zz]', '# a\n'),
    plan('b.md', 'status: done', '# b\n\n- [ ] left\n'),
    plan('archived/c.md', 'status: in-progress', '# c\n[x](nope.md)'),
    plan('d.md', 'status: sideways\ncolor: red', '# d\n'),
    plan('e.md', 'status: pending\ndepends_on: [f]', '# e\n'),
    plan('f.md', 'status: pending\ndepends_on: [e]', '# f\n'),
    parsePlan('g.md', '# g\n'),
  ];
  const problems = checkPlans(plans, () => false);
  const want = [
    'a.md: depends_on zz: no such plan',
    'b.md: done without `completed:`',
    'b.md: done with 1 open [ ]',
    'archived/c.md: archived but status is in-progress',
    'd.md: unknown frontmatter: color',
    'd.md: status "sideways" is not one of',
    'g.md: no frontmatter',
    'dependency cycle: e → f → e',
    'archived/c.md:6: broken link nope.md',
  ];
  for (const w of want) {
    ok(
      problems.some((p) => p.startsWith(w)),
      `missing: ${w}\n${problems.join('\n')}`,
    );
  }
  eq(problems.length, want.length);
});

Deno.test('index: sections, caps, links, determinism', () => {
  const plans = [
    plan(
      'a.md',
      'status: in-progress\ndepends_on: [b]',
      '# a — first\n\n- [ ] x\n',
    ),
    plan('b.md', 'status: ready', '# b — second\n'),
    plan('c.md', 'status: ready\ndepends_on: [z0]', '# c\n'),
    plan('h.md', 'status: pending', '# h — not designed\n'),
  ];
  for (let i = 0; i < 20; i++) {
    const d = `2026-01-${String(i + 1).padStart(2, '0')}`;
    plans.push(
      plan(
        `archived/z${i}.md`,
        `status: done\ncompleted: ${d}`,
        `# z${i} — old ${i}\n\n- [~] check ${i}\n- [~] second ${i}\n${
          i === 19 ? '\n## Validation\n' : ''
        }`,
      ),
    );
  }
  const out = renderAll(plans, '# Standing rules\n\n### Rule\n\nBe kind.\n');
  const md = out['PLAN.md'];
  ok(
    md.includes(
      '## In progress\n\n- [a](a.md) — first (1 open) — blocked by [b](b.md)\n',
    ),
  );
  ok(
    md.includes(
      '## Ready\n\nDesigned, and every plan in `depends_on` is done.\n\n- [b](b.md) — second\n',
    ),
  );
  ok(md.includes('- [c](c.md)\n'), 'c is ready: z0 is done');
  ok(md.includes('## Pending\n'));
  ok(md.includes('### Rule\n\nBe kind.'));
  ok(
    md.includes(
      '### [z19](archived/z19.md) — 2026-01-20\n\nHow to run them: [z19](archived/z19.md#validation).\n\n- check 19\n- second 19\n',
    ),
  );
  ok(md.includes('- [z14](archived/z14.md): 2 deferred (2026-01-15)'));
  ok(
    md.includes('- 5 older plans with 10 deferred: [DEFERRED.md](DEFERRED.md)'),
  );
  ok(!md.includes('[z4](archived/z4.md): 2 deferred'));
  ok(md.includes('- 2026-01-20 [z19](archived/z19.md) — old 19\n'));
  ok(
    md.includes('- All 20 done plans: [archived/INDEX.md](archived/INDEX.md)'),
  );
  ok(!md.includes('2026-01-05 [z4]'));
  const idx = out['archived/INDEX.md'];
  ok(idx.includes('- 2026-01-01 [z0](z0.md) — old 0 (2 deferred)\n'));
  ok(out['DEFERRED.md'].includes('### [z0](archived/z0.md) — 2026-01-01'));
  eq(
    renderAll(
      [...plans].reverse(),
      '# Standing rules\n\n### Rule\n\nBe kind.\n',
    ),
    out,
  );
});

// ---------------------------------------------------------------------------------------------
// The CLI end to end, in a scratch repo (cwd elsewhere, to prove it finds the root).

async function run(cwd: string, ...args: string[]) {
  const out = await new Deno.Command(Deno.execPath(), {
    args: [
      'run',
      '-A',
      new URL('./main.ts', import.meta.url).pathname,
      ...args,
    ],
    cwd,
    stdout: 'piped',
    stderr: 'piped',
  }).output();
  const dec = new TextDecoder();
  return {
    code: out.code,
    out: dec.decode(out.stdout) + dec.decode(out.stderr),
  };
}

Deno.test('cli: index, check, defer, archive, deferred', async () => {
  const root = await Deno.makeTempDir();
  try {
    await Deno.mkdir(`${root}/.plans/archived`, { recursive: true });
    await Deno.mkdir(`${root}/sub/dir`, { recursive: true });
    const w = (p: string, t: string) =>
      Deno.writeTextFile(`${root}/.plans/${p}`, t);
    await w(
      'one.md',
      '---\nstatus: in-progress\n---\n\n# one — the first\n\n- [x] a\n- [ ] b\n  more\n\nSee [two](two.md).\n',
    );
    await w(
      'two.md',
      '---\nstatus: ready\ndepends_on: [one]\n---\n\n# two — the second\n\nAfter [one](one.md); [design](design.md).\n',
    );
    await w('design.md', '# not a plan file? it is lower-case, so it is one\n');
    await Deno.remove(`${root}/.plans/design.md`);
    await Deno.mkdir(`${root}/.plans/design`);
    await Deno.writeTextFile(
      `${root}/.plans/design/x.md`,
      'Back to [one](../one.md).\n',
    );
    await w(
      'two.md',
      '---\nstatus: ready\ndepends_on: [one]\n---\n\n# two — the second\n\nAfter [one](one.md); [x](design/x.md).\n',
    );
    await Deno.writeTextFile(
      `${root}/deno.json`,
      '{"fmt": {"proseWrap": "preserve"}}',
    );
    await w('STANDING.md', '# Standing rules\n\nKeep it small.\n');

    const cwd = `${root}/sub/dir`;
    let r = await run(cwd, 'check');
    eq(r.code, 1);
    ok(r.out.includes('PLAN.md is missing'), r.out);

    r = await run(cwd, 'index');
    eq(r.code, 0);
    r = await run(cwd, 'check');
    eq([r.code, r.out.trim()], [0, 'plans check: ok (2 plans)']);
    const plan = await Deno.readTextFile(`${root}/.plans/PLAN.md`);
    ok(
      plan.includes('- [two](two.md) — the second — blocked by [one](one.md)'),
      plan,
    );
    ok(plan.includes('Keep it small.'));

    r = await run(cwd, 'archive', 'one');
    eq(r.code, 1);
    ok(r.out.includes('1 open [ ]'), r.out);

    r = await run(cwd, 'defer', 'one');
    eq(r.code, 0);
    const one = await Deno.readTextFile(`${root}/.plans/one.md`);
    ok(
      /^---\nstatus: in-progress|^---\nstatus: done\ncompleted: \d{4}-\d{2}-\d{2}\n---\n/
        .test(one),
      one,
    );
    ok(one.includes('- [~] b\n  more'), one);

    r = await run(cwd, 'archive', 'one');
    eq(r.code, 0);
    ok(r.out.includes('links fixed in 2 file(s)'), r.out);
    const moved = await Deno.readTextFile(`${root}/.plans/archived/one.md`);
    ok(moved.includes('See [two](../two.md).'), moved);
    ok(
      (await Deno.readTextFile(`${root}/.plans/two.md`)).includes(
        'After [one](archived/one.md)',
      ),
    );
    ok(
      (await Deno.readTextFile(`${root}/.plans/design/x.md`)).includes(
        '[one](../archived/one.md)',
      ),
    );

    r = await run(cwd, 'check');
    eq([r.code, r.out.trim()], [0, 'plans check: ok (2 plans)']);
    const plan2 = await Deno.readTextFile(`${root}/.plans/PLAN.md`);
    ok(plan2.includes('## Ready\n'), plan2);
    ok(plan2.includes('- b\n'), plan2);

    r = await run(cwd, 'deferred');
    ok(/\d{4}-\d{2}-\d{2} {2}archived\/one\.md:\d+ {2}b/.test(r.out), r.out);
    r = await run(cwd, 'deferred', '--older-than', '90d');
    eq(r.out.trim(), '(none)');

    // A hand edit to the generated index is caught.
    await w('PLAN.md', plan2 + '\nhand edit\n');
    r = await run(cwd, 'check');
    eq(r.code, 1);
    ok(r.out.includes('PLAN.md is stale'), r.out);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});
