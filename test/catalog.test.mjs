import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { targets, packageName, workerArchive, verifyWorkers } from '../scripts/workers.mjs';
import { copyFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import test from 'node:test';
import { prepare, validate, verifyBytes, modelLinks, pkg, root, build } from '../scripts/manifest.mjs';
import { getCommitBumpType, isBotOrSkipCommit, resolveChronologicalVersion, versionContents } from '../scripts/bump-version.mjs';
import { releaseEvent, publish } from '../scripts/release.mjs';

const catalog = await build('owner/' + pkg.name);
const { manifest } = catalog;
const model = manifest.models[0];
const version = pkg.version;
const tag = 'v' + version;
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const env = { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/tags/' + tag, GITHUB_SHA: 'a'.repeat(40),
  GITHUB_REPOSITORY: 'owner/catalog', AMP_MODEL_SIGNING_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
const manual = { ...env, GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main', PUBLISH: 'true' };

test('catalog validates against the template, including strict paths and unique IDs', async () => {
  const disk = JSON.parse(await readFile(catalog.path, 'utf8'));
  assert.deepEqual(validate(disk), manifest);
  assert.equal(disk.version, version);
  for (const patch of [
    { sha256: 'a' }, { sha256: 'x'.repeat(64) }, { bytes: 0 }, { bytes: 1.5 }, { license: {} },
    { downloadUrl: undefined }, { downloadUrl: 'http://example.org/m' }, { downloadUrl: 'https://user@host/file' },
    { downloadUrl: 'https:///file' }, { downloadUrl: 'https://example.org/file#fragment' },
    { fileName: '../unsafe' }, { fileName: 'aux.gguf' }, { fileName: 'Manifest.json' }, { command: 'run' },
    { revision: ' ' }, { capabilities: { ...model.capabilities, progressive: 'yes' } },
  ]) {
    const bad = structuredClone(disk);
    Object.assign(bad.models[0], patch);
    assert.throws(() => validate(bad));
  }
  assert.throws(() => validate({ ...disk, defaultModel: 'missing' }));
  assert.throws(() => validate({ ...disk, models: [...disk.models, model] }));
  await assert.rejects(verifyBytes(model, [Buffer.from('wrong')]), /SHA-256/);
});

test('build embeds a shared icon without changing a model or staging an extra file', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'amp-model-icon-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const uri = 'data:image/png;base64,' + png;
  await writeFile(join(dir, 'brand.png'), Buffer.from(png, 'base64'));
  const draft = { ...manifest, icon: 'brand.png' };
  const buildWith = icon => prepare({ ...draft, icon }, version, 'owner/catalog', dir);
  const built = await buildWith(draft.icon);
  assert.equal(built.manifest.icon, uri);
  assert.deepEqual(built.manifest.models, manifest.models);
  assert.deepEqual(built.files, []);
  assert.equal((await buildWith(uri)).manifest.icon, uri);
  assert.equal((await buildWith(undefined)).manifest.icon, undefined);
  assert.equal(validate(draft).icon, 'brand.png');
  assert.throws(() => validate(draft, { published: true }), /inline/);
  for (const value of ['../brand.png', 'C:\\brand.png', 'CON.png', 'https://example.org/brand.png',
    'data:image/svg+xml;base64,' + png, uri.replace('png', 'jpeg'), uri + 'X', 42]) {
    await assert.rejects(buildWith(value), /icon/i);
  }
  await writeFile(join(dir, 'brand.png'), Buffer.alloc(65537));
  await assert.rejects(buildWith('brand.png'), /64 KiB/);
  await writeFile(join(dir, 'brand.png'), '<svg/>');
  await assert.rejects(buildWith('brand.png'), /header/);
});

test('each model has a deep link to the publishing repository, including forks', () => {
  const links = modelLinks(manifest, 'another-owner/amp-model-example');
  assert.equal(links.length, manifest.models.length);
  for (const [index, link] of links.entries()) {
    const target = new URL(link);
    assert.equal(target.protocol, 'automidiplayer:');
    assert.equal(target.hostname, 'add-model');
    assert.equal(target.searchParams.get('url'), 'https://github.com/another-owner/amp-model-example');
    assert.equal(target.searchParams.get('model'), manifest.models[index].id);
  }
  assert.throws(() => modelLinks(manifest, 'owner/catalog&model=other'));
});

test('dettato validates the same input and controls as AMP', () => {
  const doc = structuredClone(manifest);
  const entry = doc.models[0];
  entry.engine = 'dettato.cpp';
  entry.input = 'pcm-f32le-44100-mono';
  entry.fileName = 'dettato.gguf';
  const flags = ['progressive', 'pause', 'resume'];
  for (const flag of flags) entry.capabilities[flag] = false;
  validate(doc);
  for (const flag of flags) {
    entry.capabilities[flag] = true;
    assert.throws(() => validate(doc), /dettato/);
    entry.capabilities[flag] = false;
  }
  entry.input = 'pcm-f32le-16000-mono';
  assert.throws(() => validate(doc), /44.1 kHz/);
});

test('native instruments accept runtime discovery, restrictions and older catalogs', () => {
  const doc = structuredClone(manifest);
  const entry = doc.models[0];
  entry.capabilities.instrumentTargeting = true;
  for (const list of [undefined, 'all', ['acoustic_piano', 'drums']]) {
    entry.instruments = list;
    validate(doc);
  }
  for (const list of ['piano', [], ['a', 'a'], ['Uppercase'], ['a'.repeat(65)]]) {
    entry.instruments = list;
    assert.throws(() => validate(doc));
  }
  entry.instruments = 'all';
  entry.capabilities.instrumentTargeting = false;
  assert.throws(() => validate(doc), /targeting support/);
});

test('catalog bumps leave the revision and content unchanged', async () => {
  const source = JSON.parse(await readFile(join(root, 'catalog.json'), 'utf8'));
  const next = await prepare(source, '123.4.5', 'example/catalog', join(root, 'assets'));
  assert.equal(next.manifest.version, '123.4.5');
  for (const [i, nextModel] of next.manifest.models.entries()) {
    assert.equal(nextModel.sha256, manifest.models[i].sha256);
    assert.equal(nextModel.revision, manifest.models[i].revision);
  }
  assert.equal(getCommitBumpType('fix: Check URL'), 1);
  assert.equal(getCommitBumpType('feat(catalog): Add model'), 2);
  assert.equal(getCommitBumpType('feat!: New format'), 3);
  assert.equal(getCommitBumpType('docs: Document releases'), 0);
  assert.ok(isBotOrSkipCommit('chore(version): 1.0.0'));
  assert.ok(isBotOrSkipCommit('fix: Skip [skip ci]'));
  for (const file of ['package.json','package-lock.json']) {
    const original = JSON.parse(await readFile(join(root, file), 'utf8'));
    const bumped = JSON.parse(versionContents(file, JSON.stringify(original), '2.0.0'));
    assert.equal(bumped.version, '2.0.0');
    if (bumped.packages) {
      assert.equal(bumped.packages[''].version, '2.0.0');
      assert.equal(bumped.packages['node_modules/ajv'].version, original.packages['node_modules/ajv'].version);
    }
  }
  assert.equal(resolveChronologicalVersion('1.2.3', [{message:'feat: Add'}, {message:'fix: Repair'}]), '1.3.1');
});

test('no publishing on branch pushes, bot updates or preview runs', async () => {
  const unexpected = () => assert.fail('no external operations expected');
  for (const context of [
    { ...env, GITHUB_REF:'refs/heads/main' },
    { ...env, GITHUB_REF:'refs/heads/main', GITHUB_ACTOR:'version-bot[bot]' },
    { ...manual, PUBLISH:'false' }, { ...manual, PUBLISH:undefined }
  ]) {
    assert.equal(await publish(catalog, context, unexpected, unexpected), false);
  }
  assert.throws(() => releaseEvent({ ...env, GITHUB_REF:'refs/tags/v0.0.0-bogus' }, version), /Tag/);
  assert.throws(() => releaseEvent({ ...manual, GITHUB_REF:'refs/heads/feature' }, version), /main/);
  const workflow = await readFile(join(root,'.github/workflows/release.yml'),'utf8');
  assert.match(workflow, /tags: \['v\*\.\*\.\*'\]/);
  assert.doesNotMatch(workflow, /branches:/);
  assert.match(workflow, /default: false/);
});

test('reject missing release attachments and checksum mismatch before publication', async () => {
  const bad = { ...model, fileName: 'absent.txt', releaseAsset: true };
  for (const key of ['bytes','sha256','downloadUrl']) delete bad[key];
  await assert.rejects(prepare({ ...manifest, models:[bad] }, version,'test/demo',join(root,'assets')), /ENOENT/);
  await assert.rejects(publish(catalog, env, () => assert.fail('should not publish')), /Missing or mismatched worker/);
});

test('the release packages one signed worker per engine and target, with separate ZIP and worker digests', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'amp-package-test-'));
  t.after(() => rm(dir, { recursive:true, force:true }));
  const target = targets[0];
  const exe = join(dir, 'test-worker');
  const notice = join(dir, 'notice.txt');
  await writeFile(exe, 'standalone binary fixture');
  await writeFile(notice, 'licence fixture');
  const path = join(dir, packageName(model.engine, target));
  workerArchive(target, path, exe, notice);
  const duplicate = { ...model, id:'second', fileName:'second.gguf' };
  const source = { ...manifest, defaultModel:model.id, models:[model, duplicate] };
  const options = {directory:dir, targets:[target], signingKey:env.AMP_MODEL_SIGNING_KEY};
  await assert.rejects(prepare(source, version, env.GITHUB_REPOSITORY, dir, {...options, signingKey:''}), /SIGNING_KEY/);
  const prepared = await prepare(source, version, env.GITHUB_REPOSITORY, dir, options);
  assert.deepEqual(prepared.files, [path]);
  const [first, second] = prepared.manifest.models;
  assert.deepEqual(first.packages, second.packages);
  const bundle = first.packages[target];
  assert.notEqual(bundle.sha256, bundle.workerSha256);
  assert.equal(bundle.workerBytes, Buffer.byteLength('standalone binary fixture'));
  const message = ['AMP-WORKER-1', target, model.engine, model.input ?? 'pcm-f32le-16000-mono', bundle.workerSha256].join('\n');
  assert.ok(verify(null, Buffer.from(message), publicKey, Buffer.from(bundle.signature, 'base64')));
  assert.throws(() => verifyWorkers(prepared.manifest, [], env.GITHUB_REPOSITORY, env.AMP_MODEL_SIGNING_KEY), /Missing/);
  for (const change of [{bytes:0}, {workerBytes:268435457}, {workerSha256:'abc'}, {signature:'invalid'},
    {downloadUrl:'http://example.org/helper.zip'}, {command:'wrong'}]) {
    const bad = structuredClone(prepared.manifest);
    Object.assign(bad.models[0].packages[target],change);
    assert.throws(() => validate(bad));
  }
});

