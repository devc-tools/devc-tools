#!/usr/bin/env node
// plans 0.2.0 — plan state for `.plans/`. One file, no dependencies: runs on Node 18+ or Deno.
//
//   node .plans/plans.mjs <command>        deno run -A .plans/plans.mjs <command>
//
//   index                         regenerate PLAN.md, DEFERRED.md, archived/INDEX.md
//   check                         the contract (below); exit 1 on any problem
//   defer <slug>                  [ ] → [~], status: done, completed: today; regenerate
//   archive <slug>                move a plan with no [ ] left to archived/ (marking it
//                                 done), fix links to and from it; regenerate
//   deferred [--older-than <N>d]  list deferred [~] items (read-only)
//   version
//
// The working directory never matters: the repo root is found with git, else by walking up to
// a directory holding `.plans/` (from the cwd, then from this file).
//
// THE STORE is the plans' markdown. Layout, relative to `.plans/`:
//   <slug>.md             a plan not yet archived (any status)
//   archived/<slug>.md    an archived plan (always done)
//   STANDING.md           optional, hand-written; embedded into PLAN.md
//   PLAN.md, DEFERRED.md, archived/INDEX.md   generated — never edit by hand
// Plans are the `.md` files whose names start with a lower-case letter or digit; nothing else
// under `.plans/` (design docs, other folders) is read or checked, except that `archive` fixes
// links to a moved plan in any markdown under `.plans/`.
//
// A PLAN starts with frontmatter (only these keys) and an H1:
//   ---
//   status: ready               # pending | ready | in-progress | done
//   depends_on: [other-slug]    # optional
//   completed: 2026-12-11       # done plans only
//   ---
//
//   # <slug> — one line on what it does   (the text after "<slug> — " is its summary)
//
// pending: not ready (design or decisions open). ready: designed; listed as Ready once every
// depends_on plan is done, else Blocked. Checkboxes: [ ] open, [x] done, [~] deferred (done for
// now, still outstanding), [-] waived (`— waived: reason`). A done plan has no [ ] left;
// dependents unblock when a plan is done, deferred items notwithstanding.
//
// DEFERRED ITEMS stay on their line in the plan (`- [~] …`; markdown previews show `[~]` as
// text, not a checkbox) and are listed: PLAN.md's "Deferred checks" shows the 5 most recently
// completed plans item by item and 10 more as one line each; DEFERRED.md has every one, newest
// plan first, linked to the plan's `## Validation` when it has one; `deferred` prints them as
// `date  path:line  item` (`--older-than 90d` for old ones to batch-waive). To clear one, edit
// its line in the plan to [x] (done) or [-] … — waived: reason, then run `index`. A [~] never
// fails `check`, however old.
//
// CHECK is the gate to run before starting work: `ok` means the contract below holds. A
// `.plans/` on the OLD LAYOUT (a `pending/` or `implemented/` folder, a lower-case `plan.md`
// index, or plans none of which have frontmatter) fails with one line saying so instead of a
// list of problems: it needs migrating (the plan-orchestrating skill's migrating.md), not
// fixing. Any other failure lists its problems: not a safe starting point until they are fixed.
//
// CHECK fails on: a stale or hand-edited generated file; a plan without frontmatter, with an
// unknown key or status, `completed` missing or malformed on a done plan (or set on one that is
// not); an archived plan that is not done; a done plan with [ ] left; a depends_on naming no
// plan, or a cycle; a broken relative link in a plan, STANDING.md or a generated file. Age never
// fails it.
//
// Output is deterministic — dates come from frontmatter, never git — so it is the same on any
// clone, shallow or not. The tool runs no formatter; what it writes is already in the layout
// `deno fmt` keeps (with proseWrap: preserve).

import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import process from 'node:process';

export const VERSION = '0.2.0';
export const STATUSES = ['pending', 'ready', 'in-progress', 'done'];
export const GENERATED = ['PLAN.md', 'DEFERRED.md', 'archived/INDEX.md'];
export const STANDING = 'STANDING.md';

