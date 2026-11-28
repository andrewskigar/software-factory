// The Harness seam: one adapter each for Claude Code, Antigravity and Pi. The same contract runs
// against every adapter, so a new harness or a new tool name is checked the moment it is added.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { renderAll } from '../scripts/build.mjs';
import { installFactory } from '../scripts/install-factory.mjs';
import { evaluate } from '../.agents/skills/factory/scripts/factory-guard.mjs';
import { ACCESS_LEVELS, HARNESSES, harnessNamed, parseFrontmatter } from '../.agents/skills/factory/scripts/lib/harnesses/index.mjs';
import { tmpDir } from './support.mjs';

const SOURCE_ROOT = path.resolve(import.meta.dirname, '..');

// How each harness spells a tool call's command and file in its own payload.
const NATIVE = {
  claude: { command: 'command', file: 'file_path' },
  antigravity: { command: 'CommandLine', file: 'TargetFile' },
  pi: { command: 'command', file: 'path' },
};
const call = (harness, tool, field, value, extra = {}) => ({ tool_name: tool, tool_input: { [NATIVE[harness][field]]: value }, ...extra });

function guardedRepo(t) {
  const repo = tmpDir(t, 'factory-adapter-');
  fs.mkdirSync(path.join(repo, '.factory'));
  fs.writeFileSync(path.join(repo, '.factory', 'config.json'), JSON.stringify({ version: 2, base_branch: 'main', components: [] }));
  return repo;
}

test('there is one adapter per harness, each with a fixture for its tool-call payload', () => {
  assert.deepEqual(HARNESSES.map((h) => h.name), ['claude', 'antigravity', 'pi']);
  assert.deepEqual(Object.keys(NATIVE), HARNESSES.map((h) => h.name));
  assert.throws(() => harnessNamed('cursor'), /Unknown harness 'cursor'/);
});

for (const harness of HARNESSES) {
  const { name } = harness;
  const toolsOf = (action) => Object.entries(harness.vocabulary).filter(([, a]) => a === action).map(([tool]) => tool);

  test(`${name}: every tool an Access Level grants, with or without Web Access, is in its vocabulary`, () => {
    for (const access of ACCESS_LEVELS) {
      for (const web of [false, true]) {
        const tools = harness.tools(access, { web });
        assert.ok(tools.length > 0, `${access} grants tools`);
        for (const tool of tools) assert.ok(tool in harness.vocabulary, `${access}${web ? ' + web' : ''}: '${tool}' is not in the vocabulary`);
      }
    }
    assert.throws(() => harness.tools('admin'), /Unknown access level 'admin'/);
  });

  test(`${name}: only write levels edit files, and Web Access is the only way to web tools`, () => {
    const edits = new Set(toolsOf('edit'));
    assert.ok(!harness.tools('readonly').some((tool) => edits.has(tool) || harness.vocabulary[tool] === 'shell'), 'readonly cannot edit or run commands');
    assert.ok(harness.tools('write').some((tool) => edits.has(tool)), 'write can edit');
    for (const access of ACCESS_LEVELS) {
      assert.ok(!harness.tools(access).some((tool) => harness.webTools.includes(tool)), `${access} has no web tools by itself`);
      for (const tool of harness.webTools) assert.ok(harness.tools(access, { web: true }).includes(tool), `${access} + web gets ${tool}`);
    }
  });

  test(`${name}: the guard hook sees every shell and edit tool, and nothing else`, () => {
    if (harness.hookMatcher === null) return; // The Pi extension sees every tool call.
    const matcher = new RegExp(`^(?:${harness.hookMatcher})$`);
    for (const tool of [...toolsOf('shell'), ...toolsOf('edit')]) assert.match(tool, matcher);
    for (const tool of toolsOf('other')) assert.doesNotMatch(tool, matcher);
  });

  test(`${name}: its own tool calls become Guard actions`, () => {
    for (const tool of toolsOf('shell')) {
      assert.deepEqual(
        (({ action, command }) => ({ action, command }))(harness.toolCall(call(name, tool, 'command', 'git status'))),
        { action: 'shell', command: 'git status' }
      );
    }
    for (const tool of toolsOf('edit')) {
      assert.deepEqual(
        (({ action, file }) => ({ action, file }))(harness.toolCall(call(name, tool, 'file', 'src/x.ts'))),
        { action: 'edit', file: 'src/x.ts' }
      );
    }
  });

  test(`${name}: the Guard denies through this harness, in its deny format`, (t) => {
    const repo = guardedRepo(t);
    const [shell] = toolsOf('shell');
    const [edit] = toolsOf('edit');
    const reason = evaluate(call(name, shell, 'command', 'git push --force', { cwd: repo }), { harness: name });
    assert.match(reason, /force-pushing/);
    assert.match(
      evaluate(call(name, edit, 'file', 'src/x.ts', { cwd: repo, agent_type: 'spec-reviewer' }), { harness: name }),
      /may only write its report/
    );
    assert.equal(evaluate(call(name, shell, 'command', 'npm test', { cwd: repo }), { harness: name }), null);

    const { payload } = harness.deny(reason);
    const expected = {
      claude: (p) => p.hookSpecificOutput.permissionDecision === 'deny' && p.hookSpecificOutput.permissionDecisionReason === reason,
      antigravity: (p) => p.decision === 'deny' && p.reason === reason,
      pi: (p) => p.block === true && p.reason === reason,
    };
    assert.ok(expected[name](payload), JSON.stringify(payload));
  });
}

