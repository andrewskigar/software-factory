// The Stage pipeline: each Stage of a Factory Run is defined once, with its artifact, what the
// Orchestrator should do next while in it, and its Stage Gate (what must hold to leave it, and
// where the run goes). `advance`, `status` and PROGRESS.md all read from these definitions.
import fs from 'node:fs';
import path from 'node:path';

import { readCheckboxes, readField, readList } from './fields.mjs';
import { openTickets, slugify } from './tickets.mjs';

const gateFailed = (from, to, message) =>
  new Error(`Stage Gate Failed (${to ? `${from} -> ${to}` : from}): ${message}`);

/** A run's tickets, knowing the repo's Component names (for each ticket's Component fallback). */
export function ticketsFor(runDir, config) {
  return openTickets(runDir, { components: (config?.components || []).map((c) => c.name) });
}

/** Everything a Stage needs about the run it is judging. Callers may pass tickets they already opened. */
function contextOf({ runDir, state, config, tickets }) {
  return {
    runDir,
    state,
    components: (config?.components || []).map((c) => c.name),
    tickets: tickets || ticketsFor(runDir, config),
    exists: (rel) => fs.existsSync(path.join(runDir, rel)),
    read: (rel) => fs.readFileSync(path.join(runDir, rel), 'utf8'),
  };
}

// ---------------------------------------------------------------------------
// Transitions a gate can return. `advance` applies them to a copy of the state.
// ---------------------------------------------------------------------------

/** Move to another Stage. */
const moveTo = (to, event = 'ADVANCE', detail = {}, patch = {}) => ({ kind: 'move', to, event, detail, patch });
/** Stay, waiting for a human (interactive mode). */
const waitFor = (reason, event) => ({ kind: 'wait', reason, event });
/** Stay, blocked until a human steps in. */
const blockOn = (reason, event, detail = {}) => ({ kind: 'block', reason, event, detail });
/** Close the run without finishing the pipeline. */
const close = (event) => ({ kind: 'close', event });

// ---------------------------------------------------------------------------
// TRIAGE
// ---------------------------------------------------------------------------

/**
 * Quick lane: skip SPEC by deriving a minimal 02-spec.md and a single ticket from the brief.
 * The brief's Acceptance Criteria become the ticket's criteria (unticked).
 */
function writeQuickLaneSpec(ctx, brief) {
  const fail = (message) => gateFailed('TRIAGE', 'IMPLEMENT, quick lane', message);
  const criteria = readCheckboxes(brief).all;
  if (criteria.length === 0) {
    throw fail(`'01-brief.md' needs at least one '- [ ] <criterion>' acceptance criterion.`);
  }
  const known = ctx.components;
  const named = readList(brief, ['Component', 'Components']);
  const components = named.length > 0 ? named : known.length > 1 ? ['all'] : null;
  const unknown = (components || []).filter((c) => c !== 'all' && !known.includes(c));
  if (unknown.length > 0) {
    throw fail(`brief names unknown component(s) ${unknown.join(', ')} (known: ${known.join(', ')}).`);
  }
  const seam = readField(brief, 'Seam') || 'The public interface named under Key interfaces in 01-brief.md';
  const summary = readField(brief, 'Summary') || ctx.state.title;

  fs.writeFileSync(
    path.join(ctx.runDir, '02-spec.md'),
    `# Spec (quick lane)

Generated from [01-brief.md](./01-brief.md) by the quick lane, which skips the SPEC stage.

## Problem Statement
${summary}

## Testing Decisions
- **Seam:** ${seam}
- Tests assert the acceptance criteria in 01-brief.md through that seam.

## Out of Scope
See 01-brief.md.
`,
    'utf8'
  );

  return ctx.tickets.add({
    slug: slugify(summary).slice(0, 40),
    title: summary,
    whatToBuild: summary,
    seam,
    components,
    criteria,
  }).file;
}

