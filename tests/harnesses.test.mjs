// Cross-harness support: Google Antigravity and Pi outputs, installs, guard adapters, and the
// Pi sub-agent runner (exercised against a fake `pi` executable).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

import { renderAll } from '../scripts/build.mjs';
import { installFactory, parseHarnesses } from '../scripts/install-factory.mjs';
import { evaluate } from '../.agents/skills/factory/scripts/factory-guard.mjs';
import { parseArgs, runJobs } from '../.agents/skills/factory/scripts/pi-subagent.mjs';
import { ACCESS_LEVELS, harnessNamed, parseFrontmatter } from '../.agents/skills/factory/scripts/lib/harnesses/index.mjs';

/** Every tool a harness grants at any Access Level, Web Access included. */
const everyTool = (name) => ACCESS_LEVELS.flatMap((access) => harnessNamed(name).tools(access, { web: true }));
import { tmpDir } from './support.mjs';

const SOURCE_ROOT = path.resolve(import.meta.dirname, '..');
const GUARD = path.join(SOURCE_ROOT, '.agents', 'skills', 'factory', 'scripts', 'factory-guard.mjs');

// Tool names documented by Antigravity (docs/hooks "Supported tools") and Pi (built-in tools).
const DOCUMENTED_ANTIGRAVITY = new Set([
  'view_file', 'write_to_file', 'replace_file_content', 'multi_replace_file_content', 'list_dir', 'find_by_name',
  'grep_search', 'search_web', 'read_url_content', 'run_command', 'manage_task', 'schedule', 'invoke_subagent',
  'define_subagent', 'send_message', 'manage_subagents', 'ask_question', 'generate_image',
]);
const DOCUMENTED_PI = new Set(['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls']);
const ANTIGRAVITY_FIELDS = new Set(['name', 'description', 'tools', 'mainAgent', 'subagent', 'model', 'commandExecutionPolicy', 'mcpServers', 'skills', 'plugins']);

const tmp = (t, prefix = 'factory-harness-') => tmpDir(t, prefix);

function makeProject(t) {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run' } }));
  return dir;
}

/** Parse the YAML-ish frontmatter of a generated Antigravity agent (scalars + one string list). */
function antigravityFrontmatter(md) {
  const block = md.match(/^---\n([\s\S]*?)\n---\n/)[1];
  const meta = {};
  let listKey = null;
  for (const line of block.split('\n')) {
    const item = line.match(/^\s+-\s+(.+)$/);
    if (item && listKey) {
      meta[listKey].push(item[1]);
      continue;
    }
    const kv = line.match(/^([\w]+):\s*(.*)$/);
    if (!kv) continue;
    listKey = kv[2] === '' ? kv[1] : null;
    meta[kv[1]] = kv[2] === '' ? [] : kv[2];
  }
  return meta;
}

test('Antigravity agents use only documented frontmatter fields and tool names', () => {
  const files = renderAll();
  const agents = [...files.keys()].filter((k) => k.startsWith(path.normalize('.agents/agents/')));
  assert.equal(agents.length, 8);
  for (const rel of agents) {
    const meta = antigravityFrontmatter(files.get(rel));
    for (const key of Object.keys(meta)) assert.ok(ANTIGRAVITY_FIELDS.has(key), `${rel}: undocumented field '${key}'`);
    for (const tool of meta.tools) assert.ok(DOCUMENTED_ANTIGRAVITY.has(tool), `${rel}: unknown Antigravity tool '${tool}'`);
    assert.equal(meta.subagent, 'true');
    assert.equal(meta.mainAgent, 'false');
  }
  const reviewer = antigravityFrontmatter(files.get(path.normalize('.agents/agents/spec-reviewer/agent.md')));
  assert.ok(!reviewer.tools.includes('replace_file_content'), 'reviewers cannot edit files');
  const explorer = antigravityFrontmatter(files.get(path.normalize('.agents/agents/interface-explorer/agent.md')));
  assert.ok(!explorer.tools.some((t) => /write|replace|run_command/.test(t)), 'interface-explorer is read-only');
  for (const tool of everyTool('antigravity')) assert.ok(DOCUMENTED_ANTIGRAVITY.has(tool), tool);
  for (const tool of Object.keys(harnessNamed('antigravity').vocabulary)) assert.ok(DOCUMENTED_ANTIGRAVITY.has(tool), tool);
});

