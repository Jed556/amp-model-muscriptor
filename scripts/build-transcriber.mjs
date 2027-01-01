// Build the portable MuScriptor worker independently of the desktop app.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { availableParallelism, tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { hostTarget } from './workers.mjs';

const deps = {
  engine: ['muscriptor.cpp', 'f8cbba4f1497e3183a32642a9a20ced78639e1ea'],
  'ggml-static': ['ggml-static', 'bfe846bf4f2ab9bc70e3d1d3e8ebb3bd7797a890'],
  ggml: ['ggml', '5bc17c9d1a47f40804b7e3023c2c09b2bdeb0a5f'],
};

const engineId = 'muscriptor/' + deps.engine[1] + '/amp-2';

// Query the actual worker without loading weights. A machine with no supported
// GPU must still be able to enumerate the CPU and the instrument vocabulary.
function probeWorker(path, run = execFileSync) {
  const query = arg => run(path, [arg], {
    encoding: 'utf8', windowsHide: true, timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  if (query('--engine-id') !== engineId) throw new Error('Incompatible transcription worker. Rebuild with node scripts/build-transcriber.mjs.');
  let features;
  try { features = query('--session-features').split(/\s+/); }
  catch { features = []; } // Older workers don't implement this query.
  if (!features.includes('preload')) {
    throw new Error('Worker lacks model preloading. Rebuild with node scripts/build-transcriber.mjs.');
  }
  if (!features.includes('interruptible-pause')) {
    throw new Error('Worker lacks interruptible pause. Rebuild with node scripts/build-transcriber.mjs.');
  }
  if (!/^\d+\s+CPU\s+/m.test(query('--devices'))) throw new Error('Transcription worker has no CPU fallback');
  if (!/\bacoustic_piano\b/.test(query('--instruments'))) throw new Error('Transcription worker is missing its instrument list');
  const [id, instruments, ...devices] = query('--runtime').split(/\r?\n/);
  if (id !== engineId || !/\bacoustic_piano\b/.test(instruments) ||
      !devices.some(line => /^\d+  CPU  /.test(line))) {
    throw new Error('Incompatible worker session. Rebuild with node scripts/build-transcriber.mjs.');
  }
}

const root = fileURLToPath(new URL('../', import.meta.url));
const sources = join(root, 'target/transcription');
const isWindows = process.platform === 'win32';
const ext = isWindows ? '.exe' : '';
const flags = new Set(process.argv.slice(2));
for (const flag of flags) {
  if (!['--gpu', '--variants', '--offline', '--worker-only'].includes(flag)) throw Error('Unknown flag ' + flag);
}
const run = (program, args, env = process.env) =>
  execFileSync(program, args, { cwd:root, stdio:'inherit', windowsHide:true, env });
const read = (program, args) => execFileSync(program, args, { cwd:root, encoding:'utf8', windowsHide:true }).trim();
const triple = hostTarget();
const mode = flags.has('--variants') ? '-variants' : '';
const backend = flags.has('--gpu') ? process.platform === 'darwin' ? '-metal' : '-vulkan' : '';
if (flags.has('--variants') && !triple.startsWith('x86_64-')) {
  throw Error('Runtime CPU variants are only supported on x86-64');
}
// Vulkan generates a deeply nested sub-build. MSVC still bounds PDB paths.
const build = isWindows && backend === '-vulkan'
  ? join(tmpdir(), 'ampvk-' + createHash('sha256').update(root + mode).digest('hex').slice(0, 12))
  : join(sources, 'build' + mode + backend);
mkdirSync(sources, { recursive:true });
for (const [folder, [repository, sha]] of Object.entries(deps)) {
  const dir = join(sources, folder);
  if (!existsSync(join(dir, '.git'))) {
    if (flags.has('--offline')) throw Error('Missing cached source for ' + repository);
    run('git', ['init','--quiet',dir]);
  }
  const git = (...args) => run('git', ['-C',dir,...args]);
  const current = read('git', ['-C',dir,'rev-list','--all','--max-count=1']);
  if (!current) {
    if (flags.has('--offline')) throw Error('No cached revision of ' + repository);
    git('fetch','--depth=1','--no-tags','https://github.com/DamRsn/' + repository + '.git',sha);
    git('checkout','--detach',sha);
  }
  if (read('git', ['-C',dir,'rev-parse','HEAD']) !== sha ||
      read('git', ['-C',dir,'status','--porcelain','--untracked-files=all'])) {
    throw Error('Unexpected revision or modified sources in ' + dir + '. Use a clean build directory.');
  }
}

if (isWindows && !process.env.VCToolsInstallDir) {
  const vswhere = join(process.env['ProgramFiles(x86)'], 'Microsoft Visual Studio/Installer/vswhere.exe');
  const installation = read(vswhere, ['-latest','-products','*','-requires','Microsoft.VisualStudio.Component.VC.Tools.x86.x64','-property','installationPath']);
  if (!installation) throw Error('Visual Studio with the C++ desktop workload is required');
  process.env.AMP_VS = installation;
  // Load the toolchain environment for this process only.
  const vars = execFileSync('cmd.exe', ['/d','/c','call "%AMP_VS%\\Common7\\Tools\\VsDevCmd.bat" -no_logo -arch=x64 -host_arch=x64 >nul && set'],
    { encoding:'utf8', windowsVerbatimArguments:true, windowsHide:true });
  for (const line of vars.split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i > 0) process.env[line.slice(0,i)] = line.slice(i+1);
  }
}

const cmake = 'cmake';
const args = ['-S',join(root,'native/transcriber'),'-B',build,'-G','Ninja',
  '-DAMP_ENGINE_REVISION=' + deps.engine[1],
  '-DAMP_SOURCES=' + sources.replaceAll('\\','/'),'-DCMAKE_BUILD_TYPE=Release',
  '-DGGS_NATIVE=OFF',
  '-DGGS_CPU_VARIANTS=' + (flags.has('--variants') ? 'ON' : 'OFF'),
  '-DGGS_METAL=' + (backend === '-metal' ? 'ON' : 'OFF'),'-DGGS_METAL_PRECOMPILED=OFF',
  '-DGGS_VULKAN=' + (backend === '-vulkan' ? 'ON' : 'OFF')];
if (flags.has('--variants') && isWindows) args.push('-DCMAKE_C_COMPILER=clang-cl','-DCMAKE_CXX_COMPILER=clang-cl');
run(cmake, args);
const buildArgs = ['--build', build];
if (!process.env.CMAKE_BUILD_PARALLEL_LEVEL) buildArgs.push('--parallel', String(Math.min(6, availableParallelism())));
run(cmake, buildArgs);
const helper = join(build, 'amp-muscriptor' + ext);
probeWorker(helper);
if (isWindows && !backend) run('ctest', ['--test-dir', build, '--output-on-failure', '--no-tests=error']);
const output = join(sources, 'dist');
mkdirSync(output, { recursive: true });
copyFileSync(helper, join(output, 'amp-muscriptor' + ext));
const notice = ['NOTICE.txt', 'LICENSE'].map(name => readFileSync(join(root, 'native/transcriber', name), 'utf8').trim());
writeFileSync(join(output, 'NOTICE.txt'), notice.join('\n\n') + '\n');
console.log('MuScriptor worker ready in', output);