/** How many deferred plans PLAN.md lists item by item; older ones collapse to one line. */
export const DEFERRED_DETAILED = 5;
/** How many collapsed "older deferred" lines PLAN.md shows before pointing at DEFERRED.md. */
export const DEFERRED_COLLAPSED = 10;
/** How many done plans PLAN.md's "Recently done" lists; the rest are in archived/INDEX.md. */
export const RECENT_DONE = 15;

/**
 * @typedef {' ' | 'x' | '~' | '-'} BoxState
 * @typedef {{ state: BoxState, text: string, line: number }} Box  line is 0-based in the file
 * @typedef {{ status?: string, depends_on: string[], completed?: string, unknown: string[] }} Frontmatter
 * @typedef {{
 *   slug: string, path: string, archived: boolean, text: string,
 *   front: Frontmatter | null, title: string, summary: string,
 *   boxes: Box[], hasValidation: boolean,
 * }} Plan  path is relative to .plans/
 */

const BOX_RE = /^(\s*)([-*+] \[)([ xX~-])(\](?:\s|$))(.*)$/;
const FENCE_RE = /^\s*(```|~~~)/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// ---------------------------------------------------------------------------------------------
// Parsing

/** @param {string} text @returns {{ raw: string[] | null, body: string }} */
export function splitFrontmatter(text) {
  if (!text.startsWith('---\n')) return { raw: null, body: text };
  const end = text.indexOf('\n---\n', 3);
  if (end < 0) return { raw: null, body: text };
  return { raw: text.slice(4, end).split('\n'), body: text.slice(end + 5) };
}

/** @param {string[]} raw @returns {Frontmatter} */
export function parseFrontmatter(raw) {
  /** @type {Frontmatter} */
  const fm = { depends_on: [], unknown: [] };
  for (const line of raw) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    const m = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (!m) {
      fm.unknown.push(line);
      continue;
    }
    const [, key, value] = m;
    const v = value.replace(/\s+#.*$/, '').trim();
    if (key === 'status') fm.status = v;
    else if (key === 'completed') fm.completed = v;
    else if (key === 'depends_on') {
      const inner = v.startsWith('[') && v.endsWith(']') ? v.slice(1, -1) : v;
      fm.depends_on = inner.split(',').map((s) => s.trim()).filter(Boolean);
    } else fm.unknown.push(key);
  }
  return fm;
}

/** @param {Frontmatter} fm */
export function renderFrontmatter(fm) {
  const lines = [`status: ${fm.status}`];
  if (fm.depends_on.length) {
    lines.push(`depends_on: [${fm.depends_on.join(', ')}]`);
  }
  if (fm.completed) lines.push(`completed: ${fm.completed}`);
  // A blank line after the closing `---`, as `deno fmt` wants it.
  return `---\n${lines.join('\n')}\n---\n\n`;
}

/**
 * Calls `fn` for every line outside fenced code blocks.
 * @param {string[]} lines @param {(line: string, i: number) => void} fn
 */
function eachProseLine(lines, fn) {
  /** @type {string | null} */
  let fence = null;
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

/** @param {string} body @param {number} [offset] @returns {Box[]} */
export function parseBoxes(body, offset = 0) {
  /** @type {Box[]} */
  const boxes = [];
  eachProseLine(body.split('\n'), (line, i) => {
    const m = BOX_RE.exec(line);
    if (!m) return;
    const state = /** @type {BoxState} */ (m[3] === 'X' ? 'x' : m[3]);
    boxes.push({ state, text: m[5].trim(), line: i + offset });
  });
  return boxes;
}

/** @param {string} p relative to .plans/ @param {string} text @returns {Plan} */
export function parsePlan(p, text) {
  const archived = p.startsWith('archived/');
  const slug = p.replace(/^archived\//, '').replace(/\.md$/, '');
  const { raw, body } = splitFrontmatter(text);
  const offset = raw ? raw.length + 2 : 0;
  let title = '';
  let hasValidation = false;
  eachProseLine(body.split('\n'), (line) => {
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
    path: p,
    archived,
    text,
    front: raw ? parseFrontmatter(raw) : null,
    title,
    summary,
    boxes: parseBoxes(body, offset),
    hasValidation,
  };
}

/** Replaces the frontmatter (adding one when missing). @param {string} text @param {Frontmatter} fm */
export function withFrontmatter(text, fm) {
  return renderFrontmatter(fm) +
    splitFrontmatter(text).body.replace(/^\n+/, '');
}

/**
 * `[ ]` → `[~]` outside fenced code. A task item's continuation lines are indented under its
 * text (6 columns past the marker); a `[~]` item is a plain list item, whose continuations sit
 * 2 past the marker — so they move 4 left, as a markdown formatter would move them.
 * @param {string} text @returns {{ text: string, count: number }}
 */
export function deferOpenBoxes(text) {
  const lines = text.split('\n');
  /** @type {number[]} */
  const opened = [];
  eachProseLine(lines, (line, i) => {
    const m = BOX_RE.exec(line);
    if (m && m[3] === ' ') {
      lines[i] = `${m[1]}${m[2]}~${m[4]}${m[5]}`;
      opened.push(i);
    }
  });
  const indent = (/** @type {string} */ l) => l.length - l.trimStart().length;
  for (const i of opened) {
    const base = indent(lines[i]);
    // The item runs while lines are indented past its marker (blank lines included when the
    // item goes on after them); within it, lines at 6+ past the marker move 4 left — up to a
    // nested list item, whose lines keep their own indentation.
    for (let j = i + 1; j < lines.length; j++) {
      if (lines[j].trim() === '') {
        let k = j + 1;
        while (k < lines.length && lines[k].trim() === '') k++;
        if (k >= lines.length || indent(lines[k]) <= base) break;
        continue;
      }
      if (indent(lines[j]) <= base) break;
      if (/^\s*([-*+]|\d+[.)])\s/.test(lines[j])) break;
      if (indent(lines[j]) >= base + 6) lines[j] = lines[j].slice(4);
    }
  }
  return { text: lines.join('\n'), count: opened.length };
}

// ---------------------------------------------------------------------------------------------
// Links (paths are POSIX, relative to .plans/)

/** Relative markdown link targets outside code. @param {string} text */
export function relativeLinks(text) {
  /** @type {{ target: string, line: number }[]} */
  const out = [];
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

/** @param {string} p */
export function normalize(p) {
  /** @type {string[]} */
  const parts = [];
  for (const s of p.split('/')) {
    if (s === '' || s === '.') continue;
    if (s === '..' && parts.length && parts[parts.length - 1] !== '..') {
      parts.pop();
    } else parts.push(s);
  }
  return parts.join('/');
}

/** @param {string} p */
export function dirname(p) {
  const i = p.lastIndexOf('/');
  return i < 0 ? '' : p.slice(0, i);
}

/** The relative path from directory `fromDir` to `to`. @param {string} fromDir @param {string} to */
export function relative(fromDir, to) {
  const a = fromDir ? normalize(fromDir).split('/') : [];
  const b = normalize(to).split('/');
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/');
}

/**
 * Rewrites relative link targets. `map` gets each target resolved against `fileDir` (anchor
 * stripped) and returns its new resolved path, or null to keep it; links are then made
 * relative to `newDir` (default `fileDir`).
 * @param {string} text @param {string} fileDir
 * @param {(resolved: string) => string | null} map @param {string} [newDir]
 */
export function rewriteLinks(text, fileDir, map, newDir = fileDir) {
  const lines = text.split('\n');
  eachProseLine(lines, (line, i) => {
    // Leave inline code alone: rewrite only the segments between code spans.
    const segments = line.split(/(`+[^`]*`+)/);
    for (let s = 0; s < segments.length; s += 2) {
      segments[s] = segments[s].replace(
        /\]\(([^)\s#]*)(#[^)\s]*)?((?:\s+"[^"]*")?)\)/g,
        (whole, target, anchor = '', title = '') => {
          if (!target || /^([a-z][a-z0-9+.-]*:|\/)/i.test(target)) return whole;
          const resolved = normalize(`${fileDir}/${target}`);
          const mapped = map(resolved);
          if (mapped === null && newDir === fileDir) return whole;
          return `](${relative(newDir, mapped ?? resolved)}${anchor}${title})`;
        },
      );
    }
    lines[i] = segments.join('');
  });
  return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------