test('tag and manual releases both verify the draft before publishing', async t => {
  // Simulate GitHub with a tiny local attachment even for a multi-GB external catalog.
  const dir = await mkdtemp(join(tmpdir(), 'amp-release-test-'));
  t.after(() => rm(dir, { recursive:true, force:true }));
  const source = join(dir, 'manifest.json');
  const fixture = join(dir, 'example.gguf');
  await writeFile(fixture, 'validation fixture');
  const attachment = { ...model, fileName: 'example.gguf', releaseAsset:true };
  for (const key of ['bytes','sha256','downloadUrl']) delete attachment[key];
  for (const target of targets) {
    workerArchive(target, join(dir, packageName(model.engine, target)), fixture);
  }
  const { manifest: staged, files } = await prepare({ ...manifest, defaultModel:model.id, models:[attachment] },
    version, env.GITHUB_REPOSITORY, dir, {directory:dir, targets, signingKey:env.AMP_MODEL_SIGNING_KEY});
  await writeFile(source, JSON.stringify(staged));
  const sample = { path: source, staged:files, manifest:staged };
  for (const [field, message] of [['sha256', /SHA-256/], ['workerSha256', /signature/], ['bytes', /mismatch/]]) {
    const bad = structuredClone(staged);
    if (field === 'sha256') bad.models[0].sha256 = '0'.repeat(64);
    else bad.models[0].packages[targets[0]][field] = field === 'bytes' ? 12 : '0'.repeat(64);
    await assert.rejects(publish({ ...sample, manifest:bad }, env, () => assert.fail('should not publish')), message);
  }
  await assert.rejects(publish({ ...sample, path:catalog.path }, env, () => assert.fail('stale draft')), /Stale/);
  for (const context of [env, manual]) {
    for (const mode of ['valid','missing','corrupt','stable','prerelease']) {
      const actions = [];
      const gh = args => {
        actions.push(args[1]);
        assert.equal(args[2], tag);
        if (args[1] === 'create') {
          assert.ok(args.includes('--draft'));
          assert.equal(args.includes('--verify-tag'), context === env);
          assert.ok(args.includes(source));
          assert.ok(args.includes('--notes'));
          assert.ok(args[args.indexOf('--notes') + 1].includes(modelLinks(staged, context.GITHUB_REPOSITORY)[0]));
        }
        if (args[1] === 'view') return JSON.stringify({ tagName:tag, isDraft:mode !== 'stable',
          isPrerelease:mode === 'prerelease', assets: mode === 'missing' ? [] : Array(files.length+1).fill({}) });
        if (args[1] === 'download') {
          const dir = args.at(-1);
          for (const f of [source,...files]) copyFileSync(mode === 'corrupt' && f.endsWith('.zip') ? fixture : f, join(dir,basename(f)));
        }
      };
      if (mode === 'valid') {
        assert.equal(await publish(sample,context,gh), true);
        assert.deepEqual(actions, ['create','view','download','edit']);
      } else {
        await assert.rejects(publish(sample,context,gh));
        assert.ok(!actions.includes('edit'));
      }
    }
  }
});
