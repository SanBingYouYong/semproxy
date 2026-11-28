import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const source = await readFile(new URL('../src/state/boxHistory.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { boxHistoryReducer: reduce, createBoxHistory } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`
);
const box = (id) => ({ id, label: id, description: '', color: '#ffffff', center: [0, 0, 0], dimensions: [1, 1, 1], rotationDeg: [0, 0, 0] });
const initial = () => createBoxHistory([box('a'), box('b')]);

test('a whole drag is one reversible step', () => {
  let state = reduce(initial(), { type: 'begin' });
  for (let x = 1; x <= 20; x++) state = reduce(state, { type: 'update', id: 'a', patch: { center: [x, 0, 0] } });
  state = reduce(state, { type: 'end' });
  assert.equal(state.past.length, 1);
  const edited = state.present;
  state = reduce(state, { type: 'undo' });
  assert.deepEqual(state.present, initial().present);
  assert.deepEqual(reduce(state, { type: 'redo' }).present, edited);
});

test('delete, add, and duplicate restore boxes and selection', () => {
  let state = initial();
  for (const action of [{ type: 'remove' }, { type: 'add', box: box('c') }, { type: 'add', box: { ...box('c-copy'), label: 'c copy' } }]) {
    const before = state.present;
    state = reduce(state, action);
    const after = state.present;
    state = reduce(state, { type: 'undo' });
    assert.deepEqual(state.present, before);
    state = reduce(state, { type: 'redo' });
    assert.deepEqual(state.present, after);
  }
});

test('new edit after undo discards redo but no-op edits preserve it', () => {
  let state = reduce(initial(), { type: 'remove' });
  state = reduce(state, { type: 'undo' });
  state = reduce(reduce(state, { type: 'begin' }), { type: 'end' });
  assert.equal(state.future.length, 1);
  state = reduce(state, { type: 'update', id: 'a', patch: { label: 'changed' } });
  assert.equal(state.future.length, 0);
  assert.equal(reduce(state, { type: 'redo' }), state);
});

test('undo commits an active inspector edit before restoring it', () => {
  let state = reduce(initial(), { type: 'begin' });
  state = reduce(state, { type: 'update', id: 'a', patch: { label: 'renamed', dimensions: [2, 3, 4] } });
  state = reduce(state, { type: 'undo' });
  assert.deepEqual(state.present, initial().present);
  assert.equal(state.transaction, null);
  assert.equal(reduce(state, { type: 'redo' }).present.boxes[0].label, 'renamed');
});

test('empty scene can be restored and history stays bounded', () => {
  let state = createBoxHistory([box('a')]);
  state = reduce(state, { type: 'remove' });
  assert.deepEqual(state.present, { boxes: [], selectedId: null });
  state = reduce(state, { type: 'undo' });
  assert.equal(state.present.selectedId, 'a');
  for (let i = 0; i < 120; i++) state = reduce(state, { type: 'update', id: 'a', patch: { description: String(i) } });
  assert.equal(state.past.length, 100);
});

test('loading a session replaces the boxes and forgets the old history', () => {
  let state = createBoxHistory([box('a')]);
  state = reduce(state, { type: 'add', box: box('b') });
  state = reduce(state, { type: 'load', boxes: [box('x'), box('y')] });
  assert.deepEqual(state.present.boxes.map((item) => item.id), ['x', 'y']);
  assert.equal(state.present.selectedId, 'x');
  assert.equal(state.past.length, 0, 'undo cannot step back into another session');
  assert.equal(state.future.length, 0);
});

const draft = (id, extra = {}) => ({ ...box(id), draft: true, ...extra });

test('accepting drafts is one undoable step, for one box or all of them', () => {
  let state = createBoxHistory([box('a'), draft('d1'), draft('d2')]);
  state = reduce(state, { type: 'accept', ids: ['d1'] });
  assert.deepEqual(state.present.boxes.map((item) => !!item.draft), [false, false, true]);
  state = reduce(state, { type: 'accept' });
  assert.ok(state.present.boxes.every((item) => !item.draft));
  assert.equal(state.past.length, 2);
  state = reduce(state, { type: 'undo' });
  assert.equal(state.present.boxes[2].draft, true);
  assert.equal(reduce(state, { type: 'accept', ids: ['a'] }), state, 'accepting a fixed box changes nothing');
});

test("a turn's draft syncs replace the drafts and fold into one step", () => {
  let state = createBoxHistory([box('a'), draft('old')]);
  state = reduce(state, { type: 'drafts', boxes: [draft('n1')], tag: 'run-1' });
  state = reduce(state, { type: 'drafts', boxes: [draft('n1'), draft('n2')], tag: 'run-1' });
  assert.deepEqual(state.present.boxes.map((item) => item.id), ['a', 'n1', 'n2'], 'fixed boxes stay, drafts are replaced');
  assert.equal(state.past.length, 1);
  state = reduce(state, { type: 'undo' });
  assert.deepEqual(state.present.boxes.map((item) => item.id), ['a', 'old']);
  state = reduce(state, { type: 'redo' });
  state = reduce(state, { type: 'update', id: 'n1', patch: { label: 'edited' } });
  state = reduce(state, { type: 'drafts', boxes: [draft('n3')], tag: 'run-1' });
  assert.equal(state.past.length, 3, 'an edit in between starts a new step');
  state = reduce(state, { type: 'drafts', boxes: [draft('n4')], tag: 'run-2' });
  assert.equal(state.past.length, 4, 'a new turn is a new step');
});
