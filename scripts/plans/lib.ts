// Plan state for `.plans/`: the plans' markdown files are the store; this module reads them,
// renders the generated index files, and checks the contract. No imports, no network, no git:
// every date comes from frontmatter, so output is the same on any clone, shallow or not.
//
// Layout (all paths relative to `.plans/`):
//   <slug>.md            a plan not yet archived (any status)
//   archived/<slug>.md   an archived plan (always `status: done`)
//   STANDING.md          hand-written standing rules, embedded into PLAN.md
//   PLAN.md, DEFERRED.md, archived/INDEX.md   generated; never edited by hand
// Upper-case file names are never plans.

export const STATUSES = ['pending', 'ready', 'in-progress', 'done'] as const;
export type Status = typeof STATUSES[number];

/** `[ ]` open (blocks done), `[x]` done, `[~]` deferred, `[-]` waived. */
export type BoxState = ' ' | 'x' | '~' | '-';

export interface Box {
  state: BoxState;
  /** The item's first line, without the `- [?] ` marker. */
  text: string;
  /** 0-based line index in the file. */
  line: number;
}

export interface Frontmatter {
  status?: string;
  depends_on: string[];
  completed?: string;
  /** Keys this tool does not know, kept so `check` can name them. */
  unknown: string[];
}

export interface Plan {
  slug: string;
  /** Relative to `.plans/`: `<slug>.md` or `archived/<slug>.md`. */
  path: string;
  archived: boolean;
  text: string;
  front: Frontmatter | null;
  /** The H1 without `# `. */
  title: string;
  /** The title with a leading `<slug> — ` / `<slug>: ` removed; may be empty. */
  summary: string;
  boxes: Box[];
  /** Whether the plan has a `## Validation` heading (any level). */
  hasValidation: boolean;
}

export const GENERATED = [
  'PLAN.md',
  'DEFERRED.md',
  'archived/INDEX.md',
] as const;
export const STANDING = 'STANDING.md';

/** How many deferred plans PLAN.md lists item by item; older ones collapse to one line. */
export const DEFERRED_DETAILED = 5;
/** How many collapsed "older deferred" lines PLAN.md shows before pointing at DEFERRED.md. */
export const DEFERRED_COLLAPSED = 10;
/** How many done plans PLAN.md's "Recently done" lists; the rest are in archived/INDEX.md. */
export const RECENT_DONE = 15;

