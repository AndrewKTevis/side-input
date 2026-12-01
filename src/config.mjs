import { homedir } from 'node:os';
import { resolve, join, dirname } from 'node:path';
import { existsSync } from 'node:fs';
import { mkdir, readFile, open, rename, link, unlink, chmod } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';

export const PRODUCT_NAME = 'Side Input';
export const PRODUCT_ID = 'side-input';
export const VERSION = '0.2.0';
export const DEFAULT_PORT = 43127;
export const SAME_NETWORK_HINT = 'Connect the device and computer to the same local network.';

export function dataDirFromEnv() {
  return process.env.SIDE_INPUT_DATA_DIR || process.env.TOUCHBRIDGE_DATA_DIR;
}

export function resolveDataDir(input) {
  const configured = input || dataDirFromEnv();
  if (configured) return resolve(configured);
  const home = homedir();
  const current = join(home, `.${PRODUCT_ID}`);
  const legacy = join(home, '.touchbridge');
  if (!existsSync(current) && existsSync(join(legacy, 'config.json'))) return legacy;
  return current;
}

export function allowedHostsFromEnv() {
  return (process.env.SIDE_INPUT_ALLOWED_HOSTS ?? process.env.TOUCHBRIDGE_ALLOWED_HOSTS ?? '').split(',').filter(Boolean);
}

export async function atomicJSON(path, value) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.${randomBytes(5).toString('hex')}.tmp`;
  // A rename within the same directory keeps an interrupted write from replacing
  // the last complete document. Owner-only permissions also protect bearer keys.
  try {
    await durableJSON(temporary, value);
    await rename(temporary, path);
  } finally {
    // Failed writes must not accumulate full copies of drafts on every retry.
    await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}

async function durableJSON(path, value) {
  const file = await open(path, 'wx', 0o600);
  try {
    await file.writeFile(JSON.stringify(value, null, 2) + '\n');
    await file.sync();
  } finally { await file.close(); }
}

export async function readConfig(dataDir = resolveDataDir()) {
  try {
    const config = JSON.parse(await readFile(join(dataDir, 'config.json'), 'utf8'));
    if (typeof config.adminToken !== 'string' || config.adminToken.length < 32) {
      throw new Error('Invalid access key in config.json. Restore the configuration from a backup.');
    }
    return config;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export async function ensureConfig(dataDir = resolveDataDir()) {
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const present = await readConfig(dataDir);
  if (present) return present;
  const config = { version: 1, adminToken: randomBytes(32).toString('base64url'), createdAt: new Date().toISOString() };
  const destination = join(dataDir, 'config.json');
  const temporary = join(dataDir, `.config-${randomBytes(12).toString('hex')}.tmp`);
  try {
    await durableJSON(temporary, config);
    // Linking a completed file publishes it atomically without replacing a key
    // another process just created. Local NTFS/APFS/ext4 all support this.
    await link(temporary, destination);
    if (process.platform !== 'win32') await chmod(destination, 0o600);
    return config;
  } catch (error) {
    if (error.code === 'EEXIST') return readConfig(dataDir);
    throw error;
  } finally { await unlink(temporary).catch(() => {}); }
}
