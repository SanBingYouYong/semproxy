import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

// Transpiled the same way the view-transform test does it; the module only
// imports types from three, so nothing needs resolving.
async function load(relativePath) {
  const source = await readFile(new URL(relativePath, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  return import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
}

const {
  BLENDER_WATTS_TO_LUMENS,
  DEFAULT_SCENE_LIGHTING,
  SCENE_LIGHTINGS,
  adaptModelLights,
  findSceneLighting,
  lightScaleFor,
} = await load('../src/state/sceneLighting.ts');
const three = await import('three');

// The office scene's lamp: 35 W in Blender, written by the exporter as
// 35 / 4π × 683 cd. Undoing the factor must land back on Blender's own
// radiometric intensity, which is what Cycles lit the scene with.
test('a Blender export is brought back to the intensity Cycles used', () => {
  const generator = 'Khronos glTF Blender I/O v5.2.39';
  const exported = (35 / (4 * Math.PI)) * BLENDER_WATTS_TO_LUMENS;
  assert.ok(Math.abs(exported * lightScaleFor(generator) - 35 / (4 * Math.PI)) < 1e-9);
});

test('other exporters are left alone rather than guessed at', () => {
  assert.equal(lightScaleFor('THREE.GLTFExporter'), 1);
  assert.equal(lightScaleFor(undefined), 1);
});

test('adapting a model scales its lights and turns on shadows', () => {
  const root = new three.Group();
  const lamp = new three.PointLight(0xffffff, 1902.3);
  const shade = new three.Mesh(new three.BoxGeometry(), new three.MeshStandardMaterial());
  root.add(lamp, shade);
  const lights = adaptModelLights(root, 'Khronos glTF Blender I/O v4.2.0');
  assert.deepEqual(lights, [lamp]);
  assert.ok(Math.abs(lamp.intensity - 1902.3 / 683) < 1e-9);
  assert.equal(lamp.castShadow, true);
  assert.equal(shade.castShadow, true);
  assert.equal(shade.receiveShadow, true);
});

test('a stale stored preference falls back to the default', () => {
  assert.equal(findSceneLighting('both'), null);
  assert.ok(findSceneLighting(DEFAULT_SCENE_LIGHTING));
  assert.equal(new Set(SCENE_LIGHTINGS.map((o) => o.id)).size, SCENE_LIGHTINGS.length);
});
