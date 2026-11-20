#!/usr/bin/env node
// Installs the factory skill + sub-agents into a project (or globally) for Claude Code, Google
// Antigravity and/or Pi. Existing files that differ are backed up (<file>.bak-<timestamp>) before
// being replaced; --dry-run prints the plan without touching anything.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setupFactory } from '../.agents/skills/factory/scripts/factory-state.mjs';
import { antigravityHooks, piGuardExtension } from '../.agents/skills/factory/scripts/lib/harness.mjs';

const SOURCE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GUARD_MATCHER = 'Bash|Write|Edit|MultiEdit|NotebookEdit';
const GIT_ALLOW = ['status', 'diff', 'log', 'show', 'rev-parse', 'add', 'commit', 'branch', 'merge-base'].map(
  (sub) => `Bash(git ${sub} *)`
);

const toPosix = (p) => p.replace(/\\/g, '/');

function listFiles(dir) {
  const out = [];
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else out.push(path.relative(dir, p));
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out;
}

function readNormalized(filePath) {
  return fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
}

/**
 * Plan copying srcDir's files into destDir. With `owned`, files in destDir that the source no
 * longer has are removed (backed up first): the folder belongs to the factory.
 */
function planTree(srcDir, destDir, { owned = false } = {}) {
  const steps = [];
  const srcFiles = listFiles(srcDir);
  for (const rel of srcFiles) {
    const from = path.join(srcDir, rel);
    const to = path.join(destDir, rel);
    if (!fs.existsSync(to)) steps.push({ action: 'create', from, to });
    else if (readNormalized(from) !== readNormalized(to)) steps.push({ action: 'update', from, to });
    else steps.push({ action: 'unchanged', from, to });
  }
  if (owned) {
    const keep = new Set(srcFiles.map((f) => path.normalize(f)));
    for (const rel of listFiles(destDir)) {
      if (!keep.has(path.normalize(rel)) && !/\.bak-\d+/.test(rel)) steps.push({ action: 'remove', to: path.join(destDir, rel) });
    }
  }
  return steps;
}

function applySteps(steps, stamp) {
  for (const step of steps) {
    if (step.action === 'unchanged') continue;
    if ((step.action === 'update' || step.action === 'remove') && fs.existsSync(step.to)) {
      step.backup = `${step.to}.bak-${stamp}`;
      fs.copyFileSync(step.to, step.backup);
    }
    if (step.action === 'remove') {
      fs.rmSync(step.to);
      continue;
    }
    fs.mkdirSync(path.dirname(step.to), { recursive: true });
    if (step.text !== undefined) fs.writeFileSync(step.to, step.text, 'utf8');
    else fs.copyFileSync(step.from, step.to);
  }
}

function readJsonFile(filePath) {
  if (!fs.existsSync(filePath)) return {};
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    throw new Error(`${filePath} is not valid JSON; fix or remove it, or pass --no-settings.`);
  }
}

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
    if (!present) {
      preToolUse.push({ matcher: GUARD_MATCHER, hooks: [{ type: 'command', command: guardCommand }] });
    }
    merged.hooks.PreToolUse = preToolUse;
  }
  return merged;
}

function planSettings(filePath, patch) {
  const before = readJsonFile(filePath);
  const after = mergeClaudeSettings(before, patch);
  const changed = JSON.stringify(before) !== JSON.stringify(after);
  return { action: changed ? (fs.existsSync(filePath) ? 'update' : 'create') : 'unchanged', to: filePath, json: after };
}

function planGitignore(repoRoot, trackRuns) {
  if (trackRuns) return null;
  const file = path.join(repoRoot, '.gitignore');
  const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (/^\/?\.factory\/runs\/?\s*$/m.test(current)) return { action: 'unchanged', to: file };
  const next = `${current}${current && !current.endsWith('\n') ? '\n' : ''}# AI Software Factory run state (per-developer)\n.factory/runs/\n`;
  return { action: current ? 'update' : 'create', to: file, text: next };
}

/** Plan writing generated text to a file. */
function planText(to, text) {
  if (!fs.existsSync(to)) return { action: 'create', to, text };
  return readNormalized(to) === text ? { action: 'unchanged', to } : { action: 'update', to, text };
}

/** Plan merging the factory guard into an Antigravity hooks.json without touching other hooks. */
function planAntigravityHooks(filePath, guardCommand) {
  const before = readJsonFile(filePath);
  const after = { ...before, ...antigravityHooks(guardCommand) };
  const changed = JSON.stringify(before) !== JSON.stringify(after);
  return { action: changed ? (fs.existsSync(filePath) ? 'update' : 'create') : 'unchanged', to: filePath, json: after };
}

export const HARNESSES = ['claude', 'antigravity', 'pi'];

