import { readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
const root = fileURLToPath(new URL('../', import.meta.url));
const files = [];
async function visit(path) {
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || ['node_modules', 'vendor', 'artifacts', 'github-release'].includes(entry.name)) continue;
    const file = join(path, entry.name);
    if (entry.isDirectory()) await visit(file);
    else if (/\.(?:mjs|js)$/.test(entry.name)) files.push(file);
  }
}
await visit(root);
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status || 1);
}
console.log(`Syntax checked: ${files.length} JavaScript files.`);
