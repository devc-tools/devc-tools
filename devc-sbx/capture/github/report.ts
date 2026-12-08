// The devc-sbx-gh-api capture report: the proxy's capture lines (proxy.log) placed in the gh
// command that made them (commands.tsv, from driver.sh), as Markdown on stdout.
//
//   deno run --allow-read report.ts OUT_DIR OWNER/REPO > OUT_DIR/report.md
//
// The report holds the test repo's name and the object ids the requests named, never a token or
// a body (the proxy never logs them). Its last section, "By group", is the input for the plan's
// catalog: each group's distinct requests, paths templated.

/** One gh command run by driver.sh. */
export interface Command {
  /** Seconds since the epoch (milliseconds kept). */
  start: number;
  end: number;
  exit: number;
  group: string;
  name: string;
  argv: string;
}

/** One line of the proxy's log (the fields the report reads). */
export interface LogLine {
  /** Milliseconds since the epoch. */
  t: number;
  op?: string;
  event?: string;
  msg?: string;
  host?: string;
  method?: string;
  path?: string;
  query?: string[];
  auth?: string;
  token?: boolean;
  status?: number;
  verdict?: string;
  reason?: string;
  graphql?: {
    operations?: { type: string; name?: string; fields: string[] }[];
    variables?: string[];
    args?: string[];
    error?: string;
  };
}

/** commands.tsv: start, end, exit, group, name, argv, tab-separated. */
export function parseCommands(text: string): Command[] {
  const out: Command[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    const [start, end, exit, group, name, ...argv] = line.split('\t');
    out.push({
      start: Number(start),
      end: Number(end),
      exit: Number(exit),
      group,
      name,
      argv: argv.join(' ').trim(),
    });
  }
  return out;
}

/** The proxy's JSON lines; anything else (a docker logs prefix, a Go panic) is skipped. */
export function parseLog(text: string): LogLine[] {
  const out: LogLine[] = [];
  for (const line of text.split('\n')) {
    const i = line.indexOf('{');
    if (i < 0) continue;
    try {
      const v = JSON.parse(line.slice(i));
      const t = Date.parse(v.t);
      if (Number.isNaN(t)) continue;
      out.push({ ...v, t });
    } catch {
      // not a log line
    }
  }
  return out;
}

/** Each command's log lines (by time: start ≤ t ≤ end), and the lines in no command. */
export function attribute(
  commands: Command[],
  lines: LogLine[],
): { byCommand: LogLine[][]; outside: LogLine[] } {
  const byCommand: LogLine[][] = commands.map(() => []);
  const outside: LogLine[] = [];
  for (const l of lines) {
    if (l.event !== undefined) continue;
    const i = commands.findIndex((c) =>
      l.t >= Math.floor(c.start * 1000) && l.t <= Math.ceil(c.end * 1000)
    );
    if (i < 0) outside.push(l);
    else byCommand[i].push(l);
  }
  return { byCommand, outside };
}

/**
 * A REST path with its variable parts named: /repos/{owner}/{repo}/…, numbers {n}, a ref, file,
 * tag or label name {name}. `repo` is the capture's OWNER/REPO.
 */
export function templatePath(path: string, repo: string): string {
  const [owner, name] = repo.toLowerCase().split('/');
  const segs = path.split('/');
  const out: string[] = [];
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const prev = out[out.length - 1];
    if (prev === 'repos' && s.toLowerCase() === owner) out.push('{owner}');
    else if (
      prev === '{owner}' && segs[i - 2] === 'repos' && s.toLowerCase() === name
    ) {
      out.push('{repo}');
    } else if (
      ['contents', 'heads', 'tags', 'labels'].includes(prev ?? '') &&
      out.includes('{repo}')
    ) {
      // A ref, a file path, a tag or a label: the rest of the path.
      out.push('{name}');
      break;
    } else if (/^\d+$/.test(s)) out.push('{n}');
    else out.push(s);
  }
  return out.join('/');
}

/** One request as the catalog will match it. */
export function shape(l: LogLine, repo: string): string {
  if (l.op !== 'capture') {
    return `${l.op ?? '?'} ${l.host ?? '?'}${
      l.verdict === 'refuse' ? ` (refused: ${l.reason ?? ''})` : ''
    }`;
  }
  const base = `${l.method} ${l.host}${templatePath(l.path ?? '', repo)}`;
  const g = l.graphql;
  if (g === undefined) return base;
  if (g.error !== undefined) return `${base} (${g.error})`;
  return `${base} ${
    (g.operations ?? []).map((o) => `${o.type} ${o.fields.join(',')}`).join(
      '; ',
    )
  }`;
}

