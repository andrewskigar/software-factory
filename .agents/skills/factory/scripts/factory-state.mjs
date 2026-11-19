#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/**
 * Run git with an argument array (no shell, so quoting is identical on Windows and POSIX).
 * Returns trimmed stdout, or null when git fails or is not installed.
 */
function git(cwd, args) {
  try {
    return execFileSync('git', args, {
      cwd,
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    }).trim();
  } catch {
    return null;
  }
}

/**
 * Run git and throw a readable error (including git's stderr) when it fails.
 */
function gitOrThrow(cwd, args, context) {
  try {
    return execFileSync('git', args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
    }).trim();
  } catch (err) {
    const stderr = String(err.stderr || err.message || '').trim();
    throw new Error(`${context}: git ${args.join(' ')} failed. ${stderr}`);
  }
}

function isGitRepo(cwd) {
  return git(cwd, ['rev-parse', '--is-inside-work-tree']) === 'true';
}

function localBranchExists(cwd, name) {
  return git(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]) !== null;
}

function branchExists(cwd, name) {
  return (
    localBranchExists(cwd, name) ||
    git(cwd, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${name}`]) !== null
  );
}

/**
 * Write a file via temp-file + rename so a crash mid-write never leaves truncated JSON.
 */
function writeFileAtomic(filePath, content) {
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

/**
 * Detect the branch PRs should target. A configured branch is kept only if it actually exists,
 * so a stale default (e.g. 'main' in a 'master' repo) is corrected on the next setup.
 */
export function detectBaseBranch(rootDir, configuredBranch = null) {
  if (!isGitRepo(rootDir)) return configuredBranch ?? 'main';
  if (configuredBranch && branchExists(rootDir, configuredBranch)) return configuredBranch;

  const originHead = git(rootDir, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']);
  if (originHead) return originHead.replace('refs/remotes/origin/', '');

  for (const candidate of ['main', 'master', 'trunk', 'develop']) {
    if (branchExists(rootDir, candidate)) return candidate;
  }
  return git(rootDir, ['branch', '--show-current']) || configuredBranch || 'main';
}

/**
 * Slugify a string for run/ticket filenames.
 */
export function slugify(text) {
  return String(text || 'run')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'run';
}

export const LANGUAGE_PACK_MAP = {
  php: '.agents/skills/factory/references/languages/php.md',
  typescript: '.agents/skills/factory/references/languages/typescript-javascript.md',
  javascript: '.agents/skills/factory/references/languages/typescript-javascript.md',
  ts: '.agents/skills/factory/references/languages/typescript-javascript.md',
  js: '.agents/skills/factory/references/languages/typescript-javascript.md',
  python: '.agents/skills/factory/references/languages/python.md',
  py: '.agents/skills/factory/references/languages/python.md',
  go: '.agents/skills/factory/references/languages/go.md',
  golang: '.agents/skills/factory/references/languages/go.md',
  rust: '.agents/skills/factory/references/languages/rust.md',
  rs: '.agents/skills/factory/references/languages/rust.md',
};

/**
 * Auto-detect project language, commands, and issue tracker and write .factory/config.json.
 */
export function setupFactory(rootDir, options = {}) {
  const factoryDir = path.join(rootDir, '.factory');
  const runsDir = path.join(factoryDir, 'runs');
  fs.mkdirSync(runsDir, { recursive: true });

  const configPath = path.join(factoryDir, 'config.json');
  const existing = fs.existsSync(configPath)
    ? JSON.parse(fs.readFileSync(configPath, 'utf8'))
    : {};

  let language = options.language ? String(options.language).toLowerCase() : existing.language ?? null;
  let testCmd = options.testCmd ?? existing.test_cmd ?? null;
  let typecheckCmd = options.typecheckCmd ?? existing.typecheck_cmd ?? null;
  let lintCmd = options.lintCmd ?? existing.lint_cmd ?? null;

  const composerPath = path.join(rootDir, 'composer.json');
  const pkgPath = path.join(rootDir, 'package.json');

  if (fs.existsSync(composerPath)) {
    if (!language) language = 'php';
    try {
      const composer = JSON.parse(fs.readFileSync(composerPath, 'utf8'));
      const scripts = composer.scripts || {};
      if (!testCmd) {
        testCmd = scripts.test ? 'composer test' : 'vendor/bin/phpunit';
      }
      if (!typecheckCmd) {
        if (scripts.phpstan) typecheckCmd = 'composer phpstan';
        else if (scripts.stan) typecheckCmd = 'composer stan';
        else if (scripts.psalm) typecheckCmd = 'composer psalm';
        else typecheckCmd = 'vendor/bin/phpstan analyse --level=9';
      }
      if (!lintCmd) {
        if (scripts.lint) lintCmd = 'composer lint';
        else if (scripts.cs) lintCmd = 'composer cs';
        else if (scripts.pint) lintCmd = 'composer pint';
        else lintCmd = 'vendor/bin/pint --test';
      }
    } catch {
      if (!testCmd) testCmd = 'vendor/bin/phpunit';
      if (!typecheckCmd) typecheckCmd = 'vendor/bin/phpstan analyse --level=9';
      if (!lintCmd) lintCmd = 'vendor/bin/pint --test';
    }
  } else if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const scripts = pkg.scripts || {};
      const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      if (!language) {
        language =
          fs.existsSync(path.join(rootDir, 'tsconfig.json')) || Boolean(deps.typescript)
            ? 'typescript'
            : 'javascript';
      }
      const runner = fs.existsSync(path.join(rootDir, 'pnpm-lock.yaml'))
        ? 'pnpm'
        : fs.existsSync(path.join(rootDir, 'bun.lockb')) || fs.existsSync(path.join(rootDir, 'bun.lock'))
          ? 'bun'
          : 'npm';
      if (!testCmd && scripts.test) testCmd = `${runner} test`;
      if (!typecheckCmd && (scripts.typecheck || scripts['check-types'])) {
        const scriptName = scripts.typecheck ? 'typecheck' : 'check-types';
        typecheckCmd = `${runner} run ${scriptName}`;
      }
      if (!lintCmd && scripts.lint) lintCmd = `${runner} run lint`;
    } catch {
      if (!language) language = 'javascript';
    }
  } else if (fs.existsSync(path.join(rootDir, 'Cargo.toml'))) {
    if (!language) language = 'rust';
    if (!testCmd) testCmd = 'cargo test';
    if (!typecheckCmd) typecheckCmd = 'cargo check';
    if (!lintCmd) lintCmd = 'cargo clippy';
  } else if (
    fs.existsSync(path.join(rootDir, 'pyproject.toml')) ||
    fs.existsSync(path.join(rootDir, 'requirements.txt'))
  ) {
    if (!language) language = 'python';
    if (!testCmd) testCmd = 'pytest';
    if (!typecheckCmd) typecheckCmd = 'mypy .';
    if (!lintCmd) lintCmd = 'ruff check .';
  } else if (fs.existsSync(path.join(rootDir, 'go.mod'))) {
    if (!language) language = 'go';
    if (!testCmd) testCmd = 'go test ./...';
    if (!typecheckCmd) typecheckCmd = 'go vet ./...';
  }

  if (!language) {
    language = 'generic';
  }
  const languageReference =
    options.languageReference ?? LANGUAGE_PACK_MAP[language] ?? existing.language_reference ?? null;

  // Detect issue tracker from docs/agents/issue-tracker.md or git remote
  let tracker = options.tracker ?? existing.tracker ?? null;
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

  const baseBranch = options.baseBranch ?? detectBaseBranch(rootDir, existing.base_branch ?? null);

  const config = {
    version: 1,
    language,
    language_reference: languageReference,
    test_cmd: testCmd,
    typecheck_cmd: typecheckCmd,
    lint_cmd: lintCmd,
    tracker,
    base_branch: baseBranch,
    default_mode: options.mode ?? existing.default_mode ?? 'interactive',
    max_review_rounds: Number(options.maxReviewRounds ?? existing.max_review_rounds ?? 3),
    updated_at: new Date().toISOString(),
  };

  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n', 'utf8');
  return config;
}

/**
 * Load .factory/config.json or initialize defaults if missing.
 */
export function loadConfig(rootDir) {
  const configPath = path.join(rootDir, '.factory', 'config.json');
  if (!fs.existsSync(configPath)) {
    return setupFactory(rootDir, {});
  }
  return JSON.parse(fs.readFileSync(configPath, 'utf8'));
}

/**
 * Resolve a runId ("latest" or explicit slug/id) to its directory and state.json.
 */
export function resolveRunDir(rootDir, runId) {
  const runsRoot = path.join(rootDir, '.factory', 'runs');
  if (!fs.existsSync(runsRoot)) {
    throw new Error(`No factory runs found in ${runsRoot}. Run 'factory-state init' first.`);
  }

  if (!runId || runId === 'latest') {
    const entries = fs
      .readdirSync(runsRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && fs.existsSync(path.join(runsRoot, d.name, 'state.json')))
      .map((d) => {
        const st = JSON.parse(fs.readFileSync(path.join(runsRoot, d.name, 'state.json'), 'utf8'));
        return { name: d.name, updated: st.updated_at || st.created_at || '' };
      })
      .sort((a, b) => b.updated.localeCompare(a.updated));

    if (entries.length === 0) {
      throw new Error(`No factory runs found in ${runsRoot}.`);
    }
    return path.join(runsRoot, entries[0].name);
  }

  const exactPath = path.join(runsRoot, runId);
  if (fs.existsSync(exactPath)) return exactPath;

  // Allow matching by suffix slug
  const matches = fs
    .readdirSync(runsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && (d.name === runId || d.name.endsWith(`-${runId}`)));

  if (matches.length === 1) {
    return path.join(runsRoot, matches[0].name);
  }
  throw new Error(`Factory run '${runId}' not found in ${runsRoot}.`);
}

/**
 * Parse a single ticket markdown file from .factory/runs/<runId>/tickets/<file>.md.
 */
export function parseTicketFile(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const fileName = path.basename(filePath);
  const idMatch =
    raw.match(/^#\s+([0-9a-zA-Z_-]+)\s*:\s*(.+)$/m) ||
    fileName.match(/^([0-9]+)-(.+)\.md$/);

  const id = idMatch ? idMatch[1].trim() : fileName.replace(/\.md$/, '');
  const title = idMatch ? idMatch[2].trim() : fileName.replace(/\.md$/, '');

  const statusMatch = raw.match(/^\*\*Status:\*\*\s*(.+)$/im) || raw.match(/^Status:\s*(.+)$/im);
  const statusRaw = statusMatch ? statusMatch[1].trim().toLowerCase() : 'ready-for-agent';

  const blockedMatch =
    raw.match(/^\*\*Blocked by:\*\*\s*(.+)$/im) || raw.match(/^Blocked by:\s*(.+)$/im);
  const blockedRaw = blockedMatch ? blockedMatch[1].trim() : 'None';

  let blockedBy = [];
  if (blockedRaw && !/^(none|n\/a|-|nothing)/i.test(blockedRaw)) {
    blockedBy = blockedRaw
      .split(/[,;]+/)
      .map((tok) => {
        const m = tok.trim().match(/^#?([0-9]{2,}|[0-9a-zA-Z_-]+)/);
        return m ? m[1] : tok.trim();
      })
      .filter(Boolean);
  }

  const seamMatch = raw.match(/^\*\*Seam:\*\*\s*(.+)$/im) || raw.match(/^Seam:\s*(.+)$/im);
  const seam = seamMatch ? seamMatch[1].trim() : null;

  const commitMatch = raw.match(/^\*\*Commit:\*\*\s*(.+)$/im) || raw.match(/^Commit:\s*(.+)$/im);
  const commit = commitMatch ? commitMatch[1].trim() : null;

  const unchecked = [...raw.matchAll(/^\s*-\s*\[\s\]\s+(.+)$/gm)].map((m) => m[1].trim());
  const checked = [...raw.matchAll(/^\s*-\s*\[[xX]\]\s+(.+)$/gm)].map((m) => m[1].trim());

  let normalizedStatus = 'ready-for-agent';
  if (['done', 'resolved', 'completed', 'closed'].includes(statusRaw)) {
    normalizedStatus = 'done';
  } else if (['claimed', 'in-progress', 'in_progress', 'active'].includes(statusRaw)) {
    normalizedStatus = 'claimed';
  }

  return {
    id,
    title,
    file: fileName,
    path: filePath,
    status: normalizedStatus,
    blocked_by: blockedBy,
    seam,
    commit,
    criteria_total: unchecked.length + checked.length,
    criteria_checked: checked.length,
    criteria_unchecked: unchecked,
  };
}

/**
 * Load all tickets in a run directory and verify there are no dependency cycles.
 */
export function loadTickets(runDir) {
  const ticketsDir = path.join(runDir, 'tickets');
  if (!fs.existsSync(ticketsDir)) return [];

  const files = fs
    .readdirSync(ticketsDir)
    .filter((f) => f.endsWith('.md'))
    .sort();

  const tickets = files.map((f) => parseTicketFile(path.join(ticketsDir, f)));
  const byId = new Map(tickets.map((t) => [t.id, t]));

  // Detect circular dependencies
  for (const t of tickets) {
    const visited = new Set();
    const stack = [...t.blocked_by];
    while (stack.length > 0) {
      const depId = stack.pop();
      if (depId === t.id) {
        throw new Error(`Circular ticket dependency detected involving ticket '${t.id}'.`);
      }
      if (!visited.has(depId)) {
        visited.add(depId);
        const depTicket = byId.get(depId);
        if (depTicket) stack.push(...depTicket.blocked_by);
      }
    }
  }

  return tickets;
}

/**
 * Reject ticket graphs that would stall the run later: duplicate IDs, or `Blocked by`
 * edges pointing at tickets that do not exist (those can never become unblocked).
 */
export function validateTicketGraph(tickets) {
  const errors = [];
  const fileById = new Map();
  for (const t of tickets) {
    if (fileById.has(t.id)) {
      errors.push(`duplicate ticket id '${t.id}' in ${fileById.get(t.id)} and ${t.file}`);
    } else {
      fileById.set(t.id, t.file);
    }
  }
  for (const t of tickets) {
    const unknown = t.blocked_by.filter((depId) => !fileById.has(depId));
    if (unknown.length > 0) {
      errors.push(`ticket '${t.id}' (${t.file}) is blocked by unknown ticket id(s): ${unknown.join(', ')}`);
    }
  }
  if (errors.length > 0) {
    throw new Error(`Stage Gate Failed (SPEC -> IMPLEMENT): ${errors.join('; ')}.`);
  }
}

/**
 * Compute the ticket frontier (unblocked, claimed, blocked, done).
 */
export function computeFrontier(tickets) {
  const doneIds = new Set(tickets.filter((t) => t.status === 'done').map((t) => t.id));

  const unblocked = [];
  const claimed = [];
  const blocked = [];
  const done = [];

  for (const t of tickets) {
    const openBlockers = t.blocked_by.filter((depId) => !doneIds.has(depId));
    if (t.status === 'done') {
      done.push(t);
    } else if (t.status === 'claimed') {
      claimed.push({ ...t, open_blockers: openBlockers });
    } else if (openBlockers.length === 0) {
      unblocked.push(t);
    } else {
      blocked.push({ ...t, open_blockers: openBlockers });
    }
  }

  return {
    total: tickets.length,
    unblocked,
    claimed,
    blocked,
    done,
    all_done: tickets.length > 0 && done.length === tickets.length,
  };
}

/**
 * Compute the next deterministic orchestrator instruction for the run.
 */
export function computeNextAction(state, frontier, runDir) {
  if (state.status === 'COMPLETED' || state.stage === 'DONE') {
    return {
      action: 'NONE',
      summary: 'Factory run is COMPLETED.',
    };
  }

  if (state.status === 'BLOCKED_NEEDS_HUMAN') {
    return {
      action: 'ASK_HUMAN',
      summary: state.blocked_reason || 'Run is blocked and requires human intervention.',
    };
  }

  if (state.status === 'WAITING_FOR_HUMAN') {
    return {
      action: 'WAIT_HUMAN_APPROVAL',
      summary:
        state.waiting_reason ||
        `Waiting for human input/approval at stage ${state.stage}. Run 'factory-state approve ${state.run_id}' once confirmed.`,
    };
  }

  switch (state.stage) {
    case 'TRIAGE': {
      const briefPath = path.join(runDir, '01-brief.md');
      if (!fs.existsSync(briefPath)) {
        return {
          action: 'SPAWN_SUBAGENT',
          subagent: 'triage-investigator',
          reference: '.agents/skills/factory/references/triage-investigator.md',
          summary: 'Spawn triage-investigator to reproduce/verify the problem and write 01-brief.md.',
        };
      }
      return {
        action: 'ADVANCE_STAGE',
        command: `node .agents/skills/factory/scripts/factory-state.mjs advance ${state.run_id}`,
        summary: '01-brief.md exists. Run advance to validate the Triage gate.',
      };
    }

    case 'SPEC': {
      const specPath = path.join(runDir, '02-spec.md');
      if (!fs.existsSync(specPath) || frontier.total === 0) {
        return {
          action: 'SPAWN_SUBAGENT',
          subagent: 'spec-architect',
          reference: '.agents/skills/factory/references/spec-architect.md',
          summary:
            'Spawn spec-architect to define test seams in 02-spec.md and break work into vertical tickets in tickets/*.md.',
        };
      }
      return {
        action: 'ADVANCE_STAGE',
        command: `node .agents/skills/factory/scripts/factory-state.mjs advance ${state.run_id}`,
        summary: '02-spec.md and tickets exist. Run advance to validate the Spec gate.',
      };
    }

    case 'IMPLEMENT': {
      if (frontier.all_done) {
        return {
          action: 'ADVANCE_STAGE',
          command: `node .agents/skills/factory/scripts/factory-state.mjs advance ${state.run_id}`,
          summary: 'All tickets are done. Run advance to enter Two-Axis Review.',
        };
      }
      if (frontier.claimed.length > 0) {
        const t = frontier.claimed[0];
        return {
          action: 'RESUME_OR_COMPLETE_TICKET',
          subagent: 'slice-builder',
          ticket: t.id,
          ticket_file: `tickets/${t.file}`,
          reference: '.agents/skills/factory/references/slice-builder.md',
          summary: `Ticket ${t.id} (${t.title}) is currently claimed. Complete it with slice-builder.`,
        };
      }
      if (frontier.unblocked.length > 0) {
        const nextTicket = frontier.unblocked[0];
        return {
          action: 'CLAIM_AND_SPAWN_SLICE_BUILDER',
          subagent: 'slice-builder',
          ticket: nextTicket.id,
          ticket_file: `tickets/${nextTicket.file}`,
          parallel_candidates: frontier.unblocked.map((u) => u.id),
          reference: '.agents/skills/factory/references/slice-builder.md',
          summary: `Claim unblocked frontier ticket ${nextTicket.id} (${nextTicket.title}) and spawn a fresh slice-builder sub-agent.`,
        };
      }
      return {
        action: 'ASK_HUMAN',
        summary: 'No unblocked tickets available, but not all tickets are done. Check ticket dependencies.',
      };
    }

    case 'REVIEW': {
      const round = state.review_round || 1;
      const stdPath = path.join(runDir, 'reviews', `round-${round}-standards.md`);
      const specPath = path.join(runDir, 'reviews', `round-${round}-spec.md`);
      if (!fs.existsSync(stdPath) || !fs.existsSync(specPath)) {
        return {
          action: 'SPAWN_PARALLEL_REVIEWERS',
          subagents: ['standards-reviewer', 'spec-reviewer'],
          round,
          reference: '.agents/skills/factory/references/reviewers.md',
          summary: `Spawn standards-reviewer and spec-reviewer in parallel for Review Round ${round}.`,
        };
      }
      return {
        action: 'ADVANCE_STAGE',
        command: `node .agents/skills/factory/scripts/factory-state.mjs advance ${state.run_id}`,
        summary: `Review Round ${round} reports exist. Run advance to evaluate verdicts.`,
      };
    }

    case 'PR': {
      const prPath = path.join(runDir, '05-pr.md');
      if (!fs.existsSync(prPath)) {
        return {
          action: 'SPAWN_SUBAGENT',
          subagent: 'pr-publisher',
          reference: '.agents/skills/factory/references/pr-publisher.md',
          summary: 'Spawn pr-publisher to push branch, open PR, and write 05-pr.md.',
        };
      }
      return {
        action: 'ADVANCE_STAGE',
        command: `node .agents/skills/factory/scripts/factory-state.mjs advance ${state.run_id}`,
        summary: '05-pr.md exists. Run advance to mark the Factory Run DONE.',
      };
    }

    default:
      return { action: 'UNKNOWN', summary: `Unknown stage: ${state.stage}` };
  }
}

/**
 * Render PROGRESS.md (the low-resolution dashboard read on every session start).
 */
export function renderProgressMarkdown(state, frontier, nextAction) {
  const stageOrder = ['TRIAGE', 'SPEC', 'IMPLEMENT', 'REVIEW', 'PR', 'DONE'];
  const currentIdx = stageOrder.indexOf(state.stage);

  const stageBar = stageOrder
    .map((s, idx) => {
      if (state.stage === 'DONE' || idx < currentIdx) return `[x] ${s}`;
      if (idx === currentIdx) return `[>] **${s}** (${state.status})`;
      return `[ ] ${s}`;
    })
    .join('  →  ');

  const ticketLines =
    frontier.total === 0
      ? '_No tickets generated yet._'
      : [
          ...frontier.done.map(
            (t) => `- [x] **${t.id}: ${t.title}** (\`done\`${t.commit ? `, commit \`${t.commit}\`` : ''}) — [tickets/${t.file}](./tickets/${t.file})`
          ),
          ...frontier.claimed.map(
            (t) => `- [/] **${t.id}: ${t.title}** (\`claimed\`) — [tickets/${t.file}](./tickets/${t.file})`
          ),
          ...frontier.unblocked.map(
            (t) => `- [ ] **${t.id}: ${t.title}** (\`ready — on frontier\`) — [tickets/${t.file}](./tickets/${t.file})`
          ),
          ...frontier.blocked.map(
            (t) =>
              `- [ ] **${t.id}: ${t.title}** (\`blocked by: ${t.open_blockers.join(', ')}\`) — [tickets/${t.file}](./tickets/${t.file})`
          ),
        ].join('\n');

  const decisionsLines =
    (state.decisions || []).length === 0
      ? '_No decisions recorded yet._'
      : state.decisions.map((d) => `- **${d.at.slice(0, 10)}**: ${d.text}`).join('\n');

  return `# Factory Run: ${state.title}

- **Run ID**: \`${state.run_id}\`
- **Mode**: \`${state.mode}\`
- **Issue / Ref**: ${state.issue || 'Local prompt'}
- **Branch**: \`${state.branch || 'n/a'}\` (base: \`${state.base_branch || 'unknown'}\` @ \`${state.base_sha || 'unknown'}\`)
- **Review Round**: ${state.review_round} / ${state.max_review_rounds}

## Pipeline Progress

${stageBar}

## Next Orchestrator Action

> **${nextAction.action}**: ${nextAction.summary}

## Artifacts

- Problem Input: [00-problem.md](./00-problem.md)
- Stage 1 Agent Brief: ${fs.existsSync(path.join(state._runDir || '', '01-brief.md')) ? '[01-brief.md](./01-brief.md)' : '_Pending_'}
- Stage 2 Spec & Seams: ${fs.existsSync(path.join(state._runDir || '', '02-spec.md')) ? '[02-spec.md](./02-spec.md)' : '_Pending_'}
- Stage 5 Pull Request: ${fs.existsSync(path.join(state._runDir || '', '05-pr.md')) ? '[05-pr.md](./05-pr.md)' : '_Pending_'}

## Tracer-Bullet Tickets (${frontier.done.length}/${frontier.total} Done)

${ticketLines}

## Decisions So Far

${decisionsLines}
`;
}