const BOX_RE = /^(\s*[-*+] \[)([ xX~-])(\](?:\s|$))(.*)$/;
const FENCE_RE = /^\s*(```|~~~)/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// ---------------------------------------------------------------------------------------------
// Parsing

export function splitFrontmatter(
  text: string,
): { raw: string[] | null; body: string } {
  if (!text.startsWith('---\n')) return { raw: null, body: text };
  const end = text.indexOf('\n---\n', 3);
  if (end < 0) return { raw: null, body: text };
  return {
    raw: text.slice(4, end).split('\n'),
    body: text.slice(end + 5),
  };
}

export function parseFrontmatter(raw: string[]): Frontmatter {
  const fm: Frontmatter = { depends_on: [], unknown: [] };
  for (const line of raw) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    const m = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (!m) {
      fm.unknown.push(line);
      continue;
    }
    const [, key, value] = m;
    if (key === 'status') fm.status = value.trim();
    else if (key === 'completed') fm.completed = value.trim();
    else if (key === 'depends_on') {
      const v = value.trim();
      const inner = v.startsWith('[') && v.endsWith(']') ? v.slice(1, -1) : v;
      fm.depends_on = inner.split(',').map((s) => s.trim()).filter(Boolean);
    } else fm.unknown.push(key);
  }
  return fm;
}

export function renderFrontmatter(fm: Frontmatter): string {
  const lines = [`status: ${fm.status}`];
  if (fm.depends_on.length) {
    lines.push(`depends_on: [${fm.depends_on.join(', ')}]`);
  }
  if (fm.completed) lines.push(`completed: ${fm.completed}`);
  // A blank line after the closing `---`, as `deno fmt` wants it.
  return `---\n${lines.join('\n')}\n---\n\n`;
}

/** Calls `fn` for every line outside fenced code blocks. */
function eachProseLine(
  lines: string[],
  fn: (line: string, i: number) => void,
) {
  let fence: string | null = null;
  lines.forEach((line, i) => {
    const f = FENCE_RE.exec(line);
    if (f) {
      if (fence === null) fence = f[1];
      else if (f[1] === fence) fence = null;
      return;
    }
    if (fence === null) fn(line, i);
  });
}

export function parseBoxes(body: string, offset = 0): Box[] {
  const boxes: Box[] = [];
  eachProseLine(body.split('\n'), (line, i) => {
    const m = BOX_RE.exec(line);
    if (!m) return;
    const state = (m[2] === 'X' ? 'x' : m[2]) as BoxState;
    boxes.push({ state, text: m[4].trim(), line: i + offset });
  });
  return boxes;
}

export function parsePlan(path: string, text: string): Plan {
  const archived = path.startsWith('archived/');
  const slug = path.replace(/^archived\//, '').replace(/\.md$/, '');
  const { raw, body } = splitFrontmatter(text);
  const offset = raw ? raw.length + 2 : 0;
  const lines = body.split('\n');
  let title = '';
  let hasValidation = false;
  eachProseLine(lines, (line) => {
    if (!title && line.startsWith('# ')) title = line.slice(2).trim();
    if (/^#{1,6} Validation\s*$/.test(line)) hasValidation = true;
  });
  let summary = title;
  for (const sep of [' — ', ': ', ' - ']) {
    if (summary.startsWith(slug + sep)) {
      summary = summary.slice(slug.length + sep.length).trim();
      break;
    }
  }
  if (summary === slug) summary = '';
  return {
    slug,
    path,
    archived,
    text,
    front: raw ? parseFrontmatter(raw) : null,
    title,
    summary,
    boxes: parseBoxes(body, offset),
    hasValidation,
  };
}

/** Replaces the frontmatter (adding one when missing). */
export function withFrontmatter(text: string, fm: Frontmatter): string {
  return renderFrontmatter(fm) +
    splitFrontmatter(text).body.replace(/^\n+/, '');
}

/** `[ ]` → `[~]` outside fenced code; returns the new text and how many changed. */
export function deferOpenBoxes(text: string): { text: string; count: number } {
  const lines = text.split('\n');
  let count = 0;
  eachProseLine(lines, (line, i) => {
    const m = BOX_RE.exec(line);
    if (m && m[2] === ' ') {
      lines[i] = `${m[1]}~${m[3]}${m[4]}`;
      count++;
    }
  });
  return { text: lines.join('\n'), count };
}

// ---------------------------------------------------------------------------------------------
// Links

export interface Link {
  target: string;
  line: number;
}

/** Relative markdown link targets outside code (fenced or inline). */
export function relativeLinks(text: string): Link[] {
  const out: Link[] = [];
  eachProseLine(text.split('\n'), (line, i) => {
    const prose = line.replace(/`+[^`]*`+/g, '');
    for (const m of prose.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const t = m[1].replace(/^<|>$/g, '');
      if (/^([a-z][a-z0-9+.-]*:|#|\/)/i.test(t)) continue;
      out.push({ target: t, line: i });
    }
  });
  return out;
}

/** POSIX-style join + normalize, for paths relative to some root. */
export function normalize(path: string): string {
  const parts: string[] = [];
  for (const p of path.split('/')) {
    if (p === '' || p === '.') continue;
    if (p === '..' && parts.length && parts[parts.length - 1] !== '..') {
      parts.pop();
    } else parts.push(p);
  }
  return parts.join('/');
}

export function dirname(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}

/** The relative path from directory `fromDir` to `to` (both relative to the same root). */
export function relative(fromDir: string, to: string): string {
  const a = fromDir ? normalize(fromDir).split('/') : [];
  const b = normalize(to).split('/');
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/');
}

/**
 * Rewrites relative link targets in `text`. `map` gets each target resolved against `fileDir`
 * (anchor stripped) and returns the new resolved path, or null to keep the link as written.
 * The new link is made relative to `newDir` (defaults to `fileDir`).
 */
