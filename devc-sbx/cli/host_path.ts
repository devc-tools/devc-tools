// Checks on host paths Deno will not look at. Without `--allow-all`, Deno refuses every file call on
// most of /dev, /proc and /sys (`NotCapable`), whether the path exists or not, so the error says
// nothing about the path. The host's own `test` and `realpath` answer for those instead.

async function run(cmd: string, args: string[]): Promise<Deno.CommandOutput> {
  return await new Deno.Command(cmd, {
    args,
    stdin: 'null',
    stdout: 'piped',
    stderr: 'null',
  }).output();
}

/** Whether `path` (absolute) exists, links followed. Throws when that cannot be told. */
export async function hostPathExists(path: string): Promise<boolean> {
  try {
    await Deno.stat(path);
    return true;
  } catch (err) {
    if (
      err instanceof Deno.errors.NotFound ||
      err instanceof Deno.errors.NotADirectory
    ) return false;
    if (!(err instanceof Deno.errors.NotCapable)) throw err;
  }
  return (await run('test', ['-e', path])).success;
}

/** The real path of `path` (absolute), or null when it has none or cannot be resolved. */
export async function hostRealPath(path: string): Promise<string | null> {
  try {
    return await Deno.realPath(path);
  } catch (err) {
    if (!(err instanceof Deno.errors.NotCapable)) return null;
  }
  try {
    const out = await run('realpath', [path]);
    if (!out.success) return null;
    const real = new TextDecoder().decode(out.stdout).replace(/\n$/, '');
    return real.startsWith('/') ? real : null;
  } catch {
    return null;
  }
}
