// The composer's inputs are written in one shape (the agent's obb_proxy.json)
// and read back in another (the composer's boxes), and a session's follow-up
// turn tells the agent what changed between the two. These pin the round trip
// and the change summary, since a silent mismatch would either lose a rotation
// or tell the agent nothing had changed when it had.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

async function load(relativePath) {
  const source = await readFile(new URL(relativePath, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  return import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
}

const {
  composeTurnMessage,
  describeInputChanges,
  eulerFromMatrix,
  inputSignature,
  inputStateFromPackage,
  makePayload,
  rotationFromEuler,
} = await load('../src/state/sessionInputs.ts');

const AGENT = { cliId: 'claude', binary: 'claude', model: 'claude-sonnet-5', variant: 'low' };
const box = (id, label, extra = {}) => ({
  id, label, description: '', color: '#f2c14e',
  center: [0, 0, 1], dimensions: [1, 1, 1], rotationDeg: [0, 0, 0], ...extra,
});
const inputs = (boxes, prompt = 'an excavator', images = []) => ({ prompt, boxes, images });

test('a rotation survives the trip through the saved matrix', () => {
  for (const angles of [[0, -22, 0], [10, 20, 30], [-45, 0, 90], [0, 0, 0], [170, -60, 5]]) {
    const { matrix, quaternion } = rotationFromEuler(angles);
    const back = eulerFromMatrix(matrix);
    back.forEach((value, index) => assert.ok(Math.abs(value - angles[index]) < 1e-3, `${angles} → ${back}`));
    assert.ok(Math.abs(Math.hypot(...quaternion) - 1) < 1e-5, 'the quaternion is unit length');
  }
});

test('the boom from the excavator save reads back as a -22° pitch', () => {
  // Exactly the matrix on disk in output/ui_saves/2026-09-22T14-59-03-056Z.
  const matrix = [[0.927184, 0, -0.374607], [0, 1, 0], [0.374607, 0, 0.927184]];
  assert.deepEqual(eulerFromMatrix(matrix).map((value) => Math.round(value)), [0, -22, 0]);
});

test('a package written before ui_state.json still loads, with palette colours', () => {
  const payload = makePayload('brief', AGENT, [], [box('a', 'main body', { rotationDeg: [0, 30, 0] })]);
  const state = inputStateFromPackage(
    'brief',
    { parts: payload.semanticBoxes },
    [{ file: 'image_1.png', description: 'front' }],
    ['#111111', '#222222'],
  );
  assert.equal(state.boxes[0].label, 'main body');
  assert.equal(state.boxes[0].color, '#111111');
  assert.ok(Math.abs(state.boxes[0].rotationDeg[1] - 30) < 1e-3);
  assert.deepEqual(state.images, [{ fileName: 'image_1.png', description: 'front', file: 'image_1.png' }]);
});

test('colour alone is not a change the agent can see', () => {
  const before = inputs([box('a', 'body')]);
  const after = inputs([box('a', 'body', { color: '#000000' })]);
  assert.equal(inputSignature(before), inputSignature(after));
  assert.deepEqual(describeInputChanges(before, after), []);
});

test('edits are described box by box, matched by id', () => {
  const before = inputs([box('a', 'body'), box('b', 'cab'), box('c', 'boom')]);
  const after = inputs(
    [
      box('a', 'chassis', { center: [0, 0, 2] }),
      box('c', 'boom', { dimensions: [2, 1, 1], rotationDeg: [0, 10, 0] }),
      box('d', 'bucket'),
    ],
    'a longer excavator',
  );
  assert.notEqual(inputSignature(before), inputSignature(after));
  assert.deepEqual(describeInputChanges(before, after), [
    'the brief was edited',
    'box "body" was renamed to "chassis" and moved',
    'box "boom" was resized, rotated',
    'box "bucket" was added',
    'box "cab" was removed',
  ]);
});

test('images are matched by key, so a note edit is not an add and a remove', () => {
  const before = inputs([], 'x', [{ key: 'i1', fileName: 'front.png', description: '' }]);
  const after = inputs([], 'x', [
    { key: 'i1', fileName: 'front.png', description: 'three-quarter view' },
    { key: 'i2', fileName: 'side.png', description: '' },
  ]);
  assert.deepEqual(describeInputChanges(before, after), [
    'the note on image front.png was edited',
    'image side.png was added',
  ]);
});

test('a follow-up message leads with the input changes when there are any', () => {
  assert.equal(composeTurnMessage('  make it red  ', []), 'make it red');
  const message = composeTurnMessage('make it red', ['box "boom" was resized']);
  assert.match(message, /^Note: the inputs under inputs\/ were updated since your last turn — box "boom" was resized\./);
  assert.match(message, /\n\nmake it red$/);
  assert.match(composeTurnMessage('', ['the brief was edited']), /Please continue with these corrections\.$/);
});

test("draft boxes are named as drafts, and accepting one is a change of its own", () => {
  const before = inputs([box('a', 'seat'), box('d1', 'leg', { draft: true }), box('d2', 'back', { draft: true })]);
  const after = inputs([box('a', 'seat'), box('d1', 'leg', { center: [0, 0, 2] })]);
  assert.deepEqual(describeInputChanges(before, after), [
    'draft box "leg" was accepted, moved',
    'draft box "back" was removed',
  ]);
  assert.notEqual(inputSignature(before), inputSignature(inputs([box('a', 'seat'), box('d1', 'leg'), box('d2', 'back', { draft: true })])),
    'accepting changes what the agent reads');
});

test('a drafting follow-up always points the agent back at its boxes', () => {
  const plain = composeTurnMessage('make the legs thinner', [], 'draft');
  assert.match(plain, /outputs\/bbox\.json/);
  assert.match(plain, /make the legs thinner$/);
  assert.match(composeTurnMessage('', ['draft box "leg" was accepted'], 'draft'), /leg" was accepted/);
  assert.equal(composeTurnMessage('hi', []), 'hi', 'a modeling follow-up without changes is sent as typed');
});

test("a modeling session left with no boxes is not sent to bbox.blend", () => {
  const withBoxes = composeTurnMessage('', ['box "seat" was removed'], 'model', true);
  assert.match(withBoxes, /inputs\/bbox\.blend\) and any images/);
  const without = composeTurnMessage('', ['box "seat" was removed'], 'model', false);
  assert.match(without, /There are no boxes now: inputs\/obb_proxy\.json is empty and there is no inputs\/bbox\.blend\./);
  assert.doesNotMatch(without, /Re-read inputs\/prompt\.txt, inputs\/obb_proxy/);
});
