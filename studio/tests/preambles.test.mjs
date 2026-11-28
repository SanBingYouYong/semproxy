import assert from 'node:assert/strict';
import test from 'node:test';

// The texts the UI launches with, written out in full, so an edit to a piece of
// ui.config.ts cannot change what the UI says without this failing.
const config = await import('../ui.config.ts');

const TASK = [
  'Task: write python scripts using the bpy library to create a 3D model described by the text, images, and '
    + 'bounding boxes under inputs/.',
  '',
  'The text description is in inputs/prompt.txt, and you can find user-supplied images in inputs/ too. Each '
    + 'image is optionally accompanied by a short description in a txt file with the same name explaining how to '
    + 'interpret that image. The oriented bounding boxes are in inputs/obb_proxy.json and inputs/bbox.blend - treat '
    + 'them as approximate 3D references rather than exact targets. Aim for a good-quality model that meets the '
    + 'joint expectation of the text description, the reference images, and the box proxies.',
  '',
  'Your workspace is limited to this directory containing inputs/ and outputs/ only. Put all your work in '
    + 'outputs/, like scripts or any renderings, and save the final mesh as outputs/mesh.glb. `bpy` is installed '
    + 'in a uv-managed venv, so use `uv run python` to execute scripts that need it. Check for GPU availability '
    + 'first if you want to use GPU to accelerate your rendering.',
].join('\n');

const BASELINE = [
  'Task: write python scripts using the bpy library to create a 3D model described by the text and images under '
    + 'inputs/.',
  '',
  'The text description is in inputs/prompt.txt, and you can find user-supplied images in inputs/ too. Each '
    + 'image is optionally accompanied by a short description in a txt file with the same name explaining how to '
    + 'interpret that image. Aim for a good-quality model that meets the joint expectation of the text description '
    + 'and the reference images.',
  '',
  'Your workspace is limited to this directory containing inputs/ and outputs/ only. Put all your work in '
    + 'outputs/, like scripts or any renderings, and save the final mesh as outputs/mesh.glb. `bpy` is installed '
    + 'in a uv-managed venv, so use `uv run python` to execute scripts that need it. Check for GPU availability '
    + 'first if you want to use GPU to accelerate your rendering.',
].join('\n');

// The UI's (model-partial): the boxes prompt, told the user's boxes may leave parts out.
const PARTIAL = TASK.replace(
  'rather than exact targets. ',
  'rather than exact targets. The boxes may not cover every part: model anything they leave out from the text '
    + 'description and the reference images. ',
);

const DRAFT = [
  'Task: draft a bounding-box proxy — labeled 3D boxes laying out the parts — for the 3D model the user describes '
    + 'with whatever they put under inputs/ in your working directory: a brief (inputs/prompt.txt, which may be '
    + 'empty), reference images (inputs/image_N.png, each with an optional note in inputs/image_N.txt), and boxes '
    + 'they have already placed (inputs/obb_proxy.json, which may hold none). Any of these can be partial or '
    + 'missing. You are not building the 3D model: a separate modeling agent will later build it from these boxes.',
  '',
  'Instantiate bounding boxes reflecting the appropriate granularity inferred from user input: one box per part, '
    + 'at the level of detail the brief, images and existing boxes call for — a few large masses when the input is '
    + 'sketchy, finer parts when it names or shows them. Get the overall size and proportions right (read them off '
    + 'the images; assume realistic real-world sizes when nothing gives a scale), and make parts touch, nest or '
    + 'overlap the way the real parts do.',
  '',
  'Write your boxes to outputs/bbox.json, in this shape:',
  '{"boxes": [{"label": "seat", "description": "square padded cushion", "center": [0, 0, 0.45], '
    + '"dimensions": [0.5, 0.5, 0.08], "rotation_deg": [0, 0, 0]}]}',
  'Units are metres, right-handed with +Z up; the 3D model\'s front faces -Y and it stands on the ground plane '
    + 'z = 0. center is the box centre; dimensions are its full extents along its own X, Y and Z axes; '
    + 'rotation_deg is optional, XYZ Euler angles in degrees (default [0, 0, 0]); description is an optional short '
    + 'cue about shape or function. Use short, distinct part names as labels. Keep any "color" a box in the file '
    + 'already has.',
  '',
  'The boxes in inputs/obb_proxy.json are fixed — the user placed or accepted them. Do not repeat, move or '
    + 'resize them: bbox.json holds only the additional boxes, fitted around the fixed ones.',
  '',
  'Check your work by running `uv run python tools/render_bboxes.py` from your working directory. It validates '
    + 'bbox.json, prints every box\'s extents, and renders all the boxes — fixed ones grey and solid, yours '
    + 'coloured and dashed, each with a name tag — in perspective, front, right and top views to '
    + 'outputs/renders/bbox_views.png. Look at that image, compare it with the references, and revise until the '
    + 'layout is right. Then stop, and reply with a short summary of the parts: the user reviews the boxes and may '
    + 'ask for changes. Do not write modeling scripts, and do not read or write files outside your working '
    + 'directory — it holds everything you need.',
].join('\n');

// No prompt quotes the brief: every agent reads inputs/prompt.txt.
test('the UI models from boxes that may be incomplete, or from none, with exactly these prompts', () => {
  assert.notEqual(PARTIAL, TASK);
  assert.equal(config.modelPreamble('partial'), PARTIAL);
  assert.equal(config.modelPreamble('baseline'), BASELINE);
  assert.equal(config.uiModelArm(3), 'partial');
  assert.equal(config.uiModelArm(0), 'baseline');
  assert.equal(config.taskPreamble('claude', 'model', config.uiModelArm(1)), `${PARTIAL}\n\n${config.AGENT_NOTES.claude}`);
  assert.equal(config.taskPreamble('claude', 'model', config.uiModelArm(0)), `${BASELINE}\n\n${config.AGENT_NOTES.claude}`);
});

test('the UI drafts boxes with exactly this prompt', () => {
  assert.equal(config.DRAFT_PREAMBLE, DRAFT);
  assert.equal(config.taskPreamble('claude', 'draft'), `${DRAFT}\n\n${config.AGENT_NOTES.claude}`);
});

// A container run gets the same task text; only notes about the host differ.
// opencode's is about the repository around a host workspace and codex's about
// escaping its own sandbox, neither of which a container run has; claude's shell
// cap is the CLI's own, so it stands.
test('a container prompt keeps the task and drops only the host-specific notes', () => {
  for (const task of ['model', 'draft']) {
    for (const cliId of ['opencode', 'codex']) {
      const host = config.taskPreamble(cliId, task);
      const inContainer = config.taskPreamble(cliId, task, 'partial', 'container');
      assert.equal(host, `${inContainer}\n\n${config.AGENT_NOTES[cliId]}`);
    }
    assert.equal(config.taskPreamble('claude', task, 'partial', 'container'), config.taskPreamble('claude', task));
  }
  assert.equal(config.AGENT_RUNTIME, 'container');
});
