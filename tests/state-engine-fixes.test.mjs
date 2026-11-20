// Regression tests for state-engine correctness fixes:
//   1. complete-ticket is a real gate (claimed status + verification commands must pass)
//   2. read-only commands (status/list/frontier) never change which run is "latest"
//   3. init creates a dedicated feature branch and refuses a dirty working tree
//   4. base branch detection falls back to local main/master when there is no remote
//   5. the SPEC gate rejects tickets blocked by unknown ticket IDs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

import {
  setupFactory,
  initRun,
  getRunStatus,
  listRuns,
  claimTicket,
  completeTicket,
  advanceStage,
  resolveRunDir,
} from '../.agents/skills/factory/scripts/factory-state.mjs';

const PASS_CMD = 'node -e "process.exit(0)"';
const FAIL_CMD = 'node -e "console.error(\'1 failing: discount cap\'); process.exit(1)"';

function makeRepo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-fix-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function makeGitRepo(t, branch = 'master') {
  const dir = makeRepo(t);
  git(dir, 'init', '-q', '-b', branch);
  git(dir, 'config', 'user.email', 'factory@example.com');
  git(dir, 'config', 'user.name', 'Factory Test');
  git(dir, 'config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(dir, 'README.md'), '# app\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'initial');
  return dir;
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Drive a fresh AFK run to IMPLEMENT with the given tickets. */
function runAtImplement(repo, tickets, slug = 'gate') {
  const run = initRun(repo, { slug, prompt: 'p', mode: 'afk' });
  const runDir = resolveRunDir(repo, run.run_id);
  fs.writeFileSync(
    path.join(runDir, '01-brief.md'),
    '**Status:** ready-for-agent\n**Desired behavior:** X\n**Acceptance criteria:**\n- [ ] Y\n'
  );
  advanceStage(repo, run.run_id);
  fs.writeFileSync(path.join(runDir, '02-spec.md'), '## Testing Decisions\nSeam: f()\n');
  for (const [file, body] of Object.entries(tickets)) {
    fs.writeFileSync(path.join(runDir, 'tickets', file), body);
  }
  advanceStage(repo, run.run_id);
  return { runId: run.run_id, runDir };
}

const ticket = (id, blockedBy = 'None', box = ' ') =>
  `# ${id}: T${id}\n**Seam:** f()\n**Blocked by:** ${blockedBy}\n**Status:** ready-for-agent\n\n## Acceptance criteria\n- [${box}] behaves\n`;

function tickBoxes(runDir, file) {
  const p = path.join(runDir, 'tickets', file);
  fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/- \[ \]/g, '- [x]'));
}

// ---------------------------------------------------------------------------
// 1. complete-ticket gate
// ---------------------------------------------------------------------------

test('Fix 1a: complete-ticket refuses a ticket that was never claimed', (t) => {
  const repo = makeRepo(t);
  setupFactory(repo, { testCmd: PASS_CMD });
  const { runId, runDir } = runAtImplement(repo, { '01-a.md': ticket('01') });
  tickBoxes(runDir, '01-a.md');

  assert.throws(() => completeTicket(repo, runId, '01', { commit: 'abc' }), /must be claimed/i);
});

test('Fix 1b: complete-ticket refuses a blocked ticket even if someone ticked its boxes', (t) => {
  const repo = makeRepo(t);
  setupFactory(repo, { testCmd: PASS_CMD });
  const { runId, runDir } = runAtImplement(repo, {
    '01-a.md': ticket('01'),
    '02-b.md': ticket('02', '01', 'x'),
  });
  tickBoxes(runDir, '02-b.md');
  assert.throws(() => completeTicket(repo, runId, '02', {}), /must be claimed/i);
  assert.throws(() => claimTicket(repo, runId, '02'), /blocked/i);
});

test('Fix 1c: the --check-all bypass is gone; unticked criteria still block completion', (t) => {
  const repo = makeRepo(t);
  setupFactory(repo, { testCmd: PASS_CMD });
  const { runId } = runAtImplement(repo, { '01-a.md': ticket('01') });
  claimTicket(repo, runId, '01');

  assert.throws(() => completeTicket(repo, runId, '01', { checkAll: true }), /check-all.*removed/i);
  assert.throws(() => completeTicket(repo, runId, '01', {}), /unchecked/i);
});

test('Fix 1d: complete-ticket runs test_cmd and refuses on a failing suite', (t) => {
  const repo = makeRepo(t);
  setupFactory(repo, { testCmd: FAIL_CMD });
  const { runId, runDir } = runAtImplement(repo, { '01-a.md': ticket('01') });
  claimTicket(repo, runId, '01');
  tickBoxes(runDir, '01-a.md');

  assert.throws(() => completeTicket(repo, runId, '01', {}), /test_cmd failed[\s\S]*discount cap/i);
  const st = getRunStatus(repo, runId);
  assert.equal(st.frontier.done.length, 0, 'ticket must stay open after failed verification');
  assert.equal(st.frontier.claimed[0].id, '01');
});

