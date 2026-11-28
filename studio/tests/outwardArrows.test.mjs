import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';
import { Box3, Group, PerspectiveCamera, Vector3 } from 'three';
import { TransformControls } from 'three-stdlib';

const source = await readFile(new URL('../src/state/outwardArrows.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { pointMoveArrowsOutward } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`
);

const AXES = { X: new Vector3(1, 0, 0), Y: new Vector3(0, 1, 0), Z: new Vector3(0, 0, 1) };

// The arrow is a cone: its tip is the end of the axis where the radius is
// zero. Outward means the tip is the end farther from the centre.
function arrowPointsOutward(arrow, axis) {
  arrow.updateWorldMatrix(true, false);
  const position = arrow.geometry.getAttribute('position');
  const points = [];
  for (let i = 0; i < position.count; i++) {
    const point = new Vector3().fromBufferAttribute(position, i).applyMatrix4(arrow.matrixWorld);
    const along = point.dot(axis);
    points.push({ along, radius: point.sub(axis.clone().multiplyScalar(along)).length() });
  }
  const alongs = points.map((point) => point.along);
  const [near, far] = [Math.min(...alongs), Math.max(...alongs)].sort((a, b) => Math.abs(a) - Math.abs(b));
  const radiusAt = (end) => Math.max(...points.filter((point) => Math.abs(point.along - end) < 1e-6).map((point) => point.radius));
  return radiusAt(far) < 1e-6 && radiusAt(near) > 1e-3;
}

for (const [name, sign] of [['front', 1], ['behind', -1]]) {
  test(`every visible move arrow points away from the centre when viewed from ${name}`, () => {
    const camera = new PerspectiveCamera();
    camera.position.set(6 * sign, -8 * sign, 7 * sign);
    const parent = new Group();
    const object = new Group();
    parent.add(object);
    const controls = new TransformControls(camera);
    controls.attach(object);
    controls.setMode('translate');
    pointMoveArrowsOutward(controls);
    controls.updateMatrixWorld(true);
    for (const [axisName, axis] of Object.entries(AXES)) {
      const arrows = controls.gizmo.gizmo.translate.children.filter(
        (handle) => handle.name === axisName && handle.tag && handle.visible,
      );
      assert.equal(arrows.length, 1, axisName);
      assert.ok(arrowPointsOutward(arrows[0], axis), axisName);
    }
    controls.detach();
  });
}
