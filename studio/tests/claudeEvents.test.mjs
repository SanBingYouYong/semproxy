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
const { applyClaudeChunk, reduceClaudeEvents } = await load('../server/claudeEvents.ts', {
  'from "./runEvents"': `from "${import.meta.resolve('../server/runEvents.ts')}"`,
});

const SESSION = '80d4d6e5-10aa-4baf-bcd8-c714fe4a5aef';
const T0 = Date.parse('2026-09-22T14:33:54.530Z');

/**
 * Shaped exactly like `claude -p --output-format stream-json`: two API requests,
 * one tool between them, and a closing `result`. Note the two assistant lines
 * per request, each repeating that request's usage a little more completely —
 * which is why usage is kept per request rather than added up line by line.
 */
const EVENTS = [
  { type: 'system', subtype: 'init', session_id: SESSION, cwd: '/ws/workspace', model: 'claude-opus-5' },
  { type: 'system', subtype: 'thinking_tokens', estimated_tokens: 50, estimated_tokens_delta: 50, session_id: SESSION },
  {
    type: 'assistant',
    session_id: SESSION,
    request_id: 'req_a',
    timestamp: '2026-09-22T14:33:54.530Z',
    message: {
      content: [{ type: 'thinking', thinking: '', signature: 'Eu...' }],
      usage: { input_tokens: 10, output_tokens: 3, cache_read_input_tokens: 13971, cache_creation_input_tokens: 5578 },
    },
  },
  {
    type: 'assistant',
    session_id: SESSION,
    request_id: 'req_a',
    timestamp: '2026-09-22T14:33:55.530Z',
    message: {
      content: [{
        type: 'tool_use',
        id: 'toolu_0',
        name: 'Bash',
        input: { command: 'uv run python build.py', description: 'Build the model' },
      }],
      usage: { input_tokens: 10, output_tokens: 72, cache_read_input_tokens: 13971, cache_creation_input_tokens: 5578 },
    },
  },
  { type: 'rate_limit_event', session_id: SESSION, rate_limit_info: { status: 'allowed' } },
  {
    type: 'user',
    session_id: SESSION,
    timestamp: '2026-09-22T14:33:58.530Z',
    message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_0', content: 'built', is_error: false }] },
  },
  {
    type: 'assistant',
    session_id: SESSION,
    request_id: 'req_b',
    timestamp: '2026-09-22T14:33:59.530Z',
    message: {
      content: [{ type: 'text', text: 'The model is in outputs/chair.glb.' }],
      usage: { input_tokens: 8, output_tokens: 40, cache_read_input_tokens: 19549, cache_creation_input_tokens: 1006 },
    },
  },
  {
    type: 'result',
    subtype: 'success',
    session_id: SESSION,
    is_error: false,
    num_turns: 2,
    total_cost_usd: 0.0179,
    usage: {
      input_tokens: 18,
      output_tokens: 276,
      cache_read_input_tokens: 33520,
      cache_creation_input_tokens: 6584,
      output_tokens_details: { thinking_tokens: 175 },
    },
  },
  // The stream does not end at `result`; trailing housekeeping lines follow it.
  { type: 'system', subtype: 'task_summary', session_id: SESSION },
].map((event) => JSON.stringify(event)).join('\n') + '\n';

test('a full claude stream folds into counters, tokens, and a feed', () => {
  const { stats, feed } = reduceClaudeEvents(EVENTS);

  assert.equal(stats.sessionId, SESSION);
  // One API request is one model round trip, which is what a step counts.
  assert.equal(stats.steps, 2);
  assert.equal(stats.tools, 1);
  assert.equal(stats.errors, 0);
  assert.deepEqual(stats.tokens, {
    input: 18,
    output: 276,
    reasoning: 175,
    total: 294, // Claude reports no total of its own, so input + output stands in.
    cacheRead: 33520,
    cacheWrite: 6584,
  });
  assert.equal(stats.cost, 0.0179);
  assert.equal(stats.lastTool, 'Bash ok — uv run python build.py');

  assert.deepEqual(feed.map((item) => [item.kind, item.text]), [
    ['tool', 'Bash ok — uv run python build.py'],
    ['text', 'The model is in outputs/chair.glb.'],
  ]);
});