// Rendering

/** @param {Plan} a @param {Plan} b */
function bySlug(a, b) {
  return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
}

/** Newest `completed` first, then by slug. @param {Plan} a @param {Plan} b */
function byCompletedDesc(a, b) {
  const da = a.front?.completed ?? '';
  const db = b.front?.completed ?? '';
  if (da !== db) return da < db ? 1 : -1;
  return bySlug(a, b);
}

/** @param {Plan} p @param {string} fromDir @param {string} [anchor] */
function link(p, fromDir, anchor = '') {
  return `[${p.slug}](${relative(fromDir, p.path)}${anchor})`;
}

/** @param {Plan} p @param {string} fromDir */
function oneLine(p, fromDir) {
  return p.summary ? `${link(p, fromDir)} — ${p.summary}` : link(p, fromDir);
}

/** @param {Plan | undefined} p */
const isDone = (p) => p?.front?.status === 'done';
/** @param {Plan} p */
const deferred = (p) => p.boxes.filter((b) => b.state === '~');
/** @param {Plan} p */
const when = (
  p,
) => (isDone(p) ? p.front?.completed ?? 'done' : p.front?.status ?? '?');

/** Plans with deferred items: not-yet-done ones first, then newest completed first. @param {Plan[]} plans */
function deferredPlans(plans) {
  const withItems = plans.filter((p) => deferred(p).length);
  return [
    ...withItems.filter((p) => !isDone(p)).sort(bySlug),
    ...withItems.filter(isDone).sort(byCompletedDesc),
  ];
}

