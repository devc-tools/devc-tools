// Tests for .plans/plans.mjs, on both runtimes:
//   node --test tests/plans.test.mjs
//   deno test --allow-read --allow-write --allow-run --allow-env tests/plans.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import process from 'node:process';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  checkPlans,
  deferOpenBoxes,
  parsePlan,
  relative,
  renderAll,
  rewriteLinks,
  withFrontmatter,
} from '../.plans/plans.mjs';

const SCRIPT = fileURLToPath(new URL('../.plans/plans.mjs', import.meta.url));

/** @param {string} p @param {string} front @param {string} body */
const plan = (p, front, body) => parsePlan(p, `---\n${front}\n---\n\n${body}`);

test('parse: frontmatter, title, boxes outside fences', () => {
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
  assert.equal(p.slug, 'a');
  assert.equal(p.archived, true);
  assert.equal(p.front?.status, 'done');
  assert.deepEqual(p.front?.depends_on, ['b', 'c']);
  assert.equal(p.summary, 'does a thing');
  assert.deepEqual(p.boxes.map((b) => [b.state, b.text]), [
    ['x', 'one'],
    [' ', 'two'],
    ['~', 'three'],
    ['-', 'four — waived: no host'],
  ]);
  assert.equal(p.boxes[1].line, 9); // 0-based, counting the frontmatter and its blank line
  assert.equal(p.hasValidation, true);
});

test('defer: [ ] → [~] outside fences, continuations re-indented; frontmatter replaced', () => {
  const t = [
    '# x',
    '',
    '- [ ] a',
    '      a2',
    '  a3',
    '      a4',
    '',
    '      a5 after a blank',
    '  - [x] nested',
    '        nested2',
    '```',
    '- [ ] b',
    '      b2',
    '```',
    '- [x] c',
    '      c2',
    '',
  ].join('\n');
  const d = deferOpenBoxes(t);
  assert.equal(d.count, 1);
  assert.equal(
    d.text,
    [
      '# x',
      '',
      '- [~] a',
      '  a2',
      '  a3',
      '  a4',
      '',
      '  a5 after a blank',
      '  - [x] nested',
      '        nested2',
      '```',
      '- [ ] b',
      '      b2',
      '```',
      '- [x] c',
      '      c2',
      '',
    ].join('\n'),
  );
  const w = withFrontmatter(`---\nstatus: ready\n---\n\n${d.text}`, {
    status: 'done',
    completed: '2026-02-03',
    depends_on: [],
    unknown: [],
  });
  assert.ok(
    w.startsWith('---\nstatus: done\ncompleted: 2026-02-03\n---\n\n# x\n'),
  );
});

test('links: relative and rewrite', () => {
  assert.equal(relative('', 'archived/a.md'), 'archived/a.md');
  assert.equal(relative('archived', 'a.md'), '../a.md');
  assert.equal(relative('archived', 'archived/a.md'), 'a.md');
  assert.equal(
    relative('archived', '../devc/README.md'),
    '../../devc/README.md',
  );
  assert.equal(
    rewriteLinks(
      'see [b](b.md#x), [d](design/d.md), `[c](c.md)`, [w](https://x.y/z.md)',
      '',
      () => null,
      'archived',
    ),
    'see [b](../b.md#x), [d](../design/d.md), `[c](c.md)`, [w](https://x.y/z.md)',
  );
  assert.equal(
    rewriteLinks(
      '[a](../a.md) [b](../b.md)',
      'archived',
      (r) => (r === 'a.md' ? 'archived/a.md' : null),
    ),
    '[a](a.md) [b](../b.md)',
  );
});

test('check: the contract', () => {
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
    assert.ok(
      problems.some((p) => p.startsWith(w)),
      `missing: ${w}\n${problems.join('\n')}`,
    );
  }
  assert.equal(problems.length, want.length);
});

