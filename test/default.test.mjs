import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { prepare, root, pkg } from '../scripts/manifest.mjs';

test('MuScriptor preserves its pinned model identities', async () => {
  const source = JSON.parse(await readFile(join(root,'catalog.json'), 'utf8'));
  const { manifest, files } = await prepare(source, pkg.version, 'Jed556/amp-model-muscriptor', join(root,'assets'));
  assert.equal(files.length, 0);
  assert.equal(manifest.id, 'muscriptor');
  assert.equal(manifest.name, 'MuScriptor');
  assert.equal(manifest.defaultModel, 'medium');
  assert.deepEqual(manifest.models.map(m => m.id), ['small', 'medium', 'large']);
  assert.deepEqual(manifest.models.map(m => m.name), ['MuScriptor Small', 'MuScriptor Medium', 'MuScriptor Large']);
  assert.ok(manifest.models.every(m => m.instruments === 'all' && m.capabilities.instrumentTargeting));
  const revision = 'd7045f94e8b19427f4ff9542975035e66596e51c';
  const expected = {
  "small": [
    209425152,
    "925f55af65a20ebc4f8b45ceaf095a12b72493d436cb112623cd0041a1af23d4"
  ],
  "medium": [
    618442496,
    "3850cc9e5b436b17a09bd25b8f2615cb3366ab96a71e7b50f73a793a917fdf03"
  ],
  "large": [
    2739142176,
    "35a750fb1ab1e77195cdc2c0b9b4aeea2f4d59f11f729f02af9920c4854ef72e"
  ]
};
  for (const m of manifest.models) {
    assert.equal(m.engine,'muscriptor.cpp');
    assert.equal(m.input,'pcm-f32le-16000-mono');
    assert.equal(m.revision,revision);
    assert.equal(m.fileName,'muscriptor-' + m.id + '-f16.gguf');
    assert.equal(m.downloadUrl,'https://huggingface.co/DamRsn/muscriptor-gguf/resolve/' + revision + '/v1/' + m.fileName);
    assert.deepEqual([m.bytes, m.sha256], expected[m.id]);
    assert.equal(m.license.id,'CC-BY-NC-4.0');
    assert.match(m.license.attribution,/Mirelo and Kyutai/);
  }
});
