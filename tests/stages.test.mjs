// The Stage pipeline: each Stage's next action, gate and transition, tested through nextAction()
// and advance() on tmp run folders (no git, no CLI).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { advance, approve, nextAction, PIPELINE } from '../.agents/skills/factory/scripts/lib/stages.mjs';
import { SPEC as SPEC_MD, tmpDir } from './support.mjs';

const DISPATCH = {
  cli: 'FACTORY',
  piRunner: 'PI run',
  promptFile: (name) => `/prompts/${name}.md`,
  packsFor: (components) => [`/packs/${components ? components.join('+') : 'all'}.md`],
};

/** A run folder holding `files` ({ relPath: markdown }) and a run at `state`. */
function runAt(t, state, files = {}, components = ['app']) {
  const runDir = tmpDir(t, 'stages-test-');
  fs.mkdirSync(path.join(runDir, 'tickets'));
  fs.mkdirSync(path.join(runDir, 'reviews'));
  for (const [rel, md] of Object.entries(files)) fs.writeFileSync(path.join(runDir, rel), md);
  return {
    runDir,
    config: { components: components.map((name) => ({ name })) },
    state: {
      run_id: 'r1',
      title: 'Fix rounding',
      stage: 'TRIAGE',
      status: 'ACTIVE',
      mode: 'afk',
      lane: 'standard',
      review_round: 0,
      max_review_rounds: 3,
      security_review: false,
      spec_approved: true,
      history: [],
      ...state,
    },
  };
}

const BRIEF = (status = 'ready-for-agent') =>
  `**Status:** ${status}\n**Summary:** Round discounts half-even\n**Seam:** \`applyDiscount(cart)\`\n` +
  `**Desired behavior:** X\n**Acceptance criteria:**\n- [ ] rounds 2.345 to 2.34\n`;

test('TRIAGE dispatches triage-investigator until the brief exists, then asks to advance', (t) => {
  const run = runAt(t, {});
  const spawn = nextAction(run, DISPATCH);
  assert.equal(spawn.action, 'SPAWN_SUBAGENT');
  assert.equal(spawn.subagent, 'triage-investigator');
  assert.equal(spawn.prompt_file, '/prompts/triage-investigator.md');
  assert.equal(spawn.pi_runner, 'PI run');

  fs.writeFileSync(path.join(run.runDir, '01-brief.md'), BRIEF());
  const next = nextAction(run, DISPATCH);
  assert.equal(next.action, 'ADVANCE_STAGE');
  assert.equal(next.command, 'FACTORY advance r1');
});

test('the TRIAGE gate moves a ready brief to SPEC, pauses on needs-info, closes on wontfix', (t) => {
  const ready = advance(runAt(t, {}, { '01-brief.md': BRIEF() }));
  assert.equal(ready.state.stage, 'SPEC');
  assert.equal(ready.state.status, 'ACTIVE');
  assert.deepEqual({ event: ready.event, ...ready.detail }, { event: 'ADVANCE', from: 'TRIAGE', to: 'SPEC' });

  const waiting = advance(runAt(t, {}, { '01-brief.md': BRIEF('needs-info') }));
  assert.equal(waiting.state.stage, 'TRIAGE');
  assert.equal(waiting.state.status, 'WAITING_FOR_HUMAN');
  assert.match(waiting.state.waiting_reason, /needs-info/);
  assert.equal(waiting.event, 'GATE_PAUSED_NEEDS_INFO');

  const closed = advance(runAt(t, {}, { '01-brief.md': BRIEF('wontfix') }));
  assert.equal(closed.state.stage, 'DONE');
  assert.equal(closed.state.status, 'COMPLETED');
  assert.equal(closed.event, 'CLOSED_WONTFIX');
});

test('the TRIAGE gate refuses a missing brief or one without desired behavior and criteria', (t) => {
  assert.throws(() => advance(runAt(t, {})), /Stage Gate Failed \(TRIAGE -> SPEC\): '01-brief\.md' does not exist/);
  assert.throws(
    () => advance(runAt(t, {}, { '01-brief.md': '**Status:** ready-for-agent\n' })),
    /'01-brief\.md' must state: Desired behavior, Acceptance criteria/
  );
});

test('the TRIAGE gate reads the brief fields, not words anywhere in its text', (t) => {
  const prose = '**Status:** ready-for-agent\n\nThe desired behavior is unclear; acceptance criteria to follow.\n';
  assert.throws(() => advance(runAt(t, {}, { '01-brief.md': prose })), /must state: Desired behavior, Acceptance criteria/);

  const noCriteria = '**Desired behavior:** rounds half-even\n**Acceptance criteria:**\n- rounds 2.345 to 2.34\n';
  assert.throws(() => advance(runAt(t, {}, { '01-brief.md': noCriteria })), /must state: Acceptance criteria$/);
});

