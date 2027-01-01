import { execFileSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, fingerprint, modelLinks, pkg, validate, verifyBytes } from './manifest.mjs';
import { targets, verifyWorkers } from './workers.mjs';

export function releaseEvent(env, version) {
  const tag = 'v' + version;
  if (env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_REF?.startsWith('refs/tags/')) {
    if (env.GITHUB_REF !== 'refs/tags/' + tag) throw Error('Tag must match ' + tag);
    return tag;
  }
  if (env.GITHUB_EVENT_NAME === 'workflow_dispatch' && env.PUBLISH === 'true') {
    if (env.GITHUB_REF !== 'refs/heads/main') throw Error('Publish a manual release from main');
    return tag;
  }
  return null;
}

// The build is offline. A publication also streams the external weights and
// checks the bytes before creating the draft. No release token goes to a CDN.
async function remoteStream(downloadUrl) {
  let url = new URL(downloadUrl);
  for (let n = 0; n < 6; n++) {
    if (url.protocol !== 'https:' || url.username || url.password) throw Error('Expected HTTPS');
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(30 * 60_000) });
    if (res.status === 200 && res.body) return res.body;
    await res.body?.cancel();
    if (res.status < 300 || res.status >= 400 || !res.headers.has('location')) {
      throw Error('Model download failed with status ' + res.status);
    }
    url = new URL(res.headers.get('location'), url);
  }
  throw Error('Too many redirects');
}

const cli = args => {
  const { AMP_MODEL_SIGNING_KEY, ...env } = process.env;
  return execFileSync('gh', args, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
};
export async function publish(catalog, env, gh = cli, download = remoteStream) {
  const { manifest, path, staged } = catalog;
  const tag = releaseEvent(env, manifest.version);
  if (!tag) return false;
  if (!/^[0-9a-f]{40}$/.test(env.GITHUB_SHA)) throw Error('Missing target commit');
  if (manifest.version !== pkg.version || basename(path) !== 'manifest.json') {
    throw Error('Release manifest must match this package version');
  }
  validate(manifest, { published: true });
  verifyWorkers(manifest, staged, env.GITHUB_REPOSITORY, env.AMP_MODEL_SIGNING_KEY);
  const attached = new Map(staged.map(file => [basename(file), file]));
  for (const model of manifest.models) {
    if (model.endpoint) continue;
    const file = attached.get(model.fileName);
    await verifyBytes(model, file ? createReadStream(file) : await download(model.downloadUrl));
  }
  // The separately staged file must be the exact catalog whose model files
  // just passed validation. Re-read before creating any tag or draft.
  const disk = validate(JSON.parse(await readFile(path, 'utf8')));
  if (JSON.stringify(manifest) !== JSON.stringify(disk)) throw Error('Stale staged manifest');
  const files = [path, ...staged];
  const create = ['release', 'create', tag, '--draft', '--title', tag, '--target', env.GITHUB_SHA];
  // GitHub filters custom URL schemes in Markdown anchors. Keep each link copyable.
  create.push('--notes', [
    manifest.name + ' model catalog ' + tag + '. See manifest.json for model revisions, downloads, and licenses.',
    'Open Auto MIDI Player once, then paste a model link into your browser address bar. Review new sources in Add Custom.',
    ...modelLinks(manifest, env.GITHUB_REPOSITORY).map(link => '```text\n' + link + '\n```'),
  ].join('\n\n'));
  if (env.GITHUB_EVENT_NAME === 'push') create.push('--verify-tag');
  // Never replace existing releases or upload over an existing file.
  gh([...create, ...files]);
  const view = JSON.parse(gh(['release', 'view', tag, '--json', 'tagName,isDraft,isPrerelease,assets']));
  if (!view.isDraft || view.isPrerelease || view.tagName !== tag || view.assets.length !== files.length) {
    throw Error('Unexpected draft or attachment count');
  }
  const temp = await mkdtemp(join(tmpdir(), 'amp-model-verify-'));
  try {
    gh(['release', 'download', tag, '--dir', temp]);
    for (const file of files) {
      const expected = await fingerprint(createReadStream(file));
      await verifyBytes({ fileName: basename(file), ...expected }, createReadStream(join(temp, basename(file))));
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
  gh(['release', 'edit', tag, '--draft=false']);
  return true;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const tag = releaseEvent(process.env, pkg.version);
  const catalog = await build(undefined, tag ? targets : null);
  if (tag) await publish(catalog, process.env);
  else console.log('Validation only. No tags or releases created.');
}
