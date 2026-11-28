// The Run module: owns a Factory Run's folder (.factory/runs/<run-id>/), its Run State (state.json),
// its Run History and PROGRESS.md. Every change goes through `update`, which stamps one history
// entry and saves state.json and PROGRESS.md together. It reads the Stage pipeline to build the run's
// view (Next Action, stage bar) but never runs a Stage Gate; commands do that.
import fs from 'node:fs';
import path from 'node:path';

import * as pipeline from './stages.mjs';

const runsRootOf = (rootDir) => path.join(rootDir, '.factory', 'runs');
const DERIVED = ['ticket_summary', 'frontier', 'next_action', '_runDir'];

/** Write a file via temp-file + rename so a crash mid-write never leaves truncated JSON. */
function writeFileAtomic(filePath, content) {
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

const readState = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));

/** Run State as saved: the facts a run owns, never data derived from its artifacts. */
function factsOf(state) {
  const facts = { ...state };
  for (const key of DERIVED) delete facts[key];
  return facts;
}

// ---------------------------------------------------------------------------
// PROGRESS.md
// ---------------------------------------------------------------------------

function baselineLine(state) {
  const baseline = state.baseline;
  if (!baseline) return '';
  if (baseline.failing.length === 0) return `- **Baseline**: all checks green at \`${baseline.sha}\`\n`;
  return `- **Baseline**: already failing before this run (gated on changed files only, or not gated): ${baseline.failing.map((f) => `\`${f}\``).join(', ')}\n`;
}

function renderProgress(dir, view) {
  const { frontier, next_action: nextAction } = view;
  const stageOrder = pipeline.PIPELINE.map((s) => s.name);
  const currentIdx = stageOrder.indexOf(view.stage);
  const artifactLines = pipeline.PIPELINE.filter((s) => s.artifact)
    .map(({ artifact: { file, label } }) => `- ${label}: ${fs.existsSync(path.join(dir, file)) ? `[${file}](./${file})` : '_Pending_'}`)
    .join('\n');

  const stageBar = stageOrder
    .map((s, idx) => {
      if (view.stage === 'DONE' || idx < currentIdx) return `[x] ${s}`;
      if (idx === currentIdx) return `[>] **${s}** (${view.status})`;
      return `[ ] ${s}`;
    })
    .join('  →  ');

  const link = (t) => `[tickets/${t.file}](./tickets/${t.file})`;
  const ticketLines =
    frontier.total === 0
      ? '_No tickets generated yet._'
      : [
          ...frontier.done.map((t) => `- [x] **${t.id}: ${t.title}** (\`done\`${t.commit ? `, commit \`${t.commit}\`` : ''}) — ${link(t)}`),
          ...frontier.claimed.map((t) => `- [/] **${t.id}: ${t.title}** (\`claimed\`) — ${link(t)}`),
          ...frontier.unblocked.map((t) => `- [ ] **${t.id}: ${t.title}** (\`ready — on frontier\`) — ${link(t)}`),
          ...frontier.blocked.map((t) => `- [ ] **${t.id}: ${t.title}** (\`blocked by: ${t.open_blockers.join(', ')}\`) — ${link(t)}`),
        ].join('\n');

  const decisionsLines =
    (view.decisions || []).length === 0
      ? '_No decisions recorded yet._'
      : view.decisions.map((d) => `- **${d.at.slice(0, 10)}**: ${d.text}`).join('\n');

  return `# Factory Run: ${view.title}

- **Run ID**: \`${view.run_id}\`
- **Mode**: \`${view.mode}\`
- **Issue / Ref**: ${view.issue || 'Local prompt'}
- **Branch**: \`${view.branch || 'n/a'}\` (base: \`${view.base_branch || 'unknown'}\` @ \`${view.base_sha || 'unknown'}\`)
- **Lane**: \`${view.lane || 'standard'}\`${view.lane === 'quick' ? ' (SPEC skipped)' : ''}
- **Review Round**: ${view.review_round} / ${view.max_review_rounds} (axes: ${pipeline.reviewAxes(view).join(', ')})
${baselineLine(view)}
## Pipeline Progress

${stageBar}

## Next Orchestrator Action

> **${nextAction.action}**: ${nextAction.summary}

## Artifacts

- Problem Input: [00-problem.md](./00-problem.md)
${artifactLines}

## Tracer-Bullet Tickets (${frontier.done.length}/${frontier.total} Done)

${ticketLines}

## Decisions So Far

${decisionsLines}
`;
}

// ---------------------------------------------------------------------------
// A run
// ---------------------------------------------------------------------------

/**
 * `config` is the repo's factory config (or null), `dispatch` the run-specific strings the Stage
 * pipeline puts into the Next Action, `now` the clock (defaults to the real one).
 */
