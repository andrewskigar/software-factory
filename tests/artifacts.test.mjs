// Run artifact readers, driven through their text-in interface.
import test from 'node:test';
import assert from 'node:assert/strict';

import { readBrief, readReviewReport } from '../.agents/skills/factory/scripts/lib/artifacts.mjs';

test('a Review Report placeholder is only a bullet that is wholly a placeholder', () => {
  const md = [
    '**Verdict:** FAIL',
    '',
    '## Findings',
    '### Hard Violations',
    '- None.',
    '### Judgement Calls',
    '- "N/A"',
    '- No spec discrepancies found.',
    '- None of the error paths are tested',
  ].join('\n');

  assert.deepEqual(readReviewReport(md).findings, ['None of the error paths are tested']);
});

test('a brief takes Acceptance Criteria only from its Acceptance criteria section', () => {
  const md = [
    '**Desired behavior:**',
    'rounds half-even',
    '',
    '**Acceptance criteria:**',
    '- [ ] rounds 2.345 to 2.34',
    '- [x] rounds 2.355 to 2.36',
    '',
    '**Out of scope:**',
    '- [ ] currency conversion',
  ].join('\n');

  assert.deepEqual(readBrief(md).criteria, ['rounds 2.345 to 2.34', 'rounds 2.355 to 2.36']);
});

test('a brief without Status is ready; one without desired behaviour or criteria says what is missing', () => {
  const brief = readBrief('**Desired behavior:**\n\n**Acceptance criteria:**\nnone yet\n');

  assert.equal(brief.status, 'ready-for-agent');
  assert.deepEqual(brief.missing, ['Desired behavior', 'Acceptance criteria']);
});

test('a brief reads needs-info and wontfix statuses', () => {
  assert.equal(readBrief('**Status:** needs-info (two questions)').status, 'needs-info');
  assert.equal(readBrief('**Status:** wontfix').status, 'wontfix');
});
