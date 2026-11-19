import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import {
  setupFactory,
  initRun,
  getRunStatus,
  listRuns,
  claimTicket,
  completeTicket,
  advanceStage,
  approveRun,
  recordDecision,
} from '../.agents/skills/factory/scripts/factory-state.mjs';

import { installFactory } from '../scripts/install-factory.mjs';

// Verification commands that always pass, so lifecycle tests don't depend on real toolchains.
const PASS_CMD = 'node -e "process.exit(0)"';
const VERIFY_PASS = { testCmd: PASS_CMD, typecheckCmd: PASS_CMD, lintCmd: PASS_CMD };

/** Simulate slice-builder ticking every satisfied acceptance criterion in its ticket. */
function tickTicket(runDir, file) {
  const ticketPath = path.join(runDir, 'tickets', file);
  fs.writeFileSync(ticketPath, fs.readFileSync(ticketPath, 'utf8').replace(/- \[ \]/g, '- [x]'));
}

function makeTempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-test-'));
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name: 'sample-app',
      scripts: {
        test: 'node --test',
        typecheck: 'tsc --noEmit',
        lint: 'eslint .',
      },
    })
  );
  return dir;
}

test('Slice 1: setupFactory auto-detects project scripts and writes .factory/config.json', (t) => {
  const repo = makeTempRepo();
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));

  const config = setupFactory(repo, {});
  assert.equal(config.test_cmd, 'npm test');
  assert.equal(config.typecheck_cmd, 'npm run typecheck');
  assert.equal(config.lint_cmd, 'npm run lint');
  assert.equal(config.tracker, 'local');
  assert.equal(config.default_mode, 'interactive');
  assert.ok(fs.existsSync(path.join(repo, '.factory', 'config.json')));
});

test('Slice 2: initRun creates run folder, 00-problem.md, state.json, and PROGRESS.md at TRIAGE stage', (t) => {
  const repo = makeTempRepo();
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));

  setupFactory(repo, {});
  const run = initRun(repo, {
    slug: 'fix-cart-rounding',
    prompt: 'Cart total rounds down instead of half-even on discount.',
    mode: 'interactive',
    issue: '#42',
  });

  assert.equal(run.stage, 'TRIAGE');
  assert.equal(run.status, 'ACTIVE');
  assert.equal(run.mode, 'interactive');
  assert.equal(run.issue, '#42');

  const runDir = path.join(repo, '.factory', 'runs', run.run_id);
  assert.ok(fs.existsSync(path.join(runDir, '00-problem.md')));
  assert.ok(fs.existsSync(path.join(runDir, 'state.json')));
  assert.ok(fs.existsSync(path.join(runDir, 'PROGRESS.md')));
});

test('Slice 3: TRIAGE stage gate enforces 01-brief.md structure and handles needs-info vs ready-for-agent', (t) => {
  const repo = makeTempRepo();
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));

  setupFactory(repo, {});
  const run = initRun(repo, {
    slug: 'triage-gate-test',
    prompt: 'Add export button',
  });
  const runDir = path.join(repo, '.factory', 'runs', run.run_id);

  // Cannot advance without 01-brief.md
  assert.throws(() => advanceStage(repo, run.run_id), /01-brief\.md/);

  // If 01-brief.md has Status: needs-info, advancing sets status to WAITING_FOR_HUMAN on TRIAGE
  fs.writeFileSync(
    path.join(runDir, '01-brief.md'),
    `# Agent Brief\n\n**Status:** needs-info\n**Category:** enhancement\n\n## Questions for Human\n- CSV or JSON?\n`
  );
  const paused = advanceStage(repo, run.run_id);
  assert.equal(paused.stage, 'TRIAGE');
  assert.equal(paused.status, 'WAITING_FOR_HUMAN');

  // Once 01-brief.md is updated to ready-for-agent with required sections, it advances to SPEC
  fs.writeFileSync(
    path.join(runDir, '01-brief.md'),
    `# Agent Brief\n\n**Status:** ready-for-agent\n**Category:** enhancement\n**Summary:** Export orders as CSV\n\n**Current behavior:**\nNo export.\n\n**Desired behavior:**\nExport orders to CSV.\n\n**Key interfaces:**\n- \`exportOrdersCsv(orders)\`\n\n**Acceptance criteria:**\n- [ ] Exports RFC 4180 CSV\n\n**Out of scope:**\n- Excel xlsx\n`
  );
  const advanced = advanceStage(repo, run.run_id);
  assert.equal(advanced.stage, 'SPEC');
  assert.equal(advanced.status, 'ACTIVE');
});

