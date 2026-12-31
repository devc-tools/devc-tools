// The sandbox's `/etc/devc-sbx/services/<name>.txt`: for one service, how to call it (hosts,
// where the placeholder is, the header form, the base URL), an example, and its rules as the
// proxy prints them. Built from the sandbox's own config and policy; never a placeholder value,
// a credential or a secret path. Pure.

import type { PolicyCredential, ServiceAuth } from './services.ts';
import { canonicalHeader } from './services.ts';
import { GOOGLE_TOKEN_USER } from './gcloud.ts';
import { SANDBOX_SERVICES_DIR } from './resources.ts';

/** GitHub's intercepted hosts, in the order the details name them. */
const GITHUB_HOSTS = ['github.com', 'api.github.com', 'uploads.github.com'];

/** What one service's details file is built from. */
export type DetailsInput =
  & {
    /** The rules part: `devc-sbx policy <name>`'s lines for the service, below its head. */
    rules: string[];
    now: Date;
  }
  & (
    | {
      service: 'github';
      /** The listed repo keys, in policy order. */
      repos: string[];
    }
    | {
      service: string;
      credential: PolicyCredential;
      /** The env names the sandbox sets to the placeholder. */
      env: string[];
      /** Jira's site (`services.jira.site`), when known. */
      site?: string;
    }
  );

/** The file's name in the details directory. */
export function detailsFileName(service: string): string {
  return `${service}.txt`;
}

/** An auth form with `<token>` for the placeholder, as the proxy's `Auth.String()` without quotes. */
export function authForm(a: ServiceAuth): string {
  if (a === 'bearer') return 'Authorization: Bearer <token>';
  if ('header' in a) return `${canonicalHeader(a.header)}: <token>`;
  return `Authorization: Basic base64(${a.basic}:<token>)`;
}

/** `[label, value]` rows, labels padded to the widest + 1, indented two spaces. */
function rows(entries: Array<[string, string]>): string[] {
  const width = Math.max(...entries.map(([l]) => l.length)) + 1;
  return entries.map(([l, v]) => `  ${`${l}:`.padEnd(width)} ${v}`);
}

function tokenFile(service: string): string {
  return `${SANDBOX_SERVICES_DIR}/${service}`;
}

function param(c: PolicyCredential, name: string): string | undefined {
  const v = c.params?.[name];
  return Array.isArray(v) ? v[0] : v;
}

function list(c: PolicyCredential, name: string): string[] {
  const v = c.params?.[name];
  return v === undefined ? [] : Array.isArray(v) ? v : [v];
}