function runAt(dir, { config = null, dispatch = null, now = () => new Date() } = {}) {
  let state = readState(dir);

  const tickets = () => pipeline.ticketsFor(dir, config);

  /** Run State plus what is derived from the artifacts: ticket counts, the Frontier and the Next Action. */
  function view() {
    if (!dispatch) throw new Error(`Opening run '${state.run_id}' without { dispatch }: it cannot build a view.`);
    const opened = tickets();
    const frontier = opened.frontier();
    const facts = factsOf(state);
    const withSummary = {
      ...facts,
      ticket_summary: {
        total: frontier.total,
        done: frontier.done.length,
        unblocked: frontier.unblocked.map((t) => t.id),
        claimed: frontier.claimed.map((t) => t.id),
        blocked: frontier.blocked.map((t) => t.id),
      },
    };
    const nextAction = pipeline.nextAction({ runDir: dir, state: withSummary, config, tickets: opened }, dispatch);
    return { ...withSummary, frontier, next_action: nextAction };
  }

  /** Rewrite PROGRESS.md from the current view (only when it changed); never touches state.json. */
  function refreshProgress(current = view()) {
    const progressPath = path.join(dir, 'PROGRESS.md');
    const markdown = renderProgress(dir, current);
    const existing = fs.existsSync(progressPath) ? fs.readFileSync(progressPath, 'utf8') : null;
    if (existing !== markdown) writeFileAtomic(progressPath, markdown);
    return current;
  }

  /**
   * Apply one change: `change(draft, { at })` edits a copy of the Run State or returns a replacement.
   * The run gets one history entry `{ at, event, stage, ...detail }` (stage: where the change left it),
   * a new `updated_at` (which decides the latest run), and state.json and PROGRESS.md are saved together.
   */
  function update(event, detail, change) {
    const at = now().toISOString();
    const draft = structuredClone(factsOf(state));
    const next = change(draft, { at }) ?? draft;
    next.history = [...(next.history || []), { at, event, stage: next.stage, ...detail }];
    next.updated_at = at;
    writeFileAtomic(path.join(dir, 'state.json'), JSON.stringify(factsOf(next), null, 2) + '\n');
    state = factsOf(next);
    return refreshProgress();
  }

  return {
    dir,
    get state() {
      return structuredClone(state);
    },
    tickets,
    view,
    refreshProgress,
    update,
  };
}

/** Folders under .factory/runs/ that hold a state.json. */
function runDirs(rootDir) {
  const root = runsRootOf(rootDir);
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(root, d.name, 'state.json')))
    .map((d) => path.join(root, d.name));
}

/** Every run in the repo, the most recently updated first. */
export function allRuns(rootDir, options = {}) {
  return runDirs(rootDir)
    .map((dir) => runAt(dir, options))
    .sort((a, b) => {
      const stamp = (run) => run.state.updated_at || run.state.created_at || '';
      return stamp(b).localeCompare(stamp(a));
    });
}

/** Open a run by id, by the slug its id ends with, or `latest` (the most recently updated). */
export function openRun(rootDir, runId = 'latest', options = {}) {
  const root = runsRootOf(rootDir);
  const dirs = runDirs(rootDir);
  if (dirs.length === 0) throw new Error(`No factory runs found in ${root}. Run 'factory-state init' first.`);
  if (!runId || runId === 'latest') return allRuns(rootDir, options)[0];

  const matches = dirs.filter((dir) => path.basename(dir) === runId);
  const bySlug = matches.length > 0 ? matches : dirs.filter((dir) => path.basename(dir).endsWith(`-${runId}`));
  if (bySlug.length === 1) return runAt(bySlug[0], options);
  throw new Error(`Factory run '${runId}' not found in ${root}.`);
}

/**
 * Create a run from its initial `facts` (Run State fields, `run_id` included), the raw `request`
 * for 00-problem.md and the INIT `note`. It starts ACTIVE in the first Stage.
 */
export function createRun(rootDir, { facts, request, note }, options = {}) {
  const runId = facts.run_id;
  const dir = path.join(runsRootOf(rootDir), runId);
  if (fs.existsSync(path.join(dir, 'state.json'))) {
    throw new Error(`Factory run '${runId}' already exists. Resume it with 'resume ${runId}', or pick a different slug.`);
  }
  const at = (options.now || (() => new Date()))().toISOString();
  for (const sub of ['tickets', 'research', 'reviews']) fs.mkdirSync(path.join(dir, sub), { recursive: true });
  fs.writeFileSync(
    path.join(dir, '00-problem.md'),
    `# Problem Statement

- **Run ID:** ${runId}
- **Issue Reference:** ${facts.issue || 'None'}
- **Created At:** ${at}

## Raw Request

${request || facts.title}
`,
    'utf8'
  );

  const stage = pipeline.PIPELINE[0].name;
  const state = {
    ...facts,
    stage,
    status: 'ACTIVE',
    review_round: 0,
    decisions: [],
    history: [{ at, event: 'INIT', stage, note }],
    created_at: at,
    updated_at: at,
  };
  writeFileAtomic(path.join(dir, 'state.json'), JSON.stringify(state, null, 2) + '\n');
  const run = runAt(dir, options);
  if (options.dispatch) run.refreshProgress();
  return run;
}