/**
 * Build the full run view (state + live ticket frontier + next action) without touching disk.
 */
function buildRunView(runDir, state) {
  const tickets = loadTickets(runDir);
  const frontier = computeFrontier(tickets);
  const cleanState = { ...state };
  delete cleanState._runDir;

  cleanState.ticket_summary = {
    total: frontier.total,
    done: frontier.done.length,
    unblocked: frontier.unblocked.map((t) => t.id),
    claimed: frontier.claimed.map((t) => t.id),
    blocked: frontier.blocked.map((t) => t.id),
  };

  const nextAction = computeNextAction(cleanState, frontier, runDir);
  return { ...cleanState, frontier, next_action: nextAction };
}

/**
 * Regenerate PROGRESS.md (only when its content changed). Never touches state.json,
 * so it is safe to call from read-only commands.
 */
function refreshProgress(runDir, view) {
  const { frontier, next_action: nextAction, ...state } = view;
  const progressMd = renderProgressMarkdown({ ...state, _runDir: runDir }, frontier, nextAction);
  const progressPath = path.join(runDir, 'PROGRESS.md');
  const current = fs.existsSync(progressPath) ? fs.readFileSync(progressPath, 'utf8') : null;
  if (current !== progressMd) writeFileAtomic(progressPath, progressMd);
}