// Claude stamps every line the feed is built from, so a run replayed off disk
// reads exactly as the live one did — the thing codex cannot do.
test('times and tool spans survive a replay, because the CLI stamps its own events', () => {
  const { stats, feed } = reduceClaudeEvents(EVENTS);

  assert.deepEqual(feed.map((item) => item.at), [T0 + 4000, T0 + 5000]);
  // The tool ran from its `tool_use` line to its `tool_result`: 55.530 → 58.530.
  assert.equal(stats.toolMillis, 3000);
  // A `result` carries no timestamp of its own and inherits the last known one.
  assert.equal(stats.lastEventAt, T0 + 5000);
});

// The drawer labels a silence from this: after a tool result the model has the
// turn, while after a tool_use the agent is doing local work.
test('the last event kind says what a silence means', () => {
  const kindAfter = (lines) => reduceClaudeEvents(lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
    .stats.lastEventKind;

  // The first request is already in flight when init is printed.
  assert.equal(kindAfter([{ type: 'system', subtype: 'init', session_id: SESSION }]), 'step_start');
  assert.equal(
    kindAfter([{
      type: 'assistant',
      request_id: 'req_a',
      message: { content: [{ type: 'tool_use', id: 't', name: 'Bash', input: { command: 'sleep' } }] },
    }]),
    'tool',
  );
  assert.equal(
    kindAfter([{ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't' }] } }]),
    'step_start',
  );
});

// A failing command is ordinary agent work: it reads as a tool outcome, and only
// a failed run counts against `errors`.
test('a failing tool is an outcome, a failing run is an error', () => {
  const { stats, feed } = reduceClaudeEvents([
    { type: 'assistant', request_id: 'req_a', timestamp: '2026-09-22T14:00:00.000Z', message: { content: [{ type: 'tool_use', id: 't', name: 'Bash', input: { command: 'uv run python render.py' } }] } },
    { type: 'user', timestamp: '2026-09-22T14:00:01.000Z', message: { content: [{ type: 'tool_result', tool_use_id: 't', content: '<tool_use_error>Blocked</tool_use_error>', is_error: true }] } },
  ].map((event) => JSON.stringify(event)).join('\n') + '\n');

  assert.equal(stats.tools, 1);
  assert.equal(stats.errors, 0);
  assert.equal(stats.lastTool, 'Bash error — uv run python render.py');
  assert.deepEqual(feed.map((item) => item.kind), ['tool']);

  const failed = reduceClaudeEvents(`${JSON.stringify({
    type: 'result',
    subtype: 'error_during_execution',
    is_error: true,
    result: 'the CLI gave up',
  })}\n`);
  assert.equal(failed.stats.errors, 1);
  assert.equal(failed.stats.lastError, 'the CLI gave up');
  assert.equal(failed.stats.lastEventKind, 'error');
});

// Measured on a real run: `estimated_tokens` counts the *current turn* and starts
// again from a small number on the next one, so taking the last value reported
// what one turn thought rather than what the run did. 45 of these lines summed to
// 4236 against a final 4422; the last one alone said 750.
test('thinking tokens accumulate across turns, which reset the running total', () => {
  const thinking = (total, delta) => JSON.stringify({
    type: 'system',
    subtype: 'thinking_tokens',
    estimated_tokens: total,
    estimated_tokens_delta: delta,
  });

  const { stats } = reduceClaudeEvents(
    [thinking(50, 50), thinking(150, 100), thinking(50, 50), thinking(120, 70)].join('\n') + '\n',
  );
  assert.equal(stats.tokens.reasoning, 270);

  // The closing `result` carries the real figure and replaces the estimate.
  const settled = reduceClaudeEvents([
    thinking(50, 50),
    JSON.stringify({ type: 'result', subtype: 'success', usage: { output_tokens_details: { thinking_tokens: 4422 } } }),
  ].join('\n') + '\n');
  assert.equal(settled.stats.tokens.reasoning, 4422);
});