test('Slice 4: SPEC stage gate validates 02-spec.md, tickets DAG, and interactive HITL approval vs AFK', (t) => {
  const repo = makeTempRepo();
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));

  setupFactory(repo, {});
  const run = initRun(repo, {
    slug: 'spec-gate-test',
    prompt: 'Build discount engine',
    mode: 'interactive',
  });
  const runDir = path.join(repo, '.factory', 'runs', run.run_id);

  fs.writeFileSync(
    path.join(runDir, '01-brief.md'),
    `# Agent Brief\n**Status:** ready-for-agent\n**Category:** enhancement\n**Current behavior:** None\n**Desired behavior:** Discounts\n**Acceptance criteria:**\n- [ ] Works\n`
  );
  advanceStage(repo, run.run_id); // -> SPEC

  // Cannot advance from SPEC without 02-spec.md and tickets
  assert.throws(() => advanceStage(repo, run.run_id), /02-spec\.md/);

  fs.writeFileSync(
    path.join(runDir, '02-spec.md'),
    `# Spec\n\n## Problem Statement\nNeed discounts.\n\n## Solution\nCalculate discount at checkout seam.\n\n## Implementation Decisions\n- Deep module at \`calculateDiscount\`\n\n## Testing Decisions\n- Seam: \`calculateDiscount(cart)\`\n`
  );
  // Still fails without tickets
  assert.throws(() => advanceStage(repo, run.run_id), /ticket/i);

  // Write two tickets with a dependency edge: 02 blocked by 01
  fs.writeFileSync(
    path.join(runDir, 'tickets', '01-core-discount.md'),
    `# 01: Core Discount Calculation\n\n**What to build:** Percentage discount at checkout seam.\n**Seam:** \`calculateDiscount(cart)\`\n**Blocked by:** None\n**Status:** ready-for-agent\n\n## Acceptance criteria\n- [ ] 10% discount applies to subtotal\n`
  );
  fs.writeFileSync(
    path.join(runDir, 'tickets', '02-tiered-cap.md'),
    `# 02: Tiered Discount Cap\n\n**What to build:** Cap maximum discount at $50.\n**Seam:** \`calculateDiscount(cart)\`\n**Blocked by:** 01\n**Status:** ready-for-agent\n\n## Acceptance criteria\n- [ ] Discount never exceeds $50\n`
  );

  // In interactive mode, first advance from SPEC pauses at WAITING_FOR_HUMAN so human can approve Spec & Seams
  const waitingApproval = advanceStage(repo, run.run_id);
  assert.equal(waitingApproval.stage, 'SPEC');
  assert.equal(waitingApproval.status, 'WAITING_FOR_HUMAN');

  // Human approves -> transitions to IMPLEMENT
  const approved = approveRun(repo, run.run_id, 'Seams look great, proceed.');
  assert.equal(approved.stage, 'IMPLEMENT');
  assert.equal(approved.status, 'ACTIVE');
});

