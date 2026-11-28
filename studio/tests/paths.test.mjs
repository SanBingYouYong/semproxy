import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const moduleUrl = new URL('../server/paths.ts', import.meta.url);
const source = await readFile(moduleUrl, 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
// The module locates the project from its own URL, which a data: import lacks.
const code = outputText.replaceAll('import.meta.url', JSON.stringify(moduleUrl.href));
const { ID_PATTERN, TEMPLATE_ROOT, idPath, isId, timestampId } = await import(
  `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`
);

test('generated ids match the shape every route validates against', () => {
  const id = timestampId();
  assert.match(id, ID_PATTERN);
  assert.ok(isId(id));
  // No characters that mean anything to a path or a shell.
  assert.ok(/^[\w-]+$/.test(id), id);
});

test('only timestamp ids are accepted', () => {
  assert.ok(isId('2026-09-21T08-09-17-684Z'));
  for (const value of [
    '',
    '..',
    '../../etc',
    '2026-09-21T08-09-17-684Z/../..',
    '2026-09-21T08-09-17-684',
    'latest',
    '/absolute',
    null,
    undefined,
    42,
    {},
  ]) {
    assert.equal(isId(value), false, `accepted ${JSON.stringify(value)}`);
  }
});

test('a path is only built from an id that passed validation', () => {
  assert.equal(
    idPath(TEMPLATE_ROOT, '2026-09-21T08-09-17-684Z', 'template id'),
    `${TEMPLATE_ROOT}/2026-09-21T08-09-17-684Z`,
  );

  for (const attempt of ['../ui_workspaces', '../../.venv', 'a/../../b', '~/.ssh']) {
    assert.throws(() => idPath(TEMPLATE_ROOT, attempt, 'template id'), /Invalid template id/, attempt);
  }
});
