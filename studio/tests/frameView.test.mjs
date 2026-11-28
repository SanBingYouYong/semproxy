import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';
import { Box3, Vector3 } from 'three';

const source = await readFile(new URL('../src/state/frameView.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { boundsOfBoxes, framingFor } = await import(
  `data:text/javascript;base64,${Buffer.from(
    outputText.replace('from "three"', `from ${JSON.stringify(import.meta.resolve('three'))}`),
  ).toString('base64')}`
);

const box = (center, dimensions, rotationDeg = [0, 0, 0]) => ({
  id: 'b', label: 'b', description: '', color: '#fff', center, dimensions, rotationDeg,
});
const close = (actual, expected, tolerance = 1e-9) =>
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);

test('bounds cover every corner, including a rotated box', () => {
  const aligned = boundsOfBoxes([box([0, 0, 1], [2, 4, 2])]);
  assert.deepEqual(aligned.min.toArray(), [-1, -2, 0]);
  assert.deepEqual(aligned.max.toArray(), [1, 2, 2]);

  // Turned 45° about Z, a 2×2 footprint reaches sqrt(2) along both axes — the
  // reason corners are transformed rather than extents being used as given.
  const turned = boundsOfBoxes([box([0, 0, 0], [2, 2, 2], [0, 0, 45])]);
  close(turned.max.x, Math.SQRT2, 1e-12);
  close(turned.max.y, Math.SQRT2, 1e-12);
  close(turned.max.z, 1, 1e-12);
});

test('bounds span several boxes and are null with none', () => {
  const spread = boundsOfBoxes([box([0, 0, 0], [1, 1, 1]), box([24, 0, 0], [1, 1, 1])]);
  assert.deepEqual(spread.min.toArray(), [-0.5, -0.5, -0.5]);
  assert.deepEqual(spread.max.toArray(), [24.5, 0.5, 0.5]);
  assert.equal(boundsOfBoxes([]), null);
});

test('the camera lands on the requested side, looking at the centre', () => {
  const bounds = new Box3(new Vector3(-1, -1, 0), new Vector3(1, 1, 2));
  const framing = framingFor(bounds, {
    fovDeg: 42, aspect: 16 / 9, direction: [0, -1, 0], margin: 1,
  });

  assert.deepEqual(framing.target, [0, 0, 1]);
  [0, -framing.distance, 1].forEach((expected, i) => close(framing.position[i], expected));
  // The sphere around a 2×2×2 box has radius sqrt(3); at a 42° vertical fov on a
  // wide panel the vertical half-angle is the limit.
  close(framing.distance, Math.sqrt(3) / Math.sin((42 * Math.PI) / 180 / 2), 1e-9);
});

test('framing scales with the content and respects the distance limits', () => {
  const options = { fovDeg: 42, aspect: 1.6, direction: [1, -1, 1] };
  const small = framingFor(new Box3(new Vector3(-1, -1, -1), new Vector3(1, 1, 1)), options);
  const large = framingFor(new Box3(new Vector3(-10, -10, -10), new Vector3(10, 10, 10)), options);
  close(large.distance / small.distance, 10, 1e-9);

  // A far-flung box moves the camera with the centre rather than leaving it behind.
  const offset = framingFor(new Box3(new Vector3(23, -1, -1), new Vector3(25, 1, 1)), options);
  assert.deepEqual(offset.target, [24, 0, 0]);
  close(offset.distance, small.distance, 1e-9);

  const clamped = framingFor(new Box3(new Vector3(-500, -500, -500), new Vector3(500, 500, 500)), {
    ...options, minDistance: 1.2, maxDistance: 80,
  });
  assert.equal(clamped.distance, 80);
  const tiny = framingFor(new Box3(new Vector3(0, 0, 0), new Vector3(0, 0, 0)), {
    ...options, minDistance: 1.2, maxDistance: 80,
  });
  assert.equal(tiny.distance, 1.2, 'a degenerate box still leaves a usable camera');
});

test('a tall panel is limited by the horizontal field of view', () => {
  const bounds = new Box3(new Vector3(-1, -1, -1), new Vector3(1, 1, 1));
  const options = { fovDeg: 42, direction: [0, -1, 0], margin: 1 };
  const wide = framingFor(bounds, { ...options, aspect: 2 });
  const tall = framingFor(bounds, { ...options, aspect: 0.5 });
  assert.ok(tall.distance > wide.distance, 'the narrower panel has to back off further');
});
