// A drafting agent writes outputs/bbox.json and the composer reads it back as
// draft boxes — and writes the user's edits to it before the next turn. These
// pin that round trip, the colour rule shared with tools/render_bboxes.py, and
// that a box keeps its identity across the agent's rewrites.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const source = await readFile(new URL('../src/state/draftBoxes.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { draftFileText, parseDraftFile, splitBoxes } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`
);

const PALETTE = ['#000001', '#000002', '#000003'];
let counter = 0;
const makeId = () => `id-${++counter}`;

test('boxes without a colour take the palette slot after the fixed boxes', () => {
  const text = JSON.stringify({ boxes: [
    { label: 'leg', center: [0, 0, 0.2], dimensions: [0.1, 0.1, 0.4] },
    { label: 'back', center: [0, 0.2, 0.7], dimensions: [0.5, 0.05, 0.5], rotation_deg: [-8, 0, 0], color: '#ABCDEF' },
  ] });
  const { boxes, problems } = parseDraftFile(text, 2, PALETTE, [], makeId);
  assert.deepEqual(problems, []);
  assert.equal(boxes[0].color, PALETTE[2], '(2 fixed + index 0) % 3');
  assert.equal(boxes[1].color, '#abcdef');
  assert.deepEqual(boxes[0].rotationDeg, [0, 0, 0], 'rotation defaults to none');
  assert.ok(boxes.every((box) => box.draft));
});

test('a box keeps the id of the earlier draft with its label', () => {
  const previous = [{ id: 'keep-me', label: 'Seat', draft: true }];
  const text = JSON.stringify({ boxes: [{ label: 'seat ', center: [0, 0, 0.45], dimensions: [0.5, 0.5, 0.05] }] });
  assert.equal(parseDraftFile(text, 0, PALETTE, previous, makeId).boxes[0].id, 'keep-me');
});

test('malformed boxes are skipped and named; an unreadable file keeps what is there', () => {
  const text = JSON.stringify({ boxes: [
    { label: 'ok', center: [0, 0, 0], dimensions: [1, 1, 1] },
    { label: 'flat', center: [0, 0, 0], dimensions: [1, 0, 1] },
    { center: [0, 0, 0], dimensions: [1, 1, 1] },
  ] });
  const parsed = parseDraftFile(text, 0, PALETTE, [], makeId);
  assert.deepEqual(parsed.boxes.map((box) => box.label), ['ok']);
  assert.equal(parsed.problems.length, 2);
  assert.equal(parseDraftFile('{"boxes": [', 0, PALETTE, [], makeId).boxes, null);
  assert.equal(parseDraftFile('{"parts": []}', 0, PALETTE, [], makeId).boxes, null);
});

test('drafts written back read in unchanged, colours and all', () => {
  const drafts = [{
    id: 'a', label: 'arm', description: 'upper arm', color: '#123456',
    center: [1, 2, 3], dimensions: [0.5, 0.25, 2], rotationDeg: [0, -22, 5], draft: true,
  }];
  const [back] = parseDraftFile(draftFileText(drafts), 7, PALETTE, drafts, makeId).boxes;
  assert.deepEqual(back, drafts[0]);
});

test('drafts are told apart from the fixed boxes', () => {
  const { fixed, drafts } = splitBoxes([{ id: 'a' }, { id: 'b', draft: true }, { id: 'c', draft: false }]);
  assert.deepEqual(fixed.map((box) => box.id), ['a', 'c']);
  assert.deepEqual(drafts.map((box) => box.id), ['b']);
});
