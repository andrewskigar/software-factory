#!/usr/bin/env node
// Generates every harness-specific copy of the agent prompts from one source (src/agents/*.md):
// Claude Code (.claude/agents, plugin/), Google Antigravity (.agents/agents), Pi (pi/), and the
// plain prompt copies inside the skill (.agents/skills/factory/agents) that any harness can use;
// plus the Claude Code plugin bundle. Run `npm run build`; `npm run build:check` fails when the
// committed output is stale (CI and the test suite run it).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACCESS_LEVELS,
  PI_PROMPT_TEMPLATE,
  piGuardExtension,
  toolsFor,
} from '../.agents/skills/factory/scripts/lib/harness.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_AGENTS = path.join(REPO_ROOT, 'src', 'agents');
const SRC_SHARED = path.join(REPO_ROOT, 'src', 'shared');
const SKILL_REL = path.join('.agents', 'skills', 'factory');

/** Every path the build owns; anything else in the repo is hand-written. */
export const GENERATED_ROOTS = [
  path.join(SKILL_REL, 'agents'),
  path.join(SKILL_REL, 'references', 'precedence.md'),
  path.join('.claude', 'agents'),
  path.join('.agents', 'agents'),
  'plugin',
  'pi',
];

const GUARD_MATCHER = 'Bash|Write|Edit|MultiEdit|NotebookEdit';

function readLf(filePath) {
  return fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
}

export function parseAgentSource(filePath) {
  const raw = readLf(filePath);
  const match = raw.match(/^<!-- agent\n([\s\S]*?)\n-->\n/);
  if (!match) throw new Error(`${filePath}: missing '<!-- agent {json} -->' header`);
  const meta = JSON.parse(match[1]);
  if (!ACCESS_LEVELS.includes(meta.access)) {
    throw new Error(`${filePath}: "access" must be one of ${ACCESS_LEVELS.join(', ')}`);
  }
  let body = raw.slice(match[0].length);
  body = body.replace(/\{\{include ([\w-]+)\}\}/g, (_m, name) => {
    const snippet = path.join(SRC_SHARED, `${name}.md`);
    if (!fs.existsSync(snippet)) throw new Error(`${filePath}: unknown include '${name}'`);
    return readLf(snippet).trimEnd();
  });
  if (/\{\{/.test(body)) throw new Error(`${filePath}: unresolved template marker`);
  return { meta, body: body.trimEnd() + '\n' };
}

const yamlString = (value) => JSON.stringify(String(value));

function claudeAgent({ meta, body }) {
  const lines = ['---', `name: ${meta.name}`, `description: ${yamlString(meta.description)}`];
  if (meta.claude?.tools) lines.push(`tools: ${meta.claude.tools}`);
  if (meta.claude?.model) lines.push(`model: ${meta.claude.model}`);
  lines.push('---', '');
  return `${lines.join('\n')}${body}`;
}

/** Antigravity subagent file (antigravity.google/docs/subagents), documented fields only. */
function antigravityAgent({ meta, body }) {
  const lines = [
    '---',
    `name: ${meta.name}`,
    `description: ${yamlString(meta.description)}`,
    'tools:',
    ...toolsFor('antigravity', meta.access).map((t) => `  - ${t}`),
    'mainAgent: false',
    'subagent: true',
    `model: ${meta.antigravity?.model || 'inherit'}`,
    '---',
    '',
  ];
  return `${lines.join('\n')}${body}`;
}

/** Agent file for Pi's subagent extension (~/.pi/agent/agents/ or .pi/agents/). */
function piAgent({ meta, body }) {
  const lines = [
    '---',
    `name: ${meta.name}`,
    `description: ${yamlString(meta.description)}`,
    `tools: ${toolsFor('pi', meta.access).join(', ')}`,
  ];
  if (meta.pi?.model) lines.push(`model: ${meta.pi.model}`);
  lines.push('---', '');
  return `${lines.join('\n')}${body}`;
}

/** Plain prompt copy inside the skill: the fallback prompt for any harness and the Pi runner's source. */
function skillPrompt({ meta, body }) {
  const lines = ['---', `name: ${meta.name}`, `description: ${yamlString(meta.description)}`, `access: ${meta.access}`];
  if (meta.pi?.model) lines.push(`pi-model: ${meta.pi.model}`);
  lines.push('---', '');
  return `${lines.join('\n')}\n${body}`;
}

function copyTree(src, dest, files) {
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) copyTree(from, to, files);
    else files.set(to, readLf(from));
  }
}

