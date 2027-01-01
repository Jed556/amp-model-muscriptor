import Ajv from 'ajv';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { embedIcon, validateIcon } from './icons.mjs';
import { attachWorkers, hostTarget, targets } from './workers.mjs';

export const root = fileURLToPath(new URL('../', import.meta.url));
const readJSON = async name => JSON.parse(await readFile(join(root, name), 'utf8'));
export const pkg = await readJSON('package.json');
const schema = await readJSON('manifest.schema.json');
const check = new Ajv({ allErrors: true, strict: true }).compile(schema);

function secureURL(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || value.includes('#') ||
      value.includes('\\') || !url.hostname || /^https:\/\/[^/?]*@/.test(value) || value.startsWith('https:///')) {
    throw Error('Expected a public HTTPS URL without credentials or fragment');
  }
}

export function validate(manifest, { published = false } = {}) {
  if (Buffer.byteLength(JSON.stringify(manifest, null, 2) + '\n') > 1024 * 1024) {
    throw Error('Manifest exceeds the AMP 1 MiB size limit');
  }
  if (!check(manifest)) {
    throw Error(check.errors.map(e => e.instancePath + ' ' + e.message).join('\n'));
  }
  if (manifest.icon !== undefined) validateIcon(manifest.icon, published);
  const ids = new Set();
  const names = new Set();
  let loopback;
  const localPackage = manifest.models.some(m => m.localPath || m.endpoint?.startsWith('http://'));
  for (const m of manifest.models) {
    if ([manifest.name, m.name, m.engine, m.revision, m.privacy, m.retention, ...(Array.isArray(m.instruments) ? m.instruments : [])]
      .some(label => /\p{Cc}/u.test(label))) throw Error('Model labels and terms cannot contain control characters');
    if (ids.has(m.id)) throw Error('Duplicate model ID');
    ids.add(m.id);
    for (const url of [m.license.url, m.license.noticeUrl]) secureURL(url);
    if (m.endpoint) {
      if (m.capabilities.instrumentTargeting !== !!m.instruments?.length) {
        throw Error('Declare instruments exactly when targeting is supported');
      }
      if (m.endpoint.startsWith('https://')) {
        if (localPackage) throw Error('A local package can only use a loopback service');
        if (m.input !== 'pcm-f32le-16000-mono') throw Error('Hosted services require pcm-f32le-16000-mono');
        secureURL(m.endpoint);
        const url = new URL(m.endpoint);
        if (!url.hostname.includes('.') || /\.(?:localhost|local|internal)\.?$/.test(url.hostname) ||
            /^(?:0|10|127|169\.254|172\.(?:1[6-9]|2\d|3[01])|192\.168)\./.test(url.hostname) ||
            !/^https:\/\/[^/]+(?:\/[a-zA-Z0-9._-]+)*\/?$/.test(m.endpoint) ||
            m.endpoint.split('/').some(p => p === '.' || p === '..')) {
          throw Error('Use a public HTTPS provider base URL');
        }
      } else {
        if (m.privacy || m.retention) throw Error('Upload terms apply only to hosted services');
        const local = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):([0-9]{1,5})((?:\/[a-zA-Z0-9._-]+)*)\/?$/.exec(m.endpoint);
        if (!local || +local[2] === 0 || +local[2] > 65535 ||
            local[3].split('/').some(s => s === '.' || s === '..')) throw Error('Expected a loopback base URL');
        if (published) throw Error('Local service addresses cannot be published');
        const base = (local[1] === 'localhost' ? '127.0.0.1' : local[1]) + ':' + Number(local[2]) + local[3];
        if (loopback && loopback !== base) throw Error('All local service entries must share one address');
        loopback = base;
      }
      if (m.endpoint.includes('?') || /\/manifest\.json\/?$/.test(m.endpoint)) throw Error('Use the provider base URL');
      continue;
    }
    if (m.instruments && !m.capabilities.instrumentTargeting) throw Error('Instruments require targeting support');
    if (m.localPath && published) throw Error('Local model links cannot be published');
    if (localPackage && (m.engine !== 'muscriptor.cpp' || m.bytes > 16 * 1024 ** 3)) {
      throw Error('Local weights must be MuScriptor GGUF files up to 16 GiB. Other engines need a local API');
    }
    if (m.downloadUrl) secureURL(m.downloadUrl);
    for (const bundle of Object.values(m.packages ?? {})) secureURL(bundle.downloadUrl);
    const file = m.fileName ?? m.localPath;
    if (names.has(file.toLowerCase())) throw Error('Duplicate file name');
    if (file.endsWith('.') || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(file)
      || /^manifest\.json$/i.test(file)) throw Error('Reserved file name');
    names.add(file.toLowerCase());
    if (['muscriptor.cpp', 'dettato.cpp'].includes(m.engine) && !file.endsWith('.gguf')) throw Error('Expected GGUF weights');
    if (m.engine === 'muscriptor.cpp' && m.input && m.input !== 'pcm-f32le-16000-mono') {
      throw Error('MuScriptor requires 16 kHz mono');
    }
    if (m.engine === 'dettato.cpp' && m.input !== 'pcm-f32le-44100-mono') {
      throw Error('dettato requires 44.1 kHz mono');
    }
    if (m.engine === 'dettato.cpp' && (m.capabilities.progressive || m.capabilities.pause || m.capabilities.resume)) {
      throw Error('dettato does not support progressive results, pause or resume');
    }
  }
  if (!ids.has(manifest.defaultModel)) throw Error('Unknown defaultModel');
  return manifest;
}

