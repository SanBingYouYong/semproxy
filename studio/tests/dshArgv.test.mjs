// The argv below was run against the real dsh 0.2.1-rc.5 in the agent image:
// a fresh run, a resume by --session-id, and a task opening with `--`. The
// notes in `dshArgv` say why each flag is there; this pins the result.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

async function load(relativePath) {
  const source = await readFile(new URL(relativePath, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  return import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
}

const { DSH_PATCH, dshArgv, dshEnv } = await load('../server/dshArgv.ts');

test('a fresh dsh run boots the headless profile with the image overlay and emits JSON', () => {
  assert.deepEqual(dshArgv({ prompt: 'model the chair', sessionId: null }), [
    '--profile', 'headless',
    '--patch', DSH_PATCH,
    '--json',
    '--', 'model the chair',
  ]);
  assert.equal(DSH_PATCH, '/etc/dsh/proxy-agent.patch.yml');
});

test('a resumed dsh run names its session, before the task', () => {
  const argv = dshArgv({ prompt: 'make the legs longer', sessionId: 'session-7797dcab' });
  assert.deepEqual(argv.slice(-4), ['--session-id', 'session-7797dcab', '--', 'make the legs longer']);
});

test('the launcher flags come before the app flags, and the task stays last and whole', () => {
  const prompt = '--json is not a flag here; "quoted" $(not run)';
  const argv = dshArgv({ prompt, sessionId: null });
  assert.ok(argv.indexOf('--patch') < argv.indexOf('--json'), '--patch is the launcher\'s, so it must come first');
  assert.equal(argv.at(-2), '--');
  assert.equal(argv.at(-1), prompt);
});

test('the model and effort become the overlay\'s variables, and nothing when unset', () => {
  assert.deepEqual(
    dshEnv({ cliId: 'dsh', binary: 'dsh', model: 'deepseek-v4-pro', variant: 'max' }),
    { DSH_MODEL: 'deepseek-v4-pro', DSH_REASONING_EFFORT: 'max' },
  );
  assert.deepEqual(dshEnv({ cliId: 'dsh', binary: 'dsh', model: null, variant: null }), {});
});

test('the image overlay reads exactly those variables', async () => {
  const overlay = await readFile(new URL('../container/dsh/proxy-agent.patch.yml', import.meta.url), 'utf8');
  for (const name of Object.keys(dshEnv({ cliId: 'dsh', binary: 'dsh', model: 'm', variant: 'v' }))) {
    assert.match(overlay, new RegExp(`process\\.env\\.${name}\\b`));
  }
});
