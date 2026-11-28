// Prompts and gates must agree on the Artifact Field format. These tests fill in the templates the
// prompts tell agents to copy (src/agents/*.md) and feed the result through the real readers.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { openTickets } from '../.agents/skills/factory/scripts/lib/tickets.mjs';
import { readBrief, readReviewReport } from '../.agents/skills/factory/scripts/lib/artifacts.mjs';
import { advanceStage, initRun } from '../.agents/skills/factory/scripts/factory-state.mjs';
import { PASS, makeGitRepo, runDirOf, tmpDir } from './support.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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
        .replace(/<([^>]*)>/g, (_, inner) => inner.match(/e\.g\. (`[^`]+`)/)?.[1] ?? samples[`${label}:${inner}`] ?? samples[label] ?? samples[inner] ?? 'x');
    })
    .join('\n');
}

test("spec-architect's ticket template parses into every ticket field, including its Blocked by example", (t) => {
  const runDir = tmpDir(t, 'prompt-ticket-');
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
  const repo = tmpDir(t, 'prompt-brief-');
  const component = (name) => ({ name, path: name, language: 'javascript', project_type: 'library', commands: { test: PASS } });
  fs.mkdirSync(path.join(repo, '.factory'));
  fs.writeFileSync(
    path.join(repo, '.factory', 'config.json'),
    JSON.stringify({ version: 2, tracker: 'local', components: [component('backend'), component('frontend')] })
  );

  const run = initRun(repo, { slug: 'quick', prompt: 'fix rounding', mode: 'afk', lane: 'quick' });
  const runDir = runDirOf(repo, run.run_id);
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

/** Drop the `(or "None")`-style hints a template puts after a placeholder bullet. */
const dropHints = (md) => md.replace(/[ \t]+\(or "[^"]*"\)$/gm, '');

test("spec-reviewer's report template yields only its Findings, never the verification line", () => {
  const md = dropHints(
    fill(promptTemplate('spec-reviewer', '# Spec Review'), {
      '#:N': '1',
      'quoted requirement': '"discount caps at 50%"',
      'what is missing, faulty, untested or out of scope': 'no test covers the cap',
      'summary; list any baseline-skipped checks': 'all green',
    })
  ).replace('**Verdict:** PASS', '**Verdict:** FAIL');

  assert.deepEqual(readReviewReport(md), {
    verdict: 'FAIL',
    findings: ['"discount caps at 50%" → no test covers the cap'],
  });
});

test("standards-reviewer's report template yields its Hard Violations and Judgement Calls as Findings", () => {
  const md = dropHints(
    fill(promptTemplate('standards-reviewer', '# Standards Review'), {
      '#:N': '1',
      'file': 'cart.ts',
      'symbol': 'total',
      'violation and the rule it breaks': 'money as float breaks the TypeScript pack',
      'smell and suggested fix': 'long method; extract rounding',
    })
  ).replace('**Verdict:** PASS', '**Verdict:** FAIL');

  assert.deepEqual(readReviewReport(md), {
    verdict: 'FAIL',
    findings: [
      '`cart.ts:total` — money as float breaks the TypeScript pack',
      '`cart.ts:total` — long method; extract rounding',
    ],
  });
});

test("security-reviewer's report template yields its Findings, not its dependency notes", () => {
  const md = dropHints(
    fill(promptTemplate('security-reviewer', '# Security Review'), {
      '#:N': '1',
      'file': 'OrderController',
      'symbol': 'show',
      'risk, how it is reachable, and the fix': 'IDOR via order id; check ownership',
      'package@version — assessment': 'left-pad@1.3.0 — fine',
    })
  ).replace('**Verdict:** PASS', '**Verdict:** FAIL');

  assert.deepEqual(readReviewReport(md), {
    verdict: 'FAIL',
    findings: ['`OrderController:show` — IDOR via order id; check ownership'],
  });
});

test("triage-investigator's brief template reads back as a complete brief", () => {
  const md = fill(promptTemplate('triage-investigator', '# Agent Brief'), {
    Summary: 'Round discounts half-even',
    Component: 'backend',
    Seam: '`applyDiscount(cart)`',
    'what it must do afterwards, including edge cases and error conditions': 'rounds half-even',
    '- [ ]': 'rounds 2.345 to 2.34',
  });

  assert.deepEqual(readBrief(md), {
    status: 'ready-for-agent',
    summary: 'Round discounts half-even',
    seam: '`applyDiscount(cart)`',
    components: ['backend'],
    criteria: ['rounds 2.345 to 2.34'],
    missing: [],
  });
});

// Fields the agent prompts tell sub-agents to read straight from a run's state.json.
const STATE_FIELDS_PROMPTS_READ = ['base_sha', 'strictness', 'mode', 'lane', 'baseline.failing'];

test('every state.json field a prompt reads exists in a freshly created run', (t) => {
  const prompts = fs
    .readdirSync(path.join(ROOT, 'src', 'agents'))
    .map((f) => fs.readFileSync(path.join(ROOT, 'src', 'agents', f), 'utf8'))
    .join('\n');
  const repo = makeGitRepo(t, { files: { '.gitignore': '.factory/\n' } });
  fs.mkdirSync(path.join(repo, '.factory'));
  fs.writeFileSync(
    path.join(repo, '.factory', 'config.json'),
    JSON.stringify({ version: 2, base_branch: 'master', tracker: 'local', components: [{ name: 'app', path: '.', language: 'javascript', project_type: 'library', commands: { test: PASS } }] })
  );

  const run = initRun(repo, { slug: 'contract', prompt: 'p', mode: 'afk' });
  const saved = JSON.parse(fs.readFileSync(path.join(runDirOf(repo, run.run_id), 'state.json'), 'utf8'));

  for (const field of STATE_FIELDS_PROMPTS_READ) {
    assert.match(prompts, new RegExp('`' + field.replace('.', '\\.') + '[`:]'), `a prompt still reads '${field}'`);
    const value = field.split('.').reduce((obj, key) => obj?.[key], saved);
    assert.notEqual(value, undefined, `state.json has '${field}'`);
  }
});
