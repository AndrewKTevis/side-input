import { createHash } from 'node:crypto';
import { lstat, readdir, readFile, realpath, rm, rmdir, unlink } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

export const WAITING_IDLE_MS = 30 * 60 * 1000;
export const RESULT_IDLE_MS = 10 * 60 * 1000;
export const EMPTY_IDLE_MS = 30 * 1000;

function scopedRoot(dataDir, port) {
  const absolute = path.resolve(dataDir);
  const key = createHash('sha256').update(process.platform === 'win32' ? absolute.toLowerCase() : absolute)
    .update(`\0${port}`).digest('hex').slice(0, 24);
  return path.resolve(tmpdir(), `side-input-${key}`);
}

export function temporaryRoot(dataDir, port) {
  return scopedRoot(port === 0 ? dataDir : path.join(homedir(), '.side-input'), port);
}

export function temporaryRoots(dataDir, port) {
  return [...new Set([temporaryRoot(dataDir, port), scopedRoot(dataDir, port)])];
}

export function processExists(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code === 'EPERM'; }
}

export function temporaryRun(input) {
  const run = path.resolve(input), parent = path.dirname(run);
  if (path.dirname(parent) !== path.resolve(tmpdir()) || !/^side-input-[a-f0-9]{24}$/.test(path.basename(parent))
      || !/^run-[A-Za-z0-9]{6}$/.test(path.basename(run))) {
    throw new Error('The temporary service requires a Side Input directory under the system temp directory.');
  }
  return run;
}

async function readTemporaryRoot(root) {
  try {
    const info = await lstat(root);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Invalid Side Input temporary directory.');
    return await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

export async function listTemporaryRuns(root) {
  return (await readTemporaryRoot(root))
    .filter(entry => entry.isDirectory() && /^run-[A-Za-z0-9]{6}$/.test(entry.name))
    .map(entry => path.join(root, entry.name));
}

export async function removeEmptyTemporaryRoot(root) {
  try { await rmdir(root); }
  catch (error) { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST', 'EBUSY'].includes(error.code)) throw error; }
}

export async function removeAbandonedLaunchFiles(root) {
  for (const entry of await readTemporaryRoot(root)) {
    const match = entry.name.match(/^\.startup-lock\.(?:(\d+)\.)?([a-f0-9]{32})\.tmp$/);
    if (!match || !entry.isFile()) continue;
    const file = path.join(root, entry.name);
    let pid = Number(match[1]);
    if (!pid) {
      let owner;
      try { owner = JSON.parse(await readFile(file, 'utf8')); }
      catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) continue; throw error; }
      if (owner?.nonce !== match[2]) continue;
      pid = owner.pid;
    }
    if (Number.isSafeInteger(pid) && pid > 0 && !processExists(pid)) {
      await unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
  }
}

export async function removeTemporaryRun(input) {
  const run = temporaryRun(input), root = path.dirname(run);
  try {
    const target = await realpath(run);
    const expected = path.join(await realpath(tmpdir()), path.basename(root), path.basename(run));
    if (target !== expected) throw new Error('The temporary directory resolved to an unexpected location. Its files were left in place.');
    await rm(run, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  await removeAbandonedLaunchFiles(root);
  await removeEmptyTemporaryRoot(root);
}
