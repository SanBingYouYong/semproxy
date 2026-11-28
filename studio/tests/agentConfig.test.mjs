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

const {
  AGENT_CLIS,
  DEFAULT_AGENT_CLI_ID,
  MAX_RUN_TIMEOUT_MINUTES,
  MIN_RUN_TIMEOUT_MINUTES,
  RUN_TIMEOUT_MINUTES,
  clampRunTimeout,
  findAgentCli,
} = await load('../ui.config.ts');
const {
  parseOpencodeModels,
  readOpencodeDefault,
  parseCodexModels,
  readCodexDefault,
  pinnedVersion,
  compareVersions,
  pickCodexCatalogue,
  parseClaudeModels,
  readClaudeDefault,
  parseDshModels,
  DSH_EFFORTS,
  pickCatalogFile,
  checkAgentSelection,
} = await load(
  '../server/agentDiscovery.ts',
  {
    'from "../ui.config"': `from "${import.meta.resolve('../ui.config.ts')}"`,
    // Container discovery needs podman; these tests cover the parsers only.
    'import { DSH_KEY_NAME, OPENCODE_CONFIG_FILE, secretValue } from "./agentHome";':
      'const DSH_KEY_NAME = "DEEPSEEK_API_KEY"; const OPENCODE_CONFIG_FILE = "/nonexistent"; const secretValue = async () => null;',
    'import { agentImage, defaultRuntime, runInImage } from "./agentRuntime";':
      'const agentImage = () => "image"; const defaultRuntime = () => "host"; const runInImage = async () => "";',
    'import { STUDIO_ROOT, WORKSPACE_ROOT } from "./paths";':
      'const STUDIO_ROOT = "/nonexistent-studio"; const WORKSPACE_ROOT = "/nonexistent-workspaces";',
  },
);

// Shaped exactly like `opencode models --verbose`: a provider/model line, then
// that model's pretty-printed JSON whose closing brace sits in column 0.
const VERBOSE_FIXTURE = `elm/Qwen/Qwen3.5-397B-A17B-FP8
{
  "id": "Qwen/Qwen3.5-397B-A17B-FP8",
  "name": "Qwen 3.5 397B",
  "providerID": "elm",
  "capabilities": {
    "reasoning": true,
    "attachment": true,
    "toolcall": true
  },
  "limit": {
    "context": 262144,
    "output": 32768
  },
  "variants": {
    "none": { "reasoningEffort": "none" },
    "high": { "reasoningEffort": "high" }
  }
}
alibaba-cn/qwen3.8-max
{
  "id": "qwen3.8-max",
  "name": "Qwen 3.8 Max",
  "providerID": "alibaba-cn",
  "capabilities": { "reasoning": false, "attachment": false, "toolcall": true },
  "limit": { "context": 131072 }
}
broken/model
{
  "id": "truncated",
`;

test('verbose model output parses into ids, configs, and variants', () => {
  const models = parseOpencodeModels(VERBOSE_FIXTURE);
  assert.equal(models.length, 2, 'the unterminated record is skipped');

  const [elm, alibaba] = models;
  assert.equal(elm.id, 'elm/Qwen/Qwen3.5-397B-A17B-FP8');
  assert.equal(elm.name, 'Qwen 3.5 397B');
  assert.equal(elm.provider, 'elm');
  assert.deepEqual(elm.variants, ['none', 'high']);
  assert.equal(elm.contextTokens, 262144);
  assert.equal(elm.outputTokens, 32768);
  assert.deepEqual(
    { reasoning: elm.reasoning, toolcall: elm.toolcall, attachment: elm.attachment },
    { reasoning: true, toolcall: true, attachment: true },
  );

  assert.deepEqual(alibaba.variants, []);
  assert.equal(alibaba.outputTokens, null);
  assert.equal(alibaba.reasoning, false);
});

test('empty or unparsable output yields no models rather than throwing', () => {
  assert.deepEqual(parseOpencodeModels(''), []);
  assert.deepEqual(parseOpencodeModels('not a model listing\n'), []);
});

test("opencode's last resolved model becomes the default, with its variant", () => {
  const models = parseOpencodeModels(VERBOSE_FIXTURE);
  const state = JSON.stringify({
    recent: [
      { providerID: 'elm', modelID: 'Qwen/Qwen3.5-397B-A17B-FP8' },
      { providerID: 'alibaba-cn', modelID: 'qwen3.8-max' },
    ],
    variant: { 'elm/Qwen/Qwen3.5-397B-A17B-FP8': 'high' },
  });
  assert.deepEqual(readOpencodeDefault(state, models), {
    model: 'elm/Qwen/Qwen3.5-397B-A17B-FP8',
    variant: 'high',
  });
});

