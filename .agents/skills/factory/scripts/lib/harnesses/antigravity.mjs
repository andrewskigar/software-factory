// Google Antigravity: subagents in .agents/agents/<name>/agent.md (antigravity.google/docs/subagents),
// the Guard as a PreToolUse hook in hooks.json (antigravity.google/docs/hooks).
import path from 'node:path';

import { defineHarness, relativePosix, toPosix, yamlString } from './shared.mjs';

const READ = ['view_file', 'list_dir', 'find_by_name', 'grep_search'];
const WRITE = [...READ, 'write_to_file', 'replace_file_content', 'multi_replace_file_content', 'run_command', 'manage_task'];

export const antigravity = defineHarness({
  name: 'antigravity',
  vocabulary: {
    view_file: 'other',
    list_dir: 'other',
    find_by_name: 'other',
    grep_search: 'other',
    search_web: 'other',
    read_url_content: 'other',
    manage_task: 'other',
    invoke_subagent: 'other',
    define_subagent: 'other',
    send_message: 'other',
    manage_subagents: 'other',
    write_to_file: 'edit',
    replace_file_content: 'edit',
    multi_replace_file_content: 'edit',
    run_command: 'shell',
  },
  levels: {
    readonly: READ,
    report: [...READ, 'write_to_file', 'run_command'],
    write: WRITE,
    orchestrating: [...WRITE, 'invoke_subagent', 'define_subagent', 'send_message', 'manage_subagents'],
  },
  webTools: ['search_web', 'read_url_content'],
  // The hook payload is only partly documented, so several spellings are accepted.
  fields: {
    name: ['tool_name', 'toolName', 'tool', 'name'],
    input: ['tool_input', 'toolInput', 'input', 'args', 'arguments', 'parameters'],
    command: ['CommandLine', 'commandLine', 'command', 'cmd'],
    file: ['TargetFile', 'targetFile', 'AbsolutePath', 'path', 'file_path'],
    cwd: ['Cwd', 'cwd'],
  },

  /** hooks.json entry running the Guard. */
  hooksEntry(guardCommand) {
    return {
      'factory-guard': {
        PreToolUse: [{ matcher: this.hookMatcher, hooks: [{ type: 'command', command: guardCommand, timeout: 10 }] }],
      },
    };
  },

  deny(reason) {
    return { payload: { decision: 'deny', reason }, stderr: `${reason}\n` };
  },

  renderAgent({ meta, body }) {
    const lines = [
      '---',
      `name: ${meta.name}`,
      `description: ${yamlString(meta.description)}`,
      'tools:',
      ...this.tools(meta.access, { web: Boolean(meta.web) }).map((t) => `  - ${t}`),
      'mainAgent: false',
      'subagent: true',
      `model: ${meta.antigravity?.model || 'inherit'}`,
      '---',
      '',
    ];
    return [{ path: path.join('.agents', 'agents', meta.name, 'agent.md'), text: `${lines.join('\n')}${body}` }];
  },

  generatedFiles() {
    return [];
  },

  install({ isGlobal, home, repoRoot, sourceRoot }) {
    const root = isGlobal ? path.join(home, '.gemini', 'config') : path.join(repoRoot, '.agents');
    const skill = path.join(root, 'skills', 'factory');
    const agents = path.join(root, 'agents');
    return {
      skill,
      trees: [{ from: path.join(sourceRoot, '.agents', 'agents'), to: agents }],
      texts: [],
      result: { installedSkillPath: skill, installedAntigravityAgentsPath: agents },
    };
  },

  /** hooks.json: run the Guard. Workspace hooks run from the workspace root, so a relative path stays portable. */
  settings({ isGlobal, home, repoRoot }, { skill }) {
    const root = isGlobal ? path.join(home, '.gemini', 'config') : path.join(repoRoot, '.agents');
    const guard = path.join(skill, 'scripts', 'factory-guard.mjs');
    const command = isGlobal
      ? `node "${toPosix(guard)}" --harness antigravity`
      : `node ${relativePosix(repoRoot, guard)} --harness antigravity`;
    return [{ to: path.join(root, 'hooks.json'), merge: (before) => ({ ...before, ...this.hooksEntry(command) }) }];
  },
});