/**
 * Persist a state transition: bump updated_at, write state.json atomically, regenerate PROGRESS.md.
 * Only mutating commands may call this — updated_at decides which run is "latest".
 */
function saveRunState(runDir, state) {
  state.updated_at = new Date().toISOString();
  const view = buildRunView(runDir, state);
  const { frontier, next_action: _nextAction, ...persisted } = view;
  writeFileAtomic(path.join(runDir, 'state.json'), JSON.stringify(persisted, null, 2) + '\n');
  refreshProgress(runDir, view);
  return view;
}

function readState(runDir) {
  return JSON.parse(fs.readFileSync(path.join(runDir, 'state.json'), 'utf8'));
}

/**
 * Refuse to start a run on top of uncommitted work: slice commits would sweep it into the PR.
 * Changes under .factory/ are ignored because the factory itself writes there.
 */
function assertCleanWorkingTree(rootDir) {
  const dirty = git(rootDir, ['status', '--porcelain', '--', '.', ':(exclude).factory']);
  if (dirty) {
    const files = dirty.split(/\r?\n/).slice(0, 10).join('\n  ');
    throw new Error(
      `Working tree has uncommitted changes; commit or stash them before starting a factory run ` +
        `(or pass --allow-dirty to accept them into the run):\n  ${files}`
    );
  }
}