/** @param {Plan} p @param {string} fromDir */
function deferredBlock(p, fromDir) {
  const out = [`### ${link(p, fromDir)} — ${when(p)}`, ''];
  if (p.hasValidation) {
    out.push(`How to run them: ${link(p, fromDir, '#validation')}.`, '');
  }
  for (const b of deferred(p)) out.push(`- ${b.text}`);
  out.push('');
  return out;
}

/** @param {string} what */
const header = (what) =>
  `<!-- Generated by \`plans index\` — do not edit by hand. ${what} -->`;

/** @param {Plan[]} plans @param {string | null} standing */
export function renderPlanMd(plans, standing) {
  const bySlugMap = new Map(plans.map((p) => [p.slug, p]));
  const open = plans.filter((p) => !p.archived && !isDone(p)).sort(bySlug);
  /** @param {Plan} p */
  const blockers = (p) =>
    (p.front?.depends_on ?? []).filter((d) =>
      bySlugMap.has(d) && !isDone(bySlugMap.get(d))
    );
  /** @param {Plan} p */
  const entry = (p) => {
    let s = `- ${oneLine(p, '')}`;
    const n = p.boxes.filter((b) => b.state === ' ').length;
    if (n) s += ` (${n} open)`;
    const bl = blockers(p);
    if (bl.length) {
      s += ` — blocked by ${
        bl.map((d) => link(/** @type {Plan} */ (bySlugMap.get(d)), '')).join(
          ', ',
        )
      }`;
    }
    return s;
  };

  const out = [
    header(
      'Edit the plans (frontmatter: status, depends_on, completed) or STANDING.md, then run it.',
    ),
    '',
    '# Plans',
    '',
    "Generated from each plan's frontmatter; `plans check` fails when this file is",
    'stale. Every done plan: [archived/INDEX.md](archived/INDEX.md). Every deferred check:',
    '[DEFERRED.md](DEFERRED.md).',
    '',
  ];
  /** @param {string} title @param {Plan[]} list @param {string} [note] */
  const section = (title, list, note) => {
    if (!list.length) return;
    out.push(`## ${title}`, '');
    if (note) out.push(note, '');
    for (const p of list) out.push(entry(p));
    out.push('');
  };
  section('In progress', open.filter((p) => p.front?.status === 'in-progress'));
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
      out.push(`- ${p.front?.completed} ${oneLine(p, '')}`);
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

/** @param {Plan[]} plans */
export function renderArchivedIndex(plans) {
  const done = plans.filter(isDone).sort(byCompletedDesc);
  const out = [
    header("Edit the plans' frontmatter, then run it."),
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
      `- ${p.front?.completed} ${oneLine(p, 'archived')}${
        n ? ` (${n} deferred)` : ''
      }`,
    );
  }
  out.push('');
  return out.join('\n');
}

