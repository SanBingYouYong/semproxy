// "Open folder" runs the server's file manager, which only helps when the user
// shares the server's desktop. Reached over an SSH tunnel it does not, and the
// buttons are disabled with the reason. These pin when that is decided and what
// the buttons do then — never anything that reveals a path on the server.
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

const { detectDesktop } = await load('../server/hostDesktop.ts');
const { folderButton, foldersUnavailable } = await load('../src/state/hostFolders.ts');

const SSH = { SSH_CONNECTION: '10.0.0.2 50000 10.0.0.1 22' };

test('a Linux server reached over SSH without a display cannot open folders', () => {
  const desktop = detectDesktop(SSH, 'linux', true);
  assert.equal(desktop.canOpenFolders, false);
  assert.match(desktop.reason, /remote machine reached over SSH/);
  assert.match(detectDesktop({}, 'linux', true).reason, /no DISPLAY/);
});

test('a Linux desktop opens folders, including one forwarded with ssh -X', () => {
  assert.deepEqual(detectDesktop({ DISPLAY: ':0' }, 'linux', true), { canOpenFolders: true, reason: null });
  assert.equal(detectDesktop({ WAYLAND_DISPLAY: 'wayland-0' }, 'linux', true).canOpenFolders, true);
  assert.equal(detectDesktop({ ...SSH, DISPLAY: 'localhost:10.0' }, 'linux', true).canOpenFolders, true);
  assert.match(detectDesktop({ DISPLAY: ':0' }, 'linux', false).reason, /xdg-open/);
});

test('macOS and Windows open folders unless the server was started over SSH', () => {
  for (const platform of ['darwin', 'win32']) {
    assert.equal(detectDesktop({}, platform, false).canOpenFolders, true);
    assert.match(detectDesktop(SSH, platform, false).reason, /its screen, not yours/);
  }
});

test('PROXY_UI_OPEN_FOLDERS overrides the rule both ways', () => {
  assert.equal(detectDesktop({ ...SSH, PROXY_UI_OPEN_FOLDERS: '1' }, 'linux', false).canOpenFolders, true);
  assert.match(detectDesktop({ DISPLAY: ':0', PROXY_UI_OPEN_FOLDERS: '0' }, 'linux', true).reason, /switched off/);
});

const HOST = { canOpenFolders: false, reason: 'No desktop' };

test('buttons are disabled only once the server says it cannot open folders', () => {
  assert.equal(foldersUnavailable(null), null);
  assert.equal(foldersUnavailable({ canOpenFolders: true, reason: null }), null);
  assert.equal(foldersUnavailable(HOST), 'No desktop');
});

test('an unavailable button ignores clicks and says why on hover', () => {
  let opened = 0;
  const open = () => { opened += 1; };
  const live = folderButton(null, 'Open folder', open, 'button');
  assert.deepEqual({ ...live, onClick: undefined }, { title: 'Open folder', className: 'button', onClick: undefined });
  live.onClick();
  assert.equal(opened, 1);

  const dead = folderButton('No desktop', 'Open folder', open, 'button');
  assert.equal(dead['aria-disabled'], true);
  assert.equal(dead.className, 'button is-unavailable');
  assert.equal(dead.title, 'Open folder — unavailable: No desktop');
  let prevented = false;
  dead.onClick({ preventDefault: () => { prevented = true; } });
  assert.ok(prevented);
  assert.equal(opened, 1);
});