test('Fix 1e: complete-ticket runs typecheck_cmd and lint_cmd too', (t) => {
  const repo = makeRepo(t);
  setupFactory(repo, { testCmd: PASS_CMD, typecheckCmd: PASS_CMD, lintCmd: FAIL_CMD });
  const { runId, runDir } = runAtImplement(repo, { '01-a.md': ticket('01') });
  claimTicket(repo, runId, '01');
  tickBoxes(runDir, '01-a.md');

  assert.throws(() => completeTicket(repo, runId, '01', {}), /lint_cmd failed/i);
});

test('Fix 1f: complete-ticket refuses when no test_cmd is configured', (t) => {
  const repo = makeRepo(t);
  setupFactory(repo, {});
  const { runId, runDir } = runAtImplement(repo, { '01-a.md': ticket('01') });
  claimTicket(repo, runId, '01');
  tickBoxes(runDir, '01-a.md');

  assert.throws(() => completeTicket(repo, runId, '01', {}), /no test command configured/i);
});

test('Fix 1g: a passing completion records the verified commands in the ticket and history', (t) => {
  const repo = makeRepo(t);
  setupFactory(repo, { testCmd: PASS_CMD, lintCmd: PASS_CMD });
  const { runId, runDir } = runAtImplement(repo, { '01-a.md': ticket('01') });
  claimTicket(repo, runId, '01');
  tickBoxes(runDir, '01-a.md');

  const st = completeTicket(repo, runId, '01', { commit: 'abc1234', verification: 'RED -> GREEN' });
  assert.equal(st.frontier.done.length, 1);
  const raw = fs.readFileSync(path.join(runDir, 'tickets', '01-a.md'), 'utf8');
  assert.match(raw, /\*\*Status:\*\* done/);
  assert.match(raw, /Gate verification/);
  assert.match(raw, /test_cmd.*PASS/);
  const last = st.history.at(-1);
  assert.equal(last.event, 'COMPLETE_TICKET');
  assert.deepEqual(last.verified.map((v) => v.name), ['test_cmd', 'lint_cmd']);
});

// ---------------------------------------------------------------------------
// 2. read-only commands do not change "latest"
// ---------------------------------------------------------------------------

test('Fix 2: status/list/frontier are read-only and never change which run is latest', (t) => {
  const repo = makeRepo(t);
  setupFactory(repo, {});
  const oldRun = initRun(repo, { slug: 'old-run' });
  sleep(15);
  const newRun = initRun(repo, { slug: 'new-run' });
  sleep(15);

  const oldStatePath = path.join(resolveRunDir(repo, oldRun.run_id), 'state.json');
  const before = fs.readFileSync(oldStatePath, 'utf8');

  getRunStatus(repo, oldRun.run_id);
  listRuns(repo);
  getRunStatus(repo, oldRun.run_id);

  assert.equal(path.basename(resolveRunDir(repo, 'latest')), newRun.run_id);
  assert.equal(fs.readFileSync(oldStatePath, 'utf8'), before, 'state.json must not be rewritten by a read');
});

test('Fix 2b: status still refreshes PROGRESS.md after an agent edits tickets', (t) => {
  const repo = makeRepo(t);
  setupFactory(repo, { testCmd: PASS_CMD });
  const { runId, runDir } = runAtImplement(repo, { '01-a.md': ticket('01') });
  fs.writeFileSync(path.join(runDir, 'tickets', '02-new.md'), ticket('02', '01'));

  getRunStatus(repo, runId);
  const progress = fs.readFileSync(path.join(runDir, 'PROGRESS.md'), 'utf8');
  assert.match(progress, /02: T02/);
});

// ---------------------------------------------------------------------------
// 3. init creates a feature branch and refuses a dirty tree
// ---------------------------------------------------------------------------

test('Fix 3a: init in a git repo on the base branch creates and switches to factory/<slug>', (t) => {
  const repo = makeGitRepo(t, 'master');
  setupFactory(repo, {});
  const baseSha = git(repo, 'rev-parse', '--short', 'HEAD');

  const run = initRun(repo, { slug: 'fix-rounding' });
  assert.equal(run.branch, 'factory/fix-rounding');
  assert.equal(git(repo, 'branch', '--show-current'), 'factory/fix-rounding');
  assert.equal(run.base_sha, baseSha);
  assert.equal(run.base_branch, 'master');
});