test('Slice 5: IMPLEMENT frontier resolution, ticket claiming, completion verification, and REVIEW loop', (t) => {
  const repo = makeTempRepo();
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));

  setupFactory(repo, VERIFY_PASS);
  const run = initRun(repo, {
    slug: 'implement-and-review',
    prompt: 'Build discount engine',
    mode: 'afk', // AFK skips HITL spec approval gate
  });
  const runDir = path.join(repo, '.factory', 'runs', run.run_id);

  fs.writeFileSync(
    path.join(runDir, '01-brief.md'),
    `# Agent Brief\n**Status:** ready-for-agent\n**Category:** enhancement\n**Current behavior:** None\n**Desired behavior:** Discounts\n**Acceptance criteria:**\n- [ ] Works\n`
  );
  advanceStage(repo, run.run_id); // -> SPEC

  fs.writeFileSync(
    path.join(runDir, '02-spec.md'),
    `# Spec\n## Problem Statement\nP\n## Solution\nS\n## Implementation Decisions\nI\n## Testing Decisions\nT\n`
  );
  fs.writeFileSync(
    path.join(runDir, 'tickets', '01-core-discount.md'),
    `# 01: Core Discount Calculation\n\n**What to build:** Percentage discount.\n**Seam:** \`calculateDiscount(cart)\`\n**Blocked by:** None\n**Status:** ready-for-agent\n\n## Acceptance criteria\n- [ ] 10% discount applies to subtotal\n`
  );
  fs.writeFileSync(
    path.join(runDir, 'tickets', '02-tiered-cap.md'),
    `# 02: Tiered Discount Cap\n\n**What to build:** Cap maximum discount.\n**Seam:** \`calculateDiscount(cart)\`\n**Blocked by:** 01\n**Status:** ready-for-agent\n\n## Acceptance criteria\n- [ ] Discount never exceeds $50\n`
  );

  // In AFK mode, advance goes straight to IMPLEMENT
  const impState = advanceStage(repo, run.run_id);
  assert.equal(impState.stage, 'IMPLEMENT');

  // Check frontier: only 01 is unblocked; 02 is blocked by 01
  const status1 = getRunStatus(repo, run.run_id);
  assert.equal(status1.frontier.unblocked.length, 1);
  assert.equal(status1.frontier.unblocked[0].id, '01');
  assert.equal(status1.frontier.blocked.length, 1);
  assert.equal(status1.frontier.blocked[0].id, '02');

  // Cannot claim blocked ticket 02
  assert.throws(() => claimTicket(repo, run.run_id, '02'), /blocked/i);

  // Claim ticket 01
  claimTicket(repo, run.run_id, '01');
  const afterClaim = getRunStatus(repo, run.run_id);
  assert.equal(afterClaim.frontier.claimed.length, 1);
  assert.equal(afterClaim.frontier.claimed[0].id, '01');

  // Complete ticket 01 (checking all criteria + recording commit & TDD verification)
  tickTicket(runDir, '01-core-discount.md');
  completeTicket(repo, run.run_id, '01', {
    commit: 'abc1234',
    verification: 'RED: calculateDiscount failed (not defined) -> GREEN: 1 test passed',
  });

  // Now ticket 02 is automatically unblocked in the frontier!
  const status2 = getRunStatus(repo, run.run_id);
  assert.equal(status2.frontier.done.length, 1);
  assert.equal(status2.frontier.unblocked.length, 1);
  assert.equal(status2.frontier.unblocked[0].id, '02');

  // Claim and complete ticket 02
  claimTicket(repo, run.run_id, '02');
  tickTicket(runDir, '02-tiered-cap.md');
  completeTicket(repo, run.run_id, '02', {
    commit: 'def5678',
    verification: 'RED: cap test failed -> GREEN: 2 tests passed',
  });

  // Advance from IMPLEMENT -> REVIEW (round 1)
  const reviewState = advanceStage(repo, run.run_id);
  assert.equal(reviewState.stage, 'REVIEW');
  assert.equal(reviewState.review_round, 1);

  // Simulate Round 1 Review: Standards PASS, Spec FAIL
  fs.writeFileSync(
    path.join(runDir, 'reviews', 'round-1-standards.md'),
    `# Standards Review (Round 1)\n\n**Verdict:** PASS\n\nClean deep module.\n`
  );
  fs.writeFileSync(
    path.join(runDir, 'reviews', 'round-1-spec.md'),
    `# Spec Review (Round 1)\n\n**Verdict:** FAIL\n\n## Findings\n- Negative cart subtotal is not clamped to 0.\n`
  );

  // Advancing from REVIEW when a review axis fails creates a remediation ticket and loops back to IMPLEMENT!
  const loopBack = advanceStage(repo, run.run_id);
  assert.equal(loopBack.stage, 'IMPLEMENT');
  const statusAfterFail = getRunStatus(repo, run.run_id);
  assert.equal(statusAfterFail.frontier.unblocked.length, 1);
  assert.equal(statusAfterFail.frontier.unblocked[0].id, '03');

  // Claim and complete the fix ticket 03
  claimTicket(repo, run.run_id, '03');
  tickTicket(runDir, '03-review-round-1-fixes.md');
  completeTicket(repo, run.run_id, '03', {
    commit: '999aaaa',
    verification: 'RED: negative subtotal test failed -> GREEN: clamped to 0',
  });

  // Advance back to REVIEW (round 2)
  const reviewState2 = advanceStage(repo, run.run_id);
  assert.equal(reviewState2.stage, 'REVIEW');
  assert.equal(reviewState2.review_round, 2);

  // Both axes PASS in Round 2
  fs.writeFileSync(
    path.join(runDir, 'reviews', 'round-2-standards.md'),
    `# Standards Review (Round 2)\n\n**Verdict:** PASS\n`
  );
  fs.writeFileSync(
    path.join(runDir, 'reviews', 'round-2-spec.md'),
    `# Spec Review (Round 2)\n\n**Verdict:** PASS\n`
  );

  const prState = advanceStage(repo, run.run_id);
  assert.equal(prState.stage, 'PR');

  // Write 05-pr.md and advance to DONE
  fs.writeFileSync(
    path.join(runDir, '05-pr.md'),
    `# Pull Request\n\n**PR URL:** https://github.com/org/repo/pull/99\n**Status:** Ready for review\n`
  );
  const doneState = advanceStage(repo, run.run_id);
  assert.equal(doneState.stage, 'DONE');
  assert.equal(doneState.status, 'COMPLETED');
});

