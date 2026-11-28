// The container gets the GPUs the way nvidia-container-toolkit would give them:
// the device nodes, and the host driver's own libraries mounted read-only.
// These pin how both are picked from what the host has.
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

const { driverLibraries, gpuDevices, parseGpuSelection } = await load('../server/gpu.ts', {
  'import { AGENT_GPUS } from "../ui.config";': 'const AGENT_GPUS = "all";',
});

const LDCONFIG = `1234 libs found in cache \`/etc/ld.so.cache'
\tlibnvoptix.so.1 (libc6,x86-64) => /lib/x86_64-linux-gnu/libnvoptix.so.1
\tlibnvidia-rtcore.so.580.178.04 (libc6,x86-64) => /lib/x86_64-linux-gnu/libnvidia-rtcore.so.580.178.04
\tlibnvidia-ml.so.1 (libc6,x86-64) => /lib/x86_64-linux-gnu/libnvidia-ml.so.1
\tlibnvidia-ml.so (libc6,x86-64) => /lib/x86_64-linux-gnu/libnvidia-ml.so
\tlibEGL_nvidia.so.0 (libc6,x86-64) => /lib/x86_64-linux-gnu/libEGL_nvidia.so.0
\tlibEGL_nvidia.so.0 (libc6) => /lib/i386-linux-gnu/libEGL_nvidia.so.0
\tlibcuda.so.1 (libc6,x86-64) => /lib/x86_64-linux-gnu/libcuda.so.1
\tlibcudart.so.12 (libc6,x86-64) => /usr/local/cuda/lib64/libcudart.so.12
\tlibEGL.so.1 (libc6,x86-64) => /lib/x86_64-linux-gnu/libEGL.so.1
\tlibGLESv2_nvidia.so.2 (libc6,x86-64) => /lib/x86_64-linux-gnu/libGLESv2_nvidia.so.2
`;

test('only the 64-bit driver libraries are mounted, at their sonames', () => {
  assert.deepEqual([...driverLibraries(LDCONFIG).keys()].sort(), [
    'libEGL_nvidia.so.0', 'libGLESv2_nvidia.so.2', 'libcuda.so.1', 'libnvidia-ml.so.1',
    'libnvidia-rtcore.so.580.178.04', 'libnvoptix.so.1',
  ]);
  // Not the 32-bit copy, not a dev link, not glvnd's own libEGL or a toolkit's runtime.
  assert.equal(driverLibraries(LDCONFIG).get('libEGL_nvidia.so.0'), '/lib/x86_64-linux-gnu/libEGL_nvidia.so.0');
});

const NODES = ['nvidia0', 'nvidia1', 'nvidiactl', 'nvidia-uvm', 'nvidia-uvm-tools', 'nvidia-modeset', 'nvidia-caps'];

test('all GPUs come with the shared control nodes', () => {
  assert.deepEqual(gpuDevices(NODES, 'all'), {
    gpus: ['0', '1'],
    devices: ['/dev/nvidia0', '/dev/nvidia1', '/dev/nvidiactl', '/dev/nvidia-uvm', '/dev/nvidia-uvm-tools', '/dev/nvidia-modeset'],
  });
});

test('a selection keeps only its GPUs', () => {
  const { gpus, devices } = gpuDevices(NODES, ['1']);
  assert.deepEqual(gpus, ['1']);
  assert.ok(devices.includes('/dev/nvidia1') && !devices.includes('/dev/nvidia0'));
  assert.ok(devices.includes('/dev/nvidiactl'));
});

test('the selection reads all, off, or a list of indexes', () => {
  assert.equal(parseGpuSelection(undefined), 'all');
  assert.equal(parseGpuSelection('ALL'), 'all');
  assert.equal(parseGpuSelection('off'), 'off');
  assert.deepEqual(parseGpuSelection('0, 1'), ['0', '1']);
  assert.throws(() => parseGpuSelection('first'), /PROXY_AGENT_GPUS/);
});