test('the quick lane goes from TRIAGE straight to IMPLEMENT with one ticket built from the brief', (t) => {
  const run = runAt(t, { lane: 'quick' }, { '01-brief.md': BRIEF() });
  const next = advance(run);

  assert.equal(next.state.stage, 'IMPLEMENT');
  assert.equal(next.event, 'ADVANCE_QUICK_LANE');
  assert.ok(fs.existsSync(path.join(run.runDir, '02-spec.md')));
  const [ticket] = fs.readdirSync(path.join(run.runDir, 'tickets'));
  assert.equal(ticket, '01-round-discounts-half-even.md');
  assert.equal(next.detail.ticket, ticket);
});

test('the quick lane refuses a brief that does not name its Seam, or its Component when there are several', (t) => {
  const noSeam = BRIEF().replace(/^\*\*Seam:\*\*.*\n/m, '');
  assert.throws(
    () => advance(runAt(t, { lane: 'quick' }, { '01-brief.md': noSeam })),
    /Stage Gate Failed \(TRIAGE -> IMPLEMENT, quick lane\): '01-brief\.md' must name its '\*\*Seam:\*\*' for the quick lane/
  );
  assert.throws(
    () => advance(runAt(t, { lane: 'quick' }, { '01-brief.md': BRIEF() }, ['backend', 'frontend'])),
    /must name its '\*\*Component:\*\*' for the quick lane/
  );
});

test('advance returns the next state with its event, records no history, and leaves the given state untouched', (t) => {
  const run = runAt(t, {}, { '01-brief.md': BRIEF() });
  const { state } = advance(run);
  assert.deepEqual(state.history, []);
  assert.equal(run.state.stage, 'TRIAGE');
});

const TICKET = (id, extra = '') => `# ${id}: Slice ${id}\n**Seam:** \`fn\`\n${extra}**Status:** ready-for-agent\n- [ ] works\n`;

test('SPEC dispatches spec-architect with every pack until the spec and tickets exist', (t) => {
  const run = runAt(t, { stage: 'SPEC' }, {}, ['backend', 'frontend']);
  const spawn = nextAction(run, DISPATCH);
  assert.equal(spawn.subagent, 'spec-architect');
  assert.deepEqual(spawn.packs, ['/packs/all.md']);
  assert.deepEqual(spawn.components, ['backend', 'frontend']);
  assert.match(spawn.summary, /Every ticket must name its \*\*Component:\*\*/);

  fs.writeFileSync(path.join(run.runDir, '02-spec.md'), SPEC_MD);
  fs.writeFileSync(path.join(run.runDir, 'tickets', '01-a.md'), TICKET('01', '**Component:** backend\n'));
  assert.equal(nextAction(run, DISPATCH).action, 'ADVANCE_STAGE');
});

test('the SPEC gate needs documented seams, at least one ticket, and no ticket problems', (t) => {
  assert.throws(() => advance(runAt(t, { stage: 'SPEC' })), /\(SPEC -> IMPLEMENT\): '02-spec\.md' does not exist/);
  assert.throws(
    () => advance(runAt(t, { stage: 'SPEC' }, { '02-spec.md': '# Spec\n' })),
    /must document the agreed test seams/
  );
  assert.throws(
    () => advance(runAt(t, { stage: 'SPEC' }, { '02-spec.md': SPEC_MD })),
    /At least one vertical slice ticket/
  );
  assert.throws(
    () => advance(runAt(t, { stage: 'SPEC' }, { '02-spec.md': SPEC_MD, 'tickets/01-a.md': TICKET('01', '**Blocked by:** 07\n') })),
    /Stage Gate Failed \(SPEC -> IMPLEMENT\): ticket '01' .* unknown ticket id\(s\): 07/
  );
  const next = advance(runAt(t, { stage: 'SPEC' }, { '02-spec.md': SPEC_MD, 'tickets/01-a.md': TICKET('01') }));
  assert.equal(next.state.stage, 'IMPLEMENT');
});

test('in interactive mode SPEC waits for approval once; approving records it and asks to advance', (t) => {
  const run = runAt(t, { stage: 'SPEC', mode: 'interactive', spec_approved: false }, {
    '02-spec.md': SPEC_MD,
    'tickets/01-a.md': TICKET('01'),
  });
  const waiting = advance(run);
  assert.equal(waiting.state.stage, 'SPEC');
  assert.equal(waiting.state.status, 'WAITING_FOR_HUMAN');
  assert.equal(waiting.event, 'WAIT_SPEC_APPROVAL');

  const approved = approve(waiting.state);
  assert.equal(approved.advance, true);
  assert.equal(approved.state.status, 'ACTIVE');
  assert.equal(approved.state.waiting_reason, null);
  assert.equal(advance({ ...run, state: approved.state }).state.stage, 'IMPLEMENT');
});

