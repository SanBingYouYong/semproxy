// A container turn's home gets just enough credentials to reach the model, and
// gives them back when the turn ends. These run against throwaway directories
// standing in for the host's CLI homes, with fake tokens.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

const {
  checkCodexLogin, jwtExpiry, parseEnvFile, prepareAgentHome, releaseAgentHome,
} = await load('../server/agentHome.ts', {
  'import { STUDIO_ROOT } from "./paths";': 'const STUDIO_ROOT = "/nonexistent-studio";',
});

const HOUR = 3_600_000;
const jwt = (exp) => ['e30', Buffer.from(JSON.stringify({ exp: Math.floor(exp / 1000) })).toString('base64url'), 'sig'].join('.');
const codexAuth = (exp, tag = 'a') => `${JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: jwt(exp), refresh_token: `rt-${tag}` } })}\n`;

/** Fake host homes and a secrets file, pointed at through the environment. */
async function sandbox(t, secrets = '') {
  const root = await mkdtemp(join(tmpdir(), 'agent-home-test-'));
  const saved = { CODEX_HOME: process.env.CODEX_HOME, PROXY_AGENT_SECRETS: process.env.PROXY_AGENT_SECRETS,
    CLAUDE_CODE_OAUTH_TOKEN: process.env.CLAUDE_CODE_OAUTH_TOKEN, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    CODEX_API_KEY: process.env.CODEX_API_KEY, DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY };
  process.env.CODEX_HOME = join(root, 'host-codex');
  process.env.PROXY_AGENT_SECRETS = join(root, 'secrets.env');
  for (const name of ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CODEX_API_KEY', 'DEEPSEEK_API_KEY']) delete process.env[name];
  await mkdir(process.env.CODEX_HOME, { recursive: true });
  await writeFile(process.env.PROXY_AGENT_SECRETS, secrets);
  t.after(async () => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    await rm(root, { recursive: true, force: true });
  });
  return { root, home: join(root, 'agent-home'), hostAuth: join(process.env.CODEX_HOME, 'auth.json') };
}

const files = async (dir) => (await readdir(dir, { recursive: true, withFileTypes: true }))
  .filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1)).sort();

test('the secrets file reads as KEY=VALUE, with comments, quotes and export', () => {
  assert.deepEqual(parseEnvFile('# note\nexport A=1\nB = "two words"\nC=\'3\'\nEMPTY=\n bad line\n'), { A: '1', B: 'two words', C: '3' });
});

test('a JWT expiry is read without verifying it', () => {
  assert.equal(jwtExpiry(jwt(1_700_000_000_000)), 1_700_000_000_000);
  assert.equal(jwtExpiry('not-a-jwt'), null);
});

test('a codex login is copied only when it outlasts the run, so the container never refreshes it', () => {
  const now = Date.parse('2026-10-06T12:00:00Z');
  assert.equal(checkCodexLogin(codexAuth(now + 48 * HOUR), 120, now), null);
  assert.match(checkCodexLogin(codexAuth(now + 2 * HOUR), 120, now), /expires at 2026-10-06T14:00:00Z/);
  // The margin: a login that ends just after the limit is still refused.
  assert.notEqual(checkCodexLogin(codexAuth(now + 2 * HOUR + 10 * 60_000), 120, now), null);
  assert.match(checkCodexLogin('{', 120, now), /not valid JSON/);
  assert.match(checkCodexLogin('{"tokens": null}', 120, now), /codex login/);
});

