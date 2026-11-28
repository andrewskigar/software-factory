// The Run module: a Factory Run's folder, Run State, Run History and PROGRESS.md, driven through
// createRun / openRun / update with a fake clock (no git, no CLI).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { allRuns, createRun, openRun } from '../.agents/skills/factory/scripts/lib/run.mjs';
import { tmpDir } from './support.mjs';

const DISPATCH = {
  cli: 'FACTORY',
  piRunner: 'PI run',
  promptFile: (name) => `/prompts/${name}.md`,
  packsFor: () => [],
};
const CONFIG = { components: [{ name: 'app' }] };

/** A clock that starts at `start` and moves one minute per reading. */
function clock(start = '2026-11-28T10:00:00.000Z') {
  let t = Date.parse(start);
  return () => {
    const now = new Date(t);
    t += 60_000;
    return now;
  };
}

const FACTS = (runId) => ({
  run_id: runId,
  title: 'Fix rounding',
  slug: 'fix-rounding',
  issue: null,
  mode: 'afk',
  lane: 'standard',
  branch: null,
  base_branch: 'main',
  base_sha: 'abc1234',
  strictness: 'greenfield',
  security_review: false,
  baseline: null,
  max_review_rounds: 3,
  spec_approved: true,
});

const open = (root, id, now = clock()) => openRun(root, id, { config: CONFIG, dispatch: DISPATCH, now });

function create(root, runId, now = clock()) {
  return createRun(
    root,
    { facts: FACTS(runId), request: 'round discounts half-even', note: 'Initialized standard run.' },
    { config: CONFIG, dispatch: DISPATCH, now }
  );
}