test('Claude agents get their tools from their Access Level, and only triage has Web Access', () => {
  const files = renderAll();
  const tools = (harness, file) => {
    const meta = parseFrontmatter(files.get(path.normalize(file))).meta;
    return Array.isArray(meta.tools) ? meta.tools : String(meta.tools || '');
  };
  assert.equal(tools('claude', '.claude/agents/pr-publisher.md'), tools('claude', '.claude/agents/slice-builder.md'));
  assert.equal(tools('claude', '.claude/agents/pr-publisher.md'), harnessNamed('claude').tools('write').join(', '));
  assert.equal(tools('claude', '.claude/agents/interface-explorer.md'), 'Read, Grep, Glob');
  assert.match(tools('claude', '.claude/agents/triage-investigator.md'), /WebFetch, WebSearch$/);
  assert.doesNotMatch(tools('claude', '.claude/agents/spec-reviewer.md'), /Web/);

  const agy = (agent) => files.get(path.normalize(`.agents/agents/${agent}/agent.md`));
  assert.match(agy('triage-investigator'), /- search_web\n/);
  assert.doesNotMatch(agy('spec-reviewer'), /search_web|read_url_content/);
});

test('the CLI command in a Next Action matches the permission rule the Claude installer writes', (t) => {
  const repo = tmpDir(t, 'factory-cli-rule-');
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ scripts: { test: 'node -e 0' } }));
  installFactory({ sourceRoot: SOURCE_ROOT, targetDir: repo, harness: 'claude' });
  const settings = JSON.parse(fs.readFileSync(path.join(repo, '.claude', 'settings.json'), 'utf8'));
  const prefixes = settings.permissions.allow.map((rule) => rule.match(/^Bash\((.+) \*\)$/)?.[1]).filter(Boolean);

  const cli = path.join(repo, '.claude', 'skills', 'factory', 'scripts', 'factory-state.mjs');
  const run = JSON.parse(execFileSync(process.execPath, [cli, 'init', 'x', '--prompt', 'p', '--afk'], { cwd: repo, encoding: 'utf8' }));
  fs.writeFileSync(path.join(repo, '.factory', 'runs', run.run_id, '01-brief.md'), '# brief\n');
  const status = JSON.parse(execFileSync(process.execPath, [cli, 'status', run.run_id], { cwd: repo, encoding: 'utf8' }));

  assert.equal(status.next_action.action, 'ADVANCE_STAGE');
  assert.ok(
    prefixes.some((prefix) => status.next_action.command.startsWith(`${prefix} `)),
    `'${status.next_action.command}' is not allowed by any of: ${prefixes.join(' | ')}`
  );
});
