// The Claude credential (`services.claude.credential`): read on the host by the shared
// credential-source module, its kind told from the value's prefix, its own placeholder, and the
// env names each agent reads it from. The real value goes only to the proxy's
// `secrets/anthropic-credential`; the sandbox gets the placeholder.
//
// Settled by the devc-sbx-claude-credential capture pass (Claude Code 2.1.337, pi 1.7.0,
// opencode 1.19.6): the credential is sent only to api.anthropic.com; a setup token as
// `Authorization: Bearer`, an API key as `x-api-key`; nothing refuses a value locally, but Claude
// Code and pi branch on the `sk-ant-oat` prefix, so the placeholder carries the real prefix.

import type { CredentialSource } from './credential.ts';
import { type CredentialHost, readCredential } from './credential.ts';
import { generatePlaceholder, type PolicyAnthropic } from './policy.ts';
import { usageError } from './errors.ts';
import { ANTHROPIC_HOSTS, CLAUDE_AGENTS } from './config.ts';

/** The config key every message names. */
export const CLAUDE_KEY = 'services.claude.credential';

/** `oauth`: a long-lived token from `claude setup-token`; `api-key`: a Console API key. */
export type ClaudeKind = 'oauth' | 'api-key';

/** The Claude home devc-sbx sets: the agents Feature's own value. */
export const CLAUDE_CONFIG_DIR = '/home/vscode/.claude';

const PREFIX: Record<ClaudeKind, string> = {
  oauth: 'sk-ant-oat01-',
  'api-key': 'sk-ant-api03-',
};

/** The policy's `anthropic.header` for each kind. */
export const CLAUDE_HEADER: Record<
  ClaudeKind,
  'authorization-bearer' | 'x-api-key'
> = {
  oauth: 'authorization-bearer',
  'api-key': 'x-api-key',
};

/** What each kind is called in messages. */
export const KIND_NAME: Record<ClaudeKind, string> = {
  oauth: 'a "claude setup-token" token',
  'api-key': 'a Console API key',
};

/**
 * The Claude placeholder: the kind's prefix, then a GitHub-shaped `DEVCSBX_` (or, made before
 * 2026-12-07, `devcsbx_`) + 40 base62.
 */
export const CLAUDE_PLACEHOLDER_RE =
  /^sk-ant-(?:oat01|api03)-(?:DEVCSBX|devcsbx)_[0-9A-Za-z]{40}$/;

/** The kind a credential value is, from its prefix. Exit 2 (never echoing it) when neither. */
export function claudeKind(value: string): ClaudeKind {
  for (const kind of Object.keys(PREFIX) as ClaudeKind[]) {
    if (value.startsWith(PREFIX[kind])) return kind;
  }
  throw usageError(
    `${CLAUDE_KEY}: not a Claude token or API key (expected a value starting ${PREFIX.oauth} from "claude setup-token", or ${
      PREFIX['api-key']
    })`,
  );
}

/** The kind a Claude placeholder stands for. */
export function placeholderKind(placeholder: string): ClaudeKind {
  return placeholder.startsWith(PREFIX['api-key']) ? 'api-key' : 'oauth';
}

/** A new Claude placeholder for `kind`, independent of the GitHub one. */
export function generateClaudePlaceholder(kind: ClaudeKind): string {
  return PREFIX[kind] + generatePlaceholder();
}

/** The policy's `anthropic` block for a Claude placeholder. */
export function anthropicPolicy(placeholder: string): PolicyAnthropic {
  return {
    placeholder,
    header: CLAUDE_HEADER[placeholderKind(placeholder)],
    hosts: [...ANTHROPIC_HOSTS],
  };
}

/** The Claude credential read on the host, with its kind. */
export interface ClaudeCredential {
  value: string;
  kind: ClaudeKind;
}

/**
 * Reads `services.claude.credential` and tells its kind. A setup token is refused (exit 2) when
 * no configured agent can use one: only Claude Code and pi read one from the environment.
 */
export async function readClaudeCredential(
  source: CredentialSource,
  agents: readonly string[],
  host: CredentialHost,
): Promise<ClaudeCredential> {
  const value = await readCredential(source, CLAUDE_KEY, host);
  const kind = claudeKind(value);
  if (Object.keys(claudeEnv(kind, 'x', agents)).length === 0) {
    throw usageError(
      `${CLAUDE_KEY}: ${
        KIND_NAME[kind]
      } is used only by "claude" and "pi", and "agents" lists neither; opencode needs a Console API key (sk-ant-api03-)`,
    );
  }
  return { value, kind };
}

/**
 * The sandbox env carrying the Claude placeholder, for the configured agents: a setup token in
 * `CLAUDE_CODE_OAUTH_TOKEN` (Claude Code) and `ANTHROPIC_OAUTH_TOKEN` (pi); an API key in
 * `ANTHROPIC_API_KEY` (all three). opencode reads no OAuth token from the environment.
 */
export function claudeEnv(
  kind: ClaudeKind,
  placeholder: string,
  agents: readonly string[],
): Record<string, string> {
  const env: Record<string, string> = {};
  if (kind === 'oauth') {
    if (agents.includes('claude')) env.CLAUDE_CODE_OAUTH_TOKEN = placeholder;
    if (agents.includes('pi')) env.ANTHROPIC_OAUTH_TOKEN = placeholder;
  } else if (agents.some((a) => CLAUDE_AGENTS.includes(a))) {
    env.ANTHROPIC_API_KEY = placeholder;
  }
  return env;
}

/** The one line `up` prints when no Claude credential is configured but an agent could use one. */
export const CLAUDE_NOT_CONFIGURED_NOTE =
  '  claude: not configured (services.claude); each sandbox keeps its own Claude login (see "Claude without a login" in the README)';