export async function fingerprint(stream) {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const part of stream) {
    hash.update(part);
    bytes += part.length;
  }
  return { bytes, sha256: hash.digest('hex') };
}

export async function verifyBytes(model, stream) {
  const actual = await fingerprint(stream);
  if (actual.bytes !== model.bytes || actual.sha256 !== model.sha256) {
    throw Error('Size or SHA-256 mismatch: ' + model.fileName);
  }
}

// Only validation and publication use the local releaseAsset marker.
// Published weights always have a complete, immutable download URL.
export async function prepare(catalog, version, repository, assetsDir, workers) {
  const repoUrl = repositoryUrl(repository);
  const manifest = { ...structuredClone(catalog), version };
  if (catalog.icon !== undefined) manifest.icon = await embedIcon(catalog.icon, assetsDir);
  const files = [];
  const baseUrl = repoUrl + '/releases/download/v' + version + '/';
  for (const m of manifest.models) {
    if (m.releaseAsset !== true) continue;
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,159}$/.test(m.fileName) ||
        m.fileName !== basename(m.fileName)) throw Error('Invalid attachment name');
    if (m.downloadUrl || m.sha256 || m.bytes) throw Error('Release attachments get their URL, bytes and SHA-256 at build time');
    const path = join(assetsDir, m.fileName);
    const stat = await lstat(path);
    if (!stat.isFile()) throw Error('Expected regular release attachment');
    if (stat.size >= 2 ** 31) throw Error('GitHub release files must be under 2 GiB. Use an external HTTPS downloadUrl.');
    const digest = await fingerprint(createReadStream(path));
    Object.assign(m, digest, { downloadUrl: baseUrl + m.fileName });
    delete m.releaseAsset;
    files.push(path);
  }
  if (workers) files.push(...attachWorkers(manifest, workers.directory, workers.targets, baseUrl, workers.signingKey));
  if (new Set(files.map(file => basename(file).toLowerCase())).size !== files.length) throw Error('Duplicate attachment name');
  return { manifest: validate(manifest, { published: true }), files };
}

const repositoryName = process.env.GITHUB_REPOSITORY || 'Jed556/' + pkg.name;

function repositoryUrl(repository) {
  if (!/^[\w-]+\/[\w.-]+$/.test(repository) || /^\.{1,2}$/.test(repository.split('/')[1])) {
    throw Error('Expected owner/repository');
  }
  return 'https://github.com/' + repository;
}

export function modelLinks(manifest, repository = repositoryName) {
  const url = repositoryUrl(repository);
  return manifest.models.map(({ id }) =>
    'automidiplayer://add-model?' + new URLSearchParams({ url, model: id }));
}

export async function build(repository = repositoryName, requested = null) {
  const workers = requested && { directory: join(root, 'dist/workers'), targets: requested };
  const { manifest, files } = await prepare(await readJSON('catalog.json'), pkg.version, repository, join(root, 'assets'), workers);
  await mkdir(join(root, 'dist'), { recursive: true });
  const path = join(root, 'dist/manifest.json');
  await writeFile(path, JSON.stringify(manifest, null, 2) + '\n');
  const staged = [];
  for (const file of files) {
    const dest = join(root, 'dist', basename(file));
    await copyFile(file, dest);
    staged.push(dest);
  }
  return { manifest, path, staged };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === 'build') {
    const flag = process.argv[3];
    if (flag && !['--workers', '--release'].includes(flag)) throw Error('Expected --workers or --release');
    const { path, manifest } = await build(undefined, flag === '--release' ? targets : flag ? [hostTarget()] : null);
    console.log('Validated and built', path);
    console.log(modelLinks(manifest).join('\n'));
  } else if (process.argv[2] === 'validate') {
    const file = process.argv[3] || join(root, 'dist/manifest.json');
    const manifest = validate(JSON.parse(await readFile(file, 'utf8')));
    console.log(manifest.name, manifest.version, manifest.models.length, 'models');
  } else throw Error('Expected build or validate [manifest.json]');
}
