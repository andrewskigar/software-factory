// Prompts and gates must agree on the Artifact Field format. These tests fill in the templates the
// prompts tell agents to copy (src/agents/*.md) and feed the result through the real readers.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

import { openTickets } from '../.agents/skills/factory/scripts/lib/tickets.mjs';
import { advanceStage, initRun, resolveRunDir } from '../.agents/skills/factory/scripts/factory-state.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PASS = 'node -e "process.exit(0)"';

/** The fenced ```markdown block in a prompt whose first line starts with `firstLine`, dedented. */
function promptTemplate(agent, firstLine) {
  const prompt = fs.readFileSync(path.join(ROOT, 'src', 'agents', `${agent}.md`), 'utf8');
  for (const [, indent, body] of prompt.matchAll(/^( *)```markdown\n([\s\S]*?)^\1```/gm)) {
    const lines = body.split('\n').map((l) => l.slice(indent.length));
    if (lines[0].startsWith(firstLine)) return lines.join('\n');
  }
  throw new Error(`No template starting '${firstLine}' in src/agents/${agent}.md`);
}

/**
 * Fill a template the way an agent would: `a | b` choices take the first option, a placeholder
 * that shows an example (`e.g. X, or Y`) takes the example, others take `samples[label]`.
 */
function fill(template, samples) {
  return template
    .split('\n')
    .map((line) => {
      const label = line.match(/^\*\*([^*]+):\*\*/)?.[1] ?? line.match(/^- \[ \]/)?.[0] ?? line.match(/^#/)?.[0];
      return line
        .replace(/^(\*\*[^*]+:\*\* )([\w-]+)(?: \| [\w-]+)+$/, '$1$2')
        .replace(/<([^>]*)>/g, (_, inner) => inner.match(/e\.g\. (`[^`]+`)/)?.[1] ?? samples[`${label}:${inner}`] ?? samples[label] ?? 'x');
    })
    .join('\n');
}

test("spec-architect's ticket template parses into every ticket field, including its Blocked by example", (t) => {
  const runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prompt-ticket-'));
  t.after(() => fs.rmSync(runDir, { recursive: true, force: true }));
  const tickets = openTickets(runDir, { components: ['backend', 'frontend'] });
  for (const id of ['01', '02']) tickets.add({ slug: id, title: id, whatToBuild: 'x', seam: 'x', components: ['backend'], criteria: ['x'] });

  const md = fill(promptTemplate('spec-architect', '# <NN>:'), {
    '#:NN': '03',
    '#:Ticket Title': 'Cart rounds half-even',
    Seam: 'cart.total()',
    Component: 'frontend',
    '- [ ]': 'rounds 2.345 to 2.34',
  });
  fs.writeFileSync(path.join(runDir, 'tickets', '03-cart.md'), md);

  const ticket = tickets.get('03');
  assert.equal(ticket.title, 'Cart rounds half-even');
  assert.equal(ticket.seam, '`cart.total()`');
  assert.deepEqual(ticket.components, ['frontend']);
  assert.deepEqual(ticket.blocked_by, ['01', '02']);
  assert.equal(ticket.status, 'ready-for-agent');
  assert.deepEqual(ticket.criteria_unchecked, ['rounds 2.345 to 2.34']);
  assert.deepEqual(tickets.problems(), []);
});

test("triage-investigator's brief template carries the quick lane into a ticket with its Seam, Component and criteria", (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'prompt-brief-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const component = (name) => ({ name, path: name, language: 'javascript', project_type: 'library', commands: { test: PASS } });
  fs.mkdirSync(path.join(repo, '.factory'));
  fs.writeFileSync(
    path.join(repo, '.factory', 'config.json'),
    JSON.stringify({ version: 2, tracker: 'local', components: [component('backend'), component('frontend')] })
  );

  const run = initRun(repo, { slug: 'quick', prompt: 'fix rounding', mode: 'afk', lane: 'quick' });
  const runDir = resolveRunDir(repo, run.run_id);
  fs.writeFileSync(
    path.join(runDir, '01-brief.md'),
    fill(promptTemplate('triage-investigator', '# Agent Brief'), {
      Summary: 'Round discounts half-even',
      Component: 'backend',
      Seam: '`applyDiscount(cart)`',
      '- [ ]': 'rounds 2.345 to 2.34',
    })
  );

  const st = advanceStage(repo, run.run_id);

  assert.equal(st.stage, 'IMPLEMENT');
  const [ticket] = openTickets(runDir, { components: ['backend', 'frontend'] }).list();
  assert.equal(ticket.title, 'Round discounts half-even');
  assert.equal(ticket.seam, '`applyDiscount(cart)`');
  assert.deepEqual(ticket.components, ['backend']);
  assert.deepEqual(ticket.criteria_unchecked, ['rounds 2.345 to 2.34']);
});
