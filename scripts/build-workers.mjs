// Build and probe the MuScriptor worker before packaging. No model download or signing key.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hostTarget, packageName, workerArchive } from './workers.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const target = hostTarget();
const flags = new Set(process.argv.slice(2));
for (const flag of flags) {
  if (!['--gpu', '--variants', '--offline'].includes(flag)) throw Error('Unknown flag ' + flag);
}
const run = (...args) => execFileSync(process.execPath, args, { cwd: root, stdio: 'inherit', windowsHide: true });
const directory = join(root, 'target/transcription');
run('scripts/build-transcriber.mjs', '--worker-only', ...flags);

const name = 'muscriptor';
const file = join(directory, 'dist', 'amp-' + name + (process.platform === 'win32' ? '.exe' : ''));
const notice = join(directory, 'dist/NOTICE.txt');
const archive = join(root, 'dist/workers', packageName(name + '.cpp', target));
// Check compiler path remapping before publishing the binary.
const bytes = readFileSync(file);
for (const dir of [root, root.replaceAll('\\', '/')]) {
  if (bytes.includes(dir) || bytes.includes(Buffer.from(dir, 'utf16le'))) {
    throw Error('A checkout path remains in the ' + name + ' worker');
  }
}
console.log(archive, workerArchive(target, archive, file, notice));
