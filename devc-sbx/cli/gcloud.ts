// The Google Cloud credential (`services.gcloud`): the user's Application Default Credentials
// login (`gcloud auth application-default login`, an `authorized_user` JSON object) read on the
// host by the shared credential-source module and checked once against Google's token endpoint,
// its `credentials` entry (catalog `gcloud`, the projects as a list param, `allow`'s groups,
// `mint`: the proxy turns the login into hour-long access tokens), and the sandbox's env for the
// Google Cloud CLI. The login goes only to the proxy's `secrets/services/gcloud`, as one line of
// JSON with only the four keys minting needs.
//
// Settled by the devc-sbx-gcloud-capture pass (gcloud 596.0.1): gcloud reads a plain `DEVCSBX_`
// stand-in from CLOUDSDK_AUTH_ACCESS_TOKEN_FILE without checking it, trusts the proxy's CA through
// CLOUDSDK_CORE_CUSTOM_CA_CERTS_FILE, and every logging command reaches only
// logging.googleapis.com.

import type { CredentialHost, CredentialSource } from './credential.ts';
import { readCredential } from './credential.ts';
import { gcloudHosts, type GcloudService } from './config.ts';
import type { PolicyCredential } from './services.ts';
import { EXIT, SandboxError } from './errors.ts';
import { SANDBOX_SERVICES_DIR } from './resources.ts';

/** The config key every credential message names. */
export const GCLOUD_KEY = 'services.gcloud.credential.source';

/** Google's token endpoint: the proxy mints here; `up` checks the login here once. */
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';

/** How long `up` waits for the token endpoint. */
export const TOKEN_TIMEOUT_MS = 10_000;

/** The system CA bundle, which holds the proxy's CA in the sandbox. */
export const SYSTEM_CA_BUNDLE = '/etc/ssl/certs/ca-certificates.crt';

/** An `authorized_user` login: the only keys the proxy is given. */
export interface GoogleLogin {
  type: 'authorized_user';
  client_id: string;
  client_secret: string;
  refresh_token: string;
}

const NOT_A_LOGIN =
  `${GCLOUD_KEY}: not a user login; run "gcloud auth application-default login" on this computer`;

/**
 * The login in `text`: a JSON object with `"type": "authorized_user"` and non-empty string
 * `client_id`, `client_secret` and `refresh_token` (other keys dropped). Anything else (another
 * type, a missing key, not JSON) is exit 3; the value is never part of the message.
 */
export function parseGoogleLogin(text: string): GoogleLogin {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new SandboxError(NOT_A_LOGIN, EXIT.missing);
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) {
    throw new SandboxError(NOT_A_LOGIN, EXIT.missing);
  }
  const o = v as Record<string, unknown>;
  const str = (k: string) => typeof o[k] === 'string' && o[k] !== '';
  if (
    o.type !== 'authorized_user' || !str('client_id') ||
    !str('client_secret') || !str('refresh_token')
  ) {
    throw new SandboxError(NOT_A_LOGIN, EXIT.missing);
  }
  return {
    type: 'authorized_user',
    client_id: o.client_id as string,
    client_secret: o.client_secret as string,
    refresh_token: o.refresh_token as string,
  };
}

/**
 * Reads `services.gcloud.credential.source` on the host: the login, as the one line of JSON the
 * proxy is given (only the four keys). Never echoed.
 */
export async function readGcloudCredential(
  source: CredentialSource,
  host: CredentialHost,
): Promise<string> {
  const text = await readCredential(source, GCLOUD_KEY, host, { whole: true });
  return JSON.stringify(parseGoogleLogin(text));
}

/**
 * Checks the login once against Google's token endpoint, as the proxy will use it; the access
 * token minted is discarded. `invalid_grant` (expired, revoked, or a forced re-login) is exit 1
 * with the re-login line; any other failure is exit 1 naming the HTTP status or error, never a
 * token.
 */