/** @param {Plan[]} plans */
export function renderDeferredMd(plans) {
  const dp = deferredPlans(plans);
  const total = dp.reduce((n, p) => n + deferred(p).length, 0);
  const out = [
    header("Edit the plans' checkboxes, then run it."),
    '',
    '# Deferred checks',
    '',
    `Every \`[~]\` item, newest plan first: ${total} in ${dp.length} plans. Run them, then tick`,
    '`[x]` in the plan, or waive with `[-] … — waived: reason`.',
    '',
  ];
  for (const p of dp) out.push(...deferredBlock(p, ''));
  return out.join('\n');
}

/** @param {Plan[]} plans @param {string | null} standing @returns {Record<string, string>} */
export function renderAll(plans, standing) {
  return {
    'PLAN.md': renderPlanMd(plans, standing),
    'DEFERRED.md': renderDeferredMd(plans),
    'archived/INDEX.md': renderArchivedIndex(plans),
  };
}

// ---------------------------------------------------------------------------------------------
// Checking

/** @param {string} s */
export function validDate(s) {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** @param {string} from @param {string} to */
export function daysBetween(from, to) {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
      86_400_000,
  );
}

/**
 * @param {Plan[]} plans
 * @param {(pathFromPlansDir: string) => boolean} exists
 * @param {{ path: string, text: string }[]} [extraFiles] also link-checked
 * @returns {string[]}
 */
