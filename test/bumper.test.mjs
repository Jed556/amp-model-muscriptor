import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('version amendments stop at an existing release and keep weight revisions intact', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'amp-model-test-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, 'scripts'));
  for (const name of ['scripts/bump-version.mjs', 'catalog.json', '.gitignore']) {
    copyFileSync(new URL('../' + name, import.meta.url), join(cwd, name));
  }
  const env = { ...process.env, GIT_CONFIG_GLOBAL: join(cwd, 'empty.gitconfig'), BRANCH_NAME: 'main' };
  for (const key of ['GITHUB_STEP_SUMMARY', 'GITHUB_OUTPUT', 'BEFORE_SHA', 'AFTER_SHA', 'GIT_DIR', 'GIT_WORK_TREE']) {
    delete env[key];
  }
  const run = (exe, args) => execFileSync(exe, args, { cwd, env, encoding:'utf8', stdio:['ignore','pipe','pipe'] }).trim();
  const git = (...args) => run('git', args);
  const bumper = (...args) => run(process.execPath,['scripts/bump-version.mjs',...args]);
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  const json = value => JSON.stringify(value, null, 2) + '\n';
  writeFileSync(join(cwd,'package.json'), json({ type: 'module', version: '0.1.0' }));
  writeFileSync(join(cwd,'package-lock.json'), json({ version:'0.1.0', packages:{ '':{version:'0.1.0'} } }));
  git('add', '.');
  git('commit', '-qm', 'chore: Baseline');
  const original = git('rev-parse', 'HEAD');
  git('tag', 'v0.1.0');
  for (const subject of ['fix: Patch', 'feat: Minor', 'fix!: Major', 'fix: Skip [skip ci]']) {
    git('commit','-qm',subject,'--allow-empty');
  }
  const head = git('rev-parse', 'HEAD');
  bumper('--preview', original, head);
  assert.equal(git('rev-parse','HEAD'),head);
  bumper('analyze',original,head);
  bumper('commit');
  assert.equal(git('rev-parse','v0.1.0'),original);
  assert.equal(git('tag','--list'),'v0.1.0');
  assert.equal(git('diff',original,'HEAD','--','catalog.json'),'');
  const commits = git('rev-list','--reverse',original+'..HEAD').split('\n');
  assert.deepEqual(commits.map(sha => JSON.parse(git('show',sha+':package.json')).version),
    ['0.1.1','0.2.0','1.0.0','1.0.0']);
  const lock = JSON.parse(readFileSync(join(cwd,'package-lock.json'),'utf8'));
  assert.equal(lock.version,'1.0.0');
  assert.equal(lock.packages[''].version,'1.0.0');
  assert.equal(git('status','--porcelain'),'');
  bumper('analyze',original,'HEAD');
  assert.equal(JSON.parse(readFileSync(join(cwd,'.bump-summary.json'),'utf8')).status,'no_bump');
});
