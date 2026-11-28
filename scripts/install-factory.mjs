#!/usr/bin/env node
// Installs the factory skill + sub-agents into a project (or globally) for Claude Code, Google
// Antigravity and/or Pi. Existing files that differ are backed up (<file>.bak-<timestamp>) before
// being replaced; --dry-run prints the plan without touching anything.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setupConfig } from '../.agents/skills/factory/scripts/lib/config.mjs';
import { HARNESSES as ADAPTERS } from '../.agents/skills/factory/scripts/lib/harnesses/index.mjs';

export { mergeClaudeSettings } from '../.agents/skills/factory/scripts/lib/harnesses/index.mjs';

const SOURCE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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

/** Plan merging into a JSON file; `merge` returns the new object and must keep everything it doesn't own. */
function planJson(filePath, merge) {
  const before = readJsonFile(filePath);
  const after = merge(before);
  if (JSON.stringify(before) === JSON.stringify(after)) return { action: 'unchanged', to: filePath };
  return { action: fs.existsSync(filePath) ? 'update' : 'create', to: filePath, text: JSON.stringify(after, null, 2) + '\n' };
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

export const HARNESSES = ADAPTERS.map((h) => h.name);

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
 * Install (or preview with dryRun) the factory into a target repo, or globally, for the chosen
 * harnesses. Each harness's adapter says where its skill, agents and other files go, and which
 * settings or hooks it merges in.
 */
export function installFactory(options = {}) {
  const sourceRoot = path.resolve(options.sourceRoot || SOURCE_ROOT);
  const skillSource = path.join(sourceRoot, '.agents', 'skills', 'factory');
  if (!fs.existsSync(skillSource)) throw new Error(`Source skill directory not found at ${skillSource}`);

  const chosen = parseHarnesses(options.harness);
  const harnesses = ADAPTERS.filter((h) => chosen.has(h.name));
  const isGlobal = Boolean(options.global);
  const dryRun = Boolean(options.dryRun);
  const where = {
    isGlobal,
    home: options.homeDir || os.homedir(),
    repoRoot: isGlobal ? null : path.resolve(options.targetDir || process.cwd()),
    sourceRoot,
  };

  const result = {
    mode: isGlobal ? 'global' : 'workspace',
    harness: harnesses.map((h) => h.name).join(','),
    dryRun,
    targetRepoRoot: where.repoRoot,
  };
  const steps = [];
  const skillDests = new Set();
  const installs = harnesses.map((harness) => {
    const target = harness.install(where);
    Object.assign(result, target.result);
    // Harnesses that read skills from the same folder (Antigravity and Pi) share one copy.
    if (!skillDests.has(target.skill)) {
      skillDests.add(target.skill);
      steps.push(...planTree(skillSource, target.skill, { owned: true }));
    }
    for (const tree of target.trees) steps.push(...planTree(tree.from, tree.to, { owned: Boolean(tree.owned) }));
    for (const text of target.texts) steps.push(planText(text.to, text.text));
    return { harness, skill: target.skill };
  });

  const stamp = Date.now();
  if (!dryRun) applySteps(steps, stamp);

  // Config first, so settings can allow-list the detected commands.
  let config = null;
  if (!isGlobal && (options.initConfig ?? true)) {
    if (dryRun) result.configWouldBeWritten = path.join(where.repoRoot, '.factory', 'config.json');
    else config = setupConfig(where.repoRoot, options.configOptions || {});
  }

  const extra = [];
  if (!isGlobal) {
    const ignore = planGitignore(where.repoRoot, Boolean(options.trackRuns));
    if (ignore) extra.push(ignore);
  }
  if (options.settings ?? true) {
    for (const { harness, skill } of installs) {
      for (const { to, merge } of harness.settings(where, { skill, config })) extra.push(planJson(to, merge));
    }
  }

  if (!dryRun) applySteps(extra, stamp);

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
