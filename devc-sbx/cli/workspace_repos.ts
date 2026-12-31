// `workspace.repos`: the repos a sandbox's workspace should hold. What is there is asked in the
// sandbox, never read on this machine (the checkouts are agent-written), and `devc-sbx clone`
// clones what is missing there, through the proxy. Its answers are untrusted text.

/** What is at a configured repo's path in the sandbox. */
export type RepoState =
  /** Nothing, or an empty folder: git can clone into it. */
  | { kind: 'missing' }
  /** A git checkout; `origin` is its `remote.origin.url` ('' without one). */
  | { kind: 'repo'; origin: string }
  /** Something else: a file, a broken link, or a folder with files but no `.git`. */
  | { kind: 'other' };

/** A `workspace.repos` entry and what is at its path. */
export interface WorkspaceRepo {
  /** `owner/repo`, as the config writes it. */
  repo: string;
  /** Its absolute path in the sandbox. */
  path: string;
  state: RepoState;
}

/** Runs a command in the sandbox with its output captured. */
export type SandboxRun = (
  cmd: string[],
) => Promise<{ code: number; stdout: string }>;

/** One line per path argument: `missing`, `other`, or `repo<TAB><origin url>`. */
const STATE_SCRIPT = `
for p; do
  if [ -e "$p/.git" ]; then
    printf 'repo\\t%s\\n' "$(git -C "$p" config --get remote.origin.url 2>/dev/null | tr -d '[:cntrl:]')"
  elif [ -d "$p" ] && [ -z "$(ls -A "$p" 2>&1)" ]; then echo missing
  elif [ -e "$p" ] || [ -L "$p" ]; then echo other
  else echo missing
  fi
done
`;

/**
 * Every `workspace.repos` entry (`repos`: `owner/repo` to its path under `root`, the workspace's
 * path in the sandbox) with what is there, in the config's order. Throws when the sandbox does
 * not answer for each.
 */
export async function workspaceRepos(
  run: SandboxRun,
  root: string,
  repos: Record<string, string>,
): Promise<WorkspaceRepo[]> {
  const wanted = Object.entries(repos).map(([repo, path]) => ({
    repo,
    path: `${root}/${path}`,
  }));
  if (wanted.length === 0) return [];
  const res = await run([
    'sh',
    '-c',
    STATE_SCRIPT,
    'sh',
    ...wanted.map((w) => w.path),
  ]);
  const lines = res.stdout.split('\n').slice(0, -1);
  if (res.code !== 0 || lines.length !== wanted.length) {
    throw new Error(
      `the sandbox did not say which repos it holds (exit code ${res.code})`,
    );
  }
  return wanted.map((w, i) => ({ ...w, state: parseState(lines[i]) }));
}

function parseState(line: string): RepoState {
  if (line === 'missing') return { kind: 'missing' };
  if (!line.startsWith('repo\t')) return { kind: 'other' };
  // deno-lint-ignore no-control-regex
  const origin = line.slice(5).replace(/[\x00-\x1f\x7f-\x9f]/g, '');
  return { kind: 'repo', origin: origin.slice(0, 200) };
}

/** `owner/repo` of a github.com remote URL (https or ssh); null for any other. */
export function githubRepoOf(url: string): string | null {
  const m =
    /^(?:https?:\/\/(?:[^@/]*@)?github\.com\/|ssh:\/\/git@github\.com(?::\d+)?\/|git@github\.com:)([^/]+\/[^/]+?)(?:\.git)?\/?$/i
      .exec(url);
  return m === null ? null : m[1];
}

/** Whether the checkout at `r`'s path is of the repo the config puts there. */
export function isWantedRepo(r: WorkspaceRepo): boolean {
  return r.state.kind === 'repo' &&
    githubRepoOf(r.state.origin)?.toLowerCase() === r.repo.toLowerCase();
}

/** The command that clones `r` in the sandbox. It never asks for a login. */
export function cloneCommand(r: Pick<WorkspaceRepo, 'repo' | 'path'>) {
  return [
    'env',
    'GIT_TERMINAL_PROMPT=0',
    'git',
    'clone',
    `https://github.com/${r.repo}`,
    r.path,
  ];
}