test('a missing, unreadable, or stale default falls back to the first model', () => {
  const models = parseOpencodeModels(VERBOSE_FIXTURE);
  const first = { model: models[0].id, variant: null };
  assert.deepEqual(readOpencodeDefault('{', models), first);
  assert.deepEqual(readOpencodeDefault('{"recent":[]}', models), first);
  assert.deepEqual(
    readOpencodeDefault('{"recent":[{"providerID":"gone","modelID":"model"}]}', models),
    first,
  );
  // A variant the model no longer offers is dropped, the model itself is kept.
  assert.deepEqual(
    readOpencodeDefault(
      JSON.stringify({
        recent: [{ providerID: 'alibaba-cn', modelID: 'qwen3.8-max' }],
        variant: { 'alibaba-cn/qwen3.8-max': 'max' },
      }),
      models,
    ),
    { model: 'alibaba-cn/qwen3.8-max', variant: null },
  );
});

test('every configured CLI is addressable', () => {
  const ids = new Set();
  AGENT_CLIS.forEach((cli) => {
    assert.ok(cli.id && !ids.has(cli.id), `duplicate or missing id: ${cli.id}`);
    ids.add(cli.id);
    assert.ok(cli.label && cli.binary, `${cli.id} needs a label and a binary`);
    assert.equal(findAgentCli(cli.id), cli);
  });
  assert.ok(ids.has(DEFAULT_AGENT_CLI_ID));
  assert.ok(ids.has('codex') && ids.has('opencode') && ids.has('claude') && ids.has('dsh'));
  assert.equal(findAgentCli('not-installed'), null);
  assert.equal(findAgentCli(null), null);
});

// Shaped like `$CLAUDE_CONFIG_DIR/cache/model-catalog/<identity>-cc.json`: claude
// has no listing command either, but every surface caches the catalogue it was
// served, and that file also records what the surface is currently set to.
const CLAUDE_CATALOG = JSON.stringify({
  version: 2,
  catalog: {
    surface: 'cc',
    config: {
      id: 'cc',
      models: [
        {
          id: 'claude-opus-5',
          name: 'Opus 5',
          section: 'main',
          capabilities: { mm_images: true, mm_pdf: true },
          thinking: {
            type: 'effort',
            effort_options: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }, { id: 'max', name: 'Max' }],
          },
        },
        {
          id: 'claude-haiku-4-5-20251001',
          name: 'Haiku 4.5',
          section: 'main',
          capabilities: { mm_images: true },
          thinking: { type: 'none' },
        },
        { name: 'A model with no id at all', thinking: { type: 'none' } },
      ],
    },
    state: {
      id: 'cc',
      model: 'claude-opus-5',
      thinking: { type: 'effort', effort: 'low' },
      thinking_by_model: [{ id: 'claude-opus-5', thinking: { type: 'effort', effort: 'max' } }],
    },
  },
});

const STATUSES = [
  {
    id: 'opencode',
    label: 'opencode',
    binary: 'opencode',
    installed: true,
    models: parseOpencodeModels(VERBOSE_FIXTURE),
    defaultModel: 'elm/Qwen/Qwen3.5-397B-A17B-FP8',
    defaultVariant: 'high',
    note: '',
  },
  {
    id: 'codex',
    label: 'codex',
    binary: 'codex',
    installed: true,
    models: [],
    defaultModel: null,
    defaultVariant: null,
    note: '',
  },
  {
    id: 'claude',
    label: 'claude code',
    binary: 'claude',
    installed: true,
    models: parseClaudeModels(CLAUDE_CATALOG),
    defaultModel: 'claude-opus-5',
    defaultVariant: 'max',
    note: '',
  },
];

