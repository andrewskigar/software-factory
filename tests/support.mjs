// Shared fixtures for tests that drive a Factory Run through its commands.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { advanceStage, initRun, resolveRunDir } from '../.agents/skills/factory/scripts/factory-state.mjs';

const BRIEF =
  '**Status:** ready-for-agent\n**Summary:** Round discounts half-even\n**Seam:** `applyDiscount(cart)`\n' +
  '**Desired behavior:** X\n**Acceptance criteria:**\n- [ ] rounds 2.345 to 2.34\n';
const SPEC = '## Testing Decisions\n- **Seam:** `applyDiscount`\n';

/** Markdown for a Tracer-Bullet Ticket in the spec-architect template. `box: 'x'` pre-ticks its criterion. */
export function ticket(id, { blockedBy = 'None', component, extra = '', box = ' ' } = {}) {
  return (
    `# ${id}: Slice ${id}\n\n**What to build:** x\n**Seam:** \`fn\`\n` +
    `${component ? `**Component:** ${component}\n` : ''}**Blocked by:** ${blockedBy}\n${extra}` +
    `**Status:** ready-for-agent\n\n## Acceptance criteria\n- [${box}] works\n`
  );
}

/** Simulate slice-builder ticking every Acceptance Criterion in a ticket. */
export function tickCriteria(runDir, file) {
  const p = path.join(runDir, 'tickets', file);
  fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/- \[ \]/g, '- [x]'));
}

/** Drive a fresh AFK run through TRIAGE and SPEC to IMPLEMENT with the given { file: markdown } tickets. */
export function driveToImplement(repo, tickets, initOptions = {}) {
  const run = initRun(repo, { slug: 'gate', prompt: 'p', mode: 'afk', ...initOptions });
  const runDir = resolveRunDir(repo, run.run_id);
  fs.writeFileSync(path.join(runDir, '01-brief.md'), BRIEF);
  advanceStage(repo, run.run_id);
  fs.writeFileSync(path.join(runDir, '02-spec.md'), SPEC);
  for (const [file, md] of Object.entries(tickets)) fs.writeFileSync(path.join(runDir, 'tickets', file), md);
  const st = advanceStage(repo, run.run_id);
  assert.equal(st.stage, 'IMPLEMENT');
  return { runId: run.run_id, runDir };
}
