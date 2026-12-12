// `plans <command>` — plan state for `.plans/`. See README.md beside this file.
// Portable: it knows only `.plans/` (plans, archived/, STANDING.md and its generated files),
// never a project's other folders. In this repo it runs as `deno task plans <command>`.
//
// Finds the repo root itself (git, else the nearest parent holding `.plans/`), so the working
// directory never matters.

import {
  checkPlans,
  daysBetween,
  deferOpenBoxes,
  dirname,
  GENERATED,
  normalize,
  parsePlan,
  type Plan,
  relativeLinks,
  renderAll,
  rewriteLinks,
  STANDING,
  withFrontmatter,
} from './lib.ts';

const USAGE = `usage: plans <command>

  index                         regenerate PLAN.md, DEFERRED.md, archived/INDEX.md
  check                         fail on a stale index, bad frontmatter, missing deps,
                                broken links, or open [ ] on a done plan
  defer <slug>                  [ ] → [~], status: done, completed: today; regenerate
  archive <slug>                move a plan with no [ ] left to archived/ (marking it done),
                                fix links to and from it; regenerate
  deferred [--older-than <N>d]  list deferred [~] items (read-only)`;

async function findRoot(): Promise<string> {
  const hasPlans = (dir: string) => {
    try {
      return Deno.statSync(`${dir}/.plans`).isDirectory;
    } catch {
      return false;
    }
  };
  try {
    const out = await new Deno.Command('git', {
      args: ['rev-parse', '--show-toplevel'],
      stdout: 'piped',
      stderr: 'null',
    }).output();
    const dir = new TextDecoder().decode(out.stdout).trim();
    if (out.success && dir && hasPlans(dir)) return dir;
  } catch { /* no git */ }
  for (
    const start of [
      Deno.cwd(),
      // A local checkout of the script (not a JSR/https import): its repo, too.
      ...(import.meta.url.startsWith('file:')
        ? [new URL('../..', import.meta.url).pathname]
        : []),
    ]
  ) {
    let dir = start.replace(/\/+$/, '');
    while (dir) {
      if (hasPlans(dir)) return dir;
      const up = dir.slice(0, dir.lastIndexOf('/'));
      if (up === dir) break;
      dir = up;
    }
    if (hasPlans('/')) return '/';
  }
  throw new Error(
    'no .plans/ directory found (looked via git and up from cwd)',
  );
}

function isPlanFile(name: string): boolean {
  return name.endsWith('.md') && /^[a-z0-9]/.test(name);
}

function listPlans(plansDir: string): Plan[] {
  const plans: Plan[] = [];
  for (const sub of ['', 'archived/']) {
    let entries: Deno.DirEntry[];
    try {
      entries = [...Deno.readDirSync(`${plansDir}/${sub}`)];
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isFile || !isPlanFile(e.name)) continue;
      const path = sub + e.name;
      plans.push(parsePlan(path, Deno.readTextFileSync(`${plansDir}/${path}`)));
    }
  }
  return plans.sort((a, b) => (a.path < b.path ? -1 : 1));
}

function readOrNull(path: string): string | null {
  try {
    return Deno.readTextFileSync(path);
  } catch {
    return null;
  }
}

/** Every markdown file under `.plans/`, relative to it. */
function allMarkdown(plansDir: string, sub = ''): string[] {
  const out: string[] = [];
  for (const e of Deno.readDirSync(`${plansDir}/${sub}`)) {
    const p = sub ? `${sub}/${e.name}` : e.name;
    if (e.isDirectory) out.push(...allMarkdown(plansDir, p));
    else if (e.isFile && e.name.endsWith('.md')) out.push(p);
  }
  return out.sort();
}

