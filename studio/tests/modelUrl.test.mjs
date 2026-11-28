// A regression test for a real miss: the viewport kept showing the previous
// geometry after a resumed run overwrote `excavator.glb` in place. The url was
// keyed on the run id, which is fixed when a run *starts*, so it was already
// byte-identical by the time the agent rewrote the file — and the loader's
// effect, which keys on the url string, never re-ran.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

async function load(relativePath) {
  const source = await readFile(new URL(relativePath, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  return import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
}

const { modelUrl } = await load('../src/state/modelUrl.ts');

const file = (path, modifiedAt) => ({ path, sizeBytes: 1, modifiedAt });
const WORKSPACE = '2026-09-22T14-59-03-833Z';

test('the url changes when, and only when, the file did', () => {
  const before = modelUrl(WORKSPACE, file('excavator.glb', '2026-09-22T15:03:27.000Z'));
  const after = modelUrl(WORKSPACE, file('excavator.glb', '2026-09-22T15:11:35.000Z'));

  // Same workspace, same file name, same run — only the bytes changed.
  assert.notEqual(before, after, 'a rewritten model must produce a new url');
  // Re-reading an unchanged listing must not churn the loader.
  assert.equal(before, modelUrl(WORKSPACE, file('excavator.glb', '2026-09-22T15:03:27.000Z')));
});

test('the path is the workspace outputs route, segment by segment', () => {
  assert.equal(
    modelUrl(WORKSPACE, file('nested dir/chair model.glb', '2026-09-22T15:00:00.000Z')),
    `/api/workspaces/${WORKSPACE}/outputs/nested%20dir/chair%20model.glb?v=1790089200000`,
  );
  // Encoded per segment: the separators have to survive as separators.
  assert.ok(modelUrl(WORKSPACE, file('a/b/c.glb', '2026-09-22T15:00:00.000Z')).includes('/a/b/c.glb?'));
});

test('no file means no url, so the viewport just shows the boxes', () => {
  assert.equal(modelUrl(WORKSPACE, null), null);
  assert.equal(modelUrl(WORKSPACE, undefined), null);
});

// A listing that somehow carries an unparseable time still has to produce a
// stable url rather than `?v=NaN`, which would look identical across two
// different files.
test('an unreadable timestamp falls back to itself rather than to NaN', () => {
  const url = modelUrl(WORKSPACE, file('excavator.glb', 'not a date'));
  assert.ok(!url.includes('NaN'));
  assert.ok(url.endsWith('?v=not a date'));
});

const { chooseModel } = await load('../src/state/modelUrl.ts');
const output = (path, modifiedAt) => ({ path, sizeBytes: 1, modifiedAt });

test('a model written to a new file is shown over the older one', () => {
  // The real case: a follow-up turn wrote excavator_detailed.glb beside
  // excavator.glb, which sorts first by name and used to stay on screen.
  const files = [
    output('excavator.glb', '2026-09-22T20:50:43.000Z'),
    output('excavator_detailed.glb', '2026-09-22T20:57:25.000Z'),
  ];
  assert.equal(chooseModel(files, null), 'excavator_detailed.glb');
});

test('a model picked by hand stays picked, until it is gone', () => {
  const files = [output('a.glb', '2026-09-22T20:00:00.000Z'), output('b.glb', '2026-09-22T21:00:00.000Z')];
  assert.equal(chooseModel(files, 'a.glb'), 'a.glb');
  assert.equal(chooseModel(files, 'deleted.glb'), 'b.glb');
  assert.equal(chooseModel([], null), null);
});
