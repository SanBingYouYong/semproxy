import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

async function load(relativePath, replacements = {}) {
  const source = await readFile(new URL(relativePath, import.meta.url), 'utf8');
  let { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  Object.entries(replacements).forEach(([from, to]) => { outputText = outputText.replace(from, to); });
  return import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
}

const { emptyStats } = await load('../server/runEvents.ts');
const { applyDshChunk, reduceDshEvents } = await load('../server/dshEvents.ts', {
  'from "./runEvents"': `from "${import.meta.resolve('../server/runEvents.ts')}"`,
});

// Shaped exactly like `dsh --profile headless --json` (0.2.1-rc.5, from a run in
// the agent image): one JSON object per line, and not a timestamp anywhere.
const EVENTS = [
  { type: 'session', sessionId: 'session-7797dcab-3704-4dc3-b1f5-9600dcc03dfa', cwd: '/work' },
  { type: 'status', phase: 'turn_start', turn: 1 },
  { type: 'status', phase: 'step_start', turn: 1, step: 1 },
  { type: 'thinking', text: 'Check bpy first.' },
  { type: 'tool_call', callId: 'call_00_a', tool: 'bash', input: { description: 'Check bpy', command: "uv run python -c 'import bpy'", timeoutMs: 300000 } },
  { type: 'tool_result', callId: 'call_00_a', status: 'completed', result: '5.2.0 LTS\n' },
  { type: 'status', phase: 'step_end', turn: 1, step: 1, usage: { inputTokens: 5712, outputTokens: 102, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 5814 } },
  { type: 'status', phase: 'step_start', turn: 1, step: 2 },
  { type: 'tool_call', callId: 'call_00_b', tool: 'read_image', input: { file_path: '/work/outputs/cube.png' } },
  { type: 'tool_result', callId: 'call_00_b', status: 'error', result: 'no such file' },
  { type: 'text', text: 'A grey cube.' },
  { type: 'status', phase: 'step_end', turn: 1, step: 2, usage: { inputTokens: 202, outputTokens: 415, cacheReadTokens: 5632, cacheWriteTokens: 0, totalTokens: 6249 } },
  { type: 'status', phase: 'turn_end', turn: 1, reason: { kind: 'completed' } },
  { type: 'final', text: 'A grey cube.' },
].map((event) => JSON.stringify(event)).join('\n') + '\n';

test('a full dsh stream folds into counters, tokens, and a feed', () => {
  const { stats, feed } = reduceDshEvents(EVENTS);

  assert.equal(stats.sessionId, 'session-7797dcab-3704-4dc3-b1f5-9600dcc03dfa');
  assert.equal(stats.steps, 2);
  assert.equal(stats.tools, 2);
  assert.equal(stats.errors, 0, 'a failed tool is the agent\'s to handle, not a run error');
  assert.deepEqual(stats.tokens, {
    input: 5914, output: 517, reasoning: 0,
    // input + output, as for claude: the cache reads are counted apart.
    total: 6431, cacheRead: 5632, cacheWrite: 0,
  });
  assert.equal(stats.cost, 0, 'dsh reports no cost');
  assert.deepEqual(feed.map((item) => [item.kind, item.text]), [
    ['reasoning', 'Check bpy first.'],
    ['tool', "bash completed — uv run python -c 'import bpy'"],
    ['tool', 'read_image error — /work/outputs/cube.png'],
    ['text', 'A grey cube.'],
  ], '`final` repeats the last text, so it adds nothing');
  assert.match(feed[1].detail, /Input:\n[\s\S]*import bpy[\s\S]*Output:\n5\.2\.0 LTS/);
});

test('a backlog has no knowable times, and a watched stream measures tool spans', () => {
  const backlog = reduceDshEvents(EVENTS);
  assert.ok(backlog.feed.every((item) => item.at === null));
  assert.equal(backlog.stats.lastEventAt, null);
  assert.equal(backlog.stats.toolMillis, 0);

  const stats = emptyStats();
  const feed = [];
  let clock = 1_000;
  applyDshChunk(stats, feed, EVENTS, '', () => (clock += 100));
  // Each tool's call and result are adjacent lines: 100 ms apart, twice.
  assert.equal(stats.toolMillis, 200);
  assert.equal(stats.lastEventAt, clock);
});

test('an event split across chunks is held until its newline', () => {
  const stats = emptyStats();
  const feed = [];
  const cut = EVENTS.indexOf('read_image');
  const carry = applyDshChunk(stats, feed, EVENTS.slice(0, cut));
  assert.equal(stats.tools, 1);
  applyDshChunk(stats, feed, EVENTS.slice(cut), carry);
  assert.equal(stats.tools, 2);
});

test('a turn that does not complete is an error, with its reason', () => {
  const failed = [
    { type: 'session', sessionId: 'session-1', cwd: '/work' },
    { type: 'status', phase: 'step_start', turn: 1, step: 1 },
    { type: 'status', phase: 'turn_end', turn: 1, reason: { kind: 'error', error: { code: 'QUOTA_EXCEEDED', message: 'Insufficient balance' } } },
    { type: 'final', text: '' },
  ].map((event) => JSON.stringify(event)).join('\n');
  const { stats, feed } = reduceDshEvents(failed);
  assert.equal(stats.errors, 1);
  assert.equal(stats.lastError, 'the turn ended: error — Insufficient balance');
  assert.equal(feed.at(-1).kind, 'error');

  const aborted = reduceDshEvents(JSON.stringify({ type: 'status', phase: 'turn_end', reason: { kind: 'aborted' } }));
  assert.equal(aborted.stats.lastError, 'the turn ended: aborted');
});

test('a failure outside any turn arrives as an error event', () => {
  const { stats, feed } = reduceDshEvents(`${JSON.stringify({ type: 'error', message: 'unknown session id' })}\nnot json\n`);
  assert.equal(stats.errors, 1);
  assert.equal(stats.lastError, 'unknown session id');
  assert.equal(feed.length, 1);
});