test('a save may only name a model and variant the CLI currently reports', () => {
  const ok = (selection) => assert.equal(checkAgentSelection(selection, STATUSES), null);
  const rejects = (selection, fragment) => {
    const problem = checkAgentSelection(selection, STATUSES);
    assert.ok(problem, `expected a rejection for ${JSON.stringify(selection)}`);
    assert.match(problem, fragment);
  };

  ok({ cliId: 'opencode', binary: 'opencode', model: 'elm/Qwen/Qwen3.5-397B-A17B-FP8', variant: 'high' });
  ok({ cliId: 'opencode', binary: 'opencode', model: 'alibaba-cn/qwen3.8-max', variant: null });
  // A CLI that cannot list models is saved with its own configured default.
  ok({ cliId: 'codex', binary: 'codex', model: null, variant: null });

  rejects({ cliId: 'gemini', binary: 'gemini', model: null, variant: null }, /Unknown agent CLI/);
  rejects({ cliId: 'opencode', binary: 'sh', model: null, variant: null }, /does not match/);
  rejects(
    { cliId: 'opencode', binary: 'opencode', model: 'made/up-model', variant: null },
    /does not currently offer/,
  );
  rejects(
    { cliId: 'opencode', binary: 'opencode', model: 'alibaba-cn/qwen3.8-max', variant: 'high' },
    /does not offer the high variant/,
  );
  rejects(
    { cliId: 'codex', binary: 'codex', model: 'gpt-5-codex', variant: null },
    /reports no models/,
  );
  rejects({ cliId: 'codex', binary: 'codex', model: null, variant: 'high' }, /without a model/);
  ok({ cliId: 'claude', binary: 'claude', model: 'claude-opus-5', variant: 'max' });
  rejects(
    { cliId: 'claude', binary: 'claude', model: 'claude-haiku-4-5-20251001', variant: 'max' },
    /does not offer the max variant/,
  );
});

test('a per-run time limit is clamped to what the launcher will honour', () => {
  assert.equal(clampRunTimeout(45), 45);
  // The launch form posts whatever was typed, including a string.
  assert.equal(clampRunTimeout('240'), 240);
  assert.equal(clampRunTimeout(30.6), 31, 'fractional minutes are rounded');

  assert.equal(clampRunTimeout(0), MIN_RUN_TIMEOUT_MINUTES);
  assert.equal(clampRunTimeout(-90), MIN_RUN_TIMEOUT_MINUTES);
  assert.equal(clampRunTimeout(99999), MAX_RUN_TIMEOUT_MINUTES);

  // Absent or unparseable falls back to the default rather than to no limit.
  for (const raw of [undefined, null, '', 'soon', Number.NaN, Infinity]) {
    assert.equal(clampRunTimeout(raw), RUN_TIMEOUT_MINUTES, `raw=${String(raw)}`);
  }
});

// Shaped like `$CODEX_HOME/models_cache.json`: codex has no listing command, so
// the catalogue it last fetched is the only list there is.
const CODEX_CACHE = JSON.stringify({
  fetched_at: '2026-09-22T10:00:00Z',
  models: [
    {
      slug: 'gpt-5.6-luna',
      display_name: 'GPT-5.6-Luna',
      visibility: 'list',
      default_reasoning_level: 'low',
      supported_reasoning_levels: [
        { effort: 'low', description: 'Fast responses' },
        { effort: 'medium', description: 'Balanced' },
        { effort: 'high', description: 'Deeper' },
      ],
    },
    { slug: 'gpt-5.5', display_name: 'GPT-5.5', visibility: 'list', supported_reasoning_levels: [] },
    // Internal entries carry a different visibility and must not be offered.
    { slug: 'codex-auto-review', display_name: 'Codex Auto Review', visibility: 'hidden' },
    { display_name: 'nameless' },
  ],
});

test('codex models come from its cache, with reasoning efforts as variants', () => {
  const models = parseCodexModels(CODEX_CACHE);

  assert.deepEqual(models.map((model) => model.id), ['gpt-5.6-luna', 'gpt-5.5']);
  assert.deepEqual(models[0].variants, ['low', 'medium', 'high']);
  assert.equal(models[0].name, 'GPT-5.6-Luna');
  assert.equal(models[0].reasoning, true);
  assert.equal(models[1].reasoning, false, 'a model with no efforts offers no variants');
  assert.deepEqual(parseCodexModels('{ not json'), []);
});

// Shaped exactly like https://api.deepseek.com/models on 2026-11-02, the listing
// dsh itself follows to learn the official models.
const DSH_LISTING = JSON.stringify({
  object: 'list',
  data: [
    { id: 'deepseek-flash', object: 'model', name: 'DeepSeek-V4.1-Flash', context_window: 1048576, max_output_tokens: 393216,
      input_modalities: ['text', 'image'], output_modalities: ['text'], effort: { supported_levels: ['low', 'high', 'max'], default_level: 'high' } },
    { id: 'deepseek-v4-pro', object: 'model', name: 'DeepSeek-V4-Pro', context_window: 1048576, max_output_tokens: 393216,
      input_modalities: ['text'], output_modalities: ['text'], effort: { supported_levels: ['low', 'high', 'max'], default_level: 'high' } },
    { object: 'model', name: 'nameless' },
  ],
});

