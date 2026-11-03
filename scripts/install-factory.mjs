#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { setupFactory } from '../.agents/skills/factory/scripts/factory-state.mjs';

/**
 * Copy the .agents/skills/factory skill bundle into a target repository or global ~/.gemini/config/skills/.
 */
export function installFactory(options = {}) {
  const defaultSourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const sourceRoot = path.resolve(options.sourceRoot || defaultSourceRoot);
  const sourceSkillDir = path.join(sourceRoot, '.agents', 'skills', 'factory');

  if (!fs.existsSync(sourceSkillDir)) {
    throw new Error(`Source skill directory not found at ${sourceSkillDir}`);
  }

  const isGlobal = Boolean(options.global);
  let destSkillDir;
  let targetRepoRoot = null;

  if (isGlobal) {
    const globalRoot = options.globalDir || path.join(os.homedir(), '.gemini', 'config', 'skills');
    destSkillDir = path.join(globalRoot, 'factory');
  } else {
    targetRepoRoot = path.resolve(options.targetDir || process.cwd());
    destSkillDir = path.join(targetRepoRoot, '.agents', 'skills', 'factory');
  }

  fs.mkdirSync(path.dirname(destSkillDir), { recursive: true });
  fs.cpSync(sourceSkillDir, destSkillDir, { recursive: true, force: true });

  let config = null;
  if (!isGlobal && (options.initConfig ?? true)) {
    config = setupFactory(targetRepoRoot, options.configOptions || {});
  }

  return {
    mode: isGlobal ? 'global' : 'workspace',
    installedSkillPath: destSkillDir,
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
  node scripts/install-factory.mjs <target-project-dir> [--no-config]
  node scripts/install-factory.mjs --global

Options:
  --target <dir>   Target repository root to copy .agents/skills/factory into
  --global         Install into ~/.gemini/config/skills/factory for all workspaces
  --no-config      Skip initializing .factory/config.json in the target repo`);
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
    initConfig: !flags['no-config'],
  });

  console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  runCli();
}
