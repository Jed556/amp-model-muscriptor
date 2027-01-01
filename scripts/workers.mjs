import { execFileSync } from 'node:child_process';
import { createPrivateKey, sign, verify } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { basename, join } from 'node:path';

const platforms = {
  'win32-x64': 'x86_64-pc-windows-msvc',
  'linux-x64': 'x86_64-unknown-linux-gnu',
  'darwin-x64': 'x86_64-apple-darwin',
  'darwin-arm64': 'aarch64-apple-darwin',
};
export const targets = Object.values(platforms);
export function hostTarget() {
  const target = platforms[process.platform + '-' + process.arch];
  if (!target) throw Error('Unsupported worker platform');
  return target;
}

export function packageName(engine, target) {
  if (!targets.includes(target) || !/^[a-z][a-z0-9.-]{0,62}$/.test(engine)) {
    throw Error('Invalid native worker engine or target');
  }
  return 'amp-' + engine.replace(/\.cpp$/, '') + '-' + target + '.zip';
}

export function workerArchive(target, path, ...sources) {
  const script = fileURLToPath(new URL('./worker-package.py', import.meta.url));
  const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const args = [script, sources.length ? 'pack' : 'inspect', target, path, ...sources];
  const { AMP_MODEL_SIGNING_KEY, GH_TOKEN, ...env } = process.env;
  return JSON.parse(execFileSync(python, args, { env, encoding: 'utf8', windowsHide: true }));
}

function signingKey(pem) {
  if (!pem) throw Error('Set AMP_MODEL_SIGNING_KEY to the Ed25519 private key PEM');
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') throw Error('Expected an Ed25519 key');
  return key;
}

function message(target, model, entry) {
  return Buffer.from(['AMP-WORKER-1', target, model.engine, model.input ?? 'pcm-f32le-16000-mono', entry.workerSha256].join('\n'));
}

export function attachWorkers(manifest, directory, requested, baseUrl, pem = process.env.AMP_MODEL_SIGNING_KEY) {
  const files = new Map();
  const archives = new Map();
  let key;
  for (const model of manifest.models) {
    if (model.endpoint) continue;
    key ??= signingKey(pem);
    if (model.packages) throw Error('Worker packages are generated from the staged ZIPs');
    model.packages = {};
    for (const target of requested) {
      const name = packageName(model.engine, target);
      if (!archives.has(name)) {
        const path = join(directory, name);
        archives.set(name, { engine: model.engine, digest: workerArchive(target, path) });
        files.set(name, path);
      }
      const { engine, digest } = archives.get(name);
      if (engine !== model.engine) throw Error('Worker package name collision: ' + name);
      const signature = sign(null, message(target, model, digest), key).toString('base64');
      model.packages[target] = { downloadUrl: baseUrl + name, ...digest, signature };
    }
  }
  return [...files.values()];
}

// Repeat the checks against the actual release attachments, including each
// executable, before granting the release job permission to publish them.
export function verifyWorkers(manifest, staged, repository, pem) {
  const files = new Map(staged.map(path => [basename(path), path]));
  if (files.size !== staged.length) throw Error('Duplicate release assets');
  const baseUrl = 'https://github.com/' + repository + '/releases/download/v' + manifest.version + '/';
  const checked = new Map();
  let key;
  for (const model of manifest.models) {
    if (model.endpoint) continue;
    for (const target of targets) {
      const name = packageName(model.engine, target);
      const entry = model.packages?.[target];
      if (!entry || !files.has(name) || entry.downloadUrl !== baseUrl + name) {
        throw Error('Missing or mismatched worker package: ' + name);
      }
      key ??= signingKey(pem);
      if (!verify(null, message(target, model, entry), key, Buffer.from(entry.signature, 'base64'))) {
        throw Error('Invalid worker signature: ' + name);
      }
      if (!checked.has(name)) checked.set(name, workerArchive(target, files.get(name)));
      for (const [key, value] of Object.entries(checked.get(name))) {
        if (entry[key] !== value) throw Error('Worker package ' + key + ' mismatch: ' + name);
      }
    }
  }
}