test('Pi outputs: agents with Pi tool names, a /factory prompt template, the guard extension, and a package manifest', () => {
  const files = renderAll();
  for (const tool of everyTool('pi')) assert.ok(DOCUMENTED_PI.has(tool), tool);
  const reviewer = parseFrontmatter(files.get(path.normalize('pi/agents/security-reviewer.md'))).meta;
  assert.equal(reviewer.tools, 'read, grep, find, ls, bash, write');
  const builder = parseFrontmatter(files.get(path.normalize('pi/agents/slice-builder.md'))).meta;
  assert.match(builder.tools, /\bedit\b/);
  assert.match(files.get(path.normalize('pi/prompts/factory.md')), /\/skill:factory[\s\S]*\$@/);
  assert.match(files.get(path.normalize('pi/extensions/factory-guard.ts')), /"\.\.\/\.\.\/\.agents\/skills\/factory\/scripts\/factory-guard\.mjs"/);

  const pkg = JSON.parse(fs.readFileSync(path.join(SOURCE_ROOT, 'package.json'), 'utf8'));
  assert.ok(pkg.keywords.includes('pi-package'));
  assert.deepEqual(pkg.pi.skills, ['./.agents/skills']);
  for (const p of [...pkg.pi.extensions, ...pkg.pi.prompts.map((g) => g.replace('*.md', 'factory.md'))]) {
    assert.ok(fs.existsSync(path.join(SOURCE_ROOT, p)), p);
  }
});