/** The `how to call it` rows and the `example` lines for one service. */
function callAndExample(
  input: DetailsInput,
): { call: Array<[string, string]>; example: string[]; extra?: string[] } {
  if (input.service === 'github' && 'repos' in input) {
    const repo = input.repos.find((r) => !r.includes('*')) ?? 'OWNER/REPO';
    return {
      call: [
        ['hosts', GITHUB_HOSTS.join(', ')],
        ['token', `$GH_TOKEN (also ${tokenFile('github')})`],
        ['auth', 'Authorization: Bearer <token> (API); git is already set up'],
        ['base', 'https://api.github.com'],
        ['cli', 'gh, git'],
      ],
      example: [
        `curl -H "Authorization: Bearer $GH_TOKEN" https://api.github.com/repos/${repo}`,
      ],
    };
  }
  if (!('credential' in input)) throw new Error('unreachable');
  const { credential: c, env } = input;
  const file = tokenFile(c.service);
  const hosts = c.hosts.join(', ');
  switch (c.service) {
    case 'jira': {
      const cloud = param(c, 'cloudId') ?? '<cloud id>';
      const site = input.site ?? '<site>';
      return {
        call: [
          ['site', site],
          ['hosts', 'api.atlassian.com'],
          ['token', file],
          // The proxy takes a bearer for Jira and sends Basic with the email itself.
          ['auth', authForm('bearer')],
          ['base', `https://api.atlassian.com/ex/jira/${cloud}/rest/api/3`],
          ['cli', 'acli jira … (already logged in)'],
          ['not', `https://${site}/rest/… (never gets the token)`],
        ],
        example: [
          `curl -H "Authorization: Bearer $(cat ${file})" \\`,
          `  https://api.atlassian.com/ex/jira/${cloud}/rest/api/3/myself`,
        ],
        extra: [
          'custom fields (customfield_N), paths under base:',
          ...rows([
            [
              'ids',
              'GET /field, GET /issue/<key>/editmeta (types, allowed values), JQL cf[N]',
            ],
            [
              'read',
              'GET /issue/<key>?fields=customfield_N, POST /search/jql (acli --fields refuses them)',
            ],
            [
              'set',
              'PUT /issue/<key> {"fields":{…}} (issue.edit; acli edit can\'t; values not checked)',
            ],
            [
              'create',
              'POST /issue {"fields":{…}}, or acli jira workitem create --from-json, under additionalAttributes',
            ],
            [
              'transition',
              'set required fields with PUT first (a transition sets only resolution)',
            ],
          ]),
          '',
          'REST writes, paths under base (each needs its group; text bodies are ADF JSON, not plain text):',
          ...rows([
            [
              'comment',
              'POST /issue/<key>/comment {"body":{"type":"doc","version":1,"content":[…]}}',
            ],
            [
              'transition',
              'GET /issue/<key>/transitions for ids, then POST {"transition":{"id":"31"},"fields":{"resolution":{"name":"Done"}}}',
            ],
            ['assign', 'PUT /issue/<key>/assignee {"accountId":"…"}'],
            [
              'link',
              'POST /issueLink {"type":{"name":"Blocks"},"inwardIssue":{"key":"…"},"outwardIssue":{"key":"…"}}',
            ],
          ]),
          '',
        ],
      };
    }
    case 'gcloud': {
      const projects = list(c, 'project');
      const artifacts = list(c, 'artifact');
      const first = projects[0];
      const maven = authForm({ basic: GOOGLE_TOKEN_USER });
      return {
        call: [
          ...(first === undefined ? [] : [
            [
              'projects',
              `${projects.join(', ')} (the first is the default)`,
            ] as [string, string],
          ]),
          ...(artifacts.length === 0 ? [] : [
            [
              'artifacts',
              `${artifacts.join(', ')} (Maven repos, read only)`,
            ] as [
              string,
              string,
            ],
          ]),
          ['hosts', hosts],
          ['token', `${file} (CLOUDSDK_AUTH_ACCESS_TOKEN_FILE)`],
          [
            'auth',
            artifacts.length === 0
              ? authForm(c.auth)
              : `${authForm(c.auth)}; on Maven hosts ${maven}`,
          ],
          ...(first === undefined ? [] : [
            ['base', 'https://logging.googleapis.com/v2'] as [string, string],
          ]),
          ['cli', first === undefined ? 'gcloud' : `gcloud (project ${first})`],
        ],
        example: [
          ...(first === undefined ? [] : [
            `curl -H "Authorization: Bearer $(cat ${file})" \\`,
            `  https://logging.googleapis.com/v2/projects/${first}/logs`,
          ]),
          ...(artifacts.length === 0 ? [] : [
            `curl -u "${GOOGLE_TOKEN_USER}:$(cat ${file})" \\`,
            `  https://${
              artifacts[0]
            }/<group path>/<artifact>/maven-metadata.xml`,
          ]),
          ...(first === undefined && artifacts.length === 0
            ? ['none: no projects or artifacts are listed']
            : []),
        ],
      };
    }
    case 'cloudflare': {
      const account = c.cloudflare?.account ?? '<account>';
      const base = 'https://api.cloudflare.com/client/v4';
      return {
        call: [
          ['account', account],
          ['hosts', hosts],
          ['token', `$CLOUDFLARE_API_TOKEN (also ${file})`],
          ['auth', authForm(c.auth)],
          ['base', base],
          ['cli', "wrangler (the project's own, e.g. npx wrangler deploy)"],
          ['not', 'wrangler login; zones, DNS, routes, custom domains'],
        ],
        example: [
          'curl -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \\',
          `  ${base}/accounts/${account}/workers/scripts/<worker>/settings`,
        ],
        extra: [
          'deploying:',
          ...rows([
            [
              'bindings',
              'every KV namespace, database, bucket, queue and worker it binds must be listed below',
            ],
            [
              'domains',
              'no "routes" or "custom_domain" in the wrangler config (the user adds domains in the dashboard)',
            ],
            [
              'address',
              '"workers_dev": true in the wrangler config gives a workers.dev address',
            ],
            [
              'new ones',
              'create a listed name with its create group; a worker is created by its first deploy',
            ],
          ]),
          '',
        ],
      };
    }
    case 'claude':
      return {
        call: [
          ['hosts', hosts],
          [
            'token',
            env.length > 0 ? `${file} (env: ${env.join(', ')})` : file,
          ],
          ['auth', authForm(c.auth)],
          ['cli', 'claude'],
        ],
        example: ['none: Claude Code uses it already'],
      };
    default: {
      const base = `https://${c.hosts[0]}`;
      const a = c.auth;
      const curl = a === 'bearer'
        ? `curl -H "Authorization: Bearer $(cat ${file})" ${base}/`
        : 'header' in a
        ? `curl -H "${canonicalHeader(a.header)}: $(cat ${file})" ${base}/`
        : `curl -u "${a.basic}:$(cat ${file})" ${base}/`;
      return {
        call: [
          ['hosts', hosts],
          [
            'token',
            env.length > 0 ? `${file} (env: ${env.join(', ')})` : file,
          ],
          ['auth', authForm(a)],
          ['base', base],
        ],
        example: [curl],
      };
    }
  }
}

/** The details file's text. */
export function serviceDetailsText(input: DetailsInput): string {
  const { call, example, extra = [] } = callAndExample(input);
  const lines = [
    `# services.${input.service} in this sandbox: how to call it and what it may do. Written by devc-sbx on`,
    "# the user's computer from the user's rules, and rewritten when they change: read it again",
    '# rather than remembering it. A refusal\'s message starts with "devc-sbx:".',
    `updated: ${input.now.toISOString().replace(/\.\d+Z$/, 'Z')}`,
    '',
    'how to call it:',
    ...rows(call),
    '',
    'Only the placeholder is accepted on these hosts; any other credential is refused. A request',
    'without one is forwarded with no credential. Every response from these hosts carries',
    'Devc-Sbx-Credential: injected (the proxy sent the real token) or none (it did not).',
    '',
    'example:',
    ...example.map((l) => `  ${l}`),
    '',
    ...extra,
    'rules:',
    ...input.rules,
  ];
  return lines.join('\n') + '\n';
}
