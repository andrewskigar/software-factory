// Artifact Field grammar: `**Label:** value` lines shared by briefs, tickets and review reports.
import test from 'node:test';
import assert from 'node:assert/strict';

import { readField, readList, writeField, readCheckboxes } from '../.agents/skills/factory/scripts/lib/fields.mjs';

test('readField reads the bold form and the plain form, ignoring label case', () => {
  assert.equal(readField('# T\n\n**Seam:** `cart.total()`\n', 'Seam'), '`cart.total()`');
  assert.equal(readField('Status: needs-info\n', 'Status'), 'needs-info');
  assert.equal(readField('**status:** done\n', 'Status'), 'done');
  assert.equal(readField('No fields here.\n', 'Seam'), null);
});

test('readList splits on commas or semicolons and strips backticks and leading #', () => {
  assert.deepEqual(readList('**Blocked by:** `01, 02`\n', 'Blocked by'), ['01', '02']);
  assert.deepEqual(readList('Blocked by: #01; #03\n', 'Blocked by'), ['01', '03']);
  assert.deepEqual(readList('**Component:** `backend`, frontend\n', 'Component'), ['backend', 'frontend']);
  assert.deepEqual(readList('# T\n', 'Component'), []);
});

test('writeField replaces the first matching field in the bold form, or appends it', () => {
  assert.equal(writeField('# T\nStatus: claimed\nx\n', 'Status', 'done'), '# T\n**Status:** done\nx\n');
  assert.equal(writeField('**Commit:** abc\n', 'Commit', 'def'), '**Commit:** def\n');
  assert.equal(writeField('# T\n', 'Commit', 'abc1234'), '# T\n\n**Commit:** abc1234\n');
  assert.equal(writeField('# T', 'Commit', 'abc1234'), '# T\n\n**Commit:** abc1234\n');
});

test('readCheckboxes lists ticked and unticked checkbox lines, and all of them in document order', () => {
  const text = '## Acceptance criteria\n- [x] keeps cents\n- [ ] rounds half-even\n  - [X] nested ok\n- plain bullet\n';
  assert.deepEqual(readCheckboxes(text), {
    all: ['keeps cents', 'rounds half-even', 'nested ok'],
    checked: ['keeps cents', 'nested ok'],
    unchecked: ['rounds half-even'],
  });
});