test('approving outside an approval Stage clears the wait but does not ask to advance', (t) => {
  const { state } = runAt(t, { stage: 'TRIAGE', status: 'WAITING_FOR_HUMAN', waiting_reason: 'needs-info' });
  const approved = approve(state);
  assert.equal(approved.advance, false);
  assert.equal(approved.state.status, 'ACTIVE');
  assert.equal(state.status, 'WAITING_FOR_HUMAN', 'the given state is untouched');
});

test('IMPLEMENT resumes a claimed ticket first, else claims the first unblocked one', (t) => {
  const run = runAt(t, { stage: 'IMPLEMENT' }, {
    'tickets/01-a.md': TICKET('01'),
    'tickets/02-b.md': TICKET('02', '**Blocked by:** 01\n'),
    'tickets/03-c.md': TICKET('03'),
  });
  const claim = nextAction(run, DISPATCH);
  assert.equal(claim.action, 'CLAIM_AND_SPAWN_SLICE_BUILDER');
  assert.equal(claim.subagent, 'slice-builder');
  assert.equal(claim.ticket, '01');
  assert.equal(claim.ticket_file, 'tickets/01-a.md');
  assert.deepEqual(claim.components, ['app']);
  assert.deepEqual(claim.packs, ['/packs/app.md']);
  assert.deepEqual(claim.parallel_candidates, ['01', '03']);
  assert.equal(claim.claim_command, 'FACTORY claim-ticket r1 01');
  assert.match(claim.complete_command, /^FACTORY complete-ticket r1 01 --commit <sha>/);

  fs.writeFileSync(path.join(run.runDir, 'tickets', '03-c.md'), TICKET('03').replace('ready-for-agent', 'claimed'));
  const resume = nextAction(run, DISPATCH);
  assert.equal(resume.action, 'RESUME_OR_COMPLETE_TICKET');
  assert.equal(resume.ticket, '03');
});

test('IMPLEMENT asks a human when open tickets can never unblock, and advances when all are done', (t) => {
  const stuck = runAt(t, { stage: 'IMPLEMENT' }, { 'tickets/01-a.md': TICKET('01', '**Blocked by:** 09\n') });
  assert.equal(nextAction(stuck, DISPATCH).action, 'ASK_HUMAN');

  const done = runAt(t, { stage: 'IMPLEMENT' }, { 'tickets/01-a.md': TICKET('01').replace('ready-for-agent', 'done') });
  assert.equal(nextAction(done, DISPATCH).action, 'ADVANCE_STAGE');
});

test('the IMPLEMENT gate needs every ticket done, then opens the next review round', (t) => {
  assert.throws(
    () => advance(runAt(t, { stage: 'IMPLEMENT' }, { 'tickets/01-a.md': TICKET('01') })),
    /\(IMPLEMENT -> REVIEW\): 1 of 1 ticket\(s\) are not yet 'done'/
  );
  const next = advance(
    runAt(t, { stage: 'IMPLEMENT', review_round: 1 }, { 'tickets/01-a.md': TICKET('01').replace('ready-for-agent', 'done') })
  );
  assert.equal(next.state.stage, 'REVIEW');
  assert.equal(next.state.review_round, 2);
  assert.equal(next.detail.review_round, 2);
});

const REPORT = (verdict, findings = ['None.']) => `# Review\n\n**Verdict:** ${verdict}\n\n## Findings\n${findings.map((f) => `- ${f}`).join('\n')}\n`;

test('REVIEW dispatches the missing reviewers of the round in parallel, including security when enabled', (t) => {
  const run = runAt(t, { stage: 'REVIEW', review_round: 2, security_review: true }, { 'reviews/round-2-spec.md': REPORT('PASS') });
  const action = nextAction(run, DISPATCH);
  assert.equal(action.action, 'SPAWN_PARALLEL_REVIEWERS');
  assert.deepEqual(action.subagents, ['standards-reviewer', 'security-reviewer']);
  assert.deepEqual(action.prompt_files, {
    'standards-reviewer': '/prompts/standards-reviewer.md',
    'security-reviewer': '/prompts/security-reviewer.md',
  });
  assert.equal(action.round, 2);
  assert.equal(action.verify_command, 'FACTORY verify r1');
});

