// Claude Code: agents in .claude/agents (and the plugin), the Guard as a PreToolUse hook in
// settings.json or the plugin's hooks.json, and permission rules for the CLI and checks.
import path from 'node:path';

import { defineHarness, relativePosix, toPosix, yamlString } from './shared.mjs';

const READ = ['Read', 'Grep', 'Glob'];
const WRITE = ['Read', 'Write', 'Edit', 'MultiEdit', 'Bash', 'Grep', 'Glob'];
const GIT_ALLOW = ['status', 'diff', 'log', 'show', 'rev-parse', 'add', 'commit', 'branch', 'merge-base'].map(
  (sub) => `Bash(git ${sub} *)`
);

/** Permission rules for a configured command: the exact command, plus a prefix rule for {files}/{base_sha}. */
function commandRules(command) {
  if (!command || typeof command !== 'string') return [];
  const placeholder = command.search(/\{(files|base_sha)\}/);
  if (placeholder >= 0) {
    const prefix = command.slice(0, placeholder).trim();
    return prefix ? [`Bash(${prefix} *)`] : [];
  }
  return [`Bash(${command})`];
}

/**
 * Merge factory permissions and the guard hook into a Claude settings object without removing
 * anything the user has. Returns the merged object.
 */
export function mergeClaudeSettings(settings, { allow = [], guardCommand }) {
  const merged = { ...settings };
  merged.permissions = { ...(settings.permissions || {}) };
  const existingAllow = merged.permissions.allow || [];
  merged.permissions.allow = [...existingAllow, ...allow.filter((rule) => !existingAllow.includes(rule))];

  if (guardCommand) {
    merged.hooks = { ...(settings.hooks || {}) };
    const preToolUse = [...(merged.hooks.PreToolUse || [])];
    const present = preToolUse.some((entry) => (entry.hooks || []).some((h) => String(h.command || '').includes('factory-guard.mjs')));
    if (!present) preToolUse.push(claude.hookEntry(guardCommand));
    merged.hooks.PreToolUse = preToolUse;
  }
  return merged;
}

export const claude = defineHarness({
  name: 'claude',
  vocabulary: {
    Read: 'other',
    Grep: 'other',
    Glob: 'other',
    WebFetch: 'other',
    WebSearch: 'other',
    Bash: 'shell',
    Write: 'edit',
    Edit: 'edit',
    MultiEdit: 'edit',
    NotebookEdit: 'edit',
  },
  // Claude Code sub-agents cannot start sub-agents of their own, so orchestrating is write.
  levels: { readonly: READ, report: ['Read', 'Write', 'Bash', 'Grep', 'Glob'], write: WRITE, orchestrating: WRITE },
  webTools: ['WebFetch', 'WebSearch'],
  fields: { name: ['tool_name'], input: ['tool_input'], command: ['command'], file: ['file_path', 'notebook_path'] },

  /** The PreToolUse entry running the Guard (settings.json and the plugin's hooks.json). */
  hookEntry(guardCommand) {
    return { matcher: this.hookMatcher, hooks: [{ type: 'command', command: guardCommand }] };
  },

  deny(reason) {
    return {
      payload: { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } },
    };
  },

  renderAgent({ meta, body }) {
    const lines = [
      '---',
      `name: ${meta.name}`,
      `description: ${yamlString(meta.description)}`,
      `tools: ${this.tools(meta.access, { web: Boolean(meta.web) }).join(', ')}`,
    ];
    if (meta.claude?.model) lines.push(`model: ${meta.claude.model}`);
    lines.push('---', '');
    const text = `${lines.join('\n')}${body}`;
    return [
      { path: path.join('.claude', 'agents', `${meta.name}.md`), text },
      { path: path.join('plugin', 'agents', `${meta.name}.md`), text },
    ];
  },

  generatedFiles() {
    const hooks = { hooks: { PreToolUse: [this.hookEntry('node "${CLAUDE_PLUGIN_ROOT}/skills/factory/scripts/factory-guard.mjs"')] } };
    return [{ path: path.join('plugin', 'hooks', 'hooks.json'), text: JSON.stringify(hooks, null, 2) + '\n' }];
  },

  install({ isGlobal, home, repoRoot, sourceRoot }) {
    const root = isGlobal ? path.join(home, '.claude') : path.join(repoRoot, '.claude');
    const skill = path.join(root, 'skills', 'factory');
    const agents = path.join(root, 'agents');
    return {
      skill,
      // Not owned: the user's own agents in .claude/agents/ are left alone.
      trees: [{ from: path.join(sourceRoot, '.claude', 'agents'), to: agents }],
      texts: [],
      result: { installedClaudeSkillPath: skill, installedClaudeAgentsPath: agents },
    };
  },

  /** settings.json: allow the CLI, safe git commands and the configured checks; run the Guard. */
  settings({ isGlobal, home, repoRoot }, { skill, config }) {
    const root = isGlobal ? path.join(home, '.claude') : path.join(repoRoot, '.claude');
    const cli = path.join(skill, 'scripts', 'factory-state.mjs');
    const guard = path.join(skill, 'scripts', 'factory-guard.mjs');
    const merge = (file, patch) => ({ to: path.join(root, file), merge: (before) => mergeClaudeSettings(before, patch) });
    if (isGlobal) {
      return [
        merge('settings.json', {
          allow: [`Bash(node "${toPosix(cli)}" *)`, `Bash(node ${toPosix(cli)} *)`, ...GIT_ALLOW],
          guardCommand: `node "${toPosix(guard)}"`,
        }),
      ];
    }
    const commandAllow = (config?.components || []).flatMap((c) => [
      ...Object.values(c.commands || {}).flatMap(commandRules),
      ...Object.values(c.scoped_commands || {}).flatMap(commandRules),
    ]);
    return [
      merge('settings.json', {
        // The same relative command the state engine writes into each Next Action.
        allow: [`Bash(node ${relativePosix(repoRoot, cli)} *)`, ...GIT_ALLOW, ...new Set(commandAllow)],
        guardCommand: `node "\${CLAUDE_PROJECT_DIR}/${relativePosix(repoRoot, guard)}"`,
      }),
      // The skill's absolute path is machine-specific, so it goes in the untracked local settings.
      merge('settings.local.json', { allow: [`Bash(node "${toPosix(cli)}" *)`] }),
    ];
  },
});
