import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';
import { Euler, MathUtils, Matrix4, Vector3 } from 'three';

const source = await readFile(new URL('../src/state/mirrorBox.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { mirroredBox } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText.replace('from "three"', `from ${JSON.stringify(import.meta.resolve('three'))}`)).toString('base64')}`
);
const box = (center, rotationDeg, dimensions = [1, 2, 3]) => ({ id: 'a', label: 'a', description: '', color: '#ffffff', center, dimensions, rotationDeg });

/** The eight corners, rounded and sorted, so two boxes compare as point sets. */
function corners({ center, dimensions, rotationDeg }) {
  const rotation = new Matrix4().makeRotationFromEuler(new Euler(...rotationDeg.map(MathUtils.degToRad), 'XYZ'));
  const points = [];
  for (const x of [-0.5, 0.5]) for (const y of [-0.5, 0.5]) for (const z of [-0.5, 0.5]) {
    const p = new Vector3(x * dimensions[0], y * dimensions[1], z * dimensions[2]).applyMatrix4(rotation).add(new Vector3(...center));
    points.push(p.toArray().map((v) => (Math.round(v * 1e6) / 1e6 + 0).toFixed(5)).join(','));
  }
  return points.sort();
}

test('an unrotated box moves to the other side and stays unrotated', () => {
  assert.deepEqual(mirroredBox(box([1.5, 0.2, 0.8], [0, 0, 0]), 0), { center: [-1.5, 0.2, 0.8], rotationDeg: [0, 0, 0] });
});

test('a rotated box lands exactly on the reflection of its corners, for every axis', () => {
  const source = box([0.7, -1.2, 2.1], [17, -33, 61]);
  for (const axis of [0, 1, 2]) {
    const mirrored = { ...source, ...mirroredBox(source, axis) };
    const expected = corners(source).map((point) => point.split(',').map((v, i) => (i === axis ? (-Number(v) + 0).toFixed(5) : v)).join(',')).sort();
    assert.deepEqual(corners(mirrored), expected, `axis ${axis}`);
  }
});

test('a pivot moves the plane to that point on the mirrored axis only', () => {
  const mirrored = mirroredBox(box([1.5, 0.2, 0.8], [0, 0, 30]), 1, [9, 1, -4]);
  assert.deepEqual(mirrored.center, [1.5, 1.8, 0.8]);
  assert.deepEqual(mirrored.rotationDeg, [0, 0, -30]);
});

test('mirroring twice returns the original box', () => {
  const source = box([0.7, -1.2, 2.1], [17, -33, 61]);
  const twice = mirroredBox({ ...source, ...mirroredBox(source, 1) }, 1);
  assert.deepEqual(corners({ ...source, ...twice }), corners(source));
});
