#!/usr/bin/env node
// Guard for factory repos, shared by Claude Code (PreToolUse hook), Google Antigravity
// (PreToolUse hook in hooks.json, run with --harness antigravity) and Pi (factory-guard.ts
// extension, which imports evaluate()). Each harness's adapter turns its tool calls into actions
// (a shell command, a file edit) and formats the denial; the rules below only see actions. It blocks:
//  - force pushes, pushes to the base branch, and --no-verify (for every agent);
//  - file edits outside .factory/runs/*/reviews/ and git history changes by the read-only
//    reviewer agents (identified by the hook input's `agent_type` in Claude Code, or the
//    FACTORY_AGENT env var that pi-subagent.mjs sets for Pi sub-agents).
// It does nothing in repos without .factory/config.json, and allows anything it cannot parse.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readConfig } from './lib/config.mjs';
import { harnessNamed, parseFrontmatter } from './lib/harnesses/index.mjs';

const AGENTS_DIR = fileURLToPath(new URL('../agents/', import.meta.url));
let readOnlyAgents = null;

/** Agents whose declared `access` (in the skill's agents/*.md) is readonly or report. Read once, on first need. */
function isReadOnlyAgent(name) {
  if (!readOnlyAgents) {
    readOnlyAgents = new Set();
    const files = fs.existsSync(AGENTS_DIR) ? fs.readdirSync(AGENTS_DIR).filter((f) => f.endsWith('.md')) : [];
    for (const file of files) {
      const { meta } = parseFrontmatter(fs.readFileSync(path.join(AGENTS_DIR, file), 'utf8'));
      if (meta.access === 'readonly' || meta.access === 'report') readOnlyAgents.add(meta.name || file.slice(0, -3));
    }
  }
  return readOnlyAgents.has(name);
}

function findFactoryRoot(startDir) {
  let dir = path.resolve(startDir || '.');
  for (;;) {
    if (fs.existsSync(path.join(dir, '.factory', 'config.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** The Factory Config's base branch (its default included), or null when the config can't be read. */
function readBaseBranch(root) {
  try {
    return readConfig(root)?.base_branch || null;
  } catch {
    return null;
  }
}

/** Split a shell command into simple commands (on && || ; | and newlines), then into tokens. */
function simpleCommands(command) {
  return String(command)
    .split(/&&|\|\||;|\||\n/)
    .map((part) => part.trim().match(/"[^"]*"|'[^']*'|\S+/g) || [])
    .map((tokens) => tokens.map((t) => t.replace(/^["']|["']$/g, '')))
    .filter((tokens) => tokens.length > 0);
}

function gitSubcommand(tokens) {
  const gitIdx = tokens.findIndex((t) => t === 'git' || t.endsWith('/git') || t.endsWith('\\git.exe'));
  if (gitIdx < 0) return null;
  // Skip global options like -C <dir> or -c key=value.
  let i = gitIdx + 1;
  while (i < tokens.length && tokens[i].startsWith('-')) i += tokens[i] === '-C' || tokens[i] === '-c' ? 2 : 1;
  return { sub: tokens[i], args: tokens.slice(i + 1) };
}

/** Returns a denial reason, or null to allow. `harness` names the adapter whose payload `rawInput` is. */
export function evaluate(rawInput, { projectDir, harness = 'claude' } = {}) {
  const call = harnessNamed(harness).toolCall(rawInput);
  const agent = call.agent || null;
  const readOnly = Boolean(agent) && isReadOnlyAgent(agent);
  const isShell = call.action === 'shell';
  // Most calls need no rule at all: skip the filesystem walk for them.
  if (!readOnly && !(isShell && /\bgit\b/.test(call.command || ''))) return null;
  const root = findFactoryRoot(projectDir || call.cwd);
  if (!root) return null;

  if (isShell) {
    let baseBranch;
    for (const tokens of simpleCommands(call.command || '')) {
      const git = gitSubcommand(tokens);
      if (!git) continue;
      const { sub, args } = git;
      if (args.includes('--no-verify') && (sub === 'commit' || sub === 'push')) {
        return 'Factory guard: --no-verify skips the repository hooks; fix what the hook reports instead.';
      }
      if (sub === 'push') {
        if (args.some((a) => a === '--force' || a === '-f' || a.startsWith('--force-with-lease') || a.startsWith('--force-if-includes') || /^\+/.test(a))) {
          return 'Factory guard: force-pushing is not allowed from a factory run. Push new commits instead.';
        }
        if (baseBranch === undefined) baseBranch = readBaseBranch(root);
        if (baseBranch && args.some((a) => a === baseBranch || a.endsWith(`:${baseBranch}`) || a === `refs/heads/${baseBranch}`)) {
          return `Factory guard: pushing to the base branch '${baseBranch}' is not allowed; push the run branch and open a PR.`;
        }
      }
      if (readOnly && ['commit', 'push', 'reset', 'checkout', 'switch', 'stash', 'rebase', 'merge', 'cherry-pick', 'restore', 'clean', 'am', 'apply'].includes(sub)) {
        return `Factory guard: '${agent}' is a read-only reviewer and may not run 'git ${sub}'.`;
      }
    }
    return null;
  }

  if (call.action === 'edit') {
    const target = call.file || '';
    const resolved = path.resolve(call.cwd || root, target);
    const rel = path.relative(root, resolved).replace(/\\/g, '/');
    if (!/^\.factory\/runs\/[^/]+\/reviews\/[^/]+$/.test(rel)) {
      return `Factory guard: '${agent}' may only write its report under .factory/runs/<run-id>/reviews/, not '${rel}'.`;
    }
  }
  return null;
}

function main() {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    raw += chunk;
  });
  process.stdin.on('end', () => {
    let input;
    try {
      input = JSON.parse(raw);
    } catch {
      process.exit(0);
    }
    const harnessFlag = process.argv.indexOf('--harness');
    const harness = harnessNamed(harnessFlag >= 0 ? process.argv[harnessFlag + 1] : 'claude');
    const reason = evaluate(input, { projectDir: process.env.CLAUDE_PROJECT_DIR, harness: harness.name });
    if (reason) {
      const { payload, stderr } = harness.deny(reason);
      process.stdout.write(JSON.stringify(payload));
      if (stderr) process.stderr.write(stderr);
    }
    process.exit(0);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