test('dsh models come from DeepSeek\'s listing, with dsh\'s own efforts as variants', () => {
  const models = parseDshModels(DSH_LISTING);
  assert.deepEqual(models.map((model) => model.id), ['deepseek-flash', 'deepseek-v4-pro']);
  assert.equal(models[0].name, 'DeepSeek-V4.1-Flash');
  // dsh offers `off` (thinking disabled) on every model, whatever the listing says.
  assert.deepEqual(models[0].variants, ['off', 'low', 'high', 'max']);
  assert.deepEqual(DSH_EFFORTS, ['off', 'low', 'high', 'max']);
  assert.equal(models[0].attachment, true, 'flash reads images, so read_image works');
  assert.equal(models[1].attachment, false);
  assert.equal(models[0].contextTokens, 1048576);
  assert.deepEqual(parseDshModels('{ not json'), []);
  assert.deepEqual(parseDshModels('{"data": null}'), []);
});

test('an image CLI\'s version is read from its pin', () => {
  const containerfile = 'FROM base\nARG CLAUDE_VERSION=2.1.291\nARG CODEX_VERSION=0.157.0\nARG CODEX_PACKAGE_SHA256=abc\n';
  assert.equal(pinnedVersion(containerfile, 'codex'), '0.157.0');
  assert.equal(pinnedVersion(containerfile, 'claude'), '2.1.291');
  assert.equal(pinnedVersion(containerfile, 'opencode'), null);
  assert.equal(pinnedVersion('ARG DSH_VERSION=0.2.1-rc.5\n', 'dsh'), '0.2.1-rc.5');
  assert.equal(pinnedVersion('FROM base\n# ARG CODEX_VERSION=0.1.0\n', 'codex'), null);
});

test('versions compare part by part as numbers', () => {
  assert.ok(compareVersions('2.1.291', '2.1.296') < 0);
  assert.ok(compareVersions('2.1.291', '2.1.280') > 0);
  assert.ok(compareVersions('2.10.0', '2.9.9') > 0);
  assert.equal(compareVersions('2.1.280', '2.1.280'), 0);
  assert.equal(compareVersions('2.1', '2.1.0'), 0);
});

test('a container session lists the newest catalogue the image\'s own codex fetched', () => {
  const cache = (client_version, fetched_at, slug) => JSON.stringify({ client_version, fetched_at, models: [{ slug }] });
  const candidates = [
    { source: 'a', text: cache('0.157.0', '2026-10-06T15:31:58.522647178Z', 'older') },
    // Written by the host's newer codex: its list is made for that version.
    { source: 'b', text: cache('0.162.1', '2026-10-10T12:13:31.682595307Z', 'host-only') },
    { source: 'c', text: cache('0.157.0', '2026-10-08T09:00:00.000000001Z', 'newest') },
    { source: 'd', text: '{ not json' },
  ];
  assert.equal(pickCodexCatalogue(candidates, '0.157.0').source, 'c');
  assert.equal(pickCodexCatalogue(candidates, '0.162.1').source, 'b');
  // Nothing fetched by this version yet: the caller falls back to the host's.
  assert.equal(pickCodexCatalogue(candidates, '0.160.0'), null);
  assert.equal(pickCodexCatalogue([], '0.157.0'), null);
});

test('the codex default is the model and effort its config.toml names', () => {
  const models = parseCodexModels(CODEX_CACHE);
  const config = [
    'notify = ["/Applications/Some.app/Contents/MacOS/notifier", "turn-ended"]',
    'model = "gpt-5.6-luna"',
    'model_reasoning_effort = "low"',
    '',
    '[projects."/Users/someone/elsewhere"]',
    'trust_level = "trusted"',
  ].join('\n');

  assert.deepEqual(readCodexDefault(config, models), { model: 'gpt-5.6-luna', variant: 'low' });
});

test('a codex config names nothing usable, so the default falls back', () => {
  const models = parseCodexModels(CODEX_CACHE);

  // An effort the chosen model does not offer is dropped rather than passed on.
  assert.deepEqual(
    readCodexDefault('model = "gpt-5.5"\nmodel_reasoning_effort = "ultra"', models),
    { model: 'gpt-5.5', variant: null },
  );
  // A model that is only named inside a table is a different setting entirely.
  assert.deepEqual(
    readCodexDefault('[profiles.other]\nmodel = "gpt-5.5"', models),
    { model: 'gpt-5.6-luna', variant: null },
  );
  assert.deepEqual(readCodexDefault('', models), { model: 'gpt-5.6-luna', variant: null });
  assert.deepEqual(readCodexDefault('model = "gpt-5.5"', []), { model: null, variant: null });
});

