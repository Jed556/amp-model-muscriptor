import assert from 'node:assert/strict';
import { copyFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import test from 'node:test';
import { prepare, validate, verifyBytes, pkg, root, build } from '../scripts/manifest.mjs';
import { getCommitBumpType, isBotOrSkipCommit, resolveChronologicalVersion, versionContents } from '../scripts/bump-version.mjs';
import { releaseEvent, publish } from '../scripts/release.mjs';

const catalog = await build('owner/' + pkg.name);
const { manifest } = catalog;
const model = manifest.models[0];
const version = pkg.version;
const tag = 'v' + version;
const env = { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/tags/' + tag, GITHUB_SHA: 'a'.repeat(40) };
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
  const wrong = structuredClone(manifest);
  wrong.models[0].sha256 = '0'.repeat(64);
  await assert.rejects(publish({ ...catalog, manifest:wrong }, env, () => assert.fail('should not publish'),
    async () => [Buffer.from('different')]), /SHA-256/);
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
  const { manifest: staged } = await prepare({ ...manifest, defaultModel:model.id, models:[attachment] },
    version, 'owner/catalog', dir);
  await writeFile(source, JSON.stringify(staged));
  const sample = { path: source, staged:[fixture], manifest:staged };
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
        }
        if (args[1] === 'view') return JSON.stringify({ tagName:tag, isDraft:mode !== 'stable',
          isPrerelease:mode === 'prerelease', assets: mode === 'missing' ? [] : [{},{}] });
        if (args[1] === 'download') {
          const dir = args.at(-1);
          for (const f of [source,fixture]) copyFileSync(mode === 'corrupt' ? fixture : f, join(dir,basename(f)));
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
