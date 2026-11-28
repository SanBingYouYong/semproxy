import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const source = await readFile(new URL('../src/state/viewScale.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { viewScaleFor } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);

test('the default view keeps the fog, fade, clip planes and 1 m grid it was tuned with', () => {
  const scale = viewScaleFor(12.1);
  assert.ok(Math.abs(scale.fogNear - 17) < 0.2 && Math.abs(scale.fogFar - 40) < 0.2 && Math.abs(scale.gridFade - 24) < 0.3);
  assert.equal(scale.near, 0.05);
  assert.equal(scale.far, 300);
  assert.equal(scale.gridSection, 1);
});

test('far out, nothing in view is clipped or fogged and the grid steps up by tens', () => {
  for (const distance of [80, 1000, 50000]) {
    const scale = viewScaleFor(distance);
    assert.ok(scale.far > scale.fogFar && scale.fogNear > distance, `${distance}`);
  }
  assert.deepEqual([10, 39, 40, 399, 400, 4000].map((d) => viewScaleFor(d).gridSection), [1, 1, 10, 10, 100, 1000]);
});
