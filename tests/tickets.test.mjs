// The Ticket module: a run's tickets/ folder, tested through openTickets() on tmp dirs (no git).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import { openTickets } from '../.agents/skills/factory/scripts/lib/tickets.mjs';

/** A run folder whose tickets/ holds the given { fileName: markdown } files. */
function runWith(t, files = {}) {
  const runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tickets-test-'));
  t.after(() => fs.rmSync(runDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(runDir, 'tickets'));
  for (const [name, md] of Object.entries(files)) fs.writeFileSync(path.join(runDir, 'tickets', name), md);
  return runDir;
}

const readTicket = (runDir, file) => fs.readFileSync(path.join(runDir, 'tickets', file), 'utf8');

test('a ticket reads its id, title, fields and criteria from bold or plain labels', (t) => {
  const runDir = runWith(t, {
    '01-cart.md': [
      '# 01: Cart rounds half-even',
      '',
      '**Seam:** `cart.total()`',
      '**Blocked by:** None',
      '**Status:** ready-for-agent',
      '',
      '## Acceptance criteria',
      '- [x] keeps cents',
      '- [ ] rounds 2.345 to 2.34',
    ].join('\n'),
    '02-api.md': [
      '# 02: Expose totals',
      'Seam: GET /cart',
      'Blocked by: `01`',
      'Status: in-progress',
      'Test change: not-required — config only',
      'Commit: abc1234',
    ].join('\n'),
  });

  const [one, two] = openTickets(runDir).list();

  assert.equal(one.id, '01');
  assert.equal(one.title, 'Cart rounds half-even');
  assert.equal(one.file, '01-cart.md');
  assert.equal(one.seam, '`cart.total()`');
  assert.deepEqual(one.blocked_by, []);
  assert.equal(one.status, 'ready-for-agent');
  assert.equal(one.test_change_required, true);
  assert.deepEqual(one.criteria_unchecked, ['rounds 2.345 to 2.34']);
  assert.equal(one.criteria_checked, 1);
  assert.equal(one.criteria_total, 2);

  assert.equal(two.seam, 'GET /cart');
  assert.deepEqual(two.blocked_by, ['01']);
  assert.equal(two.status, 'claimed');
  assert.equal(two.test_change_required, false);
  assert.equal(two.commit, 'abc1234');
});

test("a ticket without a Component line targets the only Component, else 'all'", (t) => {
  const runDir = runWith(t, {
    '01-a.md': '# 01: A\n**Component:** `frontend`\n',
    '02-b.md': '# 02: B\n',
  });

  assert.deepEqual(openTickets(runDir, { components: ['app'] }).list()[1].components, ['app']);
  const multi = openTickets(runDir, { components: ['backend', 'frontend'] }).list();
  assert.deepEqual(multi[0].components, ['frontend']);
  assert.deepEqual(multi[1].components, ['all']);
});

test('the Frontier sorts tickets into done, claimed, unblocked and blocked', (t) => {
  const runDir = runWith(t, {
    '01-a.md': '# 01: A\n**Status:** done\n',
    '02-b.md': '# 02: B\n**Blocked by:** 01\n**Status:** claimed\n',
    '03-c.md': '# 03: C\n**Blocked by:** 01\n',
    '04-d.md': '# 04: D\n**Blocked by:** 02, 03\n',
  });

  const f = openTickets(runDir).frontier();

  assert.equal(f.total, 4);
  assert.deepEqual(f.done.map((x) => x.id), ['01']);
  assert.deepEqual(f.claimed.map((x) => x.id), ['02']);
  assert.deepEqual(f.unblocked.map((x) => x.id), ['03']);
  assert.deepEqual(f.blocked.map((x) => [x.id, x.open_blockers]), [['04', ['02', '03']]]);
  assert.equal(f.all_done, false);
});

test('the Frontier is all done only when there is at least one ticket and every ticket is done', (t) => {
  assert.equal(openTickets(runWith(t)).frontier().all_done, false);
  assert.equal(openTickets(runWith(t, { '01-a.md': '# 01: A\nStatus: resolved\n' })).frontier().all_done, true);
});

test('problems lists duplicate ids, dangling blockers and cycles without throwing', (t) => {
  const runDir = runWith(t, {
    '01-a.md': '# 01: A\n**Blocked by:** 03\n',
    '02-b.md': '# 02: B\n**Blocked by:** 99\n',
    '02-dup.md': '# 02: Duplicate\n',
    '03-c.md': '# 03: C\n**Blocked by:** 01\n',
  });

  const problems = openTickets(runDir).problems();

  assert.equal(problems.length, 3);
  assert.match(problems[0], /duplicate ticket id '02' in 02-b\.md and 02-dup\.md/);
  assert.match(problems[1], /ticket '02' \(02-b\.md\) is blocked by unknown ticket id\(s\): 99/);
  assert.match(problems[2], /circular ticket dependency: 01 -> 03 -> 01/);
});

test('problems require a known Component on every ticket only when the repo has several', (t) => {
  const runDir = runWith(t, {
    '01-a.md': '# 01: A\n',
    '02-b.md': '# 02: B\n**Component:** mobile\n',
    '03-c.md': '# 03: C\n**Components:** `all`\n',
  });

  assert.deepEqual(openTickets(runDir, { components: ['app'] }).problems(), [
    "ticket '02' (02-b.md) names unknown component(s): mobile (known: app)",
  ]);
  const problems = openTickets(runDir, { components: ['backend', 'frontend'] }).problems();
  assert.equal(problems.length, 2);
  assert.match(problems[0], /ticket '01' \(01-a\.md\) has no '\*\*Component:\*\*' line/);
  assert.match(problems[1], /unknown component\(s\): mobile/);
});

test('a well-formed ticket set has no problems', (t) => {
  const runDir = runWith(t, { '01-a.md': '# 01: A\n', '02-b.md': '# 02: B\n**Blocked by:** 01\n' });
  assert.deepEqual(openTickets(runDir).problems(), []);
});

test('get finds a ticket by id, #id or file name, and names the missing id otherwise', (t) => {
  const tickets = openTickets(runWith(t, { '01-a.md': '# 01: A\n' }));
  assert.equal(tickets.get('#01').id, '01');
  assert.equal(tickets.get('01-a.md').id, '01');
  assert.throws(() => tickets.get('07'), /Ticket '07' not found/);
});

test('claim marks an unblocked ticket claimed and refuses blocked or done tickets', (t) => {
  const runDir = runWith(t, {
    '01-a.md': '# 01: A\nStatus: ready-for-agent\n',
    '02-b.md': '# 02: B\n**Blocked by:** 01\n',
    '03-c.md': '# 03: C\n**Status:** done\n',
  });
  const tickets = openTickets(runDir);

  assert.equal(tickets.claim('01').status, 'claimed');
  assert.match(readTicket(runDir, '01-a.md'), /^\*\*Status:\*\* claimed$/m);
  assert.equal(tickets.claim('01').status, 'claimed', 'claiming again is harmless');
  assert.throws(() => tickets.claim('02'), /Ticket '02' is blocked by unfinished ticket\(s\): 01/);
  assert.throws(() => tickets.claim('03'), /Ticket '03' is already done/);
});

test('a ticket is completable only when claimed with every Acceptance Criterion ticked', (t) => {
  const runDir = runWith(t, {
    '01-a.md': '# 01: A\n- [x] c1\n',
    '02-b.md': '# 02: B\n**Status:** claimed\n- [x] c1\n- [ ] c2\n',
    '03-c.md': '# 03: C\n**Status:** done\n',
  });
  const tickets = openTickets(runDir);

  assert.throws(() => tickets.assertCompletable('01'), /must be claimed .* current status: ready-for-agent/);
  assert.throws(() => tickets.assertCompletable('02'), /1 acceptance criteria are still unchecked:\n {2}- c2/);
  assert.throws(() => tickets.assertCompletable('03'), /already done/);
});

test('markDone records status, commit and the given sections, and re-checks completability', (t) => {
  const runDir = runWith(t, {
    '01-a.md': '# 01: A\nStatus: claimed\n- [x] c1\n',
    '02-b.md': '# 02: B\n**Status:** claimed\n- [ ] c2\n',
  });
  const tickets = openTickets(runDir);

  const done = tickets.markDone('01', {
    commit: 'abc1234',
    sections: [{ heading: 'Gate verification', body: '- `app` `test`: PASS' }],
  });

  assert.equal(done.status, 'done');
  assert.equal(done.commit, 'abc1234');
  const md = readTicket(runDir, '01-a.md');
  assert.match(md, /^\*\*Status:\*\* done$/m);
  assert.match(md, /\n## Gate verification\n\n- `app` `test`: PASS\n$/);
  assert.throws(() => tickets.markDone('02', { commit: 'abc1234' }), /unchecked/);
  assert.doesNotMatch(readTicket(runDir, '02-b.md'), /done|Commit/);
});

test('add numbers the new ticket after the highest id, and reads back exactly what it wrote', (t) => {
  const be = '**Component:** backend\n';
  const runDir = runWith(t, { '01-a.md': `# 01: A\n${be}`, '02-b.md': `# 02: B\n${be}`, '04-d.md': `# 04: D\n${be}` });
  const tickets = openTickets(runDir, { components: ['backend', 'frontend'] });

  const added = tickets.add({
    slug: 'review-round-1-fixes',
    title: 'Remediation for Review Round 1',
    whatToBuild: 'Resolve all findings flagged in Review Round 1.',
    seam: 'Existing seams from 02-spec.md',
    components: ['all'],
    blockedBy: ['01'],
    testChange: 'not-required — review fixes may be refactors',
    criteria: ['[Spec] cap discount at 50%', '[Standards] rename calc()'],
  });

  assert.equal(added.id, '05');
  assert.equal(added.file, '05-review-round-1-fixes.md');
  assert.equal(added.title, 'Remediation for Review Round 1');
  assert.equal(added.seam, 'Existing seams from 02-spec.md');
  assert.deepEqual(added.components, ['all']);
  assert.deepEqual(added.blocked_by, ['01']);
  assert.equal(added.status, 'ready-for-agent');
  assert.equal(added.test_change_required, false);
  assert.deepEqual(added.criteria_unchecked, ['[Spec] cap discount at 50%', '[Standards] rename calc()']);
  assert.deepEqual(tickets.problems(), []);
});

test('add starts at 01 in an empty folder and leaves optional fields out', (t) => {
  const runDir = runWith(t);
  const added = openTickets(runDir).add({ slug: 'cart', title: 'Cart', whatToBuild: 'x', seam: 'cart()', criteria: ['c'] });

  assert.equal(added.file, '01-cart.md');
  assert.deepEqual(added.blocked_by, []);
  assert.equal(added.test_change_required, true);
  assert.doesNotMatch(readTicket(runDir, '01-cart.md'), /Component|Test change/);
});