test('a container session drops the claude models newer than the image\'s claude', () => {
  const catalog = JSON.stringify({
    catalog: {
      config: {
        models: [
          { id: 'claude-opus-5-5', min_claude_code_version: '2.1.280' },
          { id: 'claude-next', min_claude_code_version: '2.1.296' },
          { id: 'claude-sonnet-5-5' },
        ],
      },
    },
  });
  const ids = (version) => parseClaudeModels(catalog, version).map((model) => model.id);
  assert.deepEqual(ids('2.1.291'), ['claude-opus-5-5', 'claude-sonnet-5-5']);
  assert.deepEqual(ids('2.1.296'), ['claude-opus-5-5', 'claude-next', 'claude-sonnet-5-5']);
  // No version (a host session): the catalogue as it stands.
  assert.deepEqual(ids(null), ['claude-opus-5-5', 'claude-next', 'claude-sonnet-5-5']);
});

test('claude models come from its cached catalogue, with efforts as variants', () => {
  const models = parseClaudeModels(CLAUDE_CATALOG);

  assert.deepEqual(models.map((model) => model.id), ['claude-opus-5', 'claude-haiku-4-5-20251001']);
  assert.deepEqual(models[0].variants, ['low', 'high', 'max']);
  assert.equal(models[0].name, 'Opus 5');
  assert.equal(models[0].reasoning, true);
  assert.equal(models[0].attachment, true);
  // `thinking.type: "none"` means no efforts at all, which an empty list says.
  assert.deepEqual(models[1].variants, []);
  assert.equal(models[1].reasoning, false);

  assert.deepEqual(parseClaudeModels('{ not json'), []);
  // A version gate with no minimums in the catalogue drops nothing.
  assert.equal(parseClaudeModels(CLAUDE_CATALOG, '2.1.0').length, models.length);
  assert.deepEqual(parseClaudeModels('{}'), []);
});

test('the claude default is what its catalogue says the CLI is set to', () => {
  const models = parseClaudeModels(CLAUDE_CATALOG);

  // Effort is remembered per model, so the per-model entry beats the top-level one.
  assert.deepEqual(readClaudeDefault(CLAUDE_CATALOG, models), {
    model: 'claude-opus-5',
    variant: 'max',
  });

  const noPerModel = CLAUDE_CATALOG.replace(/"thinking_by_model":\[[^\]]*\]/, '"thinking_by_model":[]');
  assert.deepEqual(readClaudeDefault(noPerModel, models), { model: 'claude-opus-5', variant: 'low' });

  // An effort the chosen model does not offer is dropped rather than passed on.
  const oddEffort = CLAUDE_CATALOG.replace('"effort":"max"', '"effort":"ultra"');
  assert.deepEqual(readClaudeDefault(oddEffort, models), { model: 'claude-opus-5', variant: null });

  // A state naming a model the catalogue no longer lists falls back to the first.
  const gone = CLAUDE_CATALOG.replace('"model":"claude-opus-5"', '"model":"claude-opus-1"');
  assert.deepEqual(readClaudeDefault(gone, models), { model: 'claude-opus-5', variant: null });
  assert.deepEqual(readClaudeDefault('{ not json', models), { model: 'claude-opus-5', variant: null });
  assert.deepEqual(readClaudeDefault(CLAUDE_CATALOG, []), { model: null, variant: null });
});

// There is one catalogue file per auth identity *and* per surface. They agree on
// the models but not on `state`, so reading the desktop app's file would preselect
// whatever the app was last set to rather than the CLI.
test('the CLI\'s own catalogue file wins, then the newest, and never a partial one', () => {
  assert.equal(
    pickCatalogFile([
      { name: 'tok-b-ccd.json', mtimeMs: 300 },
      { name: 'org-a-cc.json', mtimeMs: 100 },
    ]),
    'org-a-cc.json',
  );
  assert.equal(
    pickCatalogFile([
      { name: 'org-a-cc.json', mtimeMs: 100 },
      { name: 'org-b-cc.json', mtimeMs: 200 },
    ]),
    'org-b-cc.json',
  );
  // A half-written file is not a candidate; its name does not end in .json.
  assert.equal(
    pickCatalogFile([
      { name: 'tok-a-ccd.json.tmp.a458326c', mtimeMs: 900 },
      { name: 'tok-b-ccd.json', mtimeMs: 100 },
    ]),
    'tok-b-ccd.json',
  );
  assert.equal(pickCatalogFile([]), null);
});
