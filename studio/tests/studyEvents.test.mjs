import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const source = await readFile(new URL('../src/state/studyEvents.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { boxChanges, classifyKey, pressKind, recordingName, targetLabel } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`
);

const key = (name, mods = {}) => ({ key: name, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods });
const box = (id, extra = {}) => ({ id, label: id, center: [0, 0, 0], dimensions: [1, 1, 1], ...extra });

test('recording names are timestamps with a file-safe participant label', () => {
  const at = new Date('2026-10-28T14:02:11.410Z');
  assert.equal(recordingName('', at), '2026-10-28T14-02-11-410Z');
  assert.equal(recordingName(' P 07 / pilot ', at), '2026-10-28T14-02-11-410Z_P-07-pilot');
  assert.equal(recordingName('###', at), '2026-10-28T14-02-11-410Z');
});

test('a press that barely moves is a click; further is a drag', () => {
  assert.equal(pressKind(0), 'click');
  assert.equal(pressKind(5), 'click');
  assert.equal(pressKind(6), 'drag');
});

test('typed characters are counted, never recorded', () => {
  assert.deepEqual(classifyKey(key('a'), true), { cat: 'char' });
  assert.deepEqual(classifyKey(key('A', { shiftKey: true }), true), { cat: 'char' });
  assert.deepEqual(classifyKey(key('Backspace'), true), { cat: 'delete', key: 'Backspace' });
  assert.deepEqual(classifyKey(key('ArrowLeft'), true), { cat: 'nav', key: 'ArrowLeft' });
  assert.deepEqual(classifyKey(key('Enter'), true), { cat: 'other', key: 'Enter' });
});

test('shortcuts and keys outside text fields keep their names', () => {
  assert.deepEqual(classifyKey(key('g'), false), { cat: 'command', key: 'g' });
  assert.deepEqual(classifyKey(key('Delete'), false), { cat: 'command', key: 'Delete' });
  assert.deepEqual(classifyKey(key('Z', { metaKey: true, shiftKey: true }), true), { cat: 'shortcut', key: 'meta+shift+z' });
  assert.deepEqual(classifyKey(key('d', { ctrlKey: true }), false), { cat: 'shortcut', key: 'ctrl+d' });
  assert.equal(classifyKey(key('Shift', { shiftKey: true }), false), null);
});

test('targets are named by label, then title, then visible text', () => {
  const facts = { tag: 'button', role: null, ariaLabel: null, fieldLabel: null, title: null, placeholder: null, text: '' };
  assert.equal(targetLabel({ ...facts, ariaLabel: 'Undo', title: 'Undo (⌘Z)', text: 'x' }), 'button:Undo');
  assert.equal(targetLabel({ ...facts, title: 'Reset camera' }), 'button:Reset camera');
  assert.equal(targetLabel({ ...facts, role: 'tab', text: '  Chat \n ' }), 'tab:Chat');
  assert.equal(targetLabel({ ...facts, tag: 'textarea', placeholder: 'Describe the object' }), 'textarea:Describe the object');
  assert.equal(targetLabel({ ...facts, tag: 'div' }), 'div');
});

test('a field without a name of its own is named by its label and legend', () => {
  const facts = { tag: 'input', role: null, ariaLabel: null, fieldLabel: 'Dimensions  m X', title: null, placeholder: null, text: '' };
  assert.equal(targetLabel(facts), 'input:Dimensions m X');
  assert.equal(targetLabel({ ...facts, ariaLabel: 'Participant label' }), 'input:Participant label');
});

test('box changes are the net difference, by id and field', () => {
  const before = [box('a'), box('b'), box('c')];
  const after = [box('a', { center: [1, 0, 0] }), box('b'), box('d')];
  assert.deepEqual(boxChanges(before, after), [
    { id: 'a', label: 'a', change: 'changed', from: { center: [0, 0, 0] }, to: { center: [1, 0, 0] } },
    { id: 'd', label: 'd', change: 'added', to: box('d') },
    { id: 'c', label: 'c', change: 'removed', from: box('c') },
  ]);
  assert.deepEqual(boxChanges(before, before), []);
});