// A redacted thinking block is a signature with no text; a blank feed line would
// only push a real one off the end.
test('empty thinking blocks are not fed to the drawer', () => {
  const { feed } = reduceClaudeEvents(`${JSON.stringify({
    type: 'assistant',
    request_id: 'req_a',
    message: { content: [{ type: 'thinking', thinking: '', signature: 'Eu...' }] },
  })}\n`);
  assert.deepEqual(feed, []);
});

// Absolute paths run past any sane limit, so the tail is taken before trimming —
// otherwise the middle of the path survives and the file name does not.
test('a tool is summarised by its subject, with paths shown from the tail', () => {
  const summary = (name, input) => reduceClaudeEvents([
    { type: 'assistant', request_id: 'r', message: { content: [{ type: 'tool_use', id: 't', name, input }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't' }] } },
  ].map((event) => JSON.stringify(event)).join('\n') + '\n').stats.lastTool;

  assert.equal(
    summary('Write', { file_path: `/${'deep/'.repeat(40)}outputs/chair.py`, content: 'x' }),
    'Write ok — outputs/chair.py',
  );
  // Bash carries a description too, but the command itself is the useful half.
  assert.equal(summary('Bash', { command: 'ls', description: 'List things' }), 'Bash ok — ls');
  assert.equal(summary('Glob', { pattern: '**/*.glb' }), 'Glob ok — **/*.glb');
  assert.equal(summary('Task', { description: 'Look around' }), 'Task ok — Look around');
});

// A tool whose `tool_use` line never arrived is still counted, but its span is
// not: an unknown start would have to be guessed, and a guess understates.
test('only a span with both ends observed is counted', () => {
  const { stats } = reduceClaudeEvents(`${JSON.stringify({
    type: 'user',
    timestamp: '2026-09-22T14:00:01.000Z',
    message: { content: [{ type: 'tool_result', tool_use_id: 'orphan' }] },
  })}\n`);
  assert.equal(stats.tools, 1);
  assert.equal(stats.toolMillis, 0);
});

test('an event split across two reads is folded once, not lost or doubled', () => {
  const stats = emptyStats();
  const feed = [];
  const whole = EVENTS.trimEnd();
  const cut = Math.floor(whole.length / 2);

  let carry = applyClaudeChunk(stats, feed, whole.slice(0, cut), '');
  assert.ok(carry.length > 0);
  carry = applyClaudeChunk(stats, feed, `${whole.slice(cut)}\n`, carry);

  assert.equal(carry, '');
  const { stats: whole_stats, feed: whole_feed } = reduceClaudeEvents(EVENTS);
  assert.deepEqual(stats, whole_stats);
  assert.deepEqual(feed, whole_feed);
});

test('junk lines are skipped rather than failing the run view', () => {
  const { stats, feed } = reduceClaudeEvents('not json\n\n{"type":"unknown"}\n{broken\n');
  assert.equal(stats.steps, 0);
  assert.deepEqual(feed, []);
  assert.deepEqual(reduceClaudeEvents('').stats, emptyStats());
});

test('thinking reads as reasoning, and a tool keeps its full input and result', () => {
  const lines = [
    {
      type: 'assistant', timestamp: '2026-09-22T14:44:10.000Z', session_id: SESSION, request_id: 'req_t',
      message: { content: [
        { type: 'thinking', thinking: 'Chassis first:\n  body, then cab.' },
        { type: 'tool_use', id: 'tu_1', name: 'Bash', input: { command: 'ls outputs', description: 'list' } },
      ], usage: {} },
    },
    {
      type: 'user', timestamp: '2026-09-22T14:44:12.000Z', session_id: SESSION,
      message: { content: [
        { type: 'tool_result', tool_use_id: 'tu_1', content: [{ type: 'text', text: 'build.py\nrender.py' }] },
      ] },
    },
  ].map((line) => JSON.stringify(line)).join('\n');

  const { feed } = reduceClaudeEvents(lines);
  assert.deepEqual(feed.map((item) => item.kind), ['reasoning', 'tool']);
  assert.equal(feed[0].text, 'Chassis first: body, then cab.');
  assert.equal(feed[0].detail, 'Chassis first:\n  body, then cab.');
  assert.equal(feed[1].detail, 'Input:\nls outputs\n\nOutput:\nbuild.py\nrender.py');
});