export function checkPlans(plans, exists, extraFiles = []) {
  /** @type {string[]} */
  const problems = [];
  /** @type {Map<string, Plan>} */
  const slugs = new Map();
  for (const p of plans) {
    const prior = slugs.get(p.slug);
    if (prior) problems.push(`${p.path}: slug also used by ${prior.path}`);
    slugs.set(p.slug, p);
  }
  for (const p of plans) {
    const at = p.path;
    const fm = p.front;
    if (!fm) {
      problems.push(`${at}: no frontmatter (needs at least \`status:\`)`);
      continue;
    }
    for (const k of fm.unknown) {
      problems.push(`${at}: unknown frontmatter: ${k}`);
    }
    if (!STATUSES.includes(fm.status ?? '')) {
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
  /** @type {Map<string, 1 | 2>} */
  const state = new Map();
  /** @param {string} s @param {string[]} trail */
  const visit = (s, trail) => {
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
      let file = l.target.replace(/#.*$/, '');
      try {
        file = decodeURIComponent(file);
      } catch { /* keep as written */ }
      if (file && !exists(normalize(`${dir}/${file}`))) {
        problems.push(`${f.path}:${l.line + 1}: broken link ${l.target}`);
      }
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------
// The command line

const USAGE = `usage: plans <command>

  index                         regenerate PLAN.md, DEFERRED.md, archived/INDEX.md
  check                         fail on a stale index, bad frontmatter, missing deps,
                                broken links, or open [ ] on a done plan
  defer <slug>                  [ ] → [~], status: done, completed: today; regenerate
  archive <slug>                move a plan with no [ ] left to archived/ (marking it done),
                                fix links to and from it; regenerate
  deferred [--older-than <N>d]  list deferred [~] items (read-only)
  version

Run as \`node .plans/plans.mjs\` or \`deno run -A .plans/plans.mjs\`, from anywhere in the repo.`;

/** @param {string} dir */
const hasPlans = (dir) => {
  try {
    return fs.statSync(path.join(dir, '.plans')).isDirectory();
  } catch {
    return false;
  }
};

export function findRoot() {
  try {
    const dir = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (dir && hasPlans(dir)) return dir;
  } catch { /* no git, or not a repo */ }
  const starts = [process.cwd()];
  if (import.meta.url.startsWith('file:')) {
    starts.push(path.dirname(fileURLToPath(import.meta.url)));
  }
  for (const start of starts) {
    let dir = path.resolve(start);
    for (;;) {
      if (hasPlans(dir)) return dir;
      const up = path.dirname(dir);
      if (up === dir) break;
      dir = up;
    }
  }
  throw new Error(
    'no .plans/ directory found (looked via git, then up from cwd and this file)',
  );
}

/** @param {string} name */
const isPlanFile = (name) => name.endsWith('.md') && /^[a-z0-9]/.test(name);

/** @param {string} p */
function readOrNull(p) {
  try {
    return fs.readFileSync(p, 'utf8');
  } catch {
    return null;
  }
}

/** @param {string} plansDir @returns {Plan[]} */
export function listPlans(plansDir) {
  /** @type {Plan[]} */
  const plans = [];
  for (const sub of ['', 'archived/']) {
    let entries;
    try {
      entries = fs.readdirSync(path.join(plansDir, sub), {
        withFileTypes: true,
      });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isFile() || !isPlanFile(e.name)) continue;
      const p = sub + e.name;
      plans.push(parsePlan(p, fs.readFileSync(path.join(plansDir, p), 'utf8')));
    }
  }
  return plans.sort((a, b) => (a.path < b.path ? -1 : 1));
}

/** Every markdown file under `.plans/`, relative to it. @param {string} plansDir @param {string} [sub] */
function allMarkdown(plansDir, sub = '') {
  /** @type {string[]} */
  const out = [];
  for (
    const e of fs.readdirSync(path.join(plansDir, sub), { withFileTypes: true })
  ) {
    const p = sub ? `${sub}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...allMarkdown(plansDir, p));
    else if (e.isFile() && e.name.endsWith('.md')) out.push(p);
  }
  return out.sort();
}

function today() {
  const d = new Date();
  const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** @param {string} plansDir */
function index(plansDir) {
  const files = renderAll(
    listPlans(plansDir),
    readOrNull(path.join(plansDir, STANDING)),
  );
  for (const [name, text] of Object.entries(files)) {
    const p = path.join(plansDir, name);
    if (readOrNull(p) === text) continue;
    fs.writeFileSync(p, text);
    console.log(`wrote .plans/${name}`);
  }
}

/**
 * Signs that `.plans/` predates this tool. Names are compared exactly, so a generated `PLAN.md`
 * is never mistaken for the old `plan.md` on a case-insensitive disk.
 * @param {string} plansDir @param {Plan[]} plans @returns {string[]}
 */
export function legacyLayout(plansDir, plans) {
  /** @type {string[]} */
  const signs = [];
  let names = /** @type {fs.Dirent[]} */ ([]);
  try {
    names = fs.readdirSync(plansDir, { withFileTypes: true });
  } catch { /* no .plans/ */ }
  for (const d of ['pending', 'implemented']) {
    if (names.some((e) => e.isDirectory() && e.name === d)) signs.push(`${d}/`);
  }
  if (names.some((e) => e.isFile() && e.name === 'plan.md')) {
    signs.push('plan.md');
  }
  const real = plans.filter((p) => p.slug !== 'plan');
  if (real.length && real.every((p) => !p.front)) {
    signs.push('no plan has frontmatter');
  }
  return signs;
}

/** @param {string} plansDir */
function check(plansDir) {
  const plans = listPlans(plansDir);
  const legacy = legacyLayout(plansDir, plans);
  if (legacy.length) {
    console.error(
      `plans check: old layout (${
        legacy.join(', ')
      }): migrate it, see migrating.md in the plan-orchestrating skill; do not fix piecemeal`,
    );
    return 1;
  }
  const standing = readOrNull(path.join(plansDir, STANDING));
  /** @param {string} p */
  const exists = (p) =>
    GENERATED.includes(p) || fs.existsSync(path.join(plansDir, p));
  const extra = standing === null ? [] : [{ path: STANDING, text: standing }];
  const problems = checkPlans(plans, exists, extra).map((p) =>
    p.startsWith('dependency') ? p : `.plans/${p}`
  );
  for (const [name, text] of Object.entries(renderAll(plans, standing))) {
    const have = readOrNull(path.join(plansDir, name));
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
  for (const p of problems) console.error(p);
  if (problems.length) {
    console.error(
      `plans check: ${problems.length} problem(s) — not a safe starting point: assess and fix these before starting work`,
    );
    return 1;
  }
  console.log(`plans check: ok (${plans.length} plans)`);
  return 0;
}

/** @param {string} plansDir @param {string} slug */
function findPlan(plansDir, slug) {
  const p = listPlans(plansDir).find((p) => p.slug === slug);
  if (!p) throw new Error(`no plan ${slug} in .plans/ or .plans/archived/`);
  return p;
}

/** @param {Frontmatter | null} fm @returns {Frontmatter} */
const orEmpty = (fm) => fm ?? { depends_on: [], unknown: [] };

/** @param {string} plansDir @param {string} slug */
function defer(plansDir, slug) {
  const p = findPlan(plansDir, slug);
  const { text, count } = deferOpenBoxes(p.text);
  const next = withFrontmatter(text, {
    ...orEmpty(p.front),
    status: 'done',
    completed: today(),
  });
  fs.writeFileSync(path.join(plansDir, p.path), next);
  console.log(`${p.path}: ${count} item(s) deferred [~]; status: done`);
  index(plansDir);
}

/** @param {string} plansDir @param {string} slug */
function archive(plansDir, slug) {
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
  if (fs.existsSync(path.join(plansDir, to))) {
    throw new Error(`${to} already exists`);
  }
  let text = p.text;
  const fm = orEmpty(p.front);
  if (fm.status !== 'done' || !fm.completed) {
    text = withFrontmatter(text, {
      ...fm,
      status: 'done',
      completed: fm.completed ?? today(),
    });
  }
  // The moved file's own links, re-relativized from its new directory.
  text = rewriteLinks(text, dirname(from), () => null, dirname(to));
  fs.mkdirSync(path.join(plansDir, 'archived'), { recursive: true });
  fs.writeFileSync(path.join(plansDir, to), text);
  fs.unlinkSync(path.join(plansDir, from));
  // Links to it from every other markdown file under .plans/.
  let fixed = 0;
  for (const f of allMarkdown(plansDir)) {
    if (f === to || GENERATED.includes(f)) continue;
    const before = fs.readFileSync(path.join(plansDir, f), 'utf8');
    const after = rewriteLinks(
      before,
      dirname(f),
      (r) => (r === from ? to : null),
    );
    if (after !== before) {
      fs.writeFileSync(path.join(plansDir, f), after);
      fixed++;
    }
  }
  console.log(
    `moved .plans/${from} → .plans/${to}${
      fixed ? `; links fixed in ${fixed} file(s)` : ''
    }`,
  );
  index(plansDir);
}

/** @param {string} plansDir @param {number | null} olderThan */
function listDeferred(plansDir, olderThan) {
  const now = today();
  /** @type {string[]} */
  const rows = [];
  const plans = listPlans(plansDir).sort((a, b) =>
    (a.front?.completed ?? '') < (b.front?.completed ?? '') ? -1 : 1
  );
  for (const p of plans) {
    const items = deferred(p);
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

/** @param {string[]} args @returns {number} */
export function main(args) {
  const [cmd, ...rest] = args;
  if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') {
    console.log(USAGE);
    return cmd ? 0 : 2;
  }
  if (cmd === 'version' || cmd === '--version') {
    console.log(`plans ${VERSION}`);
    return 0;
  }
  const plansDir = path.join(findRoot(), '.plans');
  switch (cmd) {
    case 'index':
      index(plansDir);
      return 0;
    case 'check':
      return check(plansDir);
    case 'defer':
    case 'archive':
      if (rest.length !== 1) {
        console.error(`usage: plans ${cmd} <slug>`);
        return 2;
      }
      (cmd === 'defer' ? defer : archive)(
        plansDir,
        rest[0].replace(/\.md$/, ''),
      );
      return 0;
    case 'deferred': {
      /** @type {number | null} */
      let days = null;
      if (rest.length) {
        const m = rest[0] === '--older-than'
          ? /^(\d+)d$/.exec(rest[1] ?? '')
          : null;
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

/** True when this file is the program, not an import (Node and Deno). */
function isMain() {
  // @ts-ignore: import.meta.main is Deno's (and Node 24's)
  if (typeof import.meta.main === 'boolean') return import.meta.main;
  const argv1 = process.argv[1];
  if (!argv1) return false;
  try {
    return import.meta.url === pathToFileURL(fs.realpathSync(argv1)).href;
  } catch {
    return false;
  }
}

if (isMain()) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    console.error(`plans: ${e instanceof Error ? e.message : e}`);
    process.exitCode = 1;
  }
}