const TRIAGE = {
  name: 'TRIAGE',
  artifact: { file: '01-brief.md', label: 'Stage 1 Agent Brief' },

  next(ctx, act) {
    if (ctx.exists('01-brief.md')) return act.advance('01-brief.md exists. Run advance to validate the Triage gate.');
    const multi = ctx.components.length > 1;
    const quickNote =
      ctx.state.lane === 'quick'
        ? ` Quick lane: SPEC is skipped, so the brief must also carry a '**Seam:**' line${multi ? " and a '**Component:**' line" : ''}; the gate turns its acceptance criteria into the single ticket.`
        : '';
    return act.spawn(
      'triage-investigator',
      `Spawn triage-investigator to reproduce/verify the problem and write 01-brief.md.${quickNote}`
    );
  },

  gate(ctx) {
    if (!ctx.exists('01-brief.md')) throw gateFailed('TRIAGE', 'SPEC', `'01-brief.md' does not exist.`);
    const brief = ctx.read('01-brief.md');
    const status = readField(brief, 'Status') || '';
    if (/^needs-info/i.test(status)) {
      return waitFor(
        'Triage identified open questions (Status: needs-info in 01-brief.md). Grill the user and update 01-brief.md to Status: ready-for-agent.',
        'GATE_PAUSED_NEEDS_INFO'
      );
    }
    if (/^wontfix/i.test(status)) return close('CLOSED_WONTFIX');
    if (!/desired behavior/i.test(brief) || !/acceptance criteria/i.test(brief)) {
      throw gateFailed('TRIAGE', 'SPEC', `'01-brief.md' must include 'Desired behavior' and 'Acceptance criteria'.`);
    }
    if (ctx.state.lane === 'quick') {
      return moveTo('IMPLEMENT', 'ADVANCE_QUICK_LANE', { ticket: writeQuickLaneSpec(ctx, brief) });
    }
    return moveTo('SPEC');
  },
};

// ---------------------------------------------------------------------------
// SPEC
// ---------------------------------------------------------------------------

const SPEC = {
  name: 'SPEC',
  artifact: { file: '02-spec.md', label: 'Stage 2 Spec & Seams' },
  /** In interactive mode the Spec, Seams and tickets wait once for a human; this state flag records it. */
  approval: 'spec_approved',

  next(ctx, act) {
    if (ctx.exists('02-spec.md') && ctx.tickets.list().length > 0) {
      return act.advance('02-spec.md and tickets exist. Run advance to validate the Spec gate.');
    }
    const multi = ctx.components.length > 1;
    return act.spawn(
      'spec-architect',
      `Spawn spec-architect to define test seams in 02-spec.md and break work into vertical tickets in tickets/*.md.${multi ? ' Every ticket must name its **Component:**.' : ''}`,
      { packs: act.dispatch.packsFor(null), components: ctx.components }
    );
  },

  gate(ctx) {
    const fail = (message) => gateFailed('SPEC', 'IMPLEMENT', message);
    if (!ctx.exists('02-spec.md')) throw fail(`'02-spec.md' does not exist.`);
    if (!/testing decisions|seam/i.test(ctx.read('02-spec.md'))) {
      throw fail(`'02-spec.md' must document the agreed test seams ('Testing Decisions').`);
    }
    if (ctx.tickets.list().length === 0) {
      throw fail(`At least one vertical slice ticket must exist in 'tickets/*.md'.`);
    }
    const problems = ctx.tickets.problems();
    if (problems.length > 0) throw fail(`${problems.join('; ')}.`);
    if (ctx.state.mode === 'interactive' && !ctx.state[SPEC.approval]) {
      return waitFor(
        'Confirm the Spec, Test Seams (02-spec.md), and Tracer-Bullet Tickets (tickets/*.md) with the user, then run approve.',
        'WAIT_SPEC_APPROVAL'
      );
    }
    return moveTo('IMPLEMENT');
  },
};

// ---------------------------------------------------------------------------
// IMPLEMENT
// ---------------------------------------------------------------------------

const IMPLEMENT = {
  name: 'IMPLEMENT',

  next(ctx, act) {
    const frontier = ctx.tickets.frontier();
    if (frontier.all_done) return act.advance('All tickets are done. Run advance to enter review.');
    const { cli, packsFor } = act.dispatch;
    const id = ctx.state.run_id;
    const slice = (t, action, summary, extra = {}) => ({
      ...act.spawn('slice-builder', summary, {
        ticket: t.id,
        ticket_file: `tickets/${t.file}`,
        components: t.components,
        packs: packsFor(t.components),
        complete_command: `${cli} complete-ticket ${id} ${t.id} --commit <sha> --verification "<RED->GREEN summary>"`,
        ...extra,
      }),
      action,
    });
    const [claimed] = frontier.claimed;
    if (claimed) {
      return slice(
        claimed,
        'RESUME_OR_COMPLETE_TICKET',
        `Ticket ${claimed.id} (${claimed.title}) is currently claimed. Complete it with slice-builder.`
      );
    }
    const [ready] = frontier.unblocked;
    if (ready) {
      return slice(
        ready,
        'CLAIM_AND_SPAWN_SLICE_BUILDER',
        `Claim unblocked frontier ticket ${ready.id} (${ready.title}) and spawn a fresh slice-builder sub-agent.`,
        { claim_command: `${cli} claim-ticket ${id} ${ready.id}`, parallel_candidates: frontier.unblocked.map((u) => u.id) }
      );
    }
    return {
      action: 'ASK_HUMAN',
      summary: 'No unblocked tickets available, but not all tickets are done. Check ticket dependencies.',
    };
  },

  gate(ctx) {
    const frontier = ctx.tickets.frontier();
    if (!frontier.all_done) {
      throw gateFailed(
        'IMPLEMENT',
        'REVIEW',
        `${frontier.total - frontier.done.length} of ${frontier.total} ticket(s) are not yet 'done'.`
      );
    }
    const round = (ctx.state.review_round || 0) + 1;
    return moveTo('REVIEW', 'ADVANCE', { review_round: round }, { review_round: round });
  },
};