/**
 * Put the repo on the branch this run will commit to, and return its name.
 * Default: create `factory/<slug>` from the current HEAD. Never commits onto the base branch.
 */
function prepareRunBranch(rootDir, { slug, baseBranch, branch, useCurrentBranch }) {
  const current = git(rootDir, ['branch', '--show-current']) || null;

  if (branch) {
    if (branch === baseBranch) {
      throw new Error(`Refusing to run on the base branch '${baseBranch}'. Pick a feature branch name.`);
    }
    if (current === branch) return branch;
    const args = localBranchExists(rootDir, branch) ? ['switch', branch] : ['switch', '-c', branch];
    gitOrThrow(rootDir, args, `Could not switch to branch '${branch}'`);
    return branch;
  }

  if (useCurrentBranch) {
    if (!current) throw new Error('HEAD is detached; --use-current-branch needs a named branch.');
    if (current === baseBranch) {
      throw new Error(
        `Refusing --use-current-branch on the base branch '${baseBranch}'; slice commits would land directly on it.`
      );
    }
    return current;
  }

  const runBranch = `factory/${slug}`;
  if (localBranchExists(rootDir, runBranch)) {
    throw new Error(
      `Branch '${runBranch}' already exists. Pass --branch <name> to use a different branch, ` +
        `or delete/rename the old one.`
    );
  }
  gitOrThrow(rootDir, ['switch', '-c', runBranch], `Could not create branch '${runBranch}'`);
  return runBranch;
}

