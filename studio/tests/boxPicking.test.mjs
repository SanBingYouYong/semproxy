import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';
import { PerspectiveCamera, Vector3 } from 'three';

const source = await readFile(new URL('../src/state/boxPicking.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { pickCandidates, choosePick } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText.replace('from "three"', `from ${JSON.stringify(import.meta.resolve('three'))}`)).toString('base64')}`
);
const box = (id, center, dimensions, rotationDeg = [0, 0, 0]) => ({ id, label: id, description: '', color: '#fff', center, dimensions, rotationDeg });
const size = { width: 800, height: 600 };

/** Looking straight down -y at the origin from 10 m: world x is screen x, world z is screen up. */
function frontCamera() {
  const camera = new PerspectiveCamera(42, size.width / size.height, 0.05, 300);
  camera.up.set(0, 0, 1);
  camera.position.set(0, -10, 0);
  camera.lookAt(new Vector3(0, 0, 0));
  camera.updateMatrixWorld();
  return camera;
}

/** Where a world point lands on screen. */
function screenOf(camera, point) {
  const ndc = new Vector3(...point).project(camera);
  return { x: (ndc.x + 1) / 2 * size.width, y: (1 - ndc.y) / 2 * size.height };
}

const outer = box('outer', [0, 0, 0], [4, 4, 4]);
const inner = box('inner', [0, 0, 0], [1, 1, 1]);

test('a box nested inside another is picked from anywhere over it', () => {
  const camera = frontCamera();
  assert.deepEqual(pickCandidates([outer, inner], camera, size, screenOf(camera, [0.2, 0, 0.1])), ['inner', 'outer']);
});

test('the outer box is picked where the inner one is not, and from its edges', () => {
  const camera = frontCamera();
  assert.deepEqual(pickCandidates([outer, inner], camera, size, screenOf(camera, [1.4, 0, 1.2])), ['outer']);
  // Just outside the outer box's silhouette, but within reach of its edge.
  const edge = screenOf(camera, [2, -2, 0]);
  assert.deepEqual(pickCandidates([outer, inner], camera, size, { x: edge.x + 5, y: edge.y }), ['outer']);
});

test('an edge near the cursor beats a smaller box the click lands in', () => {
  const camera = frontCamera();
  // The inner box's right edge, approached from inside the outer box but outside the inner one.
  const edge = screenOf(camera, [0.5, -0.5, 0]);
  const near = pickCandidates([outer, box('tiny', [0.9, 0, 0], [0.2, 0.2, 0.2]), inner], camera, size, { x: edge.x + 3, y: edge.y });
  assert.equal(near[0], 'inner');
});

test('nothing under the cursor picks nothing', () => {
  const camera = frontCamera();
  assert.deepEqual(pickCandidates([outer, inner], camera, size, { x: 5, y: 5 }), []);
});

test('clicking the same spot again cycles through the stack; a new spot starts over', () => {
  const at = { x: 100, y: 100 };
  const first = choosePick(['a', 'b', 'c'], at, null);
  const second = choosePick(['a', 'b', 'c'], { x: 102, y: 101 }, { at, id: first });
  const third = choosePick(['a', 'b', 'c'], at, { at, id: second });
  const wrapped = choosePick(['a', 'b', 'c'], at, { at, id: third });
  assert.deepEqual([first, second, third, wrapped], ['a', 'b', 'c', 'a']);
  assert.equal(choosePick(['a', 'b', 'c'], { x: 300, y: 100 }, { at, id: 'b' }), 'a');
  assert.equal(choosePick([], at, null), null);
});
