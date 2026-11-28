import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const source = await readFile(new URL('../src/state/boxSnapping.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { snapTranslate, snapScale, dragBasis } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText.replace('from "three"', `from ${JSON.stringify(import.meta.resolve('three'))}`)).toString('base64')}`
);

const close = (actual, expected, eps = 1e-9) =>
  actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < eps, `${actual} != ${expected}`));
const box = (center, dimensions = [1, 1, 1], rotationDeg = [0, 0, 0]) => ({ center, dimensions, rotationDeg });
const free = dragBasis(null, 'world', [0, 0, 0]);

test('a box dragged near another lands flush against its face', () => {
  // A 1 m cube 0.03 m short of touching the neighbour's -X face, offset so no corners meet.
  const snap = snapTranslate(box([-0.03, 0.2, 0.3]), [box([1, 0, 0], [1, 2, 2])], free, 0.05);
  assert.equal(snap.kind, 'face');
  close(snap.center, [0, 0.2, 0.3]);
});

test('corners win over faces when both are in reach', () => {
  const snap = snapTranslate(box([-0.02, 0.01, 0.02]), [box([1, 0, 0])], free, 0.05);
  assert.equal(snap.kind, 'vertex');
  close(snap.center, [0, 0, 0]);
});

test('a corner snaps onto a nearby edge', () => {
  // Bottom of the moving cube 0.02 above the top of the other, its corner 0.02 past the other's +X edge.
  const snap = snapTranslate(box([1.02, 0.3, 1.02]), [box([0, 0, 0])], free, 0.05);
  assert.equal(snap.kind, 'edge');
  close(snap.center, [1, 0.3, 1]);
});

test('nothing snaps outside the radius', () => {
  assert.equal(snapTranslate(box([0, 0, 0]), [box([1.2, 0, 0])], free, 0.05), null);
  assert.equal(snapTranslate(box([0, 0, 0]), [], free, 0.05), null);
});

test('an axis-constrained drag only moves along its axis', () => {
  // Dragging along X; the face is in reach along X, and the box is also slightly off in Y.
  const basis = dragBasis('X', 'world', [0, 0, 0]);
  const snap = snapTranslate(box([-0.03, 0.2, 0.3]), [box([1, 0, 0], [1, 2, 2])], basis, 0.05);
  close(snap.center, [0, 0.2, 0.3]);
  // Along Y the X gap cannot be closed, so there is no snap.
  assert.equal(snapTranslate(box([-0.03, 0.2, 0.3]), [box([1, 0, 0], [1, 2, 2])], dragBasis('Y', 'world', [0, 0, 0]), 0.05), null);
});

test('rotated boxes snap flush along their shared face normal', () => {
  const rotation = [0, 0, 30];
  const normal = [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6), 0];
  const gap = 0.02;
  const center = normal.map((n) => n * (1 + gap));
  const snap = snapTranslate(box(center, [1, 1, 1], rotation), [box([0, 0, 0], [1, 3, 3], rotation)], free, 0.05);
  assert.equal(snap.kind, 'face');
  close(snap.center, normal, 1e-6);
});

test('local drag basis follows the box rotation', () => {
  const [axis] = dragBasis('X', 'local', [0, 0, 90]);
  close(axis.toArray(), [0, 1, 0]);
  assert.equal(dragBasis('XYZ', 'local', [0, 0, 90]).length, 3);
  assert.equal(dragBasis('XY', 'world', [0, 0, 0]).length, 2);
});

test('scaling snaps the moving face onto a neighbour', () => {
  // Cube at the origin scaled along X to 1.96; the neighbour's -X face is at x = 1.
  const snap = snapScale(box([0, 0, 0], [1.96, 1, 1]), [box([1.5, 0, 0], [1, 2, 2])], [0], 0.05);
  close(snap.dimensions, [2, 1, 1]);
  // The other axes are left alone, and an axis the drag does not move never snaps.
  assert.equal(snapScale(box([0, 0, 0], [1.96, 1, 1]), [box([1.5, 0, 0], [1, 2, 2])], [1], 0.05), null);
});

test('scaling matches the height of a box standing beside it', () => {
  // The gizmo scales about the centre, so both faces reach the neighbour's top and bottom together.
  const snap = snapScale(box([0, 0, 0.5], [1, 1, 0.97]), [box([1, 0, 0.5], [1, 1, 1])], [2], 0.05);
  close(snap.dimensions, [1, 1, 1]);
});