test('SKILL.md frontmatter follows the Agent Skills spec used by Pi and Antigravity', () => {
  const skill = fs.readFileSync(path.join(SOURCE_ROOT, '.agents', 'skills', 'factory', 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
  const block = skill.match(/^---\n([\s\S]*?)\n---\n/)[1];
  const keys = [...block.matchAll(/^([\w-]+):/gm)].map((m) => m[1]);
  assert.deepEqual(keys, ['name', 'description']);
  assert.match(block, /^name: [a-z0-9-]{1,64}$/m);
  for (const harness of ['Claude Code', 'Antigravity', 'Pi']) assert.match(skill, new RegExp(`\\*\\*${harness}`));
  assert.match(skill, /invoke_subagent/);
  assert.match(skill, /pi-subagent\.mjs/);
});

test('harness selection: all, comma lists, and errors', () => {
  assert.deepEqual([...parseHarnesses('all')], ['claude', 'antigravity', 'pi']);
  assert.deepEqual([...parseHarnesses('pi,antigravity')], ['pi', 'antigravity']);
  assert.throws(() => parseHarnesses('cursor'), /Unknown --harness/);
});

test('install for Pi (workspace): shared .agents/skills, .pi agents/prompts, and a working guard extension', async (t) => {
  const repo = makeProject(t);
  const result = installFactory({ sourceRoot: SOURCE_ROOT, targetDir: repo, harness: 'pi' });
  assert.equal(result.installedPiSkillPath, path.join(repo, '.agents', 'skills', 'factory'));
  assert.ok(fs.existsSync(path.join(repo, '.agents', 'skills', 'factory', 'scripts', 'pi-subagent.mjs')));
  assert.ok(fs.existsSync(path.join(repo, '.pi', 'agents', 'slice-builder.md')));
  assert.ok(fs.existsSync(path.join(repo, '.pi', 'prompts', 'factory.md')));
  assert.equal(fs.existsSync(path.join(repo, '.claude')), false);
  assert.equal(fs.existsSync(path.join(repo, '.agents', 'agents')), false);

  const extension = path.join(repo, '.pi', 'extensions', 'factory-guard.ts');
  assert.ok(fs.existsSync(extension));
  if (!process.features?.typescript) return; // Loading .ts directly needs Node with type stripping.
  const { default: register } = await import(pathToFileURL(extension).href);
  let handler = null;
  register({ on: (event, fn) => event === 'tool_call' && (handler = fn) });
  assert.ok(handler, 'extension registers a tool_call handler');
  assert.deepEqual(await handler({ toolName: 'bash', input: { command: 'git push --force' } }, { cwd: repo }), {
    block: true,
    reason: 'Factory guard: force-pushing is not allowed from a factory run. Push new commits instead.',
  });
  assert.equal(await handler({ toolName: 'bash', input: { command: 'npm test' } }, { cwd: repo }), undefined);
});

test('install for all harnesses shares one .agents/skills copy between Antigravity and Pi', (t) => {
  const repo = makeProject(t);
  const result = installFactory({ sourceRoot: SOURCE_ROOT, targetDir: repo, dryRun: true });
  const skillMd = result.plan.filter((s) => s.path.endsWith(`${path.sep}SKILL.md`)).map((s) => path.relative(repo, s.path));
  assert.deepEqual(skillMd.sort(), [
    path.normalize('.agents/skills/factory/SKILL.md'),
    path.normalize('.claude/skills/factory/SKILL.md'),
  ]);
});

test('install for Antigravity merges the guard into .agents/hooks.json, keeping user hooks', (t) => {
  const repo = makeProject(t);
  fs.mkdirSync(path.join(repo, '.agents'), { recursive: true });
  const userHook = { 'my-linter-hook': { PostToolUse: [{ matcher: 'run_command', hooks: [{ type: 'command', command: './lint.sh' }] }] } };
  fs.writeFileSync(path.join(repo, '.agents', 'hooks.json'), JSON.stringify(userHook));

  const result = installFactory({ sourceRoot: SOURCE_ROOT, targetDir: repo, harness: 'antigravity' });
  const hooks = JSON.parse(fs.readFileSync(path.join(repo, '.agents', 'hooks.json'), 'utf8'));
  assert.deepEqual(hooks['my-linter-hook'], userHook['my-linter-hook']);
  const guard = hooks['factory-guard'].PreToolUse[0];
  assert.match(guard.matcher, /run_command/);
  assert.equal(guard.hooks[0].command, 'node .agents/skills/factory/scripts/factory-guard.mjs --harness antigravity');
  assert.ok(result.plan.some((s) => s.path.endsWith('hooks.json') && s.backup));
  assert.ok(fs.existsSync(path.join(repo, '.agents', 'agents', 'slice-builder', 'agent.md')));
});

test('global install for Pi and Antigravity uses ~/.pi/agent and ~/.gemini/config', (t) => {
  const home = tmp(t, 'factory-home-');
  const result = installFactory({ sourceRoot: SOURCE_ROOT, global: true, homeDir: home, harness: 'pi,antigravity' });
  assert.equal(result.installedPiSkillPath, path.join(home, '.pi', 'agent', 'skills', 'factory'));
  assert.ok(fs.existsSync(path.join(home, '.pi', 'agent', 'agents', 'spec-reviewer.md')));
  assert.ok(fs.existsSync(path.join(home, '.pi', 'agent', 'prompts', 'factory.md')));
  const ext = fs.readFileSync(path.join(home, '.pi', 'agent', 'extensions', 'factory-guard.ts'), 'utf8');
  assert.match(ext, /"\.\.\/skills\/factory\/scripts\/factory-guard\.mjs"/);
  assert.ok(fs.existsSync(path.join(home, '.gemini', 'config', 'skills', 'factory', 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(home, '.gemini', 'config', 'agents', 'pr-publisher', 'agent.md')));
  const hooks = JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'config', 'hooks.json'), 'utf8'));
  assert.match(hooks['factory-guard'].PreToolUse[0].hooks[0].command, /--harness antigravity$/);
});