test('Slice 6: installFactory copies .agents/skills/factory into a target repository', (t) => {
  const targetRepo = makeTempRepo();
  t.after(() => fs.rmSync(targetRepo, { recursive: true, force: true }));

  const sourceRoot = path.resolve(import.meta.dirname, '..');
  const result = installFactory({
    sourceRoot,
    targetDir: targetRepo,
    initConfig: true,
  });

  assert.ok(fs.existsSync(path.join(targetRepo, '.agents', 'skills', 'factory', 'SKILL.md')));
  assert.ok(
    fs.existsSync(
      path.join(targetRepo, '.agents', 'skills', 'factory', 'scripts', 'factory-state.mjs')
    )
  );
  assert.ok(
    fs.existsSync(
      path.join(targetRepo, '.agents', 'skills', 'factory', 'references', 'triage-investigator.md')
    )
  );
  assert.ok(fs.existsSync(path.join(targetRepo, '.factory', 'config.json')));
  assert.equal(result.installedSkillPath, path.join(targetRepo, '.agents', 'skills', 'factory'));
});

test('Slice 7: Guardrails — circular dependency detection, unchecked criteria rejection, and max review round cap', (t) => {
  const repo = makeTempRepo();
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));

  setupFactory(repo, { ...VERIFY_PASS, maxReviewRounds: 1 });
  const run = initRun(repo, {
    slug: 'guardrails-test',
    prompt: 'Test guardrails',
    mode: 'afk',
  });
  const runDir = path.join(repo, '.factory', 'runs', run.run_id);

  fs.writeFileSync(
    path.join(runDir, '01-brief.md'),
    `# Agent Brief\n**Status:** ready-for-agent\n**Desired behavior:** X\n**Acceptance criteria:**\n- [ ] Y\n`
  );
  advanceStage(repo, run.run_id); // -> SPEC

  fs.writeFileSync(
    path.join(runDir, '02-spec.md'),
    `# Spec\n## Testing Decisions\nSeam: foo()\n`
  );

  // Create circular dependency: 01 blocked by 02, 02 blocked by 01
  fs.writeFileSync(
    path.join(runDir, 'tickets', '01-a.md'),
    `# 01: A\n**Blocked by:** 02\n**Status:** ready-for-agent\n- [ ] c1\n`
  );
  fs.writeFileSync(
    path.join(runDir, 'tickets', '02-b.md'),
    `# 02: B\n**Blocked by:** 01\n**Status:** ready-for-agent\n- [ ] c2\n`
  );
  assert.throws(() => advanceStage(repo, run.run_id), /circular/i);

  // Fix cycle: 01 has no blockers, remove 02
  fs.rmSync(path.join(runDir, 'tickets', '02-b.md'));
  fs.writeFileSync(
    path.join(runDir, 'tickets', '01-a.md'),
    `# 01: A\n**Blocked by:** None\n**Status:** ready-for-agent\n- [ ] c1\n`
  );
  advanceStage(repo, run.run_id); // -> IMPLEMENT

  claimTicket(repo, run.run_id, '01');
  // Attempting to complete without checking criteria throws
  assert.throws(() => completeTicket(repo, run.run_id, '01', {}), /unchecked/i);

  tickTicket(runDir, '01-a.md');
  completeTicket(repo, run.run_id, '01', { commit: '1112223' });
  advanceStage(repo, run.run_id); // -> REVIEW (round 1, max_review_rounds = 1)

  fs.writeFileSync(
    path.join(runDir, 'reviews', 'round-1-standards.md'),
    `# Standards\n**Verdict:** FAIL\n- Smell\n`
  );
  fs.writeFileSync(
    path.join(runDir, 'reviews', 'round-1-spec.md'),
    `# Spec\n**Verdict:** PASS\n`
  );

  const halted = advanceStage(repo, run.run_id);
  assert.equal(halted.status, 'BLOCKED_NEEDS_HUMAN');
  assert.match(halted.blocked_reason, /max_review_rounds=1/);
});