export function rewriteLinks(
  text: string,
  fileDir: string,
  map: (resolved: string) => string | null,
  newDir = fileDir,
): string {
  const lines = text.split('\n');
  eachProseLine(lines, (line, i) => {
    // Leave inline code alone: rewrite only the segments between code spans.
    const segments = line.split(/(`+[^`]*`+)/);
    for (let s = 0; s < segments.length; s += 2) {
      segments[s] = segments[s].replace(
        /\]\(([^)\s#]*)(#[^)\s]*)?((?:\s+"[^"]*")?)\)/g,
        (whole, target: string, anchor = '', title = '') => {
          if (!target || /^([a-z][a-z0-9+.-]*:|\/)/i.test(target)) return whole;
          const resolved = normalize(`${fileDir}/${target}`);
          const mapped = map(resolved);
          if (mapped === null && newDir === fileDir) return whole;
          const next = relative(newDir, mapped ?? resolved);
          return `](${next}${anchor}${title})`;
        },
      );
    }
    lines[i] = segments.join('');
  });
  return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------
// Rendering

function byCompletedDesc(a: Plan, b: Plan): number {
  const da = a.front?.completed ?? '';
  const db = b.front?.completed ?? '';
  if (da !== db) return da < db ? 1 : -1;
  return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
}

function bySlug(a: Plan, b: Plan): number {
  return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
}

/** A markdown link from a generated file in `fromDir` to a plan. */
function link(p: Plan, fromDir: string, anchor = ''): string {
  return `[${p.slug}](${relative(fromDir, p.path)}${anchor})`;
}

function oneLine(p: Plan, fromDir: string): string {
  return p.summary ? `${link(p, fromDir)} — ${p.summary}` : link(p, fromDir);
}

const isDone = (p: Plan) => p.front?.status === 'done';

function deferred(p: Plan): Box[] {
  return p.boxes.filter((b) => b.state === '~');
}

/** Plans with deferred items: not-yet-done ones first (by slug), then newest completed first. */
function deferredPlans(plans: Plan[]): Plan[] {
  const withItems = plans.filter((p) => deferred(p).length);
  return [
    ...withItems.filter((p) => !isDone(p)).sort(bySlug),
    ...withItems.filter(isDone).sort(byCompletedDesc),
  ];
}

function when(p: Plan): string {
  return isDone(p) ? p.front!.completed ?? 'done' : p.front?.status ?? '?';
}

function deferredBlock(p: Plan, fromDir: string): string[] {
  const out = [`### ${link(p, fromDir)} — ${when(p)}`, ''];
  if (p.hasValidation) {
    out.push(`How to run them: ${link(p, fromDir, '#validation')}.`, '');
  }
  for (const b of deferred(p)) out.push(`- ${b.text}`);
  out.push('');
  return out;
}

const HEADER = (what: string) =>
  `<!-- Generated by \`deno task plans index\` — do not edit by hand. ${what} -->`;

export function renderPlanMd(plans: Plan[], standing: string | null): string {
  const bySlugMap = new Map(plans.map((p) => [p.slug, p]));
  const open = plans.filter((p) => !p.archived && !isDone(p)).sort(bySlug);
  const blockers = (p: Plan) =>
    (p.front?.depends_on ?? []).filter((d) => !isDone(bySlugMap.get(d)!));
  const openCount = (p: Plan) => p.boxes.filter((b) => b.state === ' ').length;
  const entry = (p: Plan) => {
    let s = `- ${oneLine(p, '')}`;
    const n = openCount(p);
    if (n) s += ` (${n} open)`;
    const bl = blockers(p).filter((d) => bySlugMap.has(d));
    if (bl.length) {
      s += ` — blocked by ${
        bl.map((d) => link(bySlugMap.get(d)!, '')).join(', ')
      }`;
    }
    return s;
  };

  const out: string[] = [
    HEADER(
      'Edit the plans (frontmatter: status, depends_on, completed) or STANDING.md, then run it.',
    ),
    '',
    '# Plans',
    '',
    "Generated from each plan's frontmatter; `deno task plans check` fails when this file is",
    'stale. Every done plan: [archived/INDEX.md](archived/INDEX.md). Every deferred check:',
    '[DEFERRED.md](DEFERRED.md).',
    '',
  ];
  const section = (title: string, list: Plan[], note?: string) => {
    if (!list.length) return;
    out.push(`## ${title}`, '');
    if (note) out.push(note, '');
    for (const p of list) out.push(entry(p));
    out.push('');
  };
  section(
    'In progress',
    open.filter((p) => p.front?.status === 'in-progress'),
  );
  section(
    'Ready',
    open.filter((p) => p.front?.status === 'ready' && !blockers(p).length),
    'Designed, and every plan in `depends_on` is done.',
  );
  section(
    'Blocked',
    open.filter((p) => p.front?.status !== 'in-progress' && blockers(p).length),
  );
  section(
    'Pending',
    open.filter((p) => p.front?.status === 'pending' && !blockers(p).length),
    'Not ready to implement yet: decisions or design still open.',
  );
  section(
    'Done, not archived',
    plans.filter((p) => !p.archived && isDone(p)).sort(byCompletedDesc),
  );

  if (standing !== null) {
    const body = standing.replace(/^<!--[\s\S]*?-->\s*/, '').replace(
      /^# .*\n+/,
      '',
    ).trimEnd();
    out.push('## Standing rules', '', `From [${STANDING}](${STANDING}).`, '');
    out.push(body, '');
  }

  const dp = deferredPlans(plans);
  if (dp.length) {
    const total = dp.reduce((n, p) => n + deferred(p).length, 0);
    out.push(
      '## Deferred checks',
      '',
      `Items marked \`[~]\` — done for now, still outstanding: ${total} in ${dp.length} plans.`,
      'Run them, then tick `[x]`, or waive with `[-] … — waived: reason`. The newest',
      `${DEFERRED_DETAILED} plans are listed item by item; all are in [DEFERRED.md](DEFERRED.md).`,
      '',
    );
    for (const p of dp.slice(0, DEFERRED_DETAILED)) {
      out.push(...deferredBlock(p, ''));
    }
    const older = dp.slice(DEFERRED_DETAILED);
    if (older.length) {
      out.push('### Older', '');
      for (const p of older.slice(0, DEFERRED_COLLAPSED)) {
        out.push(
          `- ${link(p, '')}: ${deferred(p).length} deferred (${when(p)})`,
        );
      }
      const rest = older.slice(DEFERRED_COLLAPSED);
      if (rest.length) {
        const n = rest.reduce((k, p) => k + deferred(p).length, 0);
        out.push(
          `- ${rest.length} older plans with ${n} deferred: [DEFERRED.md](DEFERRED.md)`,
        );
      }
      out.push('');
    }
  }

  const done = plans.filter(isDone).sort(byCompletedDesc);
  if (done.length) {
    out.push('## Recently done', '');
    for (const p of done.slice(0, RECENT_DONE)) {
      out.push(`- ${p.front!.completed} ${oneLine(p, '')}`);
    }
    if (done.length > RECENT_DONE) {
      out.push(
        `- All ${done.length} done plans: [archived/INDEX.md](archived/INDEX.md)`,
      );
    }
    out.push('');
  }
  return out.join('\n');
}

export function renderArchivedIndex(plans: Plan[]): string {
  const done = plans.filter(isDone).sort(byCompletedDesc);
  const out = [
    HEADER("Edit the plans' frontmatter, then run it."),
    '',
    '# Done plans',
    '',
    `Every done plan, newest first (${done.length}). Archived plans are history, not current`,
    'behavior. Open work: [../PLAN.md](../PLAN.md).',
    '',
  ];
  for (const p of done) {
    const n = deferred(p).length;
    out.push(
      `- ${p.front!.completed} ${oneLine(p, 'archived')}${
        n ? ` (${n} deferred)` : ''
      }`,
    );
  }
  out.push('');
  return out.join('\n');
}

export function renderDeferredMd(plans: Plan[]): string {
  const dp = deferredPlans(plans);
  const total = dp.reduce((n, p) => n + deferred(p).length, 0);
  const out = [
    HEADER("Edit the plans' checkboxes, then run it."),
    '',
    '# Deferred checks',
    '',
    `Every \`[~]\` item, newest plan first: ${total} in ${dp.length} plans. Run them, then tick`,
    '`[x]` in the plan, or waive with `[-] … — waived: reason`.',
    '`docs/maintainers/manual-verification.md` is the how-to runbook for the release-side ones;',
    'this list is what is still outstanding.',
    '',
  ];
  for (const p of dp) out.push(...deferredBlock(p, ''));
  return out.join('\n');
}

export function renderAll(
  plans: Plan[],
  standing: string | null,
): Record<typeof GENERATED[number], string> {
  return {
    'PLAN.md': renderPlanMd(plans, standing),
    'DEFERRED.md': renderDeferredMd(plans),
    'archived/INDEX.md': renderArchivedIndex(plans),
  };
}

// ---------------------------------------------------------------------------------------------
// Checking

export function checkPlans(
  plans: Plan[],
  exists: (pathFromPlansDir: string) => boolean,
  extraFiles: { path: string; text: string }[] = [],
): string[] {
  const problems: string[] = [];
  const slugs = new Map<string, Plan>();
  for (const p of plans) {
    const prior = slugs.get(p.slug);
    if (prior) problems.push(`${p.path}: slug also used by ${prior.path}`);
    slugs.set(p.slug, p);
  }
  for (const p of plans) {
    const at = p.path;
    if (!p.front) {
      problems.push(`${at}: no frontmatter (needs at least \`status:\`)`);
      continue;
    }
    const fm = p.front;
    for (const k of fm.unknown) {
      problems.push(`${at}: unknown frontmatter: ${k}`);
    }
    if (!STATUSES.includes(fm.status as Status)) {
      problems.push(
        `${at}: status ${JSON.stringify(fm.status ?? '')} is not one of ${
          STATUSES.join(', ')
        }`,
      );
    }
    if (p.archived && fm.status !== 'done') {
      problems.push(`${at}: archived but status is ${fm.status}`);
    }
    if (fm.status === 'done') {
      if (!fm.completed) problems.push(`${at}: done without \`completed:\``);
      const open = p.boxes.filter((b) => b.state === ' ');
      if (open.length) {
        problems.push(
          `${at}: done with ${open.length} open [ ] (first on line ${
            open[0].line + 1
          }); tick, defer [~] or waive [-] them`,
        );
      }
    } else if (fm.completed) {
      problems.push(`${at}: \`completed:\` set but status is ${fm.status}`);
    }
    if (fm.completed && !validDate(fm.completed)) {
      problems.push(
        `${at}: completed ${fm.completed} is not a YYYY-MM-DD date`,
      );
    }
    for (const d of fm.depends_on) {
      if (d === p.slug) problems.push(`${at}: depends on itself`);
      else if (!slugs.has(d)) {
        problems.push(`${at}: depends_on ${d}: no such plan`);
      }
    }
  }
  // Cycles.
  const state = new Map<string, 1 | 2>();
  const visit = (s: string, trail: string[]) => {
    if (state.get(s) === 2) return;
    if (state.get(s) === 1) {
      problems.push(`dependency cycle: ${[...trail, s].join(' → ')}`);
      return;
    }
    state.set(s, 1);
    for (const d of slugs.get(s)?.front?.depends_on ?? []) {
      if (slugs.has(d)) visit(d, [...trail, s]);
    }
    state.set(s, 2);
  };
  for (const s of [...slugs.keys()].sort()) visit(s, []);

  for (const f of [...plans, ...extraFiles]) {
    const dir = dirname(f.path);
    for (const l of relativeLinks(f.text)) {
      const file = decodeURIComponent(l.target.replace(/#.*$/, ''));
      if (!file) continue;
      if (!exists(normalize(`${dir}/${file}`))) {
        problems.push(`${f.path}:${l.line + 1}: broken link ${l.target}`);
      }
    }
  }
  return problems;
}

export function validDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function daysBetween(from: string, to: string): number {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
      86_400_000,
  );
}
