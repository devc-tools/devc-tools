// The GitHub API capture report (devc-sbx/capture/github/report.ts): commands.tsv and the
// proxy's capture lines in, Markdown out.

import { assert, assertEquals, assertStringIncludes } from '@std/assert';
import {
  attribute,
  parseCommands,
  parseLog,
  render,
  templatePath,
} from '../../capture/github/report.ts';

const TSV = [
  '1765000000.100000000\t1765000001.000000000\t0\tpr.read\tpr-view\tgh pr view 3 -R o/r ',
  '1765000002.000000000\t1765000003.500000000\t1\tpr.merge\tpr-merge\tgh pr merge 3 -R o/r --squash ',
].join('\n') + '\n';

function at(sec: number): string {
  return new Date(sec * 1000).toISOString().replace('Z', '123Z');
}

const LOG = [
  JSON.stringify({
    t: at(1764999999),
    event: 'capture',
    msg: 'GITHUB API CAPTURE IS ON',
  }),
  JSON.stringify({
    t: at(1765000000.2),
    host: 'api.github.com',
    op: 'capture',
    verdict: 'allow',
    method: 'POST',
    path: '/graphql',
    auth: 'placeholder',
    token: true,
    status: 200,
    graphql: {
      operations: [{
        type: 'query',
        name: 'PullRequestByNumber',
        fields: ['repository'],
      }],
      variables: ['owner', 'pr_number', 'repo'],
      args: ['repository.name=r', 'repository.owner=o'],
    },
  }),
  'not json',
  JSON.stringify({
    t: at(1765000002.5),
    host: 'api.github.com',
    op: 'capture',
    verdict: 'allow',
    method: 'PUT',
    path: '/repos/O/R/pulls/3/merge',
    auth: 'placeholder',
    token: true,
    status: 405,
  }),
  JSON.stringify({
    t: at(1765000010),
    host: 'objects.githubusercontent.com',
    op: 'tunnel',
    verdict: 'allow',
  }),
].join('\n');

Deno.test('capture report: lines go to the command whose window holds them', () => {
  const commands = parseCommands(TSV);
  assertEquals(commands.map((c) => [c.group, c.name, c.exit]), [
    ['pr.read', 'pr-view', 0],
    ['pr.merge', 'pr-merge', 1],
  ]);
  const lines = parseLog(LOG);
  assertEquals(lines.length, 4);
  const { byCommand, outside } = attribute(commands, lines);
  assertEquals(byCommand.map((ls) => ls.map((l) => l.path)), [['/graphql'], [
    '/repos/O/R/pulls/3/merge',
  ]]);
  assertEquals(outside.map((l) => l.host), ['objects.githubusercontent.com']);
});

Deno.test('capture report: REST paths templated on the test repo', () => {
  assertEquals(
    templatePath('/repos/O/R/pulls/12/merge', 'o/r'),
    '/repos/{owner}/{repo}/pulls/{n}/merge',
  );
  assertEquals(
    templatePath('/repos/o/r/contents/devc-sbx-capture/x.txt', 'o/r'),
    '/repos/{owner}/{repo}/contents/{name}',
  );
  assertEquals(
    templatePath('/repos/o/r/git/refs/heads/feat/x', 'o/r'),
    '/repos/{owner}/{repo}/git/refs/heads/{name}',
  );
  assertEquals(
    templatePath('/repos/o/r/releases/tags/v1', 'o/r'),
    '/repos/{owner}/{repo}/releases/tags/{name}',
  );
  assertEquals(
    templatePath('/repos/other/r/pulls', 'o/r'),
    '/repos/other/r/pulls',
  );
  assertEquals(templatePath('/user', 'o/r'), '/user');
});

Deno.test('capture report: per command, out of any command, and by group', () => {
  const md = render('o/r', parseCommands(TSV), parseLog(LOG));
  assertStringIncludes(md, '### pr.read · pr-view (exit 0)');
  assertStringIncludes(
    md,
    '| POST api.github.com/graphql query repository |  | yes | 200 | repository.name=r, repository.owner=o | owner, pr_number, repo |',
  );
  assertStringIncludes(md, '## In no command');
  assertStringIncludes(md, 'tunnel objects.githubusercontent.com');
  assertStringIncludes(
    md,
    '### pr.merge\n\n- `PUT api.github.com/repos/{owner}/{repo}/pulls/{n}/merge` (failed only)',
  );
  assertStringIncludes(
    md,
    '### pr.read\n\n- `POST api.github.com/graphql query repository`',
  );
  assert(!md.includes('was the proxy started in the capture mode'));
  assertStringIncludes(
    render('o/r', [], []),
    'was the proxy started in the capture mode',
  );
});