/**
 * Initialize a new Factory Run in .factory/runs/<runId>/.
 */
export function initRun(rootDir, options = {}) {
  const config = loadConfig(rootDir);
  const title = options.title || options.slug || options.prompt || 'factory-run';
  const slug = slugify(options.slug || title);
  const datePrefix = new Date().toISOString().slice(0, 10);
  const runId = options.runId || `${datePrefix}-${slug}`;

  const runDir = path.join(rootDir, '.factory', 'runs', runId);
  if (fs.existsSync(path.join(runDir, 'state.json'))) {
    throw new Error(
      `Factory run '${runId}' already exists. Resume it with 'resume ${runId}', or pick a different slug.`
    );
  }

  // Git preparation happens before anything is written, so a refusal leaves no half-created run.
  const baseBranch = config.base_branch || 'main';
  let baseSha = options.baseSha || null;
  let branch = options.branch || null;
  if (isGitRepo(rootDir)) {
    baseSha = baseSha || git(rootDir, ['rev-parse', '--short', 'HEAD']);
    if (!options.allowDirty) assertCleanWorkingTree(rootDir);
    branch = prepareRunBranch(rootDir, {
      slug,
      baseBranch,
      branch: options.branch,
      useCurrentBranch: Boolean(options.useCurrentBranch),
    });
  }

  fs.mkdirSync(path.join(runDir, 'tickets'), { recursive: true });
  fs.mkdirSync(path.join(runDir, 'research'), { recursive: true });
  fs.mkdirSync(path.join(runDir, 'reviews'), { recursive: true });

  const mode = options.mode || config.default_mode || 'interactive';

  const problemContent = `# Problem Statement

- **Run ID:** ${runId}
- **Issue Reference:** ${options.issue || 'None'}
- **Created At:** ${new Date().toISOString()}

## Raw Request

${options.prompt || title}
`;
  fs.writeFileSync(path.join(runDir, '00-problem.md'), problemContent, 'utf8');

  const initialState = {
    run_id: runId,
    title: String(title).slice(0, 100),
    slug,
    issue: options.issue || null,
    mode,
    stage: 'TRIAGE',
    status: 'ACTIVE',
    branch,
    base_branch: baseBranch,
    base_sha: baseSha,
    review_round: 0,
    max_review_rounds: config.max_review_rounds || 3,
    spec_approved: mode === 'afk',
    decisions: [],
    history: [
      {
        at: new Date().toISOString(),
        event: 'INIT',
        stage: 'TRIAGE',
        note: `Initialized run in '${mode}' mode${branch ? ` on branch '${branch}'` : ''}.`,
      },
    ],
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  return saveRunState(runDir, initialState);
}

/**
 * Inspect the current status, ticket frontier, and next orchestrator action for a run.
 */
export function getRunStatus(rootDir, runId = 'latest') {
  const runDir = resolveRunDir(rootDir, runId);
  const view = buildRunView(runDir, readState(runDir));
  refreshProgress(runDir, view);
  return view;
}

/**
 * List all runs in .factory/runs/.
 */
export function listRuns(rootDir) {
  const runsRoot = path.join(rootDir, '.factory', 'runs');
  if (!fs.existsSync(runsRoot)) return [];

  return fs
    .readdirSync(runsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(runsRoot, d.name, 'state.json')))
    .map((d) => {
      const runDir = path.join(runsRoot, d.name);
      const st = buildRunView(runDir, readState(runDir));
      return {
        run_id: st.run_id,
        title: st.title,
        stage: st.stage,
        status: st.status,
        mode: st.mode,
        tickets_done: st.frontier.done.length,
        tickets_total: st.frontier.total,
        next_action: st.next_action.action,
        updated_at: st.updated_at,
      };
    })
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
}

/**
 * Claim an unblocked frontier ticket before spawning slice-builder.
 */