/** "all" | "claude" | "claude,pi" … → Set of harness names. */
export function parseHarnesses(value) {
  const raw = String(value || 'all').toLowerCase();
  const names = raw === 'all' ? HARNESSES : raw.split(',').map((h) => h.trim()).filter(Boolean);
  const unknown = names.filter((h) => !HARNESSES.includes(h));
  if (unknown.length > 0 || names.length === 0) {
    throw new Error(`Unknown --harness '${value}' (use all, or a comma list of ${HARNESSES.join(', ')}).`);
  }
  return new Set(names);
}

/**
 * Install (or preview with dryRun) the factory into a target repo, or globally, for Claude Code,
 * Google Antigravity and/or Pi.
 */
export function installFactory(options = {}) {
  const sourceRoot = path.resolve(options.sourceRoot || SOURCE_ROOT);
  const src = {
    skill: path.join(sourceRoot, '.agents', 'skills', 'factory'),
    claudeAgents: path.join(sourceRoot, '.claude', 'agents'),
    agyAgents: path.join(sourceRoot, '.agents', 'agents'),
    piAgents: path.join(sourceRoot, 'pi', 'agents'),
    piPrompts: path.join(sourceRoot, 'pi', 'prompts'),
  };
  if (!fs.existsSync(src.skill)) throw new Error(`Source skill directory not found at ${src.skill}`);

  const harnesses = parseHarnesses(options.harness);
  const isGlobal = Boolean(options.global);
  const dryRun = Boolean(options.dryRun);
  const home = options.homeDir || os.homedir();
  const repoRoot = isGlobal ? null : path.resolve(options.targetDir || process.cwd());

  const result = {
    mode: isGlobal ? 'global' : 'workspace',
    harness: [...harnesses].join(','),
    dryRun,
    targetRepoRoot: repoRoot,
  };
  const steps = [];
  const skillDests = new Set();
  const addSkill = (dest) => {
    if (skillDests.has(dest)) return;
    skillDests.add(dest);
    steps.push(...planTree(src.skill, dest, { owned: true }));
  };

  // Where each harness reads skills, agents, prompts and hooks.
  const claudeRoot = isGlobal ? options.claudeGlobalDir || path.join(home, '.claude') : path.join(repoRoot, '.claude');
  const agyRoot = isGlobal
    ? options.globalDir
      ? path.resolve(options.globalDir, '..')
      : path.join(home, '.gemini', 'config')
    : path.join(repoRoot, '.agents');
  const piRoot = isGlobal ? path.join(home, '.pi', 'agent') : path.join(repoRoot, '.pi');

  if (harnesses.has('antigravity')) {
    result.installedSkillPath = path.join(agyRoot, 'skills', 'factory');
    result.installedAntigravityAgentsPath = options.antigravityAgentsDir || path.join(agyRoot, 'agents');
    addSkill(result.installedSkillPath);
    steps.push(...planTree(src.agyAgents, result.installedAntigravityAgentsPath));
  }

  if (harnesses.has('claude')) {
    result.installedClaudeSkillPath = path.join(claudeRoot, 'skills', 'factory');
    result.installedClaudeAgentsPath = path.join(claudeRoot, 'agents');
    addSkill(result.installedClaudeSkillPath);
    // Not owned: the user's own agents in .claude/agents/ are left alone.
    steps.push(...planTree(src.claudeAgents, result.installedClaudeAgentsPath));
  }

  if (harnesses.has('pi')) {
    // Project skills: Pi reads .agents/skills/ (shared with Antigravity). Global: ~/.pi/agent/skills/.
    result.installedPiSkillPath = isGlobal
      ? path.join(piRoot, 'skills', 'factory')
      : path.join(repoRoot, '.agents', 'skills', 'factory');
    result.installedPiAgentsPath = path.join(piRoot, 'agents');
    addSkill(result.installedPiSkillPath);
    steps.push(...planTree(src.piAgents, result.installedPiAgentsPath));
    steps.push(...planTree(src.piPrompts, path.join(piRoot, 'prompts')));
    const guardRel = toPosix(
      path.relative(path.join(piRoot, 'extensions'), path.join(result.installedPiSkillPath, 'scripts', 'factory-guard.mjs'))
    );
    steps.push(planText(path.join(piRoot, 'extensions', 'factory-guard.ts'), piGuardExtension(guardRel)));
  }

  const stamp = Date.now();
  if (!dryRun) applySteps(steps, stamp);

  // Config first, so settings can allow-list the detected commands.
  let config = null;
  if (!isGlobal && (options.initConfig ?? true)) {
    if (dryRun) result.configWouldBeWritten = path.join(repoRoot, '.factory', 'config.json');
    else config = setupFactory(repoRoot, options.configOptions || {});
  }

  const extra = [];
  if (!isGlobal) {
    const ignore = planGitignore(repoRoot, Boolean(options.trackRuns));
    if (ignore) extra.push(ignore);
  }

  const withSettings = options.settings ?? true;
  if (harnesses.has('claude') && withSettings) {
    const commandAllow = (config?.components || []).flatMap((c) => [
      ...Object.values(c.commands || {}).flatMap(commandRules),
      ...Object.values(c.scoped_commands || {}).flatMap(commandRules),
    ]);
    if (isGlobal) {
      const cli = toPosix(path.join(result.installedClaudeSkillPath, 'scripts', 'factory-state.mjs'));
      const guard = toPosix(path.join(result.installedClaudeSkillPath, 'scripts', 'factory-guard.mjs'));
      extra.push(
        planSettings(path.join(claudeRoot, 'settings.json'), {
          allow: [`Bash(node "${cli}" *)`, `Bash(node ${cli} *)`, ...GIT_ALLOW],
          guardCommand: `node "${guard}"`,
        })
      );
    } else {
      extra.push(
        planSettings(path.join(claudeRoot, 'settings.json'), {
          allow: ['Bash(node .claude/skills/factory/scripts/factory-state.mjs *)', ...GIT_ALLOW, ...new Set(commandAllow)],
          guardCommand: 'node "${CLAUDE_PROJECT_DIR}/.claude/skills/factory/scripts/factory-guard.mjs"',
        })
      );
      // The skill's absolute path is machine-specific, so it goes in the untracked local settings.
      const cliAbs = toPosix(path.join(result.installedClaudeSkillPath, 'scripts', 'factory-state.mjs'));
      extra.push(planSettings(path.join(claudeRoot, 'settings.local.json'), { allow: [`Bash(node "${cliAbs}" *)`] }));
    }
  }

  if (harnesses.has('antigravity') && withSettings) {
    // Workspace hooks run from the workspace root, so a relative path keeps the file portable.
    const guard = isGlobal
      ? `node "${toPosix(path.join(result.installedSkillPath, 'scripts', 'factory-guard.mjs'))}" --harness antigravity`
      : 'node .agents/skills/factory/scripts/factory-guard.mjs --harness antigravity';
    extra.push(planAntigravityHooks(path.join(agyRoot, 'hooks.json'), guard));
  }

  if (!dryRun) {
    for (const step of extra) {
      if (step.action === 'unchanged') continue;
      if (step.action === 'update' && fs.existsSync(step.to)) {
        step.backup = `${step.to}.bak-${stamp}`;
        fs.copyFileSync(step.to, step.backup);
      }
      fs.mkdirSync(path.dirname(step.to), { recursive: true });
      fs.writeFileSync(step.to, step.json ? JSON.stringify(step.json, null, 2) + '\n' : step.text, 'utf8');
    }
  }

  const all = [...steps, ...extra];
  result.config = config;
  result.plan = all
    .filter((s) => s.action !== 'unchanged')
    .map((s) => ({ action: s.action, path: s.to, ...(s.backup ? { backup: s.backup } : {}) }));
  result.summary = ['create', 'update', 'remove', 'unchanged'].reduce(
    (acc, a) => ({ ...acc, [a]: all.filter((s) => s.action === a).length }),
    {}
  );
  return result;
}

