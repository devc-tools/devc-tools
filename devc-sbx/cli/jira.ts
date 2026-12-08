// The Jira credential (`services.jira`): an Atlassian API token read on the host by the shared
// credential-source module, its own placeholder, the site's cloud id, and the acli login the
// sandbox runs with the placeholder. The real token goes only to the proxy's `secrets/jira-token`.
//
// Settled by the devc-sbx-jira capture pass (acli 1.3.42): acli sends the token only to
// api.atlassian.com, as `Authorization: Basic base64(<email>:<token>)`, under
// `/ex/jira/<cloudId>/` and `/cli/<cloudId>/api/v1/jira/`; it checks the token online at login
// (so the proxy swaps it then too) and does not check its format, so the placeholder is a plain
// `DEVCSBX_` one.

import type { CredentialHost, CredentialSource } from './credential.ts';
import { readCredential } from './credential.ts';
import { generatePlaceholder, type PolicyJira } from './policy.ts';
import { JIRA_HOSTS, type JiraService } from './config.ts';
import { SandboxError } from './errors.ts';

/** The config key every credential message names. */
export const JIRA_KEY = 'services.jira.credential';

/** A Jira placeholder: `DEVCSBX_` + 40 base62 (made after the lower-case form was retired). */
export const JIRA_PLACEHOLDER_RE = /^DEVCSBX_[0-9A-Za-z]{40}$/;

/** A cloud id, lower case, as the policy schema has it. */
export const CLOUD_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** How long `up` and `reload` wait for the site's `tenant_info`. */
export const TENANT_INFO_TIMEOUT_MS = 10_000;

/** A new Jira placeholder, never equal to `others` (the GitHub placeholder). */
export function generateJiraPlaceholder(...others: string[]): string {
  for (;;) {
    const ph = generatePlaceholder();
    if (!others.includes(ph)) return ph;
  }
}

/** The policy's `jira` block. */
export function jiraPolicy(
  placeholder: string,
  service: JiraService,
  cloudId: string,
): PolicyJira {
  return {
    placeholder,
    email: service.email,
    site: service.site,
    cloudId,
    hosts: [...JIRA_HOSTS],
    write: service.write,
  };
}

/** Reads `services.jira.credential` on the host. Never echoed; no prefix check (step 0). */
export async function readJiraCredential(
  source: CredentialSource,
  host: CredentialHost,
): Promise<string> {
  return await readCredential(source, JIRA_KEY, host);
}

/**
 * The site's cloud id, from `https://<site>/_edge/tenant_info` (no auth): a JSON object whose
 * string `cloudId`, lower-cased, is a UUID. Any failure is exit 1 naming `services.jira.site`.
 */
export async function resolveCloudId(
  fetchFn: typeof globalThis.fetch,
  site: string,
): Promise<string> {
  const url = `https://${site}/_edge/tenant_info`;
  const fail = (why: string): never => {
    throw new SandboxError(
      `services.jira.site: could not read the cloud id of ${site} from ${url}: ${why}`,
    );
  };
  let res: Response;
  try {
    res = await fetchFn(url, {
      signal: AbortSignal.timeout(TENANT_INFO_TIMEOUT_MS),
    });
  } catch (err) {
    return fail(
      err instanceof DOMException && err.name === 'TimeoutError'
        ? `no answer in ${TENANT_INFO_TIMEOUT_MS / 1000} s`
        : (err instanceof Error ? err.message : String(err)),
    );
  }
  if (res.status !== 200) {
    await res.body?.cancel();
    return fail(`HTTP ${res.status}`);
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return fail('the answer is not JSON');
  }
  const raw = typeof body === 'object' && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>).cloudId
    : undefined;
  if (typeof raw !== 'string') return fail('the answer has no "cloudId"');
  const id = raw.toLowerCase();
  if (!CLOUD_ID_RE.test(id)) return fail('its "cloudId" is not a UUID');
  return id;
}

/**
 * The login acli runs in the sandbox (as the remote user): the placeholder on stdin through
 * `printf`, since the exec has no stdin. The placeholder is not a secret (the sandbox holds it).
 */
export function jiraLoginCommand(
  placeholder: string,
  site: string,
  email: string,
): string[] {
  return [
    'sh',
    '-c',
    'printf %s "$1" | acli jira auth login --site "$2" --email "$3" --token',
    'sh',
    placeholder,
    site,
    email,
  ];
}

/** acli's last non-empty output line, ANSI escapes stripped: the reason a login failed. */
export function lastLine(stdout: string, stderr: string): string {
  const lines = `${stdout}\n${stderr}`
    // deno-lint-ignore no-control-regex
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    // deno-lint-ignore no-control-regex
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '');
  return lines.at(-1) ?? '(no output)';
}

/** The error for a failed login: exit 1 (the caller leaves the sandbox running). */
export function jiraLoginError(stdout: string, stderr: string): SandboxError {
  return new SandboxError(
    `services.jira: acli login failed: ${lastLine(stdout, stderr)}`,
  );
}