/** Compute every generated file as a Map<repo-relative path, content>. */
export function renderAll() {
  const files = new Map();
  const sources = fs
    .readdirSync(SRC_AGENTS)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => parseAgentSource(path.join(SRC_AGENTS, f)));

  files.set(path.join(SKILL_REL, 'references', 'precedence.md'), readLf(path.join(SRC_SHARED, 'precedence.md')));
  for (const agent of sources) {
    const name = agent.meta.name;
    files.set(path.join(SKILL_REL, 'agents', `${name}.md`), skillPrompt(agent));
    files.set(path.join('.claude', 'agents', `${name}.md`), claudeAgent(agent));
    files.set(path.join('.agents', 'agents', name, 'agent.md'), antigravityAgent(agent));
    files.set(path.join('plugin', 'agents', `${name}.md`), claudeAgent(agent));
    files.set(path.join('pi', 'agents', `${name}.md`), piAgent(agent));
  }
  files.set(path.join('pi', 'prompts', 'factory.md'), PI_PROMPT_TEMPLATE);
  files.set(
    path.join('pi', 'extensions', 'factory-guard.ts'),
    piGuardExtension('../../.agents/skills/factory/scripts/factory-guard.mjs')
  );

  // Plugin skill = the hand-written skill bundle plus the generated files inside it.
  const skillFiles = new Map();
  copyTree(path.join(REPO_ROOT, SKILL_REL), path.join('plugin', 'skills', 'factory'), skillFiles);
  for (const [rel, content] of skillFiles) {
    const inner = path.relative(path.join('plugin', 'skills', 'factory'), rel);
    const isGenerated = GENERATED_ROOTS.some((g) => path.join(SKILL_REL, inner) === g || path.join(SKILL_REL, inner).startsWith(g + path.sep));
    if (!isGenerated) files.set(rel, content);
  }
  for (const [rel, content] of files) {
    if (rel.startsWith(SKILL_REL + path.sep)) {
      files.set(path.join('plugin', 'skills', 'factory', path.relative(SKILL_REL, rel)), content);
    }
  }

  const pkg = JSON.parse(readLf(path.join(REPO_ROOT, 'package.json')));
  files.set(
    path.join('plugin', '.claude-plugin', 'plugin.json'),
    JSON.stringify(
      {
        name: 'software-factory',
        version: pkg.version,
        description: pkg.description,
        license: pkg.license,
        keywords: ['tdd', 'sdlc', 'subagents', 'code-review', 'php', 'python', 'go', 'typescript'],
      },
      null,
      2
    ) + '\n'
  );
  files.set(
    path.join('plugin', 'hooks', 'hooks.json'),
    JSON.stringify(
      {
        hooks: {
          PreToolUse: [
            {
              matcher: GUARD_MATCHER,
              hooks: [
                {
                  type: 'command',
                  command: 'node "${CLAUDE_PLUGIN_ROOT}/skills/factory/scripts/factory-guard.mjs"',
                },
              ],
            },
          ],
        },
      },
      null,
      2
    ) + '\n'
  );
  return files;
}

function listGenerated(root) {
  const found = [];
  for (const rel of GENERATED_ROOTS) {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) continue;
    if (fs.statSync(abs).isFile()) {
      found.push(rel);
      continue;
    }
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(p);
        else found.push(path.relative(root, p));
      }
    };
    walk(abs);
  }
  return found;
}

/** Write generated files into root, removing stale generated files. */
export function build(root = REPO_ROOT) {
  const files = renderAll();
  for (const rel of listGenerated(root)) {
    if (!files.has(rel)) fs.rmSync(path.join(root, rel));
  }
  for (const [rel, content] of files) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const current = fs.existsSync(abs) ? readLf(abs) : null;
    if (current !== content) fs.writeFileSync(abs, content, 'utf8');
  }
  return files;
}

/** List of problems (stale, missing, or extra generated files); empty when up to date. */
export function check(root = REPO_ROOT) {
  const files = renderAll();
  const problems = [];
  for (const [rel, content] of files) {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) problems.push(`missing: ${rel}`);
    else if (readLf(abs) !== content) problems.push(`stale: ${rel}`);
  }
  for (const rel of listGenerated(root)) {
    if (!files.has(rel)) problems.push(`extra: ${rel}`);
  }
  return problems;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  if (process.argv.includes('--check')) {
    const problems = check();
    if (problems.length > 0) {
      console.error(`Generated files are out of date (run 'npm run build'):\n  ${problems.join('\n  ')}`);
      process.exit(1);
    }
    console.log('Generated files are up to date.');
  } else {
    const files = build();
    console.log(`Generated ${files.size} files.`);
  }
}
