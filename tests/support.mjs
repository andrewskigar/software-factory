// Shared fixtures for the tests: temp folders, git repos, and a Factory Run driven through its commands.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { advanceStage, initRun } from '../.agents/skills/factory/scripts/factory-state.mjs';
import { openRun } from '../.agents/skills/factory/scripts/lib/run.mjs';

/** The folder of a run (by id, slug or `latest`). */
export const runDirOf = (repo, runId) => openRun(repo, runId).dir;

/** A verification command that always passes. */
export const PASS = 'node -e "process.exit(0)"';

/** A fresh temp folder, removed when the test ends. */
export function tmpDir(t, prefix = 'factory-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Write a file (objects as pretty JSON), creating its folders. */
export function write(root, rel, content) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
}

export function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** A temp git repo on `branch` with one commit holding README.md plus `files`. */
export function makeGitRepo(t, { branch = 'master', files = {}, prefix = 'factory-git-' } = {}) {
  const dir = tmpDir(t, prefix);
  git(dir, 'init', '-q', '-b', branch);
  git(dir, 'config', 'user.email', 'factory@example.com');
  git(dir, 'config', 'user.name', 'Factory Test');
  git(dir, 'config', 'commit.gpgsign', 'false');
  write(dir, 'README.md', '# app\n');
  for (const [rel, content] of Object.entries(files)) write(dir, rel, content);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'initial');
  return dir;
}

const BRIEF =
  '**Status:** ready-for-agent\n**Summary:** Round discounts half-even\n**Seam:** `applyDiscount(cart)`\n' +
  '**Desired behavior:** X\n**Acceptance criteria:**\n- [ ] rounds 2.345 to 2.34\n';
/** A 02-spec.md that passes the SPEC gate. */
export const SPEC = '## Testing Decisions\n- **Seam:** `applyDiscount`\n';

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
  const runDir = runDirOf(repo, run.run_id);
  fs.writeFileSync(path.join(runDir, '01-brief.md'), BRIEF);
  advanceStage(repo, run.run_id);
  fs.writeFileSync(path.join(runDir, '02-spec.md'), SPEC);
  for (const [file, md] of Object.entries(tickets)) fs.writeFileSync(path.join(runDir, 'tickets', file), md);
  const st = advanceStage(repo, run.run_id);
  assert.equal(st.stage, 'IMPLEMENT');
  return { runId: run.run_id, runDir };
}