test('createRun lays out the run folder and records INIT in Run History', (t) => {
  const root = tmpDir(t, 'run-test-');
  const run = create(root, '2026-11-28-fix-rounding', clock('2026-11-28T10:00:00.000Z'));

  assert.equal(run.dir, path.join(root, '.factory', 'runs', '2026-11-28-fix-rounding'));
  for (const entry of ['tickets', 'research', 'reviews', '00-problem.md', 'state.json', 'PROGRESS.md']) {
    assert.ok(fs.existsSync(path.join(run.dir, entry)), `${entry} exists`);
  }
  assert.match(fs.readFileSync(path.join(run.dir, '00-problem.md'), 'utf8'), /## Raw Request\n\nround discounts half-even/);

  const saved = JSON.parse(fs.readFileSync(path.join(run.dir, 'state.json'), 'utf8'));
  assert.equal(saved.stage, 'TRIAGE');
  assert.equal(saved.status, 'ACTIVE');
  assert.equal(saved.review_round, 0);
  assert.deepEqual(saved.decisions, []);
  assert.deepEqual(saved.history, [
    { at: '2026-11-28T10:00:00.000Z', event: 'INIT', stage: 'TRIAGE', note: 'Initialized standard run.' },
  ]);
  assert.equal(saved.created_at, '2026-11-28T10:00:00.000Z');
  assert.equal(saved.updated_at, '2026-11-28T10:00:00.000Z');
});

test('createRun refuses a run id that already exists', (t) => {
  const root = tmpDir(t, 'run-test-');
  create(root, 'r1');
  assert.throws(() => create(root, 'r1'), /Factory run 'r1' already exists/);
});

test('Run State holds facts only: ticket counts and the Next Action live in the view', (t) => {
  const root = tmpDir(t, 'run-test-');
  const run = create(root, 'r1');
  fs.writeFileSync(path.join(run.dir, 'tickets', '01-a.md'), '# 01: A\n**Status:** done\n- [x] works\n');

  const view = open(root, 'r1').view();
  assert.equal(view.ticket_summary.done, 1);
  assert.equal(view.frontier.total, 1);
  assert.equal(view.next_action.action, 'SPAWN_SUBAGENT');

  open(root, 'r1').update('CLAIM_TICKET', { ticket: '01' }, () => {});
  const saved = JSON.parse(fs.readFileSync(path.join(run.dir, 'state.json'), 'utf8'));
  for (const derived of ['ticket_summary', 'frontier', 'next_action']) assert.equal(derived in saved, false, derived);
});

test('update stamps one uniform history entry and saves state.json and PROGRESS.md together', (t) => {
  const root = tmpDir(t, 'run-test-');
  create(root, 'r1', clock('2026-11-28T10:00:00.000Z'));
  const run = open(root, 'r1', clock('2026-11-28T11:00:00.000Z'));

  const view = run.update('DECISION_RECORDED', { text: 'Use half-even' }, (state, { at }) => {
    state.decisions.push({ at, stage: state.stage, text: 'Use half-even' });
  });

  assert.deepEqual(view.history.at(-1), {
    at: '2026-11-28T11:00:00.000Z',
    event: 'DECISION_RECORDED',
    stage: 'TRIAGE',
    text: 'Use half-even',
  });
  const saved = JSON.parse(fs.readFileSync(path.join(run.dir, 'state.json'), 'utf8'));
  assert.equal(saved.updated_at, '2026-11-28T11:00:00.000Z');
  assert.deepEqual(saved.decisions, [{ at: '2026-11-28T11:00:00.000Z', stage: 'TRIAGE', text: 'Use half-even' }]);
  assert.match(fs.readFileSync(path.join(run.dir, 'PROGRESS.md'), 'utf8'), /\*\*2026-11-28\*\*: Use half-even/);
});

test('update can replace the state, and stamps the entry with the Stage the change moved to', (t) => {
  const root = tmpDir(t, 'run-test-');
  create(root, 'r1');
  const run = open(root, 'r1');

  const view = run.update('ADVANCE', { from: 'TRIAGE', to: 'SPEC' }, (state) => ({ ...state, stage: 'SPEC' }));

  assert.equal(view.stage, 'SPEC');
  assert.deepEqual(
    (({ event, stage, from, to }) => ({ event, stage, from, to }))(view.history.at(-1)),
    { event: 'ADVANCE', stage: 'SPEC', from: 'TRIAGE', to: 'SPEC' }
  );
  assert.equal(open(root, 'r1').state.stage, 'SPEC');
});

test('latest is the run updated most recently, and reading a run never changes it', (t) => {
  const root = tmpDir(t, 'run-test-');
  create(root, '2026-11-28-old', clock('2026-11-28T10:00:00.000Z'));
  create(root, '2026-11-28-new', clock('2026-11-28T10:05:00.000Z'));
  const before = fs.readFileSync(path.join(root, '.factory', 'runs', '2026-11-28-old', 'state.json'), 'utf8');

  open(root, '2026-11-28-old').view();
  open(root, '2026-11-28-old').refreshProgress();
  assert.equal(open(root, 'latest').state.run_id, '2026-11-28-new');
  assert.equal(fs.readFileSync(path.join(root, '.factory', 'runs', '2026-11-28-old', 'state.json'), 'utf8'), before);

  open(root, '2026-11-28-old', clock('2026-11-28T10:10:00.000Z')).update('CLAIM_TICKET', { ticket: '01' }, () => {});
  assert.equal(open(root, 'latest').state.run_id, '2026-11-28-old');
  assert.deepEqual(allRuns(root, { config: CONFIG, dispatch: DISPATCH }).map((r) => r.state.run_id), ['2026-11-28-old', '2026-11-28-new']);
});

test('openRun finds a run by its slug suffix and names the runs folder when nothing matches', (t) => {
  const root = tmpDir(t, 'run-test-');
  create(root, '2026-11-28-fix-rounding');

  assert.equal(open(root, 'fix-rounding').state.run_id, '2026-11-28-fix-rounding');
  assert.throws(() => open(root, 'nope'), /Factory run 'nope' not found/);
  assert.throws(() => open(tmpDir(t, 'run-empty-'), 'latest'), /No factory runs found/);
});