test('index: sections, caps, links, determinism', () => {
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
  const standing = '# Standing rules\n\n### Rule\n\nBe kind.\n';
  const out = renderAll(plans, standing);
  const md = out['PLAN.md'];
  const has = (/** @type {string} */ s) =>
    assert.ok(md.includes(s), `missing:\n${s}`);
  has(
    '## In progress\n\n- [a](a.md) — first (1 open) — blocked by [b](b.md)\n',
  );
  has(
    '## Ready\n\nDesigned, and every plan in `depends_on` is done.\n\n- [b](b.md) — second\n',
  );
  has('- [c](c.md)\n');
  has('## Pending\n');
  has('### Rule\n\nBe kind.');
  has(
    '### [z19](archived/z19.md) — 2026-01-20\n\nHow to run them: [z19](archived/z19.md#validation).\n\n- check 19\n- second 19\n',
  );
  has('- [z14](archived/z14.md): 2 deferred (2026-01-15)');
  has('- 5 older plans with 10 deferred: [DEFERRED.md](DEFERRED.md)');
  has('- 2026-01-20 [z19](archived/z19.md) — old 19\n');
  has('- All 20 done plans: [archived/INDEX.md](archived/INDEX.md)');
  assert.ok(!md.includes('[z4](archived/z4.md): 2 deferred'));
  assert.ok(!md.includes('2026-01-05 [z4]'));
  assert.ok(
    out['archived/INDEX.md'].includes(
      '- 2026-01-01 [z0](z0.md) — old 0 (2 deferred)\n',
    ),
  );
  assert.ok(
    out['DEFERRED.md'].includes('### [z0](archived/z0.md) — 2026-01-01'),
  );
  assert.deepEqual(renderAll([...plans].reverse(), standing), out);
});