test('Slice 8: setupFactory detects language and language_reference across PHP, TypeScript, Python, Go, and Rust', (t) => {
  // 1. PHP repository (composer.json)
  const phpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-php-'));
  t.after(() => fs.rmSync(phpRepo, { recursive: true, force: true }));
  fs.writeFileSync(
    path.join(phpRepo, 'composer.json'),
    JSON.stringify({
      name: 'acme/app',
      scripts: {
        test: 'phpunit',
        phpstan: 'phpstan analyse --level=9',
        pint: 'pint --test',
      },
    })
  );
  const phpCfg = setupFactory(phpRepo, {});
  assert.equal(phpCfg.language, 'php');
  assert.equal(phpCfg.language_reference, '.agents/skills/factory/references/languages/php.md');
  assert.equal(phpCfg.test_cmd, 'composer test');
  assert.equal(phpCfg.typecheck_cmd, 'composer phpstan');
  assert.equal(phpCfg.lint_cmd, 'composer pint');

  // 2. PHP repository without custom composer scripts falls back to vendor/bin defaults
  const phpDefaultRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-php-def-'));
  t.after(() => fs.rmSync(phpDefaultRepo, { recursive: true, force: true }));
  fs.writeFileSync(path.join(phpDefaultRepo, 'composer.json'), JSON.stringify({ name: 'acme/bare' }));
  const phpDefCfg = setupFactory(phpDefaultRepo, {});
  assert.equal(phpDefCfg.language, 'php');
  assert.equal(phpDefCfg.test_cmd, 'vendor/bin/phpunit');
  assert.equal(phpDefCfg.typecheck_cmd, 'vendor/bin/phpstan analyse --level=9');
  assert.equal(phpDefCfg.lint_cmd, 'vendor/bin/pint --test');

  // 3. TypeScript repository (package.json + tsconfig.json)
  const tsRepo = makeTempRepo();
  t.after(() => fs.rmSync(tsRepo, { recursive: true, force: true }));
  fs.writeFileSync(path.join(tsRepo, 'tsconfig.json'), '{}');
  const tsCfg = setupFactory(tsRepo, {});
  assert.equal(tsCfg.language, 'typescript');
  assert.equal(
    tsCfg.language_reference,
    '.agents/skills/factory/references/languages/typescript-javascript.md'
  );

  // 4. Python repository (pyproject.toml)
  const pyRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-py-'));
  t.after(() => fs.rmSync(pyRepo, { recursive: true, force: true }));
  fs.writeFileSync(path.join(pyRepo, 'pyproject.toml'), '[project]\nname = "app"\n');
  const pyCfg = setupFactory(pyRepo, {});
  assert.equal(pyCfg.language, 'python');
  assert.equal(pyCfg.language_reference, '.agents/skills/factory/references/languages/python.md');
  assert.equal(pyCfg.test_cmd, 'pytest');
  assert.equal(pyCfg.typecheck_cmd, 'mypy .');
  assert.equal(pyCfg.lint_cmd, 'ruff check .');

  // 5. Go repository (go.mod)
  const goRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-go-'));
  t.after(() => fs.rmSync(goRepo, { recursive: true, force: true }));
  fs.writeFileSync(path.join(goRepo, 'go.mod'), 'module example.com/app\ngo 1.22\n');
  const goCfg = setupFactory(goRepo, {});
  assert.equal(goCfg.language, 'go');
  assert.equal(goCfg.language_reference, '.agents/skills/factory/references/languages/go.md');
  assert.equal(goCfg.test_cmd, 'go test ./...');
  assert.equal(goCfg.typecheck_cmd, 'go vet ./...');

  // 6. Rust repository (Cargo.toml)
  const rsRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-rs-'));
  t.after(() => fs.rmSync(rsRepo, { recursive: true, force: true }));
  fs.writeFileSync(path.join(rsRepo, 'Cargo.toml'), '[package]\nname = "app"\nversion = "0.1.0"\n');
  const rsCfg = setupFactory(rsRepo, {});
  assert.equal(rsCfg.language, 'rust');
  assert.equal(rsCfg.language_reference, '.agents/skills/factory/references/languages/rust.md');
  assert.equal(rsCfg.test_cmd, 'cargo test');
  assert.equal(rsCfg.typecheck_cmd, 'cargo check');
  assert.equal(rsCfg.lint_cmd, 'cargo clippy');
});