export function claimTicket(rootDir, runId, ticketId) {
  const runDir = resolveRunDir(rootDir, runId);
  const state = JSON.parse(fs.readFileSync(path.join(runDir, 'state.json'), 'utf8'));
  const tickets = loadTickets(runDir);
  const frontier = computeFrontier(tickets);

  const normalizedTarget = String(ticketId).replace(/^#/, '');
  const ticket = tickets.find((t) => t.id === normalizedTarget || t.file === normalizedTarget);
  if (!ticket) {
    throw new Error(`Ticket '${ticketId}' not found in run '${state.run_id}'.`);
  }

  if (ticket.status === 'done') {
    throw new Error(`Ticket '${ticket.id}' is already done.`);
  }

  const isUnblocked = frontier.unblocked.some((u) => u.id === ticket.id);
  const isAlreadyClaimed = frontier.claimed.some((c) => c.id === ticket.id);
  if (!isUnblocked && !isAlreadyClaimed) {
    const blockedEntry = frontier.blocked.find((b) => b.id === ticket.id);
    const blockers = blockedEntry ? blockedEntry.open_blockers.join(', ') : 'unknown';
    throw new Error(`Ticket '${ticket.id}' is blocked by unfinished ticket(s): ${blockers}.`);
  }

  let raw = fs.readFileSync(ticket.path, 'utf8');
  if (/^\*\*Status:\*\*\s*.+$/im.test(raw)) {
    raw = raw.replace(/^\*\*Status:\*\*\s*.+$/im, '**Status:** claimed');
  } else if (/^Status:\s*.+$/im.test(raw)) {
    raw = raw.replace(/^Status:\s*.+$/im, 'Status: claimed');
  } else {
    raw += `\n\n**Status:** claimed\n`;
  }
  fs.writeFileSync(ticket.path, raw, 'utf8');

  state.history.push({
    at: new Date().toISOString(),
    event: 'CLAIM_TICKET',
    stage: state.stage,
    ticket: ticket.id,
  });

  return saveRunState(runDir, state);
}

const VERIFICATION_STEPS = ['test_cmd', 'typecheck_cmd', 'lint_cmd'];
const LAST_OUTPUT_LINES = 40;

/**
 * Run the configured test/typecheck/lint commands from the repo root.
 * Throws on the first failure with the tail of its output; returns what passed otherwise.
 */
export function runVerification(rootDir, config, context = 'Verification') {
  if (!config.test_cmd) {
    throw new Error(
      `${context}: no test_cmd configured in .factory/config.json. ` +
        `Run 'factory-state setup --test-cmd "<command>"' so completion can be verified.`
    );
  }

  const results = [];
  for (const name of VERIFICATION_STEPS) {
    const command = config[name];
    if (!command) continue;

    const startedAt = Date.now();
    const proc = spawnSync(command, {
      cwd: rootDir,
      shell: true,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      timeout: Number(config.verify_timeout_ms) || 30 * 60 * 1000,
    });
    const durationMs = Date.now() - startedAt;

    if (proc.error || proc.status !== 0) {
      const reason = proc.error
        ? proc.error.message
        : proc.signal
          ? `killed by ${proc.signal}`
          : `exit code ${proc.status}`;
      const tail = `${proc.stdout || ''}\n${proc.stderr || ''}`
        .trim()
        .split(/\r?\n/)
        .slice(-LAST_OUTPUT_LINES)
        .join('\n');
      throw new Error(`${context}: ${name} failed (${reason}): ${command}\n--- last output ---\n${tail}`);
    }
    results.push({ name, command, duration_ms: durationMs });
  }
  return results;
}

/**
 * Complete a claimed ticket. This is a real gate: the ticket must be claimed, every acceptance
 * criterion must already be ticked by slice-builder, and test/typecheck/lint must pass.
 */
export function completeTicket(rootDir, runId, ticketId, options = {}) {
  if (options.checkAll) {
    throw new Error(
      `The --check-all option was removed: it ticked every acceptance criterion and defeated the gate. ` +
        `slice-builder must tick each satisfied criterion in the ticket itself; complete-ticket only verifies.`
    );
  }

  const runDir = resolveRunDir(rootDir, runId);
  const state = readState(runDir);
  const tickets = loadTickets(runDir);

  const normalizedTarget = String(ticketId).replace(/^#/, '');
  const ticket = tickets.find((t) => t.id === normalizedTarget || t.file === normalizedTarget);
  if (!ticket) {
    throw new Error(`Ticket '${ticketId}' not found in run '${state.run_id}'.`);
  }
  if (ticket.status === 'done') {
    throw new Error(`Ticket '${ticket.id}' is already done.`);
  }
  if (ticket.status !== 'claimed') {
    throw new Error(
      `Ticket '${ticket.id}' must be claimed (claim-ticket) before it can be completed; current status: ${ticket.status}.`
    );
  }

  let raw = fs.readFileSync(ticket.path, 'utf8');

  const remainingUnchecked = [...raw.matchAll(/^\s*-\s*\[\s\]\s+(.+)$/gm)].map((m) => m[1].trim());
  if (remainingUnchecked.length > 0) {
    throw new Error(
      `Cannot complete ticket '${ticket.id}': ${remainingUnchecked.length} acceptance criteria are still unchecked:\n` +
        remainingUnchecked.map((c) => `  - ${c}`).join('\n')
    );
  }

  const verified = runVerification(rootDir, loadConfig(rootDir), `Cannot complete ticket '${ticket.id}'`);

  if (/^\*\*Status:\*\*\s*.+$/im.test(raw)) {
    raw = raw.replace(/^\*\*Status:\*\*\s*.+$/im, '**Status:** done');
  } else if (/^Status:\s*.+$/im.test(raw)) {
    raw = raw.replace(/^Status:\s*.+$/im, 'Status: done');
  } else {
    raw += `\n**Status:** done\n`;
  }

  const commitSha = options.commit || git(rootDir, ['rev-parse', '--short', 'HEAD']) || null;
  if (commitSha) {
    if (/^\*\*Commit:\*\*\s*.+$/im.test(raw)) {
      raw = raw.replace(/^\*\*Commit:\*\*\s*.+$/im, `**Commit:** ${commitSha}`);
    } else {
      raw += `\n**Commit:** ${commitSha}\n`;
    }
  }

  if (options.verification) {
    raw += `\n## Verification\n\n${options.verification}\n`;
  }

  const verifiedLines = verified
    .map((v) => `- \`${v.name}\` (\`${v.command}\`): PASS (${v.duration_ms} ms)`)
    .join('\n');
  raw += `\n## Gate verification\n\nRun by \`factory-state complete-ticket\` at ${new Date().toISOString()}:\n\n${verifiedLines}\n`;

  fs.writeFileSync(ticket.path, raw, 'utf8');

  state.history.push({
    at: new Date().toISOString(),
    event: 'COMPLETE_TICKET',
    stage: state.stage,
    ticket: ticket.id,
    commit: commitSha,
    verified,
  });

  return saveRunState(runDir, state);
}

/**
 * Parse a review file for Verdict: PASS | FAIL and any bulleted findings.
 */
function parseReviewReport(filePath) {
  if (!fs.existsSync(filePath)) {
    return { exists: false, verdict: null, findings: [] };
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  const verdictMatch =
    raw.match(/^\*\*Verdict:\*\*\s*(PASS|FAIL)/im) ||
    raw.match(/^Verdict:\s*(PASS|FAIL)/im) ||
    raw.match(/^##\s*Verdict\s*\n+\s*(PASS|FAIL)/im);

  const verdict = verdictMatch ? verdictMatch[1].toUpperCase() : null;
  const findings = [...raw.matchAll(/^\s*-\s+(.+)$/gm)].map((m) => m[1].trim());
  return { exists: true, verdict, findings, raw };
}

/**
 * Validate current stage gate and advance the Factory Run to the next stage.
 */
export function advanceStage(rootDir, runId = 'latest') {
  const runDir = resolveRunDir(rootDir, runId);
  const state = JSON.parse(fs.readFileSync(path.join(runDir, 'state.json'), 'utf8'));

  if (state.stage === 'TRIAGE') {
    const briefPath = path.join(runDir, '01-brief.md');
    if (!fs.existsSync(briefPath)) {
      throw new Error(`Stage Gate Failed (TRIAGE -> SPEC): '01-brief.md' does not exist.`);
    }
    const brief = fs.readFileSync(briefPath, 'utf8');

    // Check if triage investigator marked the brief as needing human clarification
    if (/^\*\*Status:\*\*\s*needs-info/im.test(brief) || /^Status:\s*needs-info/im.test(brief)) {
      state.status = 'WAITING_FOR_HUMAN';
      state.waiting_reason =
        'Triage identified open questions (Status: needs-info in 01-brief.md). Grill the user and update 01-brief.md to Status: ready-for-agent.';
      state.history.push({
        at: new Date().toISOString(),
        event: 'GATE_PAUSED_NEEDS_INFO',
        stage: 'TRIAGE',
      });
      return saveRunState(runDir, state);
    }

    if (/^\*\*Status:\*\*\s*wontfix/im.test(brief) || /^Status:\s*wontfix/im.test(brief)) {
      state.stage = 'DONE';
      state.status = 'COMPLETED';
      state.history.push({
        at: new Date().toISOString(),
        event: 'CLOSED_WONTFIX',
        stage: 'DONE',
      });
      return saveRunState(runDir, state);
    }

    const hasDesired = /desired behavior/i.test(brief);
    const hasCriteria = /acceptance criteria/i.test(brief);
    if (!hasDesired || !hasCriteria) {
      throw new Error(
        `Stage Gate Failed (TRIAGE -> SPEC): '01-brief.md' must include 'Desired behavior' and 'Acceptance criteria'.`
      );
    }

    state.stage = 'SPEC';
    state.status = 'ACTIVE';
    state.waiting_reason = null;
    state.history.push({
      at: new Date().toISOString(),
      event: 'ADVANCE',
      from: 'TRIAGE',
      to: 'SPEC',
    });
    return saveRunState(runDir, state);
  }

  if (state.stage === 'SPEC') {
    const specPath = path.join(runDir, '02-spec.md');
    if (!fs.existsSync(specPath)) {
      throw new Error(`Stage Gate Failed (SPEC -> IMPLEMENT): '02-spec.md' does not exist.`);
    }
    const spec = fs.readFileSync(specPath, 'utf8');
    if (!/testing decisions|seam/i.test(spec)) {
      throw new Error(
        `Stage Gate Failed (SPEC -> IMPLEMENT): '02-spec.md' must document the agreed test seams ('Testing Decisions').`
      );
    }

    const tickets = loadTickets(runDir);
    if (tickets.length === 0) {
      throw new Error(
        `Stage Gate Failed (SPEC -> IMPLEMENT): At least one vertical slice ticket must exist in 'tickets/*.md'.`
      );
    }
    validateTicketGraph(tickets);

    // In interactive mode, pause once for human approval of Spec & Seams before starting TDD loop
    if (state.mode === 'interactive' && !state.spec_approved) {
      state.status = 'WAITING_FOR_HUMAN';
      state.waiting_reason =
        'Confirm the Spec, Test Seams (02-spec.md), and Tracer-Bullet Tickets (tickets/*.md) with the user, then run approve.';
      state.history.push({
        at: new Date().toISOString(),
        event: 'WAIT_SPEC_APPROVAL',
        stage: 'SPEC',
      });
      return saveRunState(runDir, state);
    }

    state.stage = 'IMPLEMENT';
    state.status = 'ACTIVE';
    state.waiting_reason = null;
    state.history.push({
      at: new Date().toISOString(),
      event: 'ADVANCE',
      from: 'SPEC',
      to: 'IMPLEMENT',
    });
    return saveRunState(runDir, state);
  }

  if (state.stage === 'IMPLEMENT') {
    const tickets = loadTickets(runDir);
    const frontier = computeFrontier(tickets);
    if (!frontier.all_done) {
      throw new Error(
        `Stage Gate Failed (IMPLEMENT -> REVIEW): ${frontier.total - frontier.done.length} of ${frontier.total} ticket(s) are not yet 'done'.`
      );
    }

    state.stage = 'REVIEW';
    state.status = 'ACTIVE';
    state.review_round = (state.review_round || 0) + 1;
    state.history.push({
      at: new Date().toISOString(),
      event: 'ADVANCE',
      from: 'IMPLEMENT',
      to: 'REVIEW',
      review_round: state.review_round,
    });
    return saveRunState(runDir, state);
  }

  if (state.stage === 'REVIEW') {
    const round = state.review_round || 1;
    const stdReport = parseReviewReport(path.join(runDir, 'reviews', `round-${round}-standards.md`));
    const specReport = parseReviewReport(path.join(runDir, 'reviews', `round-${round}-spec.md`));

    if (!stdReport.exists || !specReport.exists) {
      throw new Error(
        `Stage Gate Failed (REVIEW): Both 'reviews/round-${round}-standards.md' and 'reviews/round-${round}-spec.md' must exist.`
      );
    }
    if (!stdReport.verdict || !specReport.verdict) {
      throw new Error(
        `Stage Gate Failed (REVIEW): Both review files must declare '**Verdict:** PASS' or '**Verdict:** FAIL'.`
      );
    }

    if (stdReport.verdict === 'PASS' && specReport.verdict === 'PASS') {
      state.stage = 'PR';
      state.status = 'ACTIVE';
      state.history.push({
        at: new Date().toISOString(),
        event: 'REVIEW_PASSED',
        round,
        from: 'REVIEW',
        to: 'PR',
      });
      return saveRunState(runDir, state);
    }

    // At least one axis failed
    if (round >= (state.max_review_rounds || 3)) {
      state.status = 'BLOCKED_NEEDS_HUMAN';
      state.blocked_reason = `Review failed at Round ${round} (max_review_rounds=${state.max_review_rounds} reached). Human review required.`;
      state.history.push({
        at: new Date().toISOString(),
        event: 'REVIEW_MAX_ROUNDS_EXCEEDED',
        round,
      });
      return saveRunState(runDir, state);
    }

    // Create a remediation ticket in tickets/ so a fresh slice-builder fixes the findings
    const existingTickets = loadTickets(runDir);
    const nextNum = String(existingTickets.length + 1).padStart(2, '0');
    const fixSlug = `${nextNum}-review-round-${round}-fixes.md`;
    const fixPath = path.join(runDir, 'tickets', fixSlug);

    const combinedFindings = [
      ...(stdReport.verdict === 'FAIL'
        ? stdReport.findings.map((f) => `[Standards] ${f}`)
        : []),
      ...(specReport.verdict === 'FAIL' ? specReport.findings.map((f) => `[Spec] ${f}`) : []),
    ];
    const criteriaList =
      combinedFindings.length > 0
        ? combinedFindings.map((f) => `- [ ] ${f}`).join('\n')
        : `- [ ] Resolve all findings in reviews/round-${round}-standards.md and reviews/round-${round}-spec.md`;

    const fixTicketMd = `# ${nextNum}: Remediation for Review Round ${round}

**What to build:** Resolve all findings flagged in Two-Axis Review Round ${round} ([round-${round}-standards.md](../reviews/round-${round}-standards.md) and [round-${round}-spec.md](../reviews/round-${round}-spec.md)).
**Seam:** Existing seams from 02-spec.md
**Blocked by:** None
**Status:** ready-for-agent

## Acceptance criteria
${criteriaList}
`;
    fs.writeFileSync(fixPath, fixTicketMd, 'utf8');

    state.stage = 'IMPLEMENT';
    state.status = 'ACTIVE';
    state.history.push({
      at: new Date().toISOString(),
      event: 'REVIEW_FAILED_REMEDIATION_CREATED',
      round,
      remediation_ticket: nextNum,
      from: 'REVIEW',
      to: 'IMPLEMENT',
    });
    return saveRunState(runDir, state);
  }

  if (state.stage === 'PR') {
    const prPath = path.join(runDir, '05-pr.md');
    if (!fs.existsSync(prPath)) {
      throw new Error(`Stage Gate Failed (PR -> DONE): '05-pr.md' does not exist.`);
    }
    state.stage = 'DONE';
    state.status = 'COMPLETED';
    state.history.push({
      at: new Date().toISOString(),
      event: 'ADVANCE',
      from: 'PR',
      to: 'DONE',
    });
    return saveRunState(runDir, state);
  }

  return saveRunState(runDir, state);
}

/**
 * Record human approval to clear WAITING_FOR_HUMAN and advance if waiting at SPEC gate.
 */
export function approveRun(rootDir, runId = 'latest', note = 'Approved by user') {
  const runDir = resolveRunDir(rootDir, runId);
  const state = JSON.parse(fs.readFileSync(path.join(runDir, 'state.json'), 'utf8'));

  state.status = 'ACTIVE';
  state.waiting_reason = null;
  state.blocked_reason = null;
  if (state.stage === 'SPEC') {
    state.spec_approved = true;
  }

  state.decisions = state.decisions || [];
  state.decisions.push({
    at: new Date().toISOString(),
    stage: state.stage,
    text: note,
  });

  state.history.push({
    at: new Date().toISOString(),
    event: 'HUMAN_APPROVED',
    stage: state.stage,
    note,
  });

  saveRunState(runDir, state);

  // If we were at the SPEC gate waiting for human approval, automatically advance to IMPLEMENT
  if (state.stage === 'SPEC' && state.spec_approved) {
    return advanceStage(rootDir, state.run_id);
  }
  return getRunStatus(rootDir, state.run_id);
}

/**
 * Record a key domain or architectural decision in state.json and PROGRESS.md.
 */
export function recordDecision(rootDir, runId, decisionText) {
  const runDir = resolveRunDir(rootDir, runId);
  const state = JSON.parse(fs.readFileSync(path.join(runDir, 'state.json'), 'utf8'));
  state.decisions = state.decisions || [];
  state.decisions.push({
    at: new Date().toISOString(),
    stage: state.stage,
    text: decisionText,
  });
  return saveRunState(runDir, state);
}

/**
 * Simple CLI argument parser.
 */
// Flags that never take a value, so `init --afk my-slug` keeps `my-slug` as a positional.
const BOOLEAN_FLAGS = new Set(['afk', 'check-all', 'allow-dirty', 'use-current-branch', 'help']);

function parseCliArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (BOOLEAN_FLAGS.has(key) || !next || next.startsWith('--')) {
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

/**
 * CLI Entrypoint
 */
function runCli() {
  const { positional, flags } = parseCliArgs(process.argv.slice(2));
  const cmd = positional[0] || 'status';
  const rootDir = path.resolve(flags.root || process.cwd());

  try {
    switch (cmd) {
      case 'setup': {
        const cfg = setupFactory(rootDir, {
          language: flags.language,
          testCmd: flags['test-cmd'],
          typecheckCmd: flags['typecheck-cmd'],
          lintCmd: flags['lint-cmd'],
          tracker: flags.tracker,
          baseBranch: flags['base-branch'],
          mode: flags.mode,
          maxReviewRounds: flags['max-review-rounds'],
        });
        console.log(JSON.stringify(cfg, null, 2));
        break;
      }
      case 'init': {
        const slugOrTitle = positional[1] || flags.slug || flags.title || 'run';
        const res = initRun(rootDir, {
          slug: flags.slug || slugOrTitle,
          title: flags.title || slugOrTitle,
          prompt: flags.prompt || positional.slice(1).join(' ') || slugOrTitle,
          mode: flags.afk ? 'afk' : flags.mode,
          issue: flags.issue,
          branch: flags.branch,
          baseSha: flags.base,
          allowDirty: Boolean(flags['allow-dirty']),
          useCurrentBranch: Boolean(flags['use-current-branch']),
        });
        console.log(JSON.stringify(res, null, 2));
        break;
      }
      case 'list': {
        console.log(JSON.stringify(listRuns(rootDir), null, 2));
        break;
      }
      case 'status': {
        const target = positional[1];
        if (!target) {
          const runs = listRuns(rootDir);
          if (runs.length === 0) {
            console.log(JSON.stringify({ runs: [], message: 'No factory runs found.' }, null, 2));
          } else {
            console.log(JSON.stringify(getRunStatus(rootDir, 'latest'), null, 2));
          }
        } else {
          console.log(JSON.stringify(getRunStatus(rootDir, target), null, 2));
        }
        break;
      }
      case 'frontier': {
        const st = getRunStatus(rootDir, positional[1] || 'latest');
        console.log(JSON.stringify(st.frontier, null, 2));
        break;
      }
      case 'claim-ticket': {
        const runId = positional.length >= 3 ? positional[1] : 'latest';
        const ticketId = positional.length >= 3 ? positional[2] : positional[1];
        const st = claimTicket(rootDir, runId, ticketId);
        console.log(JSON.stringify(st, null, 2));
        break;
      }
      case 'complete-ticket': {
        const runId = positional.length >= 3 ? positional[1] : 'latest';
        const ticketId = positional.length >= 3 ? positional[2] : positional[1];
        const st = completeTicket(rootDir, runId, ticketId, {
          commit: flags.commit,
          checkAll: Boolean(flags['check-all']),
          verification: flags.verification,
        });
        console.log(JSON.stringify(st, null, 2));
        break;
      }
      case 'advance': {
        const st = advanceStage(rootDir, positional[1] || 'latest');
        console.log(JSON.stringify(st, null, 2));
        break;
      }
      case 'approve': {
        const runId = positional[1] || 'latest';
        const note = flags.note || positional.slice(2).join(' ') || 'Approved by user';
        const st = approveRun(rootDir, runId, note);
        console.log(JSON.stringify(st, null, 2));
        break;
      }
      case 'record-decision': {
        const runId = positional.length >= 3 ? positional[1] : 'latest';
        const text = positional.length >= 3 ? positional.slice(2).join(' ') : positional[1];
        const st = recordDecision(rootDir, runId, text);
        console.log(JSON.stringify(st, null, 2));
        break;
      }
      default:
        console.error(
          `Unknown command '${cmd}'. Available commands: setup, init, list, status, frontier, claim-ticket, complete-ticket, advance, approve, record-decision`
        );
        process.exit(1);
    }
  } catch (err) {
    console.error(JSON.stringify({ error: err.message }, null, 2));
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  runCli();
}