function today(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function index(plansDir: string, quiet = false): void {
  const files = renderAll(
    listPlans(plansDir),
    readOrNull(`${plansDir}/${STANDING}`),
  );
  for (const [name, text] of Object.entries(files)) {
    const path = `${plansDir}/${name}`;
    if (readOrNull(path) === text) continue;
    Deno.writeTextFileSync(path, text);
    if (!quiet) console.log(`wrote .plans/${name}`);
  }
}

function check(plansDir: string, root: string): number {
  const plans = listPlans(plansDir);
  const standing = readOrNull(`${plansDir}/${STANDING}`);
  const exists = (p: string) => {
    if ((GENERATED as readonly string[]).includes(p)) return true;
    try {
      Deno.statSync(`${plansDir}/${p}`);
      return true;
    } catch {
      return false;
    }
  };
  const extra = [];
  if (standing !== null) extra.push({ path: STANDING, text: standing });
  const problems = checkPlans(plans, exists, extra);
  const want = renderAll(plans, standing);
  for (const [name, text] of Object.entries(want)) {
    const have = readOrNull(`${plansDir}/${name}`);
    if (have !== text) {
      problems.push(
        `.plans/${name} is ${
          have === null ? 'missing' : 'stale'
        }: run \`plans index\` (never edit it by hand)`,
      );
    }
    for (const l of relativeLinks(text)) {
      const file = l.target.replace(/#.*$/, '');
      if (file && !exists(normalize(`${dirname(name)}/${file}`))) {
        problems.push(`.plans/${name}:${l.line + 1}: broken link ${l.target}`);
      }
    }
  }
  for (const p of problems) {
    console.error(
      p.startsWith('.plans/') || p.startsWith('dependency') ? p : `.plans/${p}`,
    );
  }
  if (problems.length) {
    console.error(
      `plans check: ${problems.length} problem(s) in ${root}/.plans`,
    );
    return 1;
  }
  console.log(`plans check: ok (${plans.length} plans)`);
  return 0;
}

/** `deno fmt` the plans an edit touched: `[~]` items indent their continuations differently. */
function fmt(plansDir: string, paths: string[]): void {
  const out = new Deno.Command('deno', {
    args: ['fmt', '--quiet', ...paths.map((p) => `${plansDir}/${p}`)],
    cwd: dirname(plansDir),
    stdout: 'inherit',
    stderr: 'inherit',
  }).outputSync();
  if (!out.success) throw new Error('deno fmt failed');
}

function findPlan(plansDir: string, slug: string): Plan {
  const p = listPlans(plansDir).find((p) => p.slug === slug);
  if (!p) throw new Error(`no plan ${slug} in .plans/ or .plans/archived/`);
  return p;
}

function defer(plansDir: string, slug: string): void {
  const p = findPlan(plansDir, slug);
  const { text, count } = deferOpenBoxes(p.text);
  const fm = p.front ?? { depends_on: [], unknown: [] };
  const next = withFrontmatter(text, {
    ...fm,
    status: 'done',
    completed: today(),
  });
  Deno.writeTextFileSync(`${plansDir}/${p.path}`, next);
  fmt(plansDir, [p.path]);
  console.log(`${p.path}: ${count} item(s) deferred [~]; status: done`);
  index(plansDir);
}

function archive(plansDir: string, slug: string): void {
  const p = findPlan(plansDir, slug);
  if (p.archived) throw new Error(`${p.path} is already archived`);
  const open = p.boxes.filter((b) => b.state === ' ');
  if (open.length) {
    throw new Error(
      `${p.path} has ${open.length} open [ ] (first on line ${
        open[0].line + 1
      }); tick, waive [-] or \`plans defer ${slug}\` first`,
    );
  }
  const from = p.path;
  const to = `archived/${slug}.md`;
  if (readOrNull(`${plansDir}/${to}`) !== null) {
    throw new Error(`${to} already exists`);
  }
  let text = p.text;
  const fm = p.front ?? { depends_on: [], unknown: [] };
  if (fm.status !== 'done' || !fm.completed) {
    text = withFrontmatter(text, {
      ...fm,
      status: 'done',
      completed: fm.completed ?? today(),
    });
  }
  // The moved file's own links, re-relativized from its new directory.
  text = rewriteLinks(text, dirname(from), () => null, dirname(to));
  Deno.writeTextFileSync(`${plansDir}/${to}`, text);
  Deno.removeSync(`${plansDir}/${from}`);
  // Links to it from every other markdown file under .plans/.
  const touched = [to];
  for (const f of allMarkdown(plansDir)) {
    if (f === to || (GENERATED as readonly string[]).includes(f)) continue;
    const before = Deno.readTextFileSync(`${plansDir}/${f}`);
    const after = rewriteLinks(
      before,
      dirname(f),
      (r) => (r === from ? to : null),
    );
    if (after !== before) {
      Deno.writeTextFileSync(`${plansDir}/${f}`, after);
      touched.push(f);
    }
  }
  fmt(plansDir, touched);
  const fixed = touched.length - 1;
  console.log(
    `moved .plans/${from} → .plans/${to}${
      fixed ? `; links fixed in ${fixed} file(s)` : ''
    }`,
  );
  index(plansDir);
}

function listDeferred(plansDir: string, olderThan: number | null): void {
  const now = today();
  const rows: string[] = [];
  const plans = listPlans(plansDir).sort((a, b) =>
    (a.front?.completed ?? '') < (b.front?.completed ?? '') ? -1 : 1
  );
  for (const p of plans) {
    const items = p.boxes.filter((b) => b.state === '~');
    if (!items.length) continue;
    const date = p.front?.completed;
    if (olderThan !== null && (!date || daysBetween(date, now) < olderThan)) {
      continue;
    }
    for (const b of items) {
      rows.push(
        `${date ?? p.front?.status ?? '?'}  ${p.path}:${b.line + 1}  ${b.text}`,
      );
    }
  }
  console.log(rows.join('\n') || '(none)');
}

async function main(args: string[]): Promise<number> {
  const [cmd, ...rest] = args;
  if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') {
    console.log(USAGE);
    return cmd ? 0 : 2;
  }
  const root = await findRoot();
  const plansDir = `${root}/.plans`;
  switch (cmd) {
    case 'index':
      index(plansDir);
      return 0;
    case 'check':
      return check(plansDir, root);
    case 'defer':
    case 'archive': {
      if (rest.length !== 1) {
        console.error(`usage: plans ${cmd} <slug>`);
        return 2;
      }
      (cmd === 'defer' ? defer : archive)(
        plansDir,
        rest[0].replace(/\.md$/, ''),
      );
      return 0;
    }
    case 'deferred': {
      let days: number | null = null;
      if (rest.length) {
        const m = rest[0] === '--older-than' && /^(\d+)d$/.exec(rest[1] ?? '');
        if (!m || rest.length !== 2) {
          console.error('usage: plans deferred [--older-than <N>d]');
          return 2;
        }
        days = Number(m[1]);
      }
      listDeferred(plansDir, days);
      return 0;
    }
    default:
      console.error(USAGE);
      return 2;
  }
}

if (import.meta.main) {
  try {
    Deno.exit(await main(Deno.args));
  } catch (e) {
    console.error(`plans: ${e instanceof Error ? e.message : e}`);
    Deno.exit(1);
  }
}
