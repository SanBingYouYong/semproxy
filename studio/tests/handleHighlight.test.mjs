import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';
import { Color, Group, PerspectiveCamera } from 'three';
import { TransformControls } from 'three-stdlib';

const source = await readFile(new URL('../src/state/handleHighlight.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { installHandleHighlight } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText.replace('from "three"', `from ${JSON.stringify(import.meta.resolve('three'))}`)).toString('base64')}`
);

for (const mode of ['translate', 'rotate', 'scale']) {
  test(`${mode}: light hover darkens, dark hover brightens, leaving restores color`, () => {
    const camera = new PerspectiveCamera();
    camera.position.set(6, -8, 7);
    const parent = new Group();
    const object = new Group();
    parent.add(object);
    const controls = new TransformControls(camera);
    controls.attach(object);
    controls.setMode(mode);
    let light = true;
    const uninstall = installHandleHighlight(controls, () => light);
    for (const axis of ['X', 'XYZ', 'XYZE', 'E', 'XY']) {
      const handles = controls.gizmo.gizmo[mode].children.filter((handle) => handle.name === axis);
      if (!handles.length) continue;
      controls.axis = null;
      controls.updateMatrixWorld(true);
      const base = handles.map((handle) => handle.material.color.clone());
      const draw = () => {
        controls.updateMatrixWorld(true);
        handles.forEach((handle) => handle.onBeforeRender());
      };
      light = true;
      controls.axis = axis;
      draw();
      handles.forEach((handle, i) => assert.ok(handle.material.color.equals(base[i].clone().multiplyScalar(0.25)), axis));
      light = false;
      draw();
      handles.forEach((handle, i) => assert.ok(handle.material.color.equals(base[i].clone().lerp(new Color(1, 1, 1), 0.5)), axis));
      controls.axis = null;
      draw();
      handles.forEach((handle, i) => assert.ok(handle.material.color.equals(base[i]), axis));
    }
    uninstall();
    controls.detach();
  });
}
