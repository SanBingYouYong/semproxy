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
const { applyCodexChunk, reduceCodexEvents } = await load('../server/codexEvents.ts', {
  'from "./runEvents"': `from "${import.meta.resolve('../server/runEvents.ts')}"`,
});

// Shaped exactly like `codex exec --json`: one JSON object per line, and not a
// timestamp anywhere in the stream.
const EVENTS = [
  { type: 'thread.started', thread_id: '01a0c93c-2bd8-7213-8af4-b9034fb649b1' },
  { type: 'turn.started' },
  { type: 'item.started', item: { id: 'item_0', type: 'command_execution', command: 'uname -sm', status: 'in_progress' } },
  { type: 'item.completed', item: { id: 'item_0', type: 'command_execution', command: 'uname -sm', aggregated_output: 'Darwin arm64\n', exit_code: 0, status: 'completed' } },
  { type: 'item.completed', item: { id: 'item_1', type: 'agent_message', text: 'Done.' } },
  {
    type: 'turn.completed',
    usage: {
      input_tokens: 29376,
      cached_input_tokens: 25088,
      cache_write_input_tokens: 12,
      output_tokens: 80,
      reasoning_output_tokens: 14,
    },
  },
].map((event) => JSON.stringify(event)).join('\n') + '\n';

test('a full codex stream folds into counters, tokens, and a feed', () => {
  const { stats, feed } = reduceCodexEvents(EVENTS);

  assert.equal(stats.sessionId, '01a0c93c-2bd8-7213-8af4-b9034fb649b1');
  assert.equal(stats.steps, 1); // One `codex exec` is one turn, however many tools it runs.
  assert.equal(stats.tools, 1);
  assert.equal(stats.errors, 0);
  assert.deepEqual(stats.tokens, {
    input: 29376,
    output: 80,
    reasoning: 14,
    total: 29456, // Codex reports no total of its own, so input + output stands in.
    cacheRead: 25088,
    cacheWrite: 12,
  });
  assert.equal(stats.cost, 0); // Codex never reports cost.
  assert.match(stats.lastTool, /^command exit 0 — uname -sm$/);
  assert.deepEqual(feed.map((item) => item.kind), ['tool', 'text']);
});

test('a backlog has no knowable times, and claims none', () => {
  const { stats, feed } = reduceCodexEvents(EVENTS);

  assert.equal(stats.lastEventAt, null);
  assert.ok(feed.every((item) => item.at === null));
  // Both ends of the command were replayed, but neither was observed, so the
  // span stays uncounted rather than being invented.
  assert.equal(stats.toolMillis, 0);
});

test('a tool span is measured when both of its ends are observed live', () => {
  const stats = emptyStats();
  const feed = [];
  const times = [1_000, 1_000, 1_000, 4_500, 4_500, 4_500];
  let index = 0;
  applyCodexChunk(stats, feed, EVENTS, '', () => times[index++] ?? null);

  assert.equal(stats.toolMillis, 3_500);
  assert.equal(stats.lastEventAt, 4_500);
  assert.ok(feed.every((item) => typeof item.at === 'number'));
});

test('silence after a turn starts is the provider, and after a tool starts is not', () => {
  const started = reduceCodexEvents(`${JSON.stringify({ type: 'turn.started' })}\n`);
  assert.equal(started.stats.lastEventKind, 'step_start');

  const working = reduceCodexEvents([
    JSON.stringify({ type: 'turn.started' }),
    JSON.stringify({ type: 'item.started', item: { id: 'a', type: 'command_execution' } }),
  ].join('\n') + '\n');
  assert.equal(working.stats.lastEventKind, 'tool');
});

test('every shape codex reports an error in is counted', () => {
  const { stats } = reduceCodexEvents([
    JSON.stringify({ type: 'error', message: 'Reconnecting... 2/5 (401 Unauthorized)' }),
    JSON.stringify({ type: 'item.completed', item: { id: 'i', type: 'error', message: 'Falling back to HTTPS' } }),
    JSON.stringify({ type: 'turn.failed', error: { message: 'unexpected status 401' } }),
  ].join('\n') + '\n');

  assert.equal(stats.errors, 3);
  assert.equal(stats.lastError, 'unexpected status 401');
});

test('resuming with another model is a notice, not an error', () => {
  const { stats, feed } = reduceCodexEvents(`${JSON.stringify({
    type: 'item.completed',
    item: { id: 'item_0', type: 'error', message: 'This session was recorded with model `gpt-6-astra` but is resuming with `gpt-6-luna`. Consider switching back to `gpt-6-astra` as it may affect Codex performance.' },
  })}\n`);
  assert.equal(stats.errors, 0);
  assert.equal(stats.lastError, null);
  assert.equal(feed[0].kind, 'notice');
});

test('a file_change is summarised rather than listed in full', () => {
  const { stats } = reduceCodexEvents(`${JSON.stringify({
    type: 'item.completed',
    item: {
      id: 'i',
      type: 'file_change',
      status: 'completed',
      changes: [
        // Real paths are absolute and long enough to be trimmed; the tail has to
        // survive that, or the feed shows the middle of a directory name.
        { path: '/Users/someone/Projects/proxy/output/ui_workspaces/2026-09-22T13-36-59-158Z/workspace/outputs/build_model.py', kind: 'add' },
        { path: '/ws/outputs/render.py', kind: 'add' },
      ],
    },
  })}\n`);

  assert.equal(stats.tools, 1);
  assert.equal(stats.lastTool, 'file_change — add outputs/build_model.py (+1 more)');
});

test('an event split across reads is folded once, when it completes', () => {
  const whole = JSON.stringify({ type: 'thread.started', thread_id: 'abc' });
  const cut = Math.floor(whole.length / 2);
  const stats = emptyStats();
  const feed = [];

  let carry = applyCodexChunk(stats, feed, whole.slice(0, cut), '');
  assert.equal(stats.sessionId, null);
  carry = applyCodexChunk(stats, feed, `${whole.slice(cut)}\n`, carry);
  assert.equal(stats.sessionId, 'abc');
});

test('garbage lines and empty input never throw', () => {
  const { stats, feed } = reduceCodexEvents('not json\n\n{"type":"unknown"}\n{broken\n');
  assert.equal(stats.errors, 0);
  assert.equal(feed.length, 0);
  assert.deepEqual(reduceCodexEvents('').stats, emptyStats());
});
