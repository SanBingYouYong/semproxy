// Pins how an opencode run is spelled, so a change to
// the flags shows up here.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const source = await readFile(new URL('../server/opencodeArgv.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { opencodeArgv } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);

const AGENT = { cliId: 'opencode', binary: 'opencode', model: 'alibaba-cn/qwen3.8-flash', variant: 'high' };
const BASE = { agent: AGENT, workDir: '/ws/workspace', prompt: 'model the chair', resume: false };

test('a fresh opencode run is headless, auto-approved and pinned to its workspace', () => {
  assert.deepEqual(opencodeArgv(BASE), [
    'run', '--format', 'json', '--dir', '/ws/workspace', '--auto',
    '-m', 'alibaba-cn/qwen3.8-flash',
    '--variant', 'high',
    'model the chair',
  ]);
});

test('a resumed run continues the last session, and the prompt stays last', () => {
  const argv = opencodeArgv({ ...BASE, resume: true });
  assert.ok(argv.includes('--continue'));
  assert.equal(argv.at(-1), 'model the chair');
});

test('an unset model and variant leave the CLI its own defaults', () => {
  const argv = opencodeArgv({ ...BASE, agent: { ...AGENT, model: null, variant: null } });
  assert.ok(!argv.includes('-m') && !argv.includes('--variant'));
});