function parseCliArgs(argv) {
  const BOOLEAN = new Set(['global', 'dry-run', 'no-config', 'no-settings', 'track-runs', 'help', 'h']);
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--') || arg === '-h') {
      const key = arg.replace(/^-+/, '');
      const next = argv[i + 1];
      if (BOOLEAN.has(key) || !next || next.startsWith('-')) flags[key] = true;
      else {
        flags[key] = next;
        i++;
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

const USAGE = `Usage:
  npx ai-software-factory init [target-dir] [options]
  node scripts/install-factory.mjs <target-dir> [options]
  node scripts/install-factory.mjs --global [--harness ...]

Options:
  --harness <all|claude,antigravity,pi>  Harness(es), comma-separated (default: all)
  --global                            Install into ~/.claude/, ~/.gemini/config/ and ~/.pi/agent/
  --dry-run                           Print what would change without writing anything
  --track-runs                        Don't add .factory/runs/ to .gitignore (commit run history)
  --no-settings                       Skip Claude settings.json permissions/hook and the Antigravity hooks.json guard
  --no-config                         Don't detect/write .factory/config.json

Existing files that differ are backed up as <file>.bak-<timestamp> before being replaced.
Claude Code: also available as a plugin. Pi: also installable with pi install (see README).`;

function runCli() {
  const { positional, flags } = parseCliArgs(process.argv.slice(2));
  if (flags.help || flags.h) {
    console.log(USAGE);
    process.exit(0);
  }
  if (positional[0] === 'init') positional.shift();
  const isGlobal = Boolean(flags.global);
  const targetDir = flags.target || positional[0] || (isGlobal ? null : process.cwd());

  try {
    const result = installFactory({
      global: isGlobal,
      targetDir,
      harness: flags.harness || 'all',
      dryRun: Boolean(flags['dry-run']),
      trackRuns: Boolean(flags['track-runs']),
      settings: !flags['no-settings'],
      initConfig: !flags['no-config'],
    });
    console.log(JSON.stringify(result, null, 2));
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  runCli();
}