test('Slice 9: installFactory installs sub-agents for both Google Antigravity (.agents/agents/) and Claude Code (.claude/agents/)', (t) => {
  const targetRepo = makeTempRepo();
  t.after(() => fs.rmSync(targetRepo, { recursive: true, force: true }));

  const sourceRoot = path.resolve(import.meta.dirname, '..');
  const result = installFactory({
    sourceRoot,
    targetDir: targetRepo,
    initConfig: true,
  });

  const expectedSubagents = [
    'triage-investigator',
    'spec-architect',
    'interface-explorer',
    'slice-builder',
    'standards-reviewer',
    'spec-reviewer',
    'pr-publisher',
  ];

  for (const agentName of expectedSubagents) {
    assert.ok(
      fs.existsSync(path.join(targetRepo, '.agents', 'agents', agentName, 'agent.md')),
      `Missing Antigravity subagent: ${agentName}`
    );
    assert.ok(
      fs.existsSync(path.join(targetRepo, '.claude', 'agents', `${agentName}.md`)),
      `Missing Claude Code subagent: ${agentName}`
    );
  }

  assert.ok(fs.existsSync(path.join(targetRepo, '.claude', 'commands', 'factory.md')));
  assert.equal(result.installedAntigravityAgentsPath, path.join(targetRepo, '.agents', 'agents'));
  assert.equal(result.installedClaudeAgentsPath, path.join(targetRepo, '.claude', 'agents'));

  const expectedLangPacks = [
    'php.md',
    'typescript-javascript.md',
    'python.md',
    'go.md',
    'rust.md',
  ];
  for (const pack of expectedLangPacks) {
    assert.ok(
      fs.existsSync(
        path.join(targetRepo, '.agents', 'skills', 'factory', 'references', 'languages', pack)
      ),
      `Missing language pack: ${pack}`
    );
  }
});

test('Slice 10: slice-builder and language packs enforce Universal SDLC Craftsmanship and Modern PHP 8.4+ standards', () => {
  const sourceRoot = path.resolve(import.meta.dirname, '..');
  const sliceBuilderPaths = [
    path.join(sourceRoot, '.agents', 'skills', 'factory', 'references', 'slice-builder.md'),
    path.join(sourceRoot, '.agents', 'agents', 'slice-builder', 'agent.md'),
    path.join(sourceRoot, '.claude', 'agents', 'slice-builder.md'),
  ];

  for (const p of sliceBuilderPaths) {
    const content = fs.readFileSync(p, 'utf8');
    assert.match(content, /Rule of Three/i);
    assert.match(content, /Law of Demeter/i);
    assert.match(content, /Functional Cohesion/i);
    assert.match(content, /Data Coupling/i);
    assert.match(content, /Stamp Coupling/i);
    assert.match(content, /Control Coupling/i);
    assert.match(content, /Singleton/i);
    assert.match(content, /guard clauses/i);
    assert.match(content, /Asymmetric Visibility/i);
  }

  const phpPack = fs.readFileSync(
    path.join(sourceRoot, '.agents', 'skills', 'factory', 'references', 'languages', 'php.md'),
    'utf8'
  );
  assert.match(phpPack, /declare\(strict_types=1\);/);
  assert.match(phpPack, /PHPStan/i);
  assert.match(phpPack, /Level 9/i);
  assert.match(phpPack, /PER-CS/i);
  assert.match(phpPack, /Asymmetric Visibility/i);
  assert.match(phpPack, /Property Hooks/i);
  assert.match(phpPack, /Backed Enums/i);
});