test('guard understands Antigravity and Pi tool calls', (t) => {
  const repo = tmp(t, 'factory-guard-');
  fs.mkdirSync(path.join(repo, '.factory'));
  fs.writeFileSync(path.join(repo, '.factory', 'config.json'), JSON.stringify({ base_branch: 'main' }));

  const agy = { harness: 'antigravity' };
  const pi = { harness: 'pi' };
  assert.deepEqual(
    (({ action, command, cwd }) => ({ action, command, cwd }))(harnessNamed('antigravity').toolCall({ toolName: 'run_command', args: { CommandLine: 'git push -f', Cwd: repo } })),
    { action: 'shell', command: 'git push -f', cwd: repo }
  );
  assert.match(evaluate({ tool_name: 'run_command', tool_input: { CommandLine: 'git push origin main' }, cwd: repo }, agy), /base branch/);
  assert.equal(evaluate({ tool_name: 'run_command', tool_input: { CommandLine: 'go test ./...' }, cwd: repo }, agy), null);
  assert.match(
    evaluate({ tool_name: 'write_to_file', tool_input: { TargetFile: path.join(repo, 'app.py') }, cwd: repo, agent_type: 'spec-reviewer' }, agy),
    /may only write its report/
  );

  const previous = process.env.FACTORY_AGENT;
  process.env.FACTORY_AGENT = 'standards-reviewer';
  t.after(() => (previous === undefined ? delete process.env.FACTORY_AGENT : (process.env.FACTORY_AGENT = previous)));
  assert.match(evaluate({ tool_name: 'edit', tool_input: { path: 'src/x.ts' }, cwd: repo }, pi), /may only write its report/);
  assert.match(evaluate({ tool_name: 'bash', tool_input: { command: 'git commit -m x' }, cwd: repo }, pi), /read-only reviewer/);
  assert.equal(evaluate({ tool_name: 'write', tool_input: { path: '.factory/runs/r/reviews/round-1-standards.md' }, cwd: repo }, pi), null);
  // A tool name another harness uses means nothing to Claude Code's adapter.
  assert.equal(evaluate({ tool_name: 'edit', tool_input: { path: 'src/x.ts' }, cwd: repo }), null);
});

test('guard reads the base branch through the Factory Config, default included', (t) => {
  const repo = tmp(t, 'factory-guard-config-');
  fs.mkdirSync(path.join(repo, '.factory'));
  fs.writeFileSync(path.join(repo, '.factory', 'config.json'), JSON.stringify({ version: 2, components: [] }));

  assert.match(evaluate({ tool_name: 'Bash', tool_input: { command: 'git push origin main' }, cwd: repo }), /base branch 'main'/);
  assert.equal(evaluate({ tool_name: 'Bash', tool_input: { command: 'git push origin factory/run' }, cwd: repo }), null);
});

test('guard CLI answers Antigravity hooks with a decision object', (t) => {
  const repo = tmp(t, 'factory-guard-cli-');
  fs.mkdirSync(path.join(repo, '.factory'));
  fs.writeFileSync(path.join(repo, '.factory', 'config.json'), JSON.stringify({ base_branch: 'main' }));
  const run = (args, payload) =>
    spawnSync(process.execPath, [GUARD, ...args], { input: JSON.stringify(payload), encoding: 'utf8', cwd: repo, env: { ...process.env, CLAUDE_PROJECT_DIR: '' } });

  const agy = run(['--harness', 'antigravity'], { tool_name: 'run_command', tool_input: { CommandLine: 'git push --force' }, cwd: repo });
  assert.equal(agy.status, 0);
  assert.equal(JSON.parse(agy.stdout).decision, 'deny');

  const claude = run([], { tool_name: 'Bash', tool_input: { command: 'git push --force' }, cwd: repo });
  assert.equal(JSON.parse(claude.stdout).hookSpecificOutput.permissionDecision, 'deny');

  const allowed = run(['--harness', 'antigravity'], { tool_name: 'run_command', tool_input: { CommandLine: 'ls' }, cwd: repo });
  assert.equal(allowed.stdout, '');
});

