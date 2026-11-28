// The argv below is the combination that was found to actually work, by running
// each variation against the real CLI. The notes in `claudeArgv` say why each
// flag is there; this pins the result so a later edit cannot quietly drop one.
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

const { claudeArgv } = await load('../server/claudeArgv.ts');

const AGENT = { cliId: 'claude', binary: 'claude', model: 'claude-opus-5', variant: 'high' };
const BASE = { agent: AGENT, prompt: 'model the chair', sessionId: null };

test('a fresh claude run carries every flag the CLI was found to need', () => {
  assert.deepEqual(claudeArgv(BASE), [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    '--safe-mode',
    '--permission-mode', 'bypassPermissions',
    '--model', 'claude-opus-5',
    '--effort', 'high',
    'model the chair',
  ]);
});

// `--output-format stream-json` prints nothing without it, so losing --verbose
// would leave the run drawer with an empty feed and no way to notice why.
test('stream-json is always paired with --verbose', () => {
  const argv = claudeArgv(BASE);
  assert.ok(argv.includes('--verbose'));
  assert.equal(argv[argv.indexOf('--output-format') + 1], 'stream-json');
});

// Nobody is there to answer a prompt, and anything that would ask is otherwise
// refused outright — a run that cannot use Bash cannot build anything.
test('an unattended run bypasses the permission prompts', () => {
  const argv = claudeArgv(BASE);
  assert.equal(argv[argv.indexOf('--permission-mode') + 1], 'bypassPermissions');
});

test('resuming names the session and changes nothing else', () => {
  const sessionId = '80d4d6e5-10aa-4baf-bcd8-c714fe4a5aef';
  const argv = claudeArgv({ ...BASE, sessionId });

  assert.deepEqual(argv, ['--resume', sessionId, ...claudeArgv(BASE)]);
  // A fork would mint a new session id and strand the one the workspace recorded.
  assert.ok(!argv.includes('--fork-session'));
  // There is no working-directory flag in either mode: a run goes wherever it
  // was spawned, and the runner spawns it in the workspace.
  assert.ok(!argv.includes('-C') && !argv.includes('--add-dir'));
});

test('the prompt stays one argument, however it is written', () => {
  const prompt = 'model the "chair"; rm -rf / & $(whoami)\nsecond line';
  for (const sessionId of [null, 'abc']) {
    const argv = claudeArgv({ ...BASE, prompt, sessionId });
    assert.equal(argv.at(-1), prompt);
    assert.equal(argv.filter((arg) => arg === prompt).length, 1);
  }
});

test('a selection without a model or effort passes neither', () => {
  const argv = claudeArgv({ ...BASE, agent: { ...AGENT, model: null, variant: null } });
  assert.ok(!argv.includes('--model'));
  assert.ok(!argv.includes('--effort'));
  assert.ok(argv.includes('--safe-mode'));
});