export async function checkGoogleLogin(
  fetchFn: typeof globalThis.fetch,
  login: GoogleLogin,
): Promise<void> {
  const fail = (why: string): never => {
    throw new SandboxError(
      `services.gcloud: could not check your Google login at ${GOOGLE_TOKEN_URL}: ${why}`,
    );
  };
  let res: Response;
  try {
    res = await fetchFn(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: login.client_id,
        client_secret: login.client_secret,
        refresh_token: login.refresh_token,
      }).toString(),
      signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
    });
  } catch (err) {
    return fail(
      err instanceof DOMException && err.name === 'TimeoutError'
        ? `no answer in ${TOKEN_TIMEOUT_MS / 1000} s`
        : (err instanceof Error ? err.message : String(err)),
    );
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    body = undefined;
  }
  const o = typeof body === 'object' && body !== null && !Array.isArray(body)
    ? body as Record<string, unknown>
    : {};
  if (
    (res.status === 400 || res.status === 401) && o.error === 'invalid_grant'
  ) {
    throw new SandboxError(
      'services.gcloud: your Google login has expired; run "gcloud auth application-default login", then devc-sbx up',
    );
  }
  if (res.status !== 200) {
    return fail(
      `HTTP ${res.status}${typeof o.error === 'string' ? ` (${o.error})` : ''}`,
    );
  }
  if (typeof o.access_token !== 'string' || o.access_token === '') {
    return fail('the answer has no access token');
  }
}

/**
 * The gcloud `credentials` entry: bearer auth with a minted token, the `gcloud` catalog's groups
 * `allow` names, the projects and the Maven repos as the catalog's list params (one the config does
 * not give is left out).
 */
export function gcloudEntry(
  placeholder: string,
  service: GcloudService,
): PolicyCredential {
  return {
    service: 'gcloud',
    placeholder,
    hosts: gcloudHosts(service),
    auth: 'bearer',
    mint: 'google-authorized-user',
    catalog: 'gcloud',
    params: {
      ...(service.projects.length === 0
        ? {}
        : { project: [...service.projects] }),
      ...(service.artifacts.length === 0
        ? {}
        : { artifact: [...service.artifacts] }),
    },
    groups: [...service.allow],
  };
}

/** The Basic user Google's Maven hosts take an access token under (Google's name for it). */
export const GOOGLE_TOKEN_USER = 'oauth2accesstoken';

/**
 * `/usr/local/bin/gcloud`, ahead of the real one: `config config-helper`, which build tools ask
 * for a token (the Artifact Registry Gradle plugin among them), answers `"token_expiry": null`
 * for a token read from a file, and that plugin fails on it. This gives a date. It is far off
 * because the stand-in does not expire, and fixed because Gradle keys its configuration cache on
 * the output.
 */
export const GCLOUD_WRAPPER = `#!/bin/sh
# Written by devc-sbx: gives "gcloud config config-helper" the expiry build tools need.
if [ "\${1-}" = config ] && [ "\${2-}" = config-helper ]; then
  out=$(/usr/bin/gcloud "$@") || { s=$?; [ -z "$out" ] || printf "%s\\n" "$out"; exit "$s"; }
  printf "%s\\n" "$out" | sed "s/\\"token_expiry\\": *null/\\"token_expiry\\": \\"2099-12-31T23:59:59Z\\"/"
  exit
fi
exec /usr/bin/gcloud "$@"
`;

/**
 * The env the Google Cloud CLI runs with in the sandbox: the stand-in's file, the first project (if
 * any) as the default, the system CA bundle (which holds the proxy's CA), no usage reports. No value is a
 * secret.
 */
export function gcloudEnv(service: GcloudService): Record<string, string> {
  return {
    CLOUDSDK_AUTH_ACCESS_TOKEN_FILE: `${SANDBOX_SERVICES_DIR}/gcloud`,
    ...(service.projects.length === 0
      ? {}
      : { CLOUDSDK_CORE_PROJECT: service.projects[0] }),
    CLOUDSDK_CORE_CUSTOM_CA_CERTS_FILE: SYSTEM_CA_BUNDLE,
    CLOUDSDK_CORE_DISABLE_USAGE_REPORTING: 'true',
  };
}
