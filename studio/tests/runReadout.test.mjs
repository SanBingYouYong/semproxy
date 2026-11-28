// The chat's running line says what a turn is doing. A real follow-up on opencode
// sat for 2m15s after `step_start` while the model wrote a 7k-token script in one
// reply — healthy, but the chat read "Waiting for the first event…" because
// `step_start` makes no feed row. These pin the phase wording to the last event.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const source = await readFile(new URL('../src/state/runReadout.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { turnPhase } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);

const START = Date.parse('2026-09-22T20:53:10.000Z');
const run = (lastEventAt, lastEventKind) => ({
  status: 'running', startedAt: new Date(START).toISOString(), finishedAt: null,
  stats: { lastEventAt, lastEventKind },
});

test('a started model turn reads as waiting on the model, from the first second', () => {
  const phase = turnPhase(run(START + 3_000, 'step_start'), START + 50_000);
  assert.equal(phase.label, 'waiting on the model · 47s');
});

test('nothing logged at all reads as starting, not as waiting on the model', () => {
  assert.match(turnPhase(run(null, null), START + 5_000).label, /^starting · no events yet/);
});

test('a tool in flight and an agent with control read differently', () => {
  assert.match(turnPhase(run(START, 'tool'), START + 9_000).label, /^tool running · 9s/);
  assert.match(turnPhase(run(START, 'text'), START + 9_000).label, /^working · last event 9s ago/);
});