function cell(s: string): string {
  return s.replaceAll('|', '\\|').replaceAll('\n', ' ');
}

/** The report, as Markdown. */
export function render(
  repo: string,
  commands: Command[],
  lines: LogLine[],
): string {
  const { byCommand, outside } = attribute(commands, lines);
  const out: string[] = [];
  const p = (s = '') => out.push(s);
  const captured = lines.filter((l) => l.op === 'capture');
  p('# devc-sbx-gh-api capture report');
  p();
  p(
    `Test repo: \`${repo}\`. ${commands.length} commands, ${captured.length} API requests captured, ` +
      `${outside.length} log lines in no command.`,
  );
  p();
  p(
    "Holds the test repo's name and the ids the requests named; no token, no request or response body.",
  );
  if (!lines.some((l) => l.event === 'capture')) {
    p();
    p(
      '**The proxy log has no capture event: was the proxy started in the capture mode?**',
    );
  }
  const leaked = captured.filter((l) => l.auth === 'placeholder' && !l.token);
  if (leaked.length > 0) {
    p();
    p(
      `**${leaked.length} request(s) carried the placeholder but got no token** (the proxy had no GitHub credential).`,
    );
  }

  p();
  p('## By command');
  commands.forEach((c, i) => {
    p();
    p(`### ${c.group} · ${c.name} (exit ${c.exit})`);
    p();
    p('`' + cell(c.argv) + '`');
    p();
    const ls = byCommand[i];
    if (ls.length === 0) {
      p('No requests.');
      return;
    }
    p('| request | query keys | token | status | GraphQL args | variables |');
    p('| --- | --- | --- | --- | --- | --- |');
    for (const l of ls) {
      p(
        `| ${cell(shape(l, repo))} | ${(l.query ?? []).join(', ')} | ${
          l.op === 'capture' ? (l.token ? 'yes' : `no (${l.auth})`) : ''
        } | ${l.status ?? ''} | ${cell((l.graphql?.args ?? []).join(', '))} | ${
          cell((l.graphql?.variables ?? []).join(', '))
        } |`,
      );
    }
  });

  if (outside.length > 0) {
    p();
    p('## In no command');
    p();
    for (const l of outside) {
      p(`- ${new Date(l.t).toISOString()} ${cell(shape(l, repo))}`);
    }
  }

  p();
  p('## By group');
  p();
  p(
    "Each group's distinct requests, for the catalog (`setup` is the script's own preparation and cleanup, through `gh api`). " +
      'Shapes not seen under a successful command are marked (failed only).',
  );
  const groups = new Map<string, Map<string, { ok: boolean }>>();
  commands.forEach((c, i) => {
    const g = groups.get(c.group) ?? new Map<string, { ok: boolean }>();
    groups.set(c.group, g);
    for (const l of byCommand[i]) {
      if (l.op !== 'capture') continue;
      const s = shape(l, repo);
      const e = g.get(s) ?? { ok: false };
      e.ok ||= c.exit === 0;
      g.set(s, e);
    }
  });
  for (
    const [group, shapes] of [...groups].sort(([a], [b]) => a < b ? -1 : 1)
  ) {
    p();
    p(`### ${group}`);
    p();
    if (shapes.size === 0) p('- none');
    for (const [s, e] of [...shapes].sort(([a], [b]) => a < b ? -1 : 1)) {
      p(`- \`${s}\`${e.ok ? '' : ' (failed only)'}`);
    }
  }
  return out.join('\n') + '\n';
}

if (import.meta.main) {
  const [dir, repo] = Deno.args;
  if (dir === undefined || repo === undefined) {
    console.error('usage: report.ts OUT_DIR OWNER/REPO');
    Deno.exit(2);
  }
  const commands = parseCommands(
    await Deno.readTextFile(`${dir}/commands.tsv`),
  );
  const lines = parseLog(await Deno.readTextFile(`${dir}/proxy.log`));
  console.log(render(repo, commands, lines).trimEnd());
}
