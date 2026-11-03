#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { setupFactory } from '../.agents/skills/factory/scripts/factory-state.mjs';

/**
 * Copy the .agents/skills/factory skill bundle and subagent definitions (.agents/agents/ for Antigravity
 * and .claude/agents/ + .claude/commands/ for Claude Code) into a target repository or global directories.
 */
export function installFactory(options = {}) {
  const defaultSourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const sourceRoot = path.resolve(options.sourceRoot || defaultSourceRoot);
  const sourceSkillDir = path.join(sourceRoot, '.agents', 'skills', 'factory');
  const sourceAntigravityAgentsDir = path.join(sourceRoot, '.agents', 'agents');
  const sourceClaudeAgentsDir = path.join(sourceRoot, '.claude', 'agents');
  const sourceClaudeCommandsDir = path.join(sourceRoot, '.claude', 'commands');

  if (!fs.existsSync(sourceSkillDir)) {
    throw new Error(`Source skill directory not found at ${sourceSkillDir}`);
  }

  const isGlobal = Boolean(options.global);
  const harness = String(options.harness || 'all').toLowerCase();
  const installAntigravity = harness === 'all' || harness === 'antigravity';
  const installClaude = harness === 'all' || harness === 'claude';

  let destSkillDir = null;
  let installedAntigravityAgentsPath = null;
  let installedClaudeAgentsPath = null;
  let installedClaudeCommandsPath = null;
  let targetRepoRoot = null;

  if (isGlobal) {
    const globalRoot = options.globalDir || path.join(os.homedir(), '.gemini', 'config', 'skills');
    destSkillDir = path.join(globalRoot, 'factory');
    fs.mkdirSync(path.dirname(destSkillDir), { recursive: true });
    fs.cpSync(sourceSkillDir, destSkillDir, { recursive: true, force: true });

    if (installAntigravity && fs.existsSync(sourceAntigravityAgentsDir)) {
      const agyAgentsDest =
        options.antigravityAgentsDir || path.resolve(globalRoot, '..', 'agents');
      fs.mkdirSync(agyAgentsDest, { recursive: true });
      fs.cpSync(sourceAntigravityAgentsDir, agyAgentsDest, { recursive: true, force: true });
      installedAntigravityAgentsPath = agyAgentsDest;
    }

    if (installClaude && fs.existsSync(sourceClaudeAgentsDir)) {
      const claudeRoot =
        options.claudeGlobalDir ||
        (options.globalDir ? path.resolve(options.globalDir, '..', '.claude') : path.join(os.homedir(), '.claude'));
      const claudeAgentsDest = path.join(claudeRoot, 'agents');
      fs.mkdirSync(claudeAgentsDest, { recursive: true });
      fs.cpSync(sourceClaudeAgentsDir, claudeAgentsDest, { recursive: true, force: true });
      installedClaudeAgentsPath = claudeAgentsDest;

      if (fs.existsSync(sourceClaudeCommandsDir)) {
        const claudeCommandsDest = path.join(claudeRoot, 'commands');
        fs.mkdirSync(claudeCommandsDest, { recursive: true });
        fs.cpSync(sourceClaudeCommandsDir, claudeCommandsDest, { recursive: true, force: true });
        installedClaudeCommandsPath = claudeCommandsDest;
      }
    }
  } else {
    targetRepoRoot = path.resolve(options.targetDir || process.cwd());
    destSkillDir = path.join(targetRepoRoot, '.agents', 'skills', 'factory');
    fs.mkdirSync(path.dirname(destSkillDir), { recursive: true });
    fs.cpSync(sourceSkillDir, destSkillDir, { recursive: true, force: true });

    if (installAntigravity && fs.existsSync(sourceAntigravityAgentsDir)) {
      const agyAgentsDest = path.join(targetRepoRoot, '.agents', 'agents');
      fs.mkdirSync(agyAgentsDest, { recursive: true });
      fs.cpSync(sourceAntigravityAgentsDir, agyAgentsDest, { recursive: true, force: true });
      installedAntigravityAgentsPath = agyAgentsDest;
    }

    if (installClaude && fs.existsSync(sourceClaudeAgentsDir)) {
      const claudeAgentsDest = path.join(targetRepoRoot, '.claude', 'agents');
      fs.mkdirSync(claudeAgentsDest, { recursive: true });
      fs.cpSync(sourceClaudeAgentsDir, claudeAgentsDest, { recursive: true, force: true });
      installedClaudeAgentsPath = claudeAgentsDest;

      if (fs.existsSync(sourceClaudeCommandsDir)) {
        const claudeCommandsDest = path.join(targetRepoRoot, '.claude', 'commands');
        fs.mkdirSync(claudeCommandsDest, { recursive: true });
        fs.cpSync(sourceClaudeCommandsDir, claudeCommandsDest, { recursive: true, force: true });
        installedClaudeCommandsPath = claudeCommandsDest;
      }
    }
  }

  let config = null;
  if (!isGlobal && (options.initConfig ?? true)) {
    config = setupFactory(targetRepoRoot, options.configOptions || {});
  }

  return {
    mode: isGlobal ? 'global' : 'workspace',
    harness,
    installedSkillPath: destSkillDir,
    installedAntigravityAgentsPath,
    installedClaudeAgentsPath,
    installedClaudeCommandsPath,
    targetRepoRoot,
    config,
  };
}

function parseCliArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function runCli() {
  const { positional, flags } = parseCliArgs(process.argv.slice(2));
  if (flags.help || flags.h) {
    console.log(`Usage:
  node scripts/install-factory.mjs <target-project-dir> [--harness all|antigravity|claude] [--no-config]
  node scripts/install-factory.mjs --global [--harness all|antigravity|claude]

Options:
  --target <dir>                  Target repository root to copy factory skills and subagents into
  --harness <all|antigravity|claude> Harness subagents to install (default: all)
  --global                        Install into ~/.gemini/config/ and ~/.claude/ for all workspaces
  --no-config                     Skip initializing .factory/config.json in the target repo`);
    process.exit(0);
  }

  const isGlobal = Boolean(flags.global);
  const targetDir = flags.target || positional[0];
  if (!isGlobal && !targetDir) {
    console.error('Error: Provide a <target-project-dir> or pass --global. Use --help for usage.');
    process.exit(1);
  }

  const result = installFactory({
    global: isGlobal,
    targetDir,
    harness: flags.harness || 'all',
    initConfig: !flags['no-config'],
  });

  console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  runCli();
}