// ---------------------------------------------------------------------------
// REVIEW
// ---------------------------------------------------------------------------

/** Review Axes for a run: standards + spec, plus security when enabled at init. */
export function reviewAxes(state) {
  return state.security_review ? ['standards', 'spec', 'security'] : ['standards', 'spec'];
}

const reviewFile = (round, axis) => `reviews/round-${round}-${axis}.md`;

/** A review report's Verdict (PASS | FAIL, or null) and its bulleted findings. */
function readReport(ctx, file) {
  if (!ctx.exists(file)) return { file, exists: false, verdict: null, findings: [] };
  const raw = ctx.read(file);
  const verdict = (readField(raw, 'Verdict') || '').match(/^(PASS|FAIL)\b/i) || raw.match(/^##\s*Verdict\s*\n+\s*(PASS|FAIL)/im);
  return {
    file,
    exists: true,
    verdict: verdict ? verdict[1].toUpperCase() : null,
    findings: [...raw.matchAll(/^\s*-\s+(.+)$/gm)].map((m) => m[1].trim()),
  };
}

const REVIEW = {
  name: 'REVIEW',

  next(ctx, act) {
    const round = ctx.state.review_round || 1;
    const missing = reviewAxes(ctx.state).filter((axis) => !ctx.exists(reviewFile(round, axis)));
    if (missing.length === 0) return act.advance(`Review Round ${round} reports exist. Run advance to evaluate verdicts.`);
    const subagents = missing.map((axis) => `${axis}-reviewer`);
    const { cli, piRunner, promptFile, packsFor } = act.dispatch;
    return {
      action: 'SPAWN_PARALLEL_REVIEWERS',
      subagents,
      prompt_files: Object.fromEntries(subagents.map((s) => [s, promptFile(s)])),
      pi_runner: piRunner,
      round,
      packs: packsFor(null),
      verify_command: `${cli} verify ${ctx.state.run_id}`,
      summary: `Spawn ${subagents.join(', ')} in parallel for Review Round ${round}.`,
    };
  },

  gate(ctx) {
    const round = ctx.state.review_round || 1;
    const axes = reviewAxes(ctx.state);
    const reports = axes.map((axis) => ({ axis, ...readReport(ctx, reviewFile(round, axis)) }));

    const missing = reports.filter((r) => !r.exists);
    if (missing.length > 0) {
      throw gateFailed(
        'REVIEW',
        null,
        `${reports.map((r) => `'${r.file}'`).join(', ')} must all exist (missing: ${missing.map((r) => r.file).join(', ')}).`
      );
    }
    if (reports.some((r) => !r.verdict)) {
      throw gateFailed('REVIEW', null, `every review file must declare '**Verdict:** PASS' or '**Verdict:** FAIL'.`);
    }
    if (reports.every((r) => r.verdict === 'PASS')) return moveTo('PR', 'REVIEW_PASSED', { round, axes });

    const maxRounds = ctx.state.max_review_rounds || 3;
    if (round >= maxRounds) {
      return blockOn(
        `Review failed at Round ${round} (max_review_rounds=${maxRounds} reached). Human review required.`,
        'REVIEW_MAX_ROUNDS_EXCEEDED',
        { round }
      );
    }

    // A fresh slice-builder fixes the findings through a Remediation Ticket.
    const failed = reports.filter((r) => r.verdict === 'FAIL');
    const label = (axis) => axis.charAt(0).toUpperCase() + axis.slice(1);
    const findings = failed.flatMap((r) =>
      r.findings.filter((f) => !/^(none|n\/a)\b/i.test(f)).map((f) => `[${label(r.axis)}] ${f}`)
    );
    const links = reports.map((r) => `[round-${round}-${r.axis}.md](../${r.file})`).join(', ');
    const remediation = ctx.tickets.add({
      slug: `review-round-${round}-fixes`,
      title: `Remediation for Review Round ${round}`,
      whatToBuild: `Resolve all findings flagged in Review Round ${round} (${links}).`,
      seam: 'Existing seams from 02-spec.md',
      components: ctx.components.length > 1 ? ['all'] : null,
      testChange: 'not-required — review fixes may be refactors; add a test for any behavioural fix',
      criteria: findings.length > 0 ? findings : [`Resolve all findings in ${failed.map((r) => r.file).join(' and ')}`],
    });
    return moveTo('IMPLEMENT', 'REVIEW_FAILED_REMEDIATION_CREATED', {
      round,
      failed_axes: failed.map((r) => r.axis),
      remediation_ticket: remediation.id,
    });
  },
};

// ---------------------------------------------------------------------------
// PR and DONE
// ---------------------------------------------------------------------------

const PR = {
  name: 'PR',
  artifact: { file: '05-pr.md', label: 'Stage 5 Pull Request' },

  next(ctx, act) {
    if (ctx.exists('05-pr.md')) return act.advance('05-pr.md exists. Run advance to mark the Factory Run DONE.');
    return act.spawn('pr-publisher', 'Spawn pr-publisher to verify, push branch, open PR, and write 05-pr.md.', {
      verify_command: `${act.dispatch.cli} verify ${ctx.state.run_id}`,
    });
  },

  gate(ctx) {
    if (!ctx.exists('05-pr.md')) throw gateFailed('PR', 'DONE', `'05-pr.md' does not exist.`);
    return moveTo('DONE');
  },
};

const DONE = { name: 'DONE' };

const STAGES = [TRIAGE, SPEC, IMPLEMENT, REVIEW, PR, DONE];
const byName = new Map(STAGES.map((s) => [s.name, s]));

/** The Stages in order, each with the artifact it produces (if any). */
export const PIPELINE = Object.freeze(STAGES.map(({ name, artifact = null }) => Object.freeze({ name, artifact })));

// ---------------------------------------------------------------------------
// Interface
// ---------------------------------------------------------------------------

/**
 * What the Orchestrator should do next for this run. `dispatch` supplies the run-specific
 * strings: `cli` (factory-state command), `piRunner`, `promptFile(name)`, `packsFor(components)`.
 */
export function nextAction(run, dispatch) {
  const { state } = run;
  if (state.status === 'COMPLETED' || state.stage === 'DONE') {
    return { action: 'NONE', summary: 'Factory run is COMPLETED.' };
  }
  if (state.status === 'BLOCKED_NEEDS_HUMAN') {
    return { action: 'ASK_HUMAN', summary: state.blocked_reason || 'Run is blocked and requires human intervention.' };
  }
  if (state.status === 'WAITING_FOR_HUMAN') {
    return {
      action: 'WAIT_HUMAN_APPROVAL',
      summary:
        state.waiting_reason ||
        `Waiting for human input/approval at stage ${state.stage}. Run '${dispatch.cli} approve ${state.run_id}' once confirmed.`,
    };
  }
  const stage = byName.get(state.stage);
  if (!stage) return { action: 'UNKNOWN', summary: `Unknown stage: ${state.stage}` };

  const act = {
    advance: (summary) => ({ action: 'ADVANCE_STAGE', command: `${dispatch.cli} advance ${state.run_id}`, summary }),
    spawn: (subagent, summary, extra = {}) => ({
      action: 'SPAWN_SUBAGENT',
      subagent,
      prompt_file: dispatch.promptFile(subagent),
      pi_runner: dispatch.piRunner,
      summary,
      ...extra,
    }),
    dispatch,
  };
  return stage.next(contextOf(run), act);
}

/** Check the current Stage Gate and return the run's next state (a copy; nothing is saved). */
export function advance(run) {
  const state = structuredClone(run.state);
  const stage = byName.get(state.stage);
  if (!stage?.gate) return state;

  const t = stage.gate(contextOf({ ...run, state }));
  const at = new Date().toISOString();
  if (t.kind === 'wait') {
    state.status = 'WAITING_FOR_HUMAN';
    state.waiting_reason = t.reason;
    state.history.push({ at, event: t.event, stage: state.stage });
  } else if (t.kind === 'block') {
    state.status = 'BLOCKED_NEEDS_HUMAN';
    state.blocked_reason = t.reason;
    state.history.push({ at, event: t.event, ...t.detail });
  } else if (t.kind === 'close') {
    state.stage = 'DONE';
    state.status = 'COMPLETED';
    state.history.push({ at, event: t.event, stage: 'DONE' });
  } else {
    const from = state.stage;
    Object.assign(state, t.patch);
    state.stage = t.to;
    state.status = t.to === 'DONE' ? 'COMPLETED' : 'ACTIVE';
    state.waiting_reason = null;
    state.history.push({ at, event: t.event, ...t.detail, from, to: t.to });
  }
  return state;
}

/**
 * Record a human's approval: the run is active again, and when its Stage is one that waits for
 * approval, that approval is recorded and `advance` is true (the caller should advance now).
 */
export function approve(runState) {
  const state = structuredClone(runState);
  state.status = 'ACTIVE';
  state.waiting_reason = null;
  state.blocked_reason = null;
  const flag = byName.get(state.stage)?.approval;
  if (flag) state[flag] = true;
  return { state, advance: Boolean(flag) };
}
