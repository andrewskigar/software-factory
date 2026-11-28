// The Config module: reading (never writing) the Factory Config, setup, and the questions callers ask of it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  packPaths,
  readConfig,
  securityReview,
  selectComponents,
  setupConfig,
} from '../.agents/skills/factory/scripts/lib/config.mjs';
import {
  advanceStage,
  approveRun,
  completeTicket,
  getRunStatus,
  initRun,
  listRuns,
  verifyRun,
} from '../.agents/skills/factory/scripts/factory-state.mjs';
import { tmpDir, write } from './support.mjs';

const configPath = (root) => path.join(root, '.factory', 'config.json');

test('readConfig returns null and writes nothing when the repo has no Factory Config', (t) => {
  const root = tmpDir(t, 'config-test-');
  assert.equal(readConfig(root), null);
  assert.equal(fs.existsSync(path.join(root, '.factory')), false);
});

test('readConfig applies the defaults and migrates a v1 config to one root component', (t) => {
  const root = tmpDir(t, 'config-test-');
  write(root, '.factory/config.json', { language: 'python', test_cmd: 'pytest', base_branch: 'master' });
  const before = fs.readFileSync(configPath(root), 'utf8');

  const config = readConfig(root);

  assert.equal(config.version, 2);
  assert.equal(config.base_branch, 'master');
  assert.equal(config.default_mode, 'interactive');
  assert.equal(config.max_review_rounds, 3);
  assert.equal(config.strictness, 'greenfield');
  assert.equal(config.baseline, 'check');
  assert.deepEqual(
    config.components.map(({ name, path: p, language, commands }) => ({ name, path: p, language, test: commands.test })),
    [{ name: 'root', path: '.', language: 'python', test: 'pytest' }]
  );
  assert.ok(config.components[0].packs.includes('references/languages/python.md'));
  assert.equal(fs.readFileSync(configPath(root), 'utf8'), before, 'reading never rewrites the file');
});

test('setupConfig writes the Factory Config and keeps values the user set', (t) => {
  const root = tmpDir(t, 'config-test-');
  write(root, 'package.json', { name: 'app', scripts: { test: 'vitest run' } });

  const first = setupConfig(root, { testCmd: 'npm test', maxReviewRounds: 5 });
  assert.equal(first.components[0].commands.test, 'npm test');
  assert.equal(readConfig(root).max_review_rounds, 5);

  const again = setupConfig(root, {});
  assert.equal(again.components[0].commands.test, 'npm test');
  assert.equal(again.max_review_rounds, 5);
});

const CONFIG = {
  components: [
    { name: 'backend', project_type: 'backend', packs: ['references/languages/php.md'] },
    { name: 'frontend', project_type: 'frontend', packs: ['references/languages/typescript.md', 'docs/our-react.md'] },
  ],
};

test('selectComponents picks Components by name, all of them for none or "all", and names unknown ones', () => {
  assert.deepEqual(selectComponents(CONFIG, ['frontend']).map((c) => c.name), ['frontend']);
  assert.deepEqual(selectComponents(CONFIG, null).map((c) => c.name), ['backend', 'frontend']);
  assert.deepEqual(selectComponents(CONFIG, ['all']).map((c) => c.name), ['backend', 'frontend']);
  assert.throws(() => selectComponents(CONFIG, ['mobile']), /Unknown component\(s\) mobile\. Configured components: backend, frontend/);
});

test('packPaths lists precedence first and seams last, built-in packs from the skill and extra packs from the repo', (t) => {
  const root = tmpDir(t, 'config-test-');
  const paths = packPaths(CONFIG, ['frontend'], root);

  assert.match(paths[0], /\/references\/precedence\.md$/);
  assert.match(paths[1], /\/references\/languages\/typescript\.md$/);
  assert.equal(paths[2], path.resolve(root, 'docs/our-react.md').replace(/\\/g, '/'));
  assert.match(paths.at(-1), /\/references\/seams\.md$/);
  assert.equal(paths.length, 4);
});

test('securityReview follows the setting, and when "auto" runs only for a repo with a backend Component', () => {
  assert.equal(securityReview({ ...CONFIG, security_review: false }), false);
  assert.equal(securityReview({ components: [{ project_type: 'cli' }], security_review: true }), true);
  assert.equal(securityReview({ ...CONFIG, security_review: 'auto' }), true);
  assert.equal(securityReview({ components: [{ project_type: 'cli' }], security_review: 'auto' }), false);
});

test('only setup and init write the Factory Config: the gates refuse without one, reads tolerate it', (t) => {
  const root = tmpDir(t, 'config-cmd-');
  write(root, '.factory/config.json', { version: 2, base_branch: 'main', components: [{ name: 'app', path: '.', language: 'javascript' }] });
  const run = initRun(root, { slug: 'no-config', mode: 'afk' });
  fs.rmSync(configPath(root));

  const refusal = /No \.factory\/config\.json: run 'factory-state setup' first/;
  assert.throws(() => verifyRun(root, run.run_id), refusal);
  assert.throws(() => advanceStage(root, run.run_id), refusal);
  assert.throws(() => approveRun(root, run.run_id), refusal);
  assert.throws(() => completeTicket(root, run.run_id, '01'), refusal);
  assert.equal(getRunStatus(root, run.run_id).run_id, run.run_id);
  assert.equal(listRuns(root).length, 1);
  assert.equal(fs.existsSync(configPath(root)), false, 'no command wrote a config');
});

test('init runs setup when the repo has no Factory Config yet', (t) => {
  const root = tmpDir(t, 'config-init-');
  write(root, 'package.json', { name: 'app', scripts: { test: 'vitest run' } });

  const run = initRun(root, { slug: 'first', mode: 'afk' });

  assert.equal(readConfig(root).components[0].language, 'javascript');
  assert.equal(run.mode, 'afk');
  assert.equal(run.max_review_rounds, 3);
});
