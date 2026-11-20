// Single-source build, installer (plan/backup/gitignore/settings), and the guard hook.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import { check as checkBuild, renderAll } from '../scripts/build.mjs';
import { installFactory, mergeClaudeSettings } from '../scripts/install-factory.mjs';
import { evaluate } from '../.agents/skills/factory/scripts/factory-guard.mjs';

const SOURCE_ROOT = path.resolve(import.meta.dirname, '..');
const AGENTS = [
  'interface-explorer',
  'pr-publisher',
  'security-reviewer',
  'slice-builder',
  'spec-architect',
  'spec-reviewer',
  'standards-reviewer',
  'triage-investigator',
];

function tmp(t, prefix = 'factory-inst-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeProject(t) {
  const dir = tmp(t);
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ scripts: { test: 'vitest run', lint: 'eslint .' }, devDependencies: { vitest: '^2', eslint: '^9' } })
  );
  return dir;
}

test('build: committed generated files match src/ (run `npm run build` if this fails)', () => {
  assert.deepEqual(checkBuild(), []);
});

test('build: every harness gets every agent, includes are expanded, and the plugin is complete', () => {
  const files = renderAll();
  for (const name of AGENTS) {
    for (const rel of [
      `.claude/agents/${name}.md`,
      `.agents/agents/${name}/agent.md`,
      `.agents/skills/factory/agents/${name}.md`,
      `plugin/agents/${name}.md`,
    ]) {
      const content = files.get(path.normalize(rel));
      assert.ok(content, `missing ${rel}`);
      assert.doesNotMatch(content, /\{\{/, `${rel} has an unexpanded include`);
    }
  }
  const slice = files.get(path.normalize('.claude/agents/slice-builder.md'));
  assert.match(slice, /^---\nname: slice-builder\n/);
  assert.match(slice, /Which rules win \(precedence\)/);
  assert.match(slice, /Rule of Three/);
  assert.match(slice, /Law of Demeter/);
  assert.match(slice, /Test change:\*\* not-required/);
  assert.ok(files.has(path.normalize('plugin/.claude-plugin/plugin.json')));
  assert.ok(files.has(path.normalize('plugin/skills/factory/SKILL.md')));
  assert.ok(files.has(path.normalize('plugin/skills/factory/scripts/factory-state.mjs')));
  assert.ok(files.has(path.normalize('plugin/skills/factory/references/precedence.md')));
  const hooks = JSON.parse(files.get(path.normalize('plugin/hooks/hooks.json')));
  assert.match(hooks.hooks.PreToolUse[0].hooks[0].command, /\$\{CLAUDE_PLUGIN_ROOT\}\/skills\/factory\/scripts\/factory-guard\.mjs/);
});

test('packs: version-gated PHP pack and split JS/TS packs ship with the skill', () => {
  const ref = (...p) => fs.readFileSync(path.join(SOURCE_ROOT, '.agents', 'skills', 'factory', 'references', ...p), 'utf8');
  const php = ref('languages', 'php.md');
  assert.match(php, /## Baseline \(PHP 8\.1\+\)/);
  assert.match(php, /## PHP 8\.4\+[\s\S]*Asymmetric visibility/i);
  assert.match(php, /level configured in `phpstan\.neon`/);
  assert.match(ref('languages', 'python.md'), /from typing import Final, final/);
  for (const f of ['javascript.md', 'typescript.md']) assert.ok(ref('languages', f));
  for (const f of ['laravel', 'symfony', 'django', 'fastapi', 'react', 'next', 'vue', 'cli']) {
    assert.ok(ref('frameworks', `${f}.md`), f);
  }
  assert.match(ref('seams.md'), /## backend[\s\S]*## frontend[\s\S]*## cli[\s\S]*## library/);
});

test('install: workspace install for both harnesses, config v2, gitignore and Claude settings', (t) => {
  const repo = makeProject(t);
  const result = installFactory({ sourceRoot: SOURCE_ROOT, targetDir: repo });

  assert.ok(fs.existsSync(path.join(repo, '.agents', 'skills', 'factory', 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(repo, '.claude', 'skills', 'factory', 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(repo, '.claude', 'skills', 'factory', 'scripts', 'lib', 'detect.mjs')));
  assert.equal(fs.existsSync(path.join(repo, '.claude', 'commands', 'factory.md')), false);
  for (const name of AGENTS) {
    assert.ok(fs.existsSync(path.join(repo, '.claude', 'agents', `${name}.md`)), name);
    assert.ok(fs.existsSync(path.join(repo, '.agents', 'agents', name, 'agent.md')), name);
  }

  assert.equal(result.config.version, 2);
  assert.match(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8'), /^\.factory\/runs\/$/m);

  const settings = JSON.parse(fs.readFileSync(path.join(repo, '.claude', 'settings.json'), 'utf8'));
  assert.ok(settings.permissions.allow.includes('Bash(node .claude/skills/factory/scripts/factory-state.mjs *)'));
  assert.ok(settings.permissions.allow.includes('Bash(npm test)'));
  assert.ok(settings.permissions.allow.includes('Bash(npx eslint *)'), 'scoped command prefix rule');
  assert.ok(!settings.permissions.allow.some((r) => /git push/.test(r)), 'push stays behind a prompt');
  assert.match(settings.hooks.PreToolUse[0].hooks[0].command, /CLAUDE_PROJECT_DIR.*factory-guard\.mjs/);
  const local = JSON.parse(fs.readFileSync(path.join(repo, '.claude', 'settings.local.json'), 'utf8'));
  assert.match(local.permissions.allow[0], /factory-state\.mjs" \*\)$/);
});

test('install: re-running is idempotent, existing differing files are backed up, user agents are untouched', (t) => {
  const repo = makeProject(t);
  installFactory({ sourceRoot: SOURCE_ROOT, targetDir: repo });
  const again = installFactory({ sourceRoot: SOURCE_ROOT, targetDir: repo });
  assert.deepEqual(again.plan, []);

  const sliceBuilder = path.join(repo, '.claude', 'agents', 'slice-builder.md');
  fs.writeFileSync(sliceBuilder, 'locally edited\n');
  const mine = path.join(repo, '.claude', 'agents', 'my-own-agent.md');
  fs.writeFileSync(mine, 'mine\n');
  const stale = path.join(repo, '.claude', 'skills', 'factory', 'references', 'reviewers.md');
  fs.writeFileSync(stale, 'old version file\n');

  const third = installFactory({ sourceRoot: SOURCE_ROOT, targetDir: repo, harness: 'claude' });
  const updated = third.plan.find((s) => s.path === sliceBuilder);
  assert.equal(updated.action, 'update');
  assert.equal(fs.readFileSync(updated.backup, 'utf8'), 'locally edited\n');
  assert.equal(fs.readFileSync(mine, 'utf8'), 'mine\n');
  const removed = third.plan.find((s) => s.path === stale);
  assert.equal(removed.action, 'remove');
  assert.equal(fs.existsSync(stale), false);
  assert.ok(fs.existsSync(removed.backup));
});

test('install: --dry-run writes nothing', (t) => {
  const repo = makeProject(t);
  const result = installFactory({ sourceRoot: SOURCE_ROOT, targetDir: repo, dryRun: true });
  assert.ok(result.plan.length > 0);
  assert.ok(result.plan.every((s) => s.action === 'create'));
  assert.deepEqual(fs.readdirSync(repo), ['package.json']);
});

test('install: --track-runs leaves .gitignore alone; --no-settings skips settings', (t) => {
  const repo = makeProject(t);
  installFactory({ sourceRoot: SOURCE_ROOT, targetDir: repo, trackRuns: true, settings: false, harness: 'claude' });
  assert.equal(fs.existsSync(path.join(repo, '.gitignore')), false);
  assert.equal(fs.existsSync(path.join(repo, '.claude', 'settings.json')), false);
  assert.equal(fs.existsSync(path.join(repo, '.agents')), false);
});

test('install: global install puts the skill in ~/.claude/skills with absolute settings paths', (t) => {
  const home = tmp(t, 'factory-home-');
  const result = installFactory({ sourceRoot: SOURCE_ROOT, global: true, homeDir: home, harness: 'claude' });
  assert.equal(result.installedClaudeSkillPath, path.join(home, '.claude', 'skills', 'factory'));
  assert.ok(fs.existsSync(path.join(home, '.claude', 'skills', 'factory', 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(home, '.claude', 'agents', 'security-reviewer.md')));
  const settings = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'));
  assert.ok(settings.hooks.PreToolUse[0].hooks[0].command.includes(path.join(home, '.claude').replace(/\\/g, '/')));
  assert.equal(result.config, null);
});

test('settings merge keeps user rules and hooks and never duplicates the guard', () => {
  const user = {
    model: 'opus',
    permissions: { allow: ['Bash(make *)'], deny: ['Bash(rm -rf *)'] },
    hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'my-hook' }] }] },
  };
  const once = mergeClaudeSettings(user, { allow: ['Bash(make *)', 'Bash(npm test)'], guardCommand: 'node factory-guard.mjs' });
  const twice = mergeClaudeSettings(once, { allow: ['Bash(npm test)'], guardCommand: 'node factory-guard.mjs' });
  assert.equal(twice.model, 'opus');
  assert.deepEqual(twice.permissions.allow, ['Bash(make *)', 'Bash(npm test)']);
  assert.deepEqual(twice.permissions.deny, ['Bash(rm -rf *)']);
  assert.equal(twice.hooks.PreToolUse.length, 2);
});

test('guard: blocks force pushes, base-branch pushes, --no-verify, and reviewer edits outside reviews/', (t) => {
  const repo = tmp(t, 'factory-guard-');
  fs.mkdirSync(path.join(repo, '.factory'));
  fs.writeFileSync(path.join(repo, '.factory', 'config.json'), JSON.stringify({ base_branch: 'main' }));
  const bash = (command, agent_type) => evaluate({ tool_name: 'Bash', tool_input: { command }, cwd: repo, agent_type });
  const edit = (file_path, agent_type) => evaluate({ tool_name: 'Write', tool_input: { file_path }, cwd: repo, agent_type });

  assert.match(bash('git push --force origin factory/x'), /force-pushing/);
  assert.match(bash('git push -f'), /force-pushing/);
  assert.match(bash('git push origin +factory/x'), /force-pushing/);
  assert.match(bash('git fetch && git push --force-with-lease'), /force-pushing/);
  assert.match(bash('git push origin main'), /base branch 'main'/);
  assert.match(bash('git push origin HEAD:main'), /base branch 'main'/);
  assert.match(bash('git commit -m x --no-verify'), /--no-verify/);
  assert.equal(bash('git push -u origin factory/main-fix'), null);
  assert.equal(bash('git commit -m "feat: x"', 'slice-builder'), null);
  assert.match(bash('git commit -m x', 'spec-reviewer'), /read-only reviewer/);
  assert.equal(bash('git diff abc...HEAD', 'spec-reviewer'), null);

  assert.match(edit(path.join(repo, 'src', 'app.js'), 'standards-reviewer'), /may only write its report/);
  assert.equal(edit(path.join(repo, '.factory', 'runs', 'r1', 'reviews', 'round-1-standards.md'), 'standards-reviewer'), null);
  assert.equal(edit(path.join(repo, 'src', 'app.js'), 'slice-builder'), null);
  assert.equal(edit(path.join(repo, 'src', 'app.js')), null, 'the main agent is not restricted');

  const plain = tmp(t, 'factory-plain-');
  assert.equal(evaluate({ tool_name: 'Bash', tool_input: { command: 'git push --force' }, cwd: plain }), null);
});