test('the REVIEW gate needs every report with a verdict, and moves to PR when all pass', (t) => {
  assert.throws(
    () => advance(runAt(t, { stage: 'REVIEW', review_round: 1 }, { 'reviews/round-1-spec.md': REPORT('PASS') })),
    /Stage Gate Failed \(REVIEW\): .*missing: reviews\/round-1-standards\.md/
  );
  assert.throws(
    () =>
      advance(
        runAt(t, { stage: 'REVIEW', review_round: 1 }, { 'reviews/round-1-spec.md': '# no verdict\n', 'reviews/round-1-standards.md': REPORT('PASS') })
      ),
    /must declare '\*\*Verdict:\*\* PASS'/
  );
  const passed = advance(
    runAt(t, { stage: 'REVIEW', review_round: 1 }, {
      'reviews/round-1-spec.md': '## Verdict\n\nPASS\n',
      'reviews/round-1-standards.md': 'Verdict: pass\n',
    })
  );
  assert.equal(passed.state.stage, 'PR');
  assert.deepEqual(
    (({ round, axes }) => ({ event: passed.event, round, axes }))(passed.detail),
    { event: 'REVIEW_PASSED', round: 1, axes: ['standards', 'spec'] }
  );
});

test('a failed review round becomes a Remediation Ticket and loops back to IMPLEMENT', (t) => {
  const run = runAt(t, { stage: 'REVIEW', review_round: 1 }, {
    'tickets/01-a.md': TICKET('01').replace('ready-for-agent', 'done'),
    'reviews/round-1-spec.md': REPORT('FAIL', ['cap discount at 50%', 'None of the others']),
    'reviews/round-1-standards.md': REPORT('PASS'),
  });
  const next = advance(run);

  assert.equal(next.state.stage, 'IMPLEMENT');
  assert.equal(next.event, 'REVIEW_FAILED_REMEDIATION_CREATED');
  assert.deepEqual(next.detail.failed_axes, ['spec']);
  assert.equal(next.detail.remediation_ticket, '02');
  const fix = fs.readFileSync(path.join(run.runDir, 'tickets', '02-review-round-1-fixes.md'), 'utf8');
  assert.match(fix, /^- \[ \] \[Spec\] cap discount at 50%$/m);
  assert.match(fix, /^- \[ \] \[Spec\] None of the others$/m);
  assert.doesNotMatch(fix, /\[Standards\]/);
});

test('the REVIEW gate refuses a FAIL report without Findings', (t) => {
  const run = runAt(t, { stage: 'REVIEW', review_round: 1 }, {
    'reviews/round-1-spec.md': '**Verdict:** FAIL\n\n## Automated Verification\n- **verify**: PASS\n\n## Findings\n- None.\n',
    'reviews/round-1-standards.md': REPORT('PASS'),
  });

  assert.throws(
    () => advance(run),
    /Stage Gate Failed \(REVIEW\): 'reviews\/round-1-spec\.md' is FAIL but lists no Findings under '## Findings'/
  );
  assert.deepEqual(fs.readdirSync(path.join(run.runDir, 'tickets')), []);
});

test('a failed review at the last allowed round blocks the run for a human', (t) => {
  const blocked = advance(
    runAt(t, { stage: 'REVIEW', review_round: 2, max_review_rounds: 2 }, {
      'reviews/round-2-spec.md': REPORT('FAIL', ['still wrong']),
      'reviews/round-2-standards.md': REPORT('PASS'),
    })
  );
  assert.equal(blocked.state.stage, 'REVIEW');
  assert.equal(blocked.state.status, 'BLOCKED_NEEDS_HUMAN');
  assert.match(blocked.state.blocked_reason, /Round 2 \(max_review_rounds=2 reached\)/);
  assert.equal(blocked.event, 'REVIEW_MAX_ROUNDS_EXCEEDED');
});

test('PR dispatches pr-publisher until 05-pr.md exists; its gate then completes the run', (t) => {
  const run = runAt(t, { stage: 'PR' });
  const spawn = nextAction(run, DISPATCH);
  assert.equal(spawn.subagent, 'pr-publisher');
  assert.equal(spawn.verify_command, 'FACTORY verify r1');
  assert.throws(() => advance(run), /\(PR -> DONE\): '05-pr\.md' does not exist/);

  fs.writeFileSync(path.join(run.runDir, '05-pr.md'), '# PR\n');
  const done = advance(run);
  assert.equal(done.state.stage, 'DONE');
  assert.equal(done.state.status, 'COMPLETED');
  assert.equal(nextAction({ ...run, state: done.state }, DISPATCH).action, 'NONE');
  assert.equal(advance({ ...run, state: done.state }).event, null, 'DONE has no gate, so nothing happens');
});

test('PIPELINE lists the Stages in order with the artifact each one produces', () => {
  assert.deepEqual(PIPELINE.map((s) => s.name), ['TRIAGE', 'SPEC', 'IMPLEMENT', 'REVIEW', 'PR', 'DONE']);
  assert.deepEqual(
    PIPELINE.filter((s) => s.artifact).map((s) => s.artifact.file),
    ['01-brief.md', '02-spec.md', '05-pr.md']
  );
});