test('check: an old layout is named in one line, not listed as problems', () => {
  for (
    const [setup, sign] of [
      [
        (/** @type {string} */ P) => fs.mkdirSync(path.join(P, 'pending')),
        'pending/',
      ],
      [
        (/** @type {string} */ P) => fs.mkdirSync(path.join(P, 'implemented')),
        'implemented/',
      ],
      [
        (/** @type {string} */ P) =>
          fs.writeFileSync(path.join(P, 'plan.md'), '# Plans\n'),
        'plan.md',
      ],
      [
        (/** @type {string} */ P) =>
          fs.writeFileSync(path.join(P, 'x.md'), '# x\n'),
        'no plan has frontmatter',
      ],
    ]
  ) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plans-legacy-'));
    try {
      const P = path.join(root, '.plans');
      fs.mkdirSync(P);
      fs.copyFileSync(SCRIPT, path.join(P, 'plans.mjs'));
      /** @type {(P: string) => void} */ (setup)(P);
      const res = run(root, 'check');
      assert.equal(res.code, 1);
      assert.equal(res.out.trim().split('\n').length, 1, res.out);
      assert.match(res.out, /old layout/);
      assert.ok(res.out.includes(/** @type {string} */ (sign)), res.out);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
  // One plan missing frontmatter among plans that have it is a slip, not the old layout.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plans-slip-'));
  try {
    const P = path.join(root, '.plans');
    fs.mkdirSync(P);
    fs.copyFileSync(SCRIPT, path.join(P, 'plans.mjs'));
    fs.writeFileSync(path.join(P, 'a.md'), '---\nstatus: ready\n---\n\n# a\n');
    fs.writeFileSync(path.join(P, 'b.md'), '# b\n');
    const res = run(root, 'check');
    assert.equal(res.code, 1);
    assert.doesNotMatch(res.out, /old layout/);
    assert.match(res.out, /b\.md: no frontmatter/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------
// The command line end to end, in a scratch repo with a copy of the script (the way a project
// carries it), run from a subdirectory to prove the working directory does not matter.

/** @param {string} cwd @param {string[]} args */
function run(cwd, ...args) {
  const deno = typeof globalThis.Deno !== 'undefined';
  const cmd = deno ? process.execPath : 'node';
  const argv = deno ? ['run', '-A', 'PLANS', ...args] : ['PLANS', ...args];
  let dir = cwd;
  while (!fs.existsSync(path.join(dir, '.plans', 'plans.mjs'))) {
    dir = path.dirname(dir);
  }
  const script = path.join(dir, '.plans', 'plans.mjs');
  try {
    const out = execFileSync(
      cmd,
      argv.map((a) => (a === 'PLANS' ? script : a)),
      {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    return { code: 0, out };
  } catch (e) {
    const err =
      /** @type {{ status: number, stdout: string, stderr: string }} */ (e);
    return { code: err.status, out: err.stdout + err.stderr };
  }
}

test('cli: index, check, defer, archive, deferred', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plans-'));
  try {
    const P = path.join(root, '.plans');
    fs.mkdirSync(path.join(P, 'archived'), { recursive: true });
    fs.mkdirSync(path.join(P, 'design'));
    fs.mkdirSync(path.join(root, 'sub', 'dir'), { recursive: true });
    fs.copyFileSync(SCRIPT, path.join(P, 'plans.mjs'));
    const w = (/** @type {string} */ p, /** @type {string} */ t) =>
      fs.writeFileSync(path.join(P, p), t);
    const r = (/** @type {string} */ p) =>
      fs.readFileSync(path.join(P, p), 'utf8');
    w(
      'one.md',
      '---\nstatus: in-progress\n---\n\n# one — the first\n\n- [x] a\n- [ ] b\n      more\n\nSee [two](two.md).\n',
    );
    w(
      'two.md',
      '---\nstatus: ready\ndepends_on: [one]\n---\n\n# two — the second\n\nAfter [one](one.md); [x](design/x.md).\n',
    );
    w(
      'design/x.md',
      'Back to [one](../one.md). [Broken](nowhere.md) is not checked here.\n',
    );
    w('STANDING.md', '# Standing rules\n\nKeep it small.\n');

    const cwd = path.join(root, 'sub', 'dir');
    let res = run(cwd, 'check');
    assert.equal(res.code, 1);
    assert.match(res.out, /PLAN\.md is missing/);

    assert.equal(run(cwd, 'index').code, 0);
    res = run(cwd, 'check');
    assert.deepEqual([res.code, res.out.trim()], [
      0,
      'plans check: ok (2 plans)',
    ]);
    const planMd = r('PLAN.md');
    assert.ok(
      planMd.includes(
        '- [two](two.md) — the second — blocked by [one](one.md)',
      ),
      planMd,
    );
    assert.ok(planMd.includes('Keep it small.'));

    res = run(cwd, 'archive', 'one');
    assert.equal(res.code, 1);
    assert.match(res.out, /1 open \[ \]/);

    assert.equal(run(cwd, 'defer', 'one').code, 0);
    const one = r('one.md');
    assert.match(
      one,
      /^---\nstatus: done\ncompleted: \d{4}-\d{2}-\d{2}\n---\n\n# one/,
    );
    assert.ok(one.includes('- [~] b\n  more'), one);

    res = run(cwd, 'archive', 'one');
    assert.equal(res.code, 0, res.out);
    assert.match(res.out, /links fixed in 2 file\(s\)/);
    assert.ok(r('archived/one.md').includes('See [two](../two.md).'));
    assert.ok(r('two.md').includes('After [one](archived/one.md)'));
    assert.ok(r('design/x.md').includes('[one](../archived/one.md)'));

    res = run(cwd, 'check');
    assert.deepEqual([res.code, res.out.trim()], [
      0,
      'plans check: ok (2 plans)',
    ]);
    assert.ok(r('PLAN.md').includes('## Ready\n'));

    assert.match(
      run(cwd, 'deferred').out,
      /\d{4}-\d{2}-\d{2} {2}archived\/one\.md:\d+ {2}b/,
    );
    assert.equal(
      run(cwd, 'deferred', '--older-than', '90d').out.trim(),
      '(none)',
    );
    assert.match(run(cwd, 'version').out, /^plans \d+\.\d+\.\d+/);

    // A hand edit to the generated index is caught.
    w('PLAN.md', r('PLAN.md') + '\nhand edit\n');
    res = run(cwd, 'check');
    assert.equal(res.code, 1);
    assert.match(res.out, /PLAN\.md is stale/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
