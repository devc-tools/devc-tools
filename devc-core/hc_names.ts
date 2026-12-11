// The herdr-core names devc picks (`.plans/devc-web-hc.md` C2). Short on purpose: herdr-core
// refuses a session whose socket path (`~/.local/state/herdr-core/<s>/<s>.holder.<8hex>.sock`)
// exceeds the OS limit (103 bytes on macOS), so session names stay at most 16 characters.

import { createHash } from 'node:crypto';

function hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** The longest slug a machine name carries. */
const MACHINE_SLUG_MAX = 18;

/** The core session devc web's host starts run in (`host_starts.ts`). */
export const HC_STARTS_SESSION = 'devcd';

/**
 * A devc container's machine on the Mac's default core: `devc-<slug>-<hex6>`, one per project
 * folder so it survives rebuilds. The slug is the folder's basename lowercased, every run of
 * other than `[a-z0-9]` made `-`, trimmed, cut to 18; `<hex6>` the first 6 hex of the folder's
 * SHA-256. At most 30 characters.
 *
 * Never `devc-sbx-…` (devc-sbx's machines): a slug that would read so gets `p-` in front.
 */
export function hcMachineName(localFolder: string): string {
  const folder = localFolder.replace(/(.)\/+$/, '$1');
  const hex6 = hex(folder).slice(0, 6);
  const base = folder.split('/').pop() ?? '';
  let slug = base.toLowerCase().replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (slug === 'sbx' || slug.startsWith('sbx-')) slug = `p-${slug}`;
  slug = slug.slice(0, MACHINE_SLUG_MAX).replace(/-+$/, '');
  return slug === '' ? `devc-${hex6}` : `devc-${slug}-${hex6}`;
}

/** A host project's own core session: `devch-<hex10>` of its folder. */
export function hcHostSession(localFolder: string): string {
  return `devch-${hex(localFolder).slice(0, 10)}`;
}

/** devc-desktop's host terminals' core session: `devca-<hex10>` of the app's `userData` path. */
export function hcDesktopSession(userData: string): string {
  return `devca-${hex(userData).slice(0, 10)}`;
}
