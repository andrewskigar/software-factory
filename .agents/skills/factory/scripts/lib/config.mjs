// The Config module: owns the Factory Config (.factory/config.json). readConfig normalises it (defaults,
// the v1 -> v2 migration, each Component's packs) and never writes; setupConfig is the only writer.
// The config is plain data; the functions below answer the questions callers ask of it.
import fs from 'node:fs';
import path from 'node:path';

import { SKILL_DIR, canonicalLanguage, detectComponents, detectStrictness, languageFamily, packsFor } from './detect.mjs';
import { git, isGitRepo, localBranchExists } from './git.mjs';

const toPosix = (p) => p.replace(/\\/g, '/');

function branchExists(cwd, name) {
  return (
    localBranchExists(cwd, name) ||
    git(cwd, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${name}`]) !== null
  );
}

/**
 * Detect the branch PRs should target. A configured branch is kept only if it actually exists,
 * so a stale default (e.g. 'main' in a 'master' repo) is corrected on the next setup.
 */
function detectBaseBranch(rootDir, configuredBranch = null) {
  if (!isGitRepo(rootDir)) return configuredBranch ?? 'main';
  if (configuredBranch && branchExists(rootDir, configuredBranch)) return configuredBranch;

  const originHead = git(rootDir, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']);
  if (originHead) return originHead.replace('refs/remotes/origin/', '');

  for (const candidate of ['main', 'master', 'trunk', 'develop']) {
    if (branchExists(rootDir, candidate)) return candidate;
  }
  return git(rootDir, ['branch', '--show-current']) || configuredBranch || 'main';
}


const CONFIG_DEFAULTS = {
  version: 2,
  tracker: 'local',
  base_branch: 'main',
  default_mode: 'interactive',
  max_review_rounds: 3,
  strictness: 'greenfield',
  security_review: 'auto',
  ticket_verification: 'full',
  baseline: 'check',
};

function normalizeComponent(component) {
  const base = {
    name: component.name || 'root',
    path: component.path || '.',
    language: canonicalLanguage(component.language) || 'generic',
    language_version: component.language_version ?? null,
    frameworks: component.frameworks || [],
    project_type: component.project_type || 'unknown',
    ...component,
  };
  base.language = canonicalLanguage(base.language) || 'generic';
  base.commands = { prepare: null, test: null, typecheck: null, lint: null, ...(component.commands || {}) };
  base.scoped_commands = { test: null, typecheck: null, lint: null, ...(component.scoped_commands || {}) };
  if (base.extensions === undefined) base.extensions = null;
  const extra = (component.extra_packs || []).map((p) => toPosix(String(p)));
  base.packs = [...new Set([...packsFor(base), ...extra])];
  return base;
}

/**
 * Accept both config v2 (components) and v1 (single top-level language + *_cmd fields).
 * A v1 config becomes one component at the repo root, so old installs keep working.
 */
function normalizeConfig(raw) {
  if (!raw) return null;
  if (Array.isArray(raw.components)) {
    return { ...CONFIG_DEFAULTS, ...raw, version: 2, components: raw.components.map(normalizeComponent) };
  }
  const { language, language_reference: _ref, test_cmd, typecheck_cmd, lint_cmd, ...rest } = raw;
  const component = normalizeComponent({
    name: 'root',
    path: '.',
    language: language || 'generic',
    commands: { test: test_cmd ?? null, typecheck: typecheck_cmd ?? null, lint: lint_cmd ?? null },
  });
  return { ...CONFIG_DEFAULTS, ...rest, version: 2, components: [component] };
}

const configPathOf = (rootDir) => path.join(rootDir, '.factory', 'config.json');

/** The Factory Config normalised to v2 (defaults, v1 migration, packs), or null when the repo has none. Never writes. */
export function readConfig(rootDir) {
  const configPath = configPathOf(rootDir);
  return fs.existsSync(configPath) ? normalizeConfig(JSON.parse(fs.readFileSync(configPath, 'utf8'))) : null;
}

/** User-set values win (including `false` = disabled); null means "detect". */
function mergeCommandSet(existing = {}, detected = {}) {
  const merged = { ...detected };
  for (const [key, value] of Object.entries(existing)) {
    if (value !== null && value !== undefined) merged[key] = value;
    else if (!(key in merged)) merged[key] = null;
  }
  return merged;
}

function mergeComponents(existing, detected) {
  const used = new Set();
  const merged = detected.map((found) => {
    const prior = existing.find(
      (e) => !used.has(e) && e.path === found.path && languageFamily(e.language) === languageFamily(found.language)
    );
    if (!prior) return normalizeComponent(found);
    used.add(prior);
    return normalizeComponent({
      ...found,
      name: prior.name,
      extra_packs: prior.extra_packs,
      extensions: prior.extensions ?? found.extensions,
      commands: mergeCommandSet(prior.commands, found.commands),
      scoped_commands: mergeCommandSet(prior.scoped_commands, found.scoped_commands),
    });
  });
  for (const prior of existing) {
    if (used.has(prior)) continue;
    const hasCommands = Object.values(prior.commands || {}).some(Boolean);
    if (prior.language === 'generic' && detected.length > 0 && !hasCommands) continue;
    merged.push(normalizeComponent(prior));
  }
  return merged;
}

const COMMAND_OPTIONS = {
  prepareCmd: ['commands', 'prepare'],
  testCmd: ['commands', 'test'],
  typecheckCmd: ['commands', 'typecheck'],
  lintCmd: ['commands', 'lint'],
  scopedTestCmd: ['scoped_commands', 'test'],
  scopedTypecheckCmd: ['scoped_commands', 'typecheck'],
  scopedLintCmd: ['scoped_commands', 'lint'],
};

function applyComponentOptions(components, options) {
  const commandKeys = Object.keys(COMMAND_OPTIONS).filter((k) => options[k] !== undefined && options[k] !== null);
  if (commandKeys.length === 0 && !options.language) return components;

  let target;
  if (options.component) {
    target = components.find((c) => c.name === options.component);
    if (!target) {
      throw new Error(
        `Unknown component '${options.component}'. Configured components: ${components.map((c) => c.name).join(', ')}.`
      );
    }
  } else if (components.length === 1) {
    target = components[0];
  } else {
    throw new Error(
      `This repo has several components (${components.map((c) => c.name).join(', ')}); pass --component <name> ` +
        `to say which one the command/language option applies to.`
    );
  }

  for (const key of commandKeys) {
    const [group, step] = COMMAND_OPTIONS[key];
    const value = options[key];
    target[group][step] = value === 'none' || value === false ? false : String(value);
  }
  if (options.language) {
    target.language = canonicalLanguage(options.language);
    target.packs = normalizeComponent({ ...target, packs: undefined }).packs;
  }
  return components;
}

function parseSecurityOption(value) {
  if (value === undefined || value === null) return undefined;
  if (value === true || value === 'true' || value === 'on') return true;
  if (value === false || value === 'false' || value === 'off') return false;
  return 'auto';
}

/**
 * Setup: detect every component (language, version, frameworks, project type, installed tools) and
 * write .factory/config.json. Values the user already set are kept; only nulls are re-detected.
 */
export function setupConfig(rootDir, options = {}) {
  fs.mkdirSync(path.dirname(configPathOf(rootDir)), { recursive: true });
  const existing = readConfig(rootDir);

  let components = mergeComponents(existing?.components || [], detectComponents(rootDir));
  if (components.length === 0) {
    components = [normalizeComponent({ name: 'root', path: '.', language: 'generic' })];
  }
  components = applyComponentOptions(components, options);

  let tracker = options.tracker ?? existing?.tracker ?? null;
  if (!tracker) {
    const trackerDocPath = path.join(rootDir, 'docs', 'agents', 'issue-tracker.md');
    if (fs.existsSync(trackerDocPath)) {
      const content = fs.readFileSync(trackerDocPath, 'utf8').toLowerCase();
      if (content.includes('github') || content.includes('gh issue')) tracker = 'github';
      else if (content.includes('gitlab') || content.includes('glab')) tracker = 'gitlab';
      else tracker = 'local';
    } else {
      const remote = git(rootDir, ['remote', 'get-url', 'origin']) || '';
      if (remote.includes('github.com')) tracker = 'github';
      else if (remote.includes('gitlab')) tracker = 'gitlab';
      else tracker = 'local';
    }
  }

  const D = CONFIG_DEFAULTS;
  const config = {
    ...(existing || {}),
    version: 2,
    tracker,
    base_branch: options.baseBranch ?? detectBaseBranch(rootDir, existing?.base_branch ?? null),
    default_mode: options.mode ?? existing?.default_mode ?? D.default_mode,
    max_review_rounds: Number(options.maxReviewRounds ?? existing?.max_review_rounds ?? D.max_review_rounds),
    strictness: options.strictness ?? existing?.strictness ?? detectStrictness(rootDir),
    security_review: parseSecurityOption(options.securityReview) ?? existing?.security_review ?? D.security_review,
    ticket_verification: options.ticketVerification ?? existing?.ticket_verification ?? D.ticket_verification,
    baseline: options.baseline ?? existing?.baseline ?? D.baseline,
    components,
    updated_at: new Date().toISOString(),
  };

  fs.writeFileSync(configPathOf(rootDir), JSON.stringify(config, null, 2) + '\n', 'utf8');
  return config;
}

/** Whether a run gets the third (Security) Review Axis: the setting, or with "auto" only when a Component is a backend. */
export function securityReview(config) {
  if (config.security_review === true) return true;
  if (config.security_review === false) return false;
  return (config.components || []).some((c) => c.project_type === 'backend');
}

/**
 * Absolute paths of the packs an agent must read for the given Components: precedence first, seams
 * last. Built-in packs live in the skill; extra_packs may point at files in the repo itself.
 */
export function packPaths(config, componentNames, rootDir = process.cwd()) {
  const components = selectComponents(config, componentNames);
  const rel = ['references/precedence.md'];
  for (const c of components) for (const p of c.packs || []) if (!rel.includes(p)) rel.push(p);
  rel.push('references/seams.md');
  return rel.map((p) => toPosix(p.startsWith('references/') ? path.join(SKILL_DIR, p) : path.resolve(rootDir, p)));
}

/** Pick components by name; null/empty/'all' means every component. */
export function selectComponents(config, names) {
  const all = config.components || [];
  if (!names || names.length === 0 || names.includes('all')) return all;
  const selected = all.filter((c) => names.includes(c.name));
  const unknown = names.filter((n) => !all.some((c) => c.name === n));
  if (unknown.length > 0) {
    throw new Error(
      `Unknown component(s) ${unknown.join(', ')}. Configured components: ${all.map((c) => c.name).join(', ') || 'none'}.`
    );
  }
  return selected;
}
