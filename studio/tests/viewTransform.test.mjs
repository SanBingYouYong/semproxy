import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

// A data-url module cannot resolve a bare specifier, so `three` is rewritten to
// its resolved path the same way the frame-view test does it.
async function load(relativePath) {
  const source = await readFile(new URL(relativePath, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  const resolved = outputText.replace(
    'from "three"',
    `from ${JSON.stringify(import.meta.resolve('three'))}`,
  );
  return import(`data:text/javascript;base64,${Buffer.from(resolved).toString('base64')}`);
}

const {
  DEFAULT_VIEW_TRANSFORM,
  VIEW_TRANSFORMS,
  findViewTransform,
  toneMappingFor,
} = await load('../src/state/viewTransform.ts');
const three = await import('three');

// The point of the control is that these differ; two options mapping to the same
// curve would be a selector that silently does nothing.
test('every offered transform is a distinct tone curve', () => {
  const mappings = VIEW_TRANSFORMS.map((option) => option.mapping);
  assert.equal(new Set(mappings).size, mappings.length);
  assert.equal(new Set(VIEW_TRANSFORMS.map((o) => o.id)).size, VIEW_TRANSFORMS.length);
  VIEW_TRANSFORMS.forEach((option) => {
    assert.ok(option.label && option.hint, `${option.id} needs a label and a hint`);
  });
});

// AgX is why the control exists: it is what Blender renders with by default, so
// it is the setting that makes the viewport agree with the agent's own renders.
test('AgX and Standard are the two that answer the question', () => {
  assert.equal(toneMappingFor('agx'), three.AgXToneMapping);
  assert.equal(toneMappingFor('standard'), three.NoToneMapping);
  assert.equal(toneMappingFor('neutral'), three.NeutralToneMapping);
});

// Adding a choice must not quietly restyle everything that came before it.
test('the default is what the viewport already did', () => {
  assert.equal(DEFAULT_VIEW_TRANSFORM, 'aces');
  assert.equal(toneMappingFor(DEFAULT_VIEW_TRANSFORM), three.ACESFilmicToneMapping);
});

// A stored preference from an older build, or a hand-edited one, must not leave
// the viewport with an undefined tone mapping.
test('an unknown id falls back rather than breaking the renderer', () => {
  assert.equal(findViewTransform('filmic'), null);
  assert.equal(findViewTransform(null), null);
  assert.equal(toneMappingFor('filmic'), three.ACESFilmicToneMapping);
});
