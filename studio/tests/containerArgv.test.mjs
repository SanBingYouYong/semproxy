// A container turn sees the image, its workspace and its own home, and nothing
// else; these pin the mounts and flags that make that so, and that credentials
// are passed by name only, never written into the argv run.json records.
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

const { CONTAINER_HOME, CONTAINER_WORKDIR, containerArgv, containerName } = await load('../server/containerArgv.ts');

const BASE = {
  image: 'sha256:abc',
  name: 'proxy-agent-ws-run',
  workDir: '/data/output/ui_workspaces/ws/workspace',
  homeDir: '/data/output/ui_workspaces/ws/agent-home',
  envNames: ['CLAUDE_CODE_OAUTH_TOKEN'],
  labels: { 'proxy-studio.workspace': 'ws' },
  binary: 'claude',
  argv: ['-p', 'model the chair'],
};

test('a container turn runs the CLI in the image with exactly the workspace and its home mounted', () => {
  assert.deepEqual(containerArgv(BASE), [
    'run', '--rm', '--init',
    '--preserve-fds', '2',
    '--name', 'proxy-agent-ws-run',
    '--userns=keep-id',
    '--hostname', 'agent',
    '--workdir', '/work',
    '-v', '/data/output/ui_workspaces/ws/workspace:/work',
    '-v', '/data/output/ui_workspaces/ws/workspace/inputs:/work/inputs:ro',
    '-v', '/data/output/ui_workspaces/ws/agent-home:/home/agent',
    '-e', 'HOME=/home/agent',
    '-e', 'CLAUDE_CODE_OAUTH_TOKEN',
    '--label', 'proxy-studio.workspace=ws',
    'sha256:abc',
    'sh', '-c', 'exec "$@" >&3 2>&4', 'sh',
    'claude', '-p', 'model the chair',
  ]);
});

test('every mount is the workspace, its read-only inputs, or the agent home', () => {
  const argv = containerArgv(BASE);
  const mounts = argv.flatMap((arg, index) => (arg === '-v' ? [argv[index + 1]] : []));
  assert.deepEqual(mounts.map((mount) => mount.split(':')[1]), [CONTAINER_WORKDIR, `${CONTAINER_WORKDIR}/inputs`, CONTAINER_HOME]);
  assert.ok(mounts[1].endsWith(':ro'));
});

test('credentials are passed through by name, never by value', () => {
  const argv = containerArgv({ ...BASE, envNames: ['ELM_API_KEY', 'CODEX_API_KEY'] });
  const passed = argv.flatMap((arg, index) => (arg === '-e' ? [argv[index + 1]] : []));
  assert.deepEqual(passed, ['HOME=/home/agent', 'ELM_API_KEY', 'CODEX_API_KEY']);
});

test('settings that are not secret are set by value, after the credentials', () => {
  const argv = containerArgv({
    ...BASE, envNames: ['DEEPSEEK_API_KEY'], setEnv: { DSH_MODEL: 'deepseek-flash', DSH_REASONING_EFFORT: 'high' },
  });
  const passed = argv.flatMap((arg, index) => (arg === '-e' ? [argv[index + 1]] : []));
  assert.deepEqual(passed, ['HOME=/home/agent', 'DEEPSEEK_API_KEY', 'DSH_MODEL=deepseek-flash', 'DSH_REASONING_EFFORT=high']);
});

test('the prompt stays one argument after the binary', () => {
  const prompt = 'a "quoted"; $(not run) brief';
  const argv = containerArgv({ ...BASE, argv: ['-p', prompt] });
  assert.equal(argv.at(-1), prompt);
  assert.equal(argv[argv.indexOf('sha256:abc') + 5], 'claude');
});

test('a turn container is named after its session and run', () => {
  assert.equal(
    containerName('2026-10-06T12-00-00-000Z', '2026-10-06T12-01-00-000Z'),
    'proxy-agent-2026-10-06T12-00-00-000Z-2026-10-06T12-01-00-000Z',
  );
  assert.match(containerName('2026-10-06T12-00-00-000Z', '2026-10-06T12-01-00-000Z'), /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/);
});

test('GPU flags go before the image, and a CPU-only turn has none', () => {
  const gpuArgs = ['--device', '/dev/nvidia0', '-v', '/lib/libcuda.so.1:/usr/lib/nvidia-host/libcuda.so.1:ro'];
  const argv = containerArgv({ ...BASE, gpuArgs });
  const image = argv.indexOf('sha256:abc');
  assert.deepEqual(argv.slice(image - gpuArgs.length, image), gpuArgs);
  assert.ok(!containerArgv(BASE).includes('--device'));
});

// podman 3.4 loses data forwarding an attached container's stdout, so the CLI
// writes to descriptors the runner passes in, never through podman.
test('the CLI writes its streams to the passed-in descriptors', () => {
  const argv = containerArgv(BASE);
  assert.equal(argv[argv.indexOf('--preserve-fds') + 1], '2');
  const wrapper = argv.indexOf('sha256:abc') + 1;
  assert.deepEqual(argv.slice(wrapper, wrapper + 4), ['sh', '-c', 'exec "$@" >&3 2>&4', 'sh']);
});