test('claude needs a long-lived token and gets nothing else', async (t) => {
  const { home } = await sandbox(t);
  await assert.rejects(prepareAgentHome('claude', home, { timeoutMinutes: 60 }), /claude setup-token/);

  const withToken = await sandbox(t, 'CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat-fake\n');
  const { env } = await prepareAgentHome('claude', withToken.home, { timeoutMinutes: 60 });
  assert.deepEqual(env, { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-fake' });
  await releaseAgentHome('claude', withToken.home);
  assert.deepEqual(await files(withToken.home), []);
});

test('dsh needs the DeepSeek key and gets nothing else', async (t) => {
  const { home } = await sandbox(t, 'CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat-fake\n');
  await assert.rejects(prepareAgentHome('dsh', home, { timeoutMinutes: 60 }), /DEEPSEEK_API_KEY/);

  const withKey = await sandbox(t, 'DEEPSEEK_API_KEY=sk-fake\nELM_API_KEY=elm-fake\n');
  const { env } = await prepareAgentHome('dsh', withKey.home, { timeoutMinutes: 60 });
  assert.deepEqual(env, { DEEPSEEK_API_KEY: 'sk-fake' });
  await releaseAgentHome('dsh', withKey.home);
  assert.deepEqual(await files(withKey.home), []);
});

test('a codex login is seeded for the turn and removed after it', async (t) => {
  const { home, hostAuth } = await sandbox(t);
  const auth = codexAuth(Date.now() + 240 * HOUR);
  await writeFile(hostAuth, auth);

  const { env } = await prepareAgentHome('codex', home, { timeoutMinutes: 120 });
  assert.deepEqual(env, {});
  assert.equal(await readFile(join(home, '.codex/auth.json'), 'utf8'), auth);
  assert.equal((await stat(join(home, '.codex/auth.json'))).mode & 0o777, 0o600);

  assert.deepEqual(await releaseAgentHome('codex', home), { synced: false });
  assert.deepEqual(await files(home), []);
  assert.equal(await readFile(hostAuth, 'utf8'), auth);
});

test('a codex login about to expire refuses the turn before anything is copied', async (t) => {
  const { home, hostAuth } = await sandbox(t);
  await writeFile(hostAuth, codexAuth(Date.now() + HOUR));
  await assert.rejects(prepareAgentHome('codex', home, { timeoutMinutes: 120 }), /codex login/);
  await assert.rejects(stat(join(home, '.codex/auth.json')));
});

test('a login the container refreshed goes back to the host', async (t) => {
  const { home, hostAuth } = await sandbox(t);
  await writeFile(hostAuth, codexAuth(Date.now() + 240 * HOUR, 'old'));
  await prepareAgentHome('codex', home, { timeoutMinutes: 120 });
  const refreshed = codexAuth(Date.now() + 480 * HOUR, 'new');
  await writeFile(join(home, '.codex/auth.json'), refreshed);

  const result = await releaseAgentHome('codex', home);
  assert.equal(result.synced, true);
  assert.equal(await readFile(hostAuth, 'utf8'), refreshed);
  assert.equal((await stat(hostAuth)).mode & 0o777, 0o600);
  assert.deepEqual(await files(home), []);
});

test('a host login that changed meanwhile is never overwritten', async (t) => {
  const { home, hostAuth } = await sandbox(t);
  await writeFile(hostAuth, codexAuth(Date.now() + 240 * HOUR, 'old'));
  await prepareAgentHome('codex', home, { timeoutMinutes: 120 });
  const hostRefresh = codexAuth(Date.now() + 480 * HOUR, 'host');
  await writeFile(hostAuth, hostRefresh);
  await writeFile(join(home, '.codex/auth.json'), codexAuth(Date.now() + 480 * HOUR, 'container'));

  const result = await releaseAgentHome('codex', home);
  assert.equal(result.synced, false);
  assert.match(result.note, /changed meanwhile/);
  assert.equal(await readFile(hostAuth, 'utf8'), hostRefresh);
  assert.deepEqual(await files(home), []);
});

test('an API key replaces the copied login entirely', async (t) => {
  const { home } = await sandbox(t, 'CODEX_API_KEY=sk-fake\n');
  const { env } = await prepareAgentHome('codex', home, { timeoutMinutes: 120 });
  assert.deepEqual(env, { CODEX_API_KEY: 'sk-fake' });
  await assert.rejects(stat(join(home, '.codex/auth.json')));
});

test('releasing twice is harmless', async (t) => {
  const { home, hostAuth } = await sandbox(t);
  await writeFile(hostAuth, codexAuth(Date.now() + 240 * HOUR));
  await prepareAgentHome('codex', home, { timeoutMinutes: 60 });
  await releaseAgentHome('codex', home);
  assert.deepEqual(await releaseAgentHome('codex', home), { synced: false });
});
