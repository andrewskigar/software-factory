// Git-backed gate behaviour: commit/test-change checks, per-component verification, baselines for
// existing repos, the quick lane, the security review axis, and next_action context for agents.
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
  claimTicket,
  completeTicket,
  advanceStage,
  resolveRunDir,
  verifyRun,
} from '../.agents/skills/factory/scripts/factory-state.mjs';

const PASS = 'node -e "process.exit(0)"';
const FAIL = 'node -e "console.error(\'old lint debt\'); process.exit(1)"';

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function write(root, rel, content) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
}

/** Git repo on master whose .factory/config.json is committed-ignored and written by the caller. */
function makeRepo(t, files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-gate-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  git(dir, 'init', '-q', '-b', 'master');
  git(dir, 'config', 'user.email', 'factory@example.com');
  git(dir, 'config', 'user.name', 'Factory Test');
  git(dir, 'config', 'commit.gpgsign', 'false');
  write(dir, '.gitignore', '.factory/\n');
  write(dir, 'README.md', '# app\n');
  for (const [rel, content] of Object.entries(files)) write(dir, rel, content);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'initial');
  return dir;
}

function commitFiles(repo, files, message = 'slice') {
  for (const [rel, content] of Object.entries(files)) write(repo, rel, content);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', message);
  return git(repo, 'rev-parse', '--short', 'HEAD');
}

function writeConfig(repo, components, extra = {}) {
  write(repo, '.factory/config.json', { version: 2, base_branch: 'master', tracker: 'local', components, ...extra });
}

const component = (name, p, commands, scoped = {}) => ({
  name,
  path: p,
  language: 'javascript',
  project_type: 'library',
  commands: { test: PASS, ...commands },
  scoped_commands: scoped,
});

const BRIEF = '**Status:** ready-for-agent\n**Summary:** Round discounts half-even\n**Seam:** `applyDiscount(cart)`\n**Desired behavior:** X\n**Acceptance criteria:**\n- [ ] rounds 2.345 to 2.34\n- [ ] rounds 2.355 to 2.36\n';
const SPEC = '## Testing Decisions\n- **Seam:** `applyDiscount`\n';

function ticket(id, { component: comp, blockedBy = 'None', extra = '' } = {}) {
  return `# ${id}: Slice ${id}\n\n**What to build:** x\n**Seam:** \`fn\`\n${comp ? `**Component:** ${comp}\n` : ''}**Blocked by:** ${blockedBy}\n${extra}**Status:** ready-for-agent\n\n## Acceptance criteria\n- [ ] works\n`;
}

/** Drive an AFK run to IMPLEMENT with the given tickets. */
function toImplement(repo, tickets, initOptions = {}) {
  const run = initRun(repo, { slug: 'gate', prompt: 'p', mode: 'afk', ...initOptions });
  const runDir = resolveRunDir(repo, run.run_id);
  write(runDir, '01-brief.md', BRIEF);
  advanceStage(repo, run.run_id);
  write(runDir, '02-spec.md', SPEC);
  for (const [file, md] of Object.entries(tickets)) write(runDir, `tickets/${file}`, md);
  const st = advanceStage(repo, run.run_id);
  assert.equal(st.stage, 'IMPLEMENT');
  return { runId: run.run_id, runDir };
}

function tick(runDir, file) {
  const p = path.join(runDir, 'tickets', file);
  fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/- \[ \]/g, '- [x]'));
}

test('gate: rejects a dirty tree, a commit that is not new, and a slice without a test change', (t) => {
  const repo = makeRepo(t);
  writeConfig(repo, [component('root', '.', {})]);
  const { runId, runDir } = toImplement(repo, { '01-a.md': ticket('01') });
  claimTicket(repo, runId, '01');
  tick(runDir, '01-a.md');

  // Nothing committed yet: HEAD is the base commit.
  assert.throws(() => completeTicket(repo, runId, '01'), /already part of the base/);

  write(repo, 'src/feature.js', 'export const x = 1;\n');
  assert.throws(() => completeTicket(repo, runId, '01'), /uncommitted changes/);

  commitFiles(repo, {});
  assert.throws(() => completeTicket(repo, runId, '01'), /none of the files changed .* is a test file/);

  const sha = commitFiles(repo, { 'tests/feature.test.js': 'test\n' });
  const done = completeTicket(repo, runId, '01', { commit: sha });
  assert.equal(done.ticket_summary.done, 1);
});

test('gate: a ticket marked "Test change: not-required" passes without a test file', (t) => {
  const repo = makeRepo(t);
  writeConfig(repo, [component('root', '.', {})]);
  const { runId, runDir } = toImplement(repo, {
    '01-a.md': ticket('01', { extra: '**Test change:** not-required — dependency bump only\n' }),
  });
  claimTicket(repo, runId, '01');
  tick(runDir, '01-a.md');
  commitFiles(repo, { 'package.json': '{}' });
  assert.equal(completeTicket(repo, runId, '01').ticket_summary.done, 1);
});

