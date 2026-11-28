// The argv below is not a preference: it is the one combination that was found
// to actually work, by running each variation against the real CLI. The notes in
// `codexArgv` say why each flag is there; this pins the result so a later edit
// cannot quietly drop one.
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

const { codexArgv } = await load('../server/codexArgv.ts');

const AGENT = { cliId: 'codex', binary: 'codex', model: 'gpt-5.6-luna', variant: 'low' };
const BASE = { agent: AGENT, workDir: '/ws/workspace', prompt: 'model the chair', threadId: null };

test('a fresh codex run carries every flag the CLI was found to need', () => {
  assert.deepEqual(codexArgv(BASE), [
    'exec',
    '--json',
    '--skip-git-repo-check',
    '--ignore-user-config',
    '-c', 'notify=[]',
    '--approve-for-me',
    '-C', '/ws/workspace',
    '-m', 'gpt-5.6-luna',
    '-c', 'model_reasoning_effort="low"',
    'model the chair',
  ]);
});

test('--sandbox is never passed, because --approve-for-me refuses to share with it', () => {
  assert.ok(!codexArgv(BASE).includes('--sandbox'));
  assert.ok(!codexArgv(BASE).includes('-s'));
});

// `codex exec resume` rejects --approve-for-me outright, and a run that cannot
// escalate cannot run bpy at all, so the keys behind the flag are passed instead.
test('resuming names the thread and spells approval as config', () => {
  const argv = codexArgv({ ...BASE, threadId: '01a0c93c-2bd8-7213-8af4-b9034fb649b1' });

  assert.deepEqual(argv, [
    'exec', 'resume', '01a0c93c-2bd8-7213-8af4-b9034fb649b1',
    '--json',
    '--skip-git-repo-check',
    '--ignore-user-config',
    '-c', 'notify=[]',
    '-c', 'approval_policy="on-request"',
    '-c', 'approvals_reviewer="auto_review"',
    '-c', 'sandbox_mode="workspace-write"',
    '-m', 'gpt-5.6-luna',
    '-c', 'model_reasoning_effort="low"',
    'model the chair',
  ]);
  assert.ok(!argv.includes('--approve-for-me'), 'the resume subcommand does not accept it');
  // No -C either: a resumed run takes its cwd from the spawning process.
  assert.ok(!argv.includes('-C'));
});

test('the prompt stays one argument, however it is written', () => {
  const prompt = 'model the "chair"; rm -rf / & $(whoami)\nsecond line';
  for (const threadId of [null, 'abc']) {
    const argv = codexArgv({ ...BASE, prompt, threadId });
    assert.equal(argv.at(-1), prompt);
    assert.equal(argv.filter((arg) => arg === prompt).length, 1);
  }
});

test('a selection without a model or effort passes neither', () => {
  const argv = codexArgv({ ...BASE, agent: { ...AGENT, model: null, variant: null } });
  assert.ok(!argv.includes('-m'));
  assert.ok(!argv.some((arg) => arg.startsWith('model_reasoning_effort')));
  assert.ok(argv.includes('--ignore-user-config'));
});

// In the agent container the container is the sandbox: codex's own is switched
// off in both modes, and none of the escalation machinery is passed.
test('a container run bypasses codex\'s own sandbox, fresh and resumed', () => {
  const fresh = codexArgv({ ...BASE, workDir: '/work', externallySandboxed: true });
  const resumed = codexArgv({ ...BASE, workDir: '/work', threadId: 'abc', externallySandboxed: true });
  for (const argv of [fresh, resumed]) {
    assert.ok(argv.includes('--dangerously-bypass-approvals-and-sandbox'));
    assert.ok(!argv.includes('--approve-for-me'));
    assert.ok(!argv.some((arg) => arg.startsWith('approval_policy') || arg.startsWith('sandbox_mode')));
    assert.ok(argv.includes('--ignore-user-config'));
  }
  assert.equal(fresh[fresh.indexOf('-C') + 1], '/work');
  assert.ok(!resumed.includes('-C'));
  assert.deepEqual(resumed.slice(0, 3), ['exec', 'resume', 'abc']);
});