test('pi-subagent runner: argument parsing', () => {
  const { jobs, options } = parseArgs(['run', '--agent', 'spec-reviewer', '--task', 'review round 1', '--agent', 'standards-reviewer', '--task', 'x', '--concurrency', '2']);
  assert.deepEqual(jobs.map((j) => j.agent), ['spec-reviewer', 'standards-reviewer']);
  assert.equal(options.concurrency, 2);
  assert.throws(() => parseArgs(['run']), /at least one --agent/);
  assert.throws(() => parseArgs(['--agent', 'x']), /has no --task/);
  assert.throws(() => parseArgs(['--task', 'x']), /must follow an --agent/);
});

test('pi-subagent runner starts isolated pi processes with the right tools, prompt and agent identity', async (t) => {
  const dir = tmp(t, 'factory-fakepi-');
  const fake = path.join(dir, 'fake-pi.mjs');
  fs.writeFileSync(
    fake,
    `import fs from 'node:fs';
const args = process.argv.slice(2);
const systemFile = args[args.indexOf('--append-system-prompt') + 1];
const record = { args, agent: process.env.FACTORY_AGENT, system: fs.readFileSync(systemFile, 'utf8') };
fs.writeFileSync(${JSON.stringify(dir)} + '/' + process.env.FACTORY_AGENT + '.json', JSON.stringify(record));
console.log('done: ' + process.env.FACTORY_AGENT);
`
  );
  const previous = process.env.FACTORY_PI_BIN;
  process.env.FACTORY_PI_BIN = `"${process.execPath}" "${fake}"`;
  t.after(() => (previous === undefined ? delete process.env.FACTORY_PI_BIN : (process.env.FACTORY_PI_BIN = previous)));

  const results = await runJobs(
    [
      { agent: 'spec-reviewer', task: 'Review round 1 of .factory/runs/2026-11-20-x/' },
      { agent: 'slice-builder', task: 'Implement tickets/01-a.md' },
      { agent: 'no-such-agent', task: 'x' },
    ],
    { cwd: dir }
  );
  assert.deepEqual(results.map((r) => r.exit_code), [0, 0, 1]);
  assert.match(results[0].output, /done: spec-reviewer/);
  assert.match(results[2].error, /Unknown factory agent 'no-such-agent'/);

  const reviewer = JSON.parse(fs.readFileSync(path.join(dir, 'spec-reviewer.json'), 'utf8'));
  assert.equal(reviewer.agent, 'spec-reviewer');
  assert.ok(reviewer.args.includes('-p') && reviewer.args.includes('--no-session'));
  assert.equal(reviewer.args[reviewer.args.indexOf('--tools') + 1], 'read,grep,find,ls,bash,write');
  assert.match(reviewer.system, /You are `spec-reviewer`/);
  assert.match(reviewer.system, /## Your task[\s\S]*Review round 1 of \.factory\/runs\/2026-11-20-x\//);

  const builder = JSON.parse(fs.readFileSync(path.join(dir, 'slice-builder.json'), 'utf8'));
  assert.equal(builder.args[builder.args.indexOf('--tools') + 1], 'read,bash,edit,write,grep,find,ls');
});

test('next_action exposes the Pi runner command for spawn steps', (t) => {
  const repo = tmp(t, 'factory-pi-next-');
  execFileSync('git', ['init', '-q', '-b', 'master'], { cwd: repo });
  fs.mkdirSync(path.join(repo, '.factory'), { recursive: true });
  fs.writeFileSync(
    path.join(repo, '.factory', 'config.json'),
    JSON.stringify({ version: 2, base_branch: 'master', components: [{ name: 'root', path: '.', language: 'go', commands: { test: 'go test ./...' } }] })
  );
  const out = execFileSync(process.execPath, [path.join(SOURCE_ROOT, '.agents', 'skills', 'factory', 'scripts', 'factory-state.mjs'), 'init', 'x', '--prompt', 'p', '--skip-baseline', '--allow-dirty'], { cwd: repo, encoding: 'utf8' });
  const state = JSON.parse(out);
  assert.match(state.next_action.pi_runner, /pi-subagent\.mjs" run$/);
});