test('gate: the test-change check only looks at commits since the previous completed ticket', (t) => {
  const repo = makeRepo(t);
  writeConfig(repo, [component('root', '.', {})]);
  const { runId, runDir } = toImplement(repo, { '01-a.md': ticket('01'), '02-b.md': ticket('02', { blockedBy: '01' }) });
  claimTicket(repo, runId, '01');
  tick(runDir, '01-a.md');
  commitFiles(repo, { 'tests/a.test.js': 'a\n', 'src/a.js': 'a\n' });
  completeTicket(repo, runId, '01');

  claimTicket(repo, runId, '02');
  tick(runDir, '02-b.md');
  commitFiles(repo, { 'src/b.js': 'b\n' });
  assert.throws(() => completeTicket(repo, runId, '02'), /is a test file/);
});

test('components: SPEC gate requires **Component:** in a multi-component repo; the gate runs only that component', (t) => {
  const repo = makeRepo(t);
  writeConfig(repo, [
    component('backend', 'backend', { lint: PASS }),
    component('frontend', 'frontend', { test: FAIL }),
  ]);
  fs.mkdirSync(path.join(repo, 'backend'));
  fs.mkdirSync(path.join(repo, 'frontend'));

  // frontend's tests fail on the base commit; accepting that must not affect a backend-only ticket.
  const run = initRun(repo, { slug: 'multi', prompt: 'p', mode: 'afk', acceptBaseline: true });
  const runDir = resolveRunDir(repo, run.run_id);
  write(runDir, '01-brief.md', BRIEF);
  advanceStage(repo, run.run_id);
  write(runDir, '02-spec.md', SPEC);
  write(runDir, 'tickets/01-a.md', ticket('01'));
  assert.throws(() => advanceStage(repo, run.run_id), /no '\*\*Component:\*\*' line/);
  write(runDir, 'tickets/01-a.md', ticket('01', { component: 'mobile' }));
  assert.throws(() => advanceStage(repo, run.run_id), /unknown component\(s\): mobile/);
  write(runDir, 'tickets/01-a.md', ticket('01', { component: 'backend' }));
  assert.equal(advanceStage(repo, run.run_id).stage, 'IMPLEMENT');

  const status = getRunStatus(repo, run.run_id);
  assert.deepEqual(status.next_action.components, ['backend']);

  claimTicket(repo, run.run_id, '01');
  tick(runDir, '01-a.md');
  commitFiles(repo, { 'backend/tests/a.test.js': 'a\n' });
  const done = completeTicket(repo, run.run_id, '01');
  const last = done.history.at(-1);
  assert.deepEqual(last.components, ['backend']);
  assert.deepEqual(
    last.verified.map((v) => `${v.component}:${v.name}`),
    ['backend:test_cmd', 'backend:lint_cmd']
  );
});

test('baseline: init refuses when checks already fail, and --accept-baseline gates them on changed files only', (t) => {
  const scopedLint =
    'node -e "process.exit(process.argv.slice(1).some(a => a.endsWith(\'feature.js\')) ? 0 : 3)" {files}';
  const repo = makeRepo(t);
  writeConfig(repo, [
    {
      ...component('root', '.', { lint: FAIL, typecheck: FAIL }),
      extensions: ['.js'],
      scoped_commands: { lint: scopedLint },
    },
  ]);

  assert.throws(() => initRun(repo, { slug: 'b1', prompt: 'p', mode: 'afk' }), /already fail[\s\S]*root:lint[\s\S]*--accept-baseline/);
  assert.equal(git(repo, 'branch', '--show-current'), 'master', 'a refused init must not create the run branch');

  const { runId, runDir } = toImplement(repo, { '01-a.md': ticket('01') }, { acceptBaseline: true });
  const st = getRunStatus(repo, runId);
  assert.deepEqual(st.baseline.failing.sort(), ['root:lint', 'root:typecheck']);
  assert.match(fs.readFileSync(path.join(runDir, 'PROGRESS.md'), 'utf8'), /Baseline/);

  claimTicket(repo, runId, '01');
  tick(runDir, '01-a.md');
  commitFiles(repo, { 'src/feature.js': 'x\n', 'tests/feature.test.js': 't\n' });
  const done = completeTicket(repo, runId, '01');
  const last = done.history.at(-1);
  const lint = last.verified.find((v) => v.name === 'lint_cmd');
  assert.equal(lint.mode, 'scoped');
  assert.match(lint.command, /"src\/feature\.js"/);
  assert.deepEqual(last.skipped.map((s) => s.step), ['typecheck']);

  const verified = verifyRun(repo, runId);
  assert.equal(verified.passed, true);
});

