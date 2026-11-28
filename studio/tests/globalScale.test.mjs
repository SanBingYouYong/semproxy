import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';
import { Euler, Matrix4, Vector3 } from 'three';

const source = await readFile(new URL('../src/state/globalScale.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { globallyScaledDimensions: scale } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText.replace('from "three"', `from ${JSON.stringify(import.meta.resolve('three'))}`)).toString('base64')}`
);
const close = (actual, expected) => actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-9, `${actual} != ${expected}`));

test('world scaling follows world axes for aligned and rotated boxes', () => {
  close(scale([2, 3, 4], [0, 0, 0], [2, 1, 1]), [4, 3, 4]);
  close(scale([2, 3, 4], [0, 0, 90], [2, 1, 1]), [2, 6, 4]);
});

test('uniform scaling and identity preserve rotation-relative proportions', () => {
  close(scale([2, 3, 4], [21, 37, 62], [1, 1, 1]), [2, 3, 4]);
  close(scale([2, 3, 4], [21, 37, 62], [2, 2, 2]), [4, 6, 8]);
});

test('nonuniform global scaling encloses all transformed corners without shear', () => {
  const dimensions = [2, 3, 4];
  const angles = [21, 37, 62];
  const stretch = new Vector3(2, 0.7, 1.2);
  const result = scale(dimensions, angles, stretch.toArray());
  const rotation = new Matrix4().makeRotationFromEuler(new Euler(...angles.map((v) => v * Math.PI / 180)));
  const inverse = rotation.clone().invert();
  const extents = [0, 0, 0];
  for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) {
    const corner = new Vector3(x * dimensions[0] / 2, y * dimensions[1] / 2, z * dimensions[2] / 2)
      .applyMatrix4(rotation).multiply(stretch).applyMatrix4(inverse).toArray();
    corner.forEach((v, i) => { extents[i] = Math.max(extents[i], Math.abs(v) * 2); });
  }
  close(result, extents);
  close(scale([2, 1, 1], [0, 0, 45], [2, 1, 1]), [3.5, 2.5, 1]);
});

test('scale handles crossing zero keep valid positive dimensions', () => {
  assert.ok(scale([1, 1, 1], [0, 0, 0], [0, -2, 1]).every((v) => Number.isFinite(v) && v >= 0.05));
});
