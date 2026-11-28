// Pi coding agent: agents for its subagent extension, a /factory prompt template, the Guard as a
// tool_call extension, and sub-agents run by pi-subagent.mjs (Pi has none of its own).
import path from 'node:path';

import { defineHarness, relativePosix, yamlString } from './shared.mjs';

const READ = ['read', 'grep', 'find', 'ls'];
const WRITE = ['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls'];

/** Pi prompt template: `/factory <args>` hands the request to the factory skill. */
const PROMPT_TEMPLATE = `---
description: Run the AI Software Factory (triage, spec, TDD slices, review, PR)
argument-hint: "[setup | status | list | resume [run-id] | [--afk] [--quick] <problem or #issue>]"
---
Use the \`factory\` skill (/skill:factory) and follow its SKILL.md for this request: $@
`;

/**
 * Pi extension that runs the shared factory guard on every tool call. `guardRelPath` is the guard
 * script relative to the extension file, so one template serves the pi package (pi/extensions →
 * .agents/skills), project installs (.pi/extensions → .agents/skills) and global installs
 * (~/.pi/agent/extensions → ~/.pi/agent/skills).
 */
function guardExtension(guardRelPath) {
  return `// AI Software Factory guard for pi (generated; do not edit).
// Blocks force pushes, pushes to the base branch and --no-verify, and confines read-only reviewer
// sub-agents (FACTORY_AGENT, set by pi-subagent.mjs) to .factory/runs/*/reviews/.
// Inactive in repos without .factory/config.json.
const GUARD_URL = new URL(${JSON.stringify(guardRelPath)}, import.meta.url).href;

export default function factoryGuard(pi: any) {
  pi.on("tool_call", async (event: any, ctx: any) => {
    const { evaluate } = await import(GUARD_URL);
    const cwd = ctx?.cwd ?? process.cwd();
    const reason = evaluate(
      { tool_name: event?.toolName ?? event?.name, tool_input: event?.input ?? {}, cwd },
      { projectDir: cwd, harness: "pi" },
    );
    if (reason) return { block: true, reason };
  });
}
`;
}

export const pi = defineHarness({
  name: 'pi',
  vocabulary: { read: 'other', grep: 'other', find: 'other', ls: 'other', bash: 'shell', edit: 'edit', write: 'edit' },
  levels: { readonly: READ, report: [...READ, 'bash', 'write'], write: WRITE, orchestrating: WRITE },
  webTools: [], // Pi has no built-in web tools.
  hooked: false, // The extension sees every tool call.
  fields: { name: ['tool_name', 'toolName', 'name'], input: ['tool_input', 'input'], command: ['command'], file: ['path', 'file_path'] },

  deny(reason) {
    return { payload: { block: true, reason } };
  },

  renderAgent({ meta, body }) {
    const lines = [
      '---',
      `name: ${meta.name}`,
      `description: ${yamlString(meta.description)}`,
      `tools: ${this.tools(meta.access, { web: Boolean(meta.web) }).join(', ')}`,
    ];
    if (meta.pi?.model) lines.push(`model: ${meta.pi.model}`);
    lines.push('---', '');
    return [{ path: path.join('pi', 'agents', `${meta.name}.md`), text: `${lines.join('\n')}${body}` }];
  },

  generatedFiles() {
    return [
      { path: path.join('pi', 'prompts', 'factory.md'), text: PROMPT_TEMPLATE },
      { path: path.join('pi', 'extensions', 'factory-guard.ts'), text: guardExtension('../../.agents/skills/factory/scripts/factory-guard.mjs') },
    ];
  },

  install({ isGlobal, home, repoRoot, sourceRoot }) {
    const root = isGlobal ? path.join(home, '.pi', 'agent') : path.join(repoRoot, '.pi');
    // Project skills: Pi reads .agents/skills/ (shared with Antigravity). Global: ~/.pi/agent/skills/.
    const skill = isGlobal ? path.join(root, 'skills', 'factory') : path.join(repoRoot, '.agents', 'skills', 'factory');
    const agents = path.join(root, 'agents');
    const extensions = path.join(root, 'extensions');
    const guardRel = relativePosix(extensions, path.join(skill, 'scripts', 'factory-guard.mjs'));
    return {
      skill,
      trees: [
        { from: path.join(sourceRoot, 'pi', 'agents'), to: agents },
        { from: path.join(sourceRoot, 'pi', 'prompts'), to: path.join(root, 'prompts') },
      ],
      texts: [{ to: path.join(extensions, 'factory-guard.ts'), text: guardExtension(guardRel) }],
      result: { installedPiSkillPath: skill, installedPiAgentsPath: agents },
    };
  },

  settings() {
    return [];
  },
});
