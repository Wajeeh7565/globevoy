// Verify the historical reference in CI without locking future patches to old UI bytes.
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const revision = 'd081dae377bc18e2e8111004e26d51571c33f621';
const tmp = mkdtempSync(join(tmpdir(), 'gv-reference-'));
try {
  const tar = join(tmp, 'source.tar');
  execFileSync('git', ['archive', '-o', tar, revision]);
  execFileSync('tar', ['-xf', tar, '-C', tmp]);
  execFileSync('python3', ['ops/release/rebuild-291.py', '--reference-tree', tmp], {stdio:'inherit'});
} finally {
  rmSync(tmp, {recursive:true,force:true});
}