test('Fix 3b: init refuses a dirty working tree (but ignores .factory/ itself)', (t) => {
  const repo = makeGitRepo(t, 'master');
  setupFactory(repo, {}); // writes untracked .factory/config.json — must not count as dirty
  fs.writeFileSync(path.join(repo, 'README.md'), '# edited\n');

  assert.throws(() => initRun(repo, { slug: 'dirty' }), /uncommitted changes/i);
  assert.equal(git(repo, 'branch', '--show-current'), 'master', 'must not switch branches');
  assert.ok(!fs.existsSync(path.join(repo, '.factory', 'runs', `${new Date().toISOString().slice(0, 10)}-dirty`)));

  const run = initRun(repo, { slug: 'dirty', allowDirty: true });
  assert.equal(run.branch, 'factory/dirty');
});

test('Fix 3c: init refuses when the factory branch already exists, and honours --branch', (t) => {
  const repo = makeGitRepo(t, 'master');
  setupFactory(repo, {});
  git(repo, 'branch', 'factory/taken');

  assert.throws(() => initRun(repo, { slug: 'taken' }), /already exists/i);

  const run = initRun(repo, { slug: 'taken', branch: 'feature/custom' });
  assert.equal(run.branch, 'feature/custom');
  assert.equal(git(repo, 'branch', '--show-current'), 'feature/custom');
});

test('Fix 3d: --use-current-branch stays on a feature branch but never on the base branch', (t) => {
  const repo = makeGitRepo(t, 'master');
  setupFactory(repo, {});
  assert.throws(() => initRun(repo, { slug: 'x', useCurrentBranch: true }), /base branch/i);

  git(repo, 'switch', '-q', '-c', 'feature/mine');
  const run = initRun(repo, { slug: 'x', useCurrentBranch: true });
  assert.equal(run.branch, 'feature/mine');
});

// ---------------------------------------------------------------------------
// 4. base branch detection
// ---------------------------------------------------------------------------

test('Fix 4a: base branch falls back to local master when there is no remote', (t) => {
  const repo = makeGitRepo(t, 'master');
  assert.equal(setupFactory(repo, {}).base_branch, 'master');
});

test('Fix 4b: a stale base_branch in config that does not exist is re-detected', (t) => {
  const repo = makeGitRepo(t, 'master');
  fs.mkdirSync(path.join(repo, '.factory'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.factory', 'config.json'), JSON.stringify({ base_branch: 'main' }));
  assert.equal(setupFactory(repo, {}).base_branch, 'master');
});

test('Fix 4c: an explicit --base-branch always wins, and non-git dirs default to main', (t) => {
  const repo = makeGitRepo(t, 'master');
  assert.equal(setupFactory(repo, { baseBranch: 'develop' }).base_branch, 'develop');
  const plain = makeRepo(t);
  assert.equal(setupFactory(plain, {}).base_branch, 'main');
});

// ---------------------------------------------------------------------------
// 5. SPEC gate rejects dangling / duplicate ticket references
// ---------------------------------------------------------------------------

test('Fix 5a: SPEC gate rejects tickets blocked by unknown ticket IDs', (t) => {
  const repo = makeRepo(t);
  setupFactory(repo, {});
  const run = initRun(repo, { slug: 'dangling', mode: 'afk' });
  const runDir = resolveRunDir(repo, run.run_id);
  fs.writeFileSync(
    path.join(runDir, '01-brief.md'),
    '**Status:** ready-for-agent\n**Desired behavior:** X\n**Acceptance criteria:**\n- [ ] Y\n'
  );
  advanceStage(repo, run.run_id);
  fs.writeFileSync(path.join(runDir, '02-spec.md'), '## Testing Decisions\nSeam: f()\n');
  fs.writeFileSync(path.join(runDir, 'tickets', '01-a.md'), ticket('01'));
  fs.writeFileSync(path.join(runDir, 'tickets', '02-b.md'), ticket('02', '01, 99'));

  assert.throws(() => advanceStage(repo, run.run_id), /02.*unknown ticket.*99/i);

  fs.writeFileSync(path.join(runDir, 'tickets', '02-b.md'), ticket('02', '01'));
  assert.equal(advanceStage(repo, run.run_id).stage, 'IMPLEMENT');
});

test('Fix 5b: SPEC gate rejects duplicate ticket IDs', (t) => {
  const repo = makeRepo(t);
  setupFactory(repo, {});
  const run = initRun(repo, { slug: 'dupes', mode: 'afk' });
  const runDir = resolveRunDir(repo, run.run_id);
  fs.writeFileSync(
    path.join(runDir, '01-brief.md'),
    '**Status:** ready-for-agent\n**Desired behavior:** X\n**Acceptance criteria:**\n- [ ] Y\n'
  );
  advanceStage(repo, run.run_id);
  fs.writeFileSync(path.join(runDir, '02-spec.md'), '## Testing Decisions\nSeam: f()\n');
  fs.writeFileSync(path.join(runDir, 'tickets', '01-a.md'), ticket('01'));
  fs.writeFileSync(path.join(runDir, 'tickets', '01-b.md'), ticket('01'));

  assert.throws(() => advanceStage(repo, run.run_id), /duplicate ticket id.*01/i);
});
