import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const source = await readFile(new URL('../server/runEvents.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const api = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
const { applyChunk, emptyStats, reduceEvents, FEED_LIMIT } = api;

// Recorded from a real `opencode run --format json` against the ELM model.
const EVENTS = [
  { type: 'step_start', timestamp: 1000, sessionID: 'ses_abc', part: { type: 'step-start' } },
  {
    type: 'tool_use',
    timestamp: 1100,
    sessionID: 'ses_abc',
    part: {
      tool: 'read',
      state: { status: 'completed', title: 'inputs/obb_proxy.json', time: { start: 1050, end: 1100 } },
    },
  },
  {
    type: 'step_finish',
    timestamp: 1200,
    part: {
      tokens: { total: 7688, input: 7548, output: 140, reasoning: 0, cache: { write: 12, read: 34 } },
      cost: 0,
    },
  },
  {
    type: 'tool_use',
    timestamp: 1300,
    part: {
      tool: 'bash',
      state: { status: 'running', input: { command: 'uv run python build.py' }, time: { start: 1250 } },
    },
  },
  { type: 'text', timestamp: 1400, part: { type: 'text', text: '  Wrote   outputs/parts.txt\n' } },
  { type: 'reasoning', timestamp: 1450, part: { text: 'thinking' } },
  {
    type: 'error',
    timestamp: 1500,
    error: { name: 'ProviderError', data: { message: 'rate limited' } },
  },
].map((event) => `${JSON.stringify(event)}\n`).join('');

test('a full event stream folds into counters, tokens, and a feed', () => {
  const { stats, feed } = reduceEvents(EVENTS);

  assert.equal(stats.steps, 1);
  assert.equal(stats.tools, 2);
  assert.equal(stats.errors, 1);
  assert.equal(stats.sessionId, 'ses_abc');
  assert.deepEqual(stats.tokens, {
    input: 7548, output: 140, reasoning: 0, total: 7688, cacheRead: 34, cacheWrite: 12,
  });
  assert.equal(stats.cost, 0);
  assert.equal(stats.lastError, 'rate limited');
  // bash has no title, so the command stands in for it.
  assert.equal(stats.lastTool, 'bash running — uv run python build.py');

  // Reasoning parts are shown now, under their own kind, where they used to be dropped.
  assert.deepEqual(feed.map((item) => item.kind), ['tool', 'tool', 'text', 'reasoning', 'error']);
  assert.equal(feed[2].text, 'Wrote outputs/parts.txt', 'text is collapsed to one line');
  assert.deepEqual(feed.map((item) => item.seq), [0, 1, 2, 3, 4]);
  // The summary is one line; the detail keeps the text as written, and a tool's
  // detail says what it was asked to do.
  assert.equal(feed[2].detail, 'Wrote   outputs/parts.txt');
  assert.equal(feed[1].detail, 'Input:\nuv run python build.py');

  // The last event and its kind are what the drawer measures silence against.
  assert.equal(stats.lastEventAt, 1500);
  assert.equal(stats.lastEventKind, 'error');
  // Only the read reported both ends of its span; a tool still running adds nothing.
  assert.equal(stats.toolMillis, 50);
});

test('the last event is tracked by time, not by arrival order', () => {
  const { stats } = reduceEvents([
    { type: 'step_start', timestamp: 2000 },
    // opencode reports a tool when it ends, so its line can carry an older stamp.
    { type: 'tool_use', timestamp: 1900, part: { tool: 'bash', state: { status: 'completed' } } },
  ].map((event) => `${JSON.stringify(event)}\n`).join(''));

  assert.equal(stats.lastEventAt, 2000, 'silence is measured from the newest stamp');
  assert.equal(stats.lastEventKind, 'tool', 'the kind is whatever was folded last');
});

test('a step_start with nothing after it means the model has not answered', () => {
  const { stats } = reduceEvents(`${JSON.stringify({ type: 'step_start', timestamp: 3000 })}\n`);
  assert.equal(stats.lastEventKind, 'step_start');
  assert.equal(stats.lastEventAt, 3000);
});

test('tokens accumulate across steps', () => {
  const twoSteps = [
    { type: 'step_finish', part: { tokens: { input: 10, output: 2, total: 12 }, cost: 0.5 } },
    { type: 'step_finish', part: { tokens: { input: 5, output: 3, total: 8 }, cost: 0.25 } },
  ].map((event) => `${JSON.stringify(event)}\n`).join('');

  const { stats } = reduceEvents(twoSteps);
  assert.equal(stats.tokens.input, 15);
  assert.equal(stats.tokens.output, 5);
  assert.equal(stats.tokens.total, 20);
  assert.equal(stats.cost, 0.75);
});

test('an event split across reads is folded once, when it completes', () => {
  const stats = emptyStats();
  const feed = [];
  const whole = JSON.stringify({ type: 'tool_use', part: { tool: 'write', state: { status: 'completed', title: 'out.txt' } } });
  const cut = Math.floor(whole.length / 2);

  let carry = applyChunk(stats, feed, whole.slice(0, cut), '');
  assert.equal(stats.tools, 0, 'a half-read line is held back');
  carry = applyChunk(stats, feed, `${whole.slice(cut)}\n`, carry);
  assert.equal(stats.tools, 1);
  assert.equal(carry, '');
  assert.equal(stats.lastTool, 'write completed — out.txt');
});

test('garbage lines and empty input never throw', () => {
  const { stats, feed } = reduceEvents('not json\n\n{"type":"unknown"}\n{broken\n');
  // An event type this reducer does not know still proves the run was alive, so
  // only the counters are expected to be untouched.
  const { lastEventAt, lastEventKind, ...counters } = stats;
  const { lastEventAt: _at, lastEventKind: _kind, ...empty } = emptyStats();
  assert.deepEqual(counters, empty);
  assert.equal(lastEventKind, 'other');
  assert.ok(lastEventAt > 0, 'an undated event falls back to the local clock');
  assert.deepEqual(feed, []);
  assert.deepEqual(reduceEvents('').stats, emptyStats());
});

test('the feed stays bounded on a long run', () => {
  const many = Array.from({ length: FEED_LIMIT + 40 }, (_, index) =>
    JSON.stringify({ type: 'tool_use', part: { tool: 'read', state: { status: 'completed', title: `file-${index}` } } }),
  ).join('\n');

  const { stats, feed } = reduceEvents(many);
  assert.equal(stats.tools, FEED_LIMIT + 40, 'counters keep counting');
  assert.equal(feed.length, FEED_LIMIT, 'only the tail is kept');
  assert.match(feed.at(-1).text, /file-\d+$/);
  assert.equal(feed.at(-1).text.endsWith(`file-${FEED_LIMIT + 39}`), true);
  // Sequence numbers count every item ever pushed, so dropping the head does not
  // renumber the tail — a later detail lookup by seq still finds the same item.
  assert.equal(feed[0].seq, 40);
  assert.equal(feed.at(-1).seq, FEED_LIMIT + 39);
});

test('streams carry whether an item has detail, not the detail itself', () => {
  const { withoutDetail } = api;
  const { feed } = reduceEvents(EVENTS);
  const light = withoutDetail(feed);
  assert.ok(light.every((item) => item.detail === undefined));
  assert.deepEqual(light.map((item) => item.hasDetail), [false, true, true, true, true]);
});

test('a run that recorded its own exit code has a knowable outcome', () => {
  const { outcomeFromExitCode } = api;

  const ok = outcomeFromExitCode('0');
  assert.equal(ok.status, 'finished');
  assert.equal(ok.exitCode, 0);

  const failed = outcomeFromExitCode('1\n');
  assert.equal(failed.status, 'failed');
  assert.equal(failed.exitCode, 1);
  // SIGTERM through the shell wrapper.
  assert.equal(outcomeFromExitCode('143').status, 'failed');

  // Only a missing or unreadable file is genuinely unknowable.
  for (const raw of [null, '', '   ', 'not a number']) {
    const unknown = outcomeFromExitCode(raw);
    assert.equal(unknown.status, 'unknown', `raw=${JSON.stringify(raw)}`);
    assert.equal(unknown.exitCode, null);
  }
});
