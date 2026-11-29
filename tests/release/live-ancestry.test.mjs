import test from 'node:test';
import assert from 'node:assert/strict';
import { checkAncestry } from '../../ops/release/verify-live-ancestry.mjs';

const graph = { new: ['live', 'new'], live: ['live'] };
const isAncestor = (a, b) => (graph[b] || []).includes(a);

test('newer package that contains production passes', () => {
  assert.equal(checkAncestry({ commit: 'live' }, { commit: 'new', dirty: false }, isAncestor).ok, true);
});
test('older package that lacks production commit fails', () => {
  assert.equal(checkAncestry({ commit: 'new' }, { commit: 'live', dirty: false }, isAncestor).ok, false);
});
test('dirty package fails', () => {
  assert.equal(checkAncestry({ commit: 'live' }, { commit: 'new', dirty: true }, isAncestor).ok, false);
});
test('same commit redeploy passes', () => {
  assert.equal(checkAncestry({ commit: 'live' }, { commit: 'live', dirty: false }, isAncestor).ok, true);
});
test('CI test package is never deployable', () => {
  assert.equal(checkAncestry({ commit: 'live' }, { commit: 'new', dirty: false, deployable: false, ciTestPackage: true }, isAncestor).ok, false);
});

// Run as a script (every platform): a package that lacks the live commit must FAIL with exit 1,
// never exit 0 without checking (it did on Windows before the fix).
test('the script really runs and refuses an older package', async () => {
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path'), { spawnSync, execFileSync } = await import('node:child_process');
  const script = path.resolve('ops/release/verify-live-ancestry.mjs');
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), parent = execFileSync('git', ['rev-parse', 'HEAD~1'], { encoding: 'utf8' }).trim();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gv-ancestry-'));
  const write = (name, commit) => { const d = path.join(dir, name); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'release-manifest.json'), JSON.stringify({ commit, dirty: false })); return d; };
  const newer = write('newer', head), older = write('older', parent);
  const live = path.join(dir, 'live.json');
  fs.writeFileSync(live, JSON.stringify({ commit: head }));
  const bad = spawnSync(process.execPath, [script, live, older], { encoding: 'utf8' });
  assert.equal(bad.status, 1, bad.stdout + bad.stderr);
  assert.match(bad.stdout, /^FAIL /);
  fs.writeFileSync(live, JSON.stringify({ commit: parent }));
  const good = spawnSync(process.execPath, [script, live, newer], { encoding: 'utf8' });
  assert.equal(good.status, 0, good.stdout + good.stderr);
  assert.match(good.stdout, /^PASS /);
  fs.rmSync(dir, { recursive: true, force: true });
});