test('ticket_verification "scoped" uses scoped commands for tickets but verify still runs full commands', (t) => {
  const repo = makeRepo(t);
  writeConfig(
    repo,
    [{ ...component('root', '.', { test: PASS }), scoped_commands: { test: `${PASS} {files}` } }],
    { ticket_verification: 'scoped' }
  );
  const { runId, runDir } = toImplement(repo, { '01-a.md': ticket('01') });
  claimTicket(repo, runId, '01');
  tick(runDir, '01-a.md');
  commitFiles(repo, { 'tests/a.test.js': 'a\n' });
  const done = completeTicket(repo, runId, '01');
  assert.equal(done.history.at(-1).verified[0].mode, 'scoped');
  assert.equal(verifyRun(repo, runId).results[0].mode, 'full');
});

test('quick lane: TRIAGE goes straight to IMPLEMENT with one ticket built from the brief', (t) => {
  const repo = makeRepo(t);
  writeConfig(repo, [component('root', '.', {})]);
  const run = initRun(repo, { slug: 'quick', prompt: 'fix rounding', mode: 'interactive', lane: 'quick' });
  assert.equal(run.lane, 'quick');
  assert.match(getRunStatus(repo, run.run_id).next_action.summary, /Quick lane/);

  const runDir = resolveRunDir(repo, run.run_id);
  write(runDir, '01-brief.md', BRIEF);
  const st = advanceStage(repo, run.run_id);
  assert.equal(st.stage, 'IMPLEMENT');
  assert.equal(st.status, 'ACTIVE', 'quick lane needs no spec approval');
  assert.equal(st.frontier.total, 1);
  const ticketMd = fs.readFileSync(path.join(runDir, 'tickets', st.frontier.unblocked[0].file), 'utf8');
  assert.match(ticketMd, /\*\*Seam:\*\* `applyDiscount\(cart\)`/);
  assert.match(ticketMd, /- \[ \] rounds 2\.345 to 2\.34/);
  assert.match(ticketMd, /- \[ \] rounds 2\.355 to 2\.36/);
  assert.ok(fs.existsSync(path.join(runDir, '02-spec.md')));
});

test('security axis: REVIEW waits for the security report and a security FAIL becomes remediation', (t) => {
  const repo = makeRepo(t);
  writeConfig(repo, [{ ...component('api', '.', {}), project_type: 'backend' }], { security_review: 'auto' });
  const { runId, runDir } = toImplement(repo, { '01-a.md': ticket('01') });
  claimTicket(repo, runId, '01');
  tick(runDir, '01-a.md');
  commitFiles(repo, { 'tests/a.test.js': 'a\n' });
  completeTicket(repo, runId, '01');
  const review = advanceStage(repo, runId);
  assert.equal(review.stage, 'REVIEW');
  assert.deepEqual(review.next_action.subagents, ['standards-reviewer', 'spec-reviewer', 'security-reviewer']);

  write(runDir, 'reviews/round-1-standards.md', '**Verdict:** PASS\n');
  write(runDir, 'reviews/round-1-spec.md', '**Verdict:** PASS\n');
  assert.throws(() => advanceStage(repo, runId), /round-1-security\.md/);
  write(
    runDir,
    'reviews/round-1-security.md',
    '# Security Review (Round 1)\n\n**Verdict:** FAIL\n\n## Findings\n- `OrderController:show` — missing ownership check (IDOR)\n'
  );
  const back = advanceStage(repo, runId);
  assert.equal(back.stage, 'IMPLEMENT');
  const fix = fs.readFileSync(path.join(runDir, 'tickets', '02-review-round-1-fixes.md'), 'utf8');
  assert.match(fix, /\[Security\] `OrderController:show` — missing ownership check/);
  assert.match(fix, /\*\*Test change:\*\* not-required/);
});

test('next_action gives sub-agents absolute prompt and pack paths that exist', (t) => {
  const repo = makeRepo(t);
  writeConfig(repo, [{ ...component('web', '.', {}), language: 'typescript', frameworks: ['react'], project_type: 'frontend' }]);
  const { runId } = toImplement(repo, { '01-a.md': ticket('01') });
  const action = getRunStatus(repo, runId).next_action;
  assert.equal(action.action, 'CLAIM_AND_SPAWN_SLICE_BUILDER');
  assert.ok(fs.existsSync(action.prompt_file), action.prompt_file);
  const names = action.packs.map((p) => path.basename(p));
  assert.deepEqual(names, ['precedence.md', 'javascript.md', 'typescript.md', 'react.md', 'seams.md']);
  for (const pack of action.packs) assert.ok(fs.existsSync(pack), pack);
  assert.match(action.claim_command, /factory-state\.mjs" claim-ticket /);
  assert.match(action.complete_command, /complete-ticket .* --commit <sha>/);
});
