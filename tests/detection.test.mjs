// Component detection: monorepos, frameworks, versions, installed tools, package runners,
// config v1 → v2 migration, and Windows command normalisation.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

import {
  setupFactory,
  detectComponents,
  normalizeCommandForPlatform,
} from '../.agents/skills/factory/scripts/factory-state.mjs';

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-detect-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function write(root, rel, content) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
}

const byName = (components) => Object.fromEntries(components.map((c) => [c.name, c]));

test('monorepo: Laravel backend/ and React+TS frontend/ become two components with their own packs and commands', (t) => {
  const repo = tmp(t);
  write(repo, 'backend/composer.json', {
    require: { php: '^8.2', 'laravel/framework': '^11.0' },
    'require-dev': { 'phpunit/phpunit': '^11', 'larastan/larastan': '^2', 'laravel/pint': '^1' },
  });
  write(repo, 'backend/phpstan.neon', 'parameters:\n  level: 6\n');
  write(repo, 'frontend/package.json', {
    scripts: { test: 'vitest run', lint: 'eslint .' },
    dependencies: { react: '^19' },
    devDependencies: { typescript: '^5.6', vitest: '^2', eslint: '^9' },
  });
  write(repo, 'frontend/tsconfig.json', '{}');
  write(repo, 'frontend/pnpm-lock.yaml', '');

  const components = byName(detectComponents(repo));
  assert.deepEqual(Object.keys(components).sort(), ['backend', 'frontend']);

  const be = components.backend;
  assert.equal(be.path, 'backend');
  assert.equal(be.language, 'php');
  assert.equal(be.language_version, '8.2');
  assert.equal(be.project_type, 'backend');
  assert.deepEqual(be.frameworks, ['laravel']);
  assert.deepEqual(be.packs, ['references/languages/php.md', 'references/frameworks/laravel.md']);
  assert.equal(be.commands.test, 'vendor/bin/phpunit');
  assert.equal(be.commands.typecheck, 'vendor/bin/phpstan analyse --no-progress');
  assert.equal(be.commands.lint, 'vendor/bin/pint --test');
  assert.equal(be.scoped_commands.lint, 'vendor/bin/pint --test {files}');

  const fe = components.frontend;
  assert.equal(fe.language, 'typescript');
  assert.equal(fe.language_version, '5.6');
  assert.equal(fe.project_type, 'frontend');
  assert.equal(fe.package_manager, 'pnpm');
  assert.deepEqual(fe.packs, [
    'references/languages/javascript.md',
    'references/languages/typescript.md',
    'references/frameworks/react.md',
  ]);
  assert.equal(fe.commands.test, 'pnpm test');
  assert.equal(fe.commands.typecheck, 'pnpm exec tsc --noEmit');
  assert.equal(fe.commands.lint, 'pnpm run lint');
  assert.equal(fe.scoped_commands.test, 'pnpm exec vitest related --run {files}');
  assert.equal(fe.scoped_commands.lint, 'pnpm exec eslint {files}');
});

test('Laravel root with a Vue frontend: PHP and frontend share the root folder', (t) => {
  const repo = tmp(t);
  write(repo, 'composer.json', { require: { php: '^8.3', 'laravel/framework': '^11' } });
  write(repo, 'package.json', { devDependencies: { vite: '^5', vue: '^3' } });
  const components = byName(detectComponents(repo));
  assert.deepEqual(Object.keys(components).sort(), ['frontend', 'php']);
  assert.equal(components.php.path, '.');
  assert.equal(components.frontend.path, '.');
  assert.ok(components.frontend.packs.includes('references/frameworks/vue.md'));
});

test('a Laravel app whose package.json only drives Vite asset builds stays a single PHP component', (t) => {
  const repo = tmp(t);
  write(repo, 'composer.json', { require: { 'laravel/framework': '^11' } });
  write(repo, 'package.json', { scripts: { build: 'vite build' }, devDependencies: { vite: '^5', axios: '^1' } });
  const components = detectComponents(repo);
  assert.equal(components.length, 1);
  assert.equal(components[0].language, 'php');
});

test('npm workspaces: nested packages of the same language belong to the root component', (t) => {
  const repo = tmp(t);
  write(repo, 'package.json', { workspaces: ['packages/*'], scripts: { test: 'vitest' } });
  write(repo, 'packages/a/package.json', { name: 'a' });
  write(repo, 'packages/b/package.json', { name: 'b' });
  const components = detectComponents(repo);
  assert.equal(components.length, 1);
  assert.equal(components[0].path, '.');
});

test('Python: uv runner, Django framework, declared tools, and version from requires-python', (t) => {
  const repo = tmp(t);
  write(
    repo,
    'pyproject.toml',
    '[project]\nname = "shop"\nrequires-python = ">=3.12"\ndependencies = ["django>=5"]\n[dependency-groups]\ndev = ["pytest", "pytest-django", "mypy", "ruff"]\n'
  );
  write(repo, 'uv.lock', '');
  write(repo, 'manage.py', '');
  const [py] = detectComponents(repo);
  assert.equal(py.language_version, '3.12');
  assert.equal(py.project_type, 'backend');
  assert.deepEqual(py.packs, ['references/languages/python.md', 'references/frameworks/django.md']);
  assert.equal(py.commands.test, 'uv run pytest');
  assert.equal(py.commands.typecheck, 'uv run mypy .');
  assert.equal(py.commands.lint, 'uv run ruff check .');
  assert.equal(py.scoped_commands.lint, 'uv run ruff check {files}');
});

test('Python: FastAPI with poetry', (t) => {
  const repo = tmp(t);
  write(repo, 'pyproject.toml', '[tool.poetry]\nname = "api"\n[tool.poetry.dependencies]\nfastapi = "^0.115"\npytest = "^8"\n');
  const [py] = detectComponents(repo);
  assert.equal(py.project_type, 'backend');
  assert.ok(py.packs.includes('references/frameworks/fastapi.md'));
  assert.equal(py.commands.test, 'poetry run pytest');
});

test('Go: cobra CLI with golangci-lint config gets the CLI overlay and a base-relative scoped lint', (t) => {
  const repo = tmp(t);
  write(repo, 'go.mod', 'module example.com/tool\n\ngo 1.23\n\nrequire github.com/spf13/cobra v1.8.0\n');
  write(repo, '.golangci.yml', 'linters: {}\n');
  const [go] = detectComponents(repo);
  assert.equal(go.language_version, '1.23');
  assert.equal(go.project_type, 'cli');
  assert.deepEqual(go.packs, ['references/languages/go.md', 'references/frameworks/cli.md']);
  assert.equal(go.commands.lint, 'golangci-lint run');
  assert.equal(go.scoped_commands.lint, 'golangci-lint run --new-from-rev={base_sha}');
});

test('JS: yarn, jest, biome and a bin field make a CLI with yarn commands', (t) => {
  const repo = tmp(t);
  write(repo, 'package.json', {
    bin: { tool: 'bin/tool.js' },
    devDependencies: { jest: '^29', '@biomejs/biome': '^1' },
  });
  write(repo, 'yarn.lock', '');
  const [js] = detectComponents(repo);
  assert.equal(js.language, 'javascript');
  assert.equal(js.project_type, 'cli');
  assert.equal(js.commands.test, 'yarn jest');
  assert.equal(js.commands.lint, 'yarn biome check .');
  assert.equal(js.scoped_commands.test, 'yarn jest --findRelatedTests --passWithNoTests {files}');
  assert.deepEqual(js.packs, ['references/languages/javascript.md', 'references/frameworks/cli.md']);
});

test('the npm placeholder test script is not treated as a test command', (t) => {
  const repo = tmp(t);
  write(repo, 'package.json', { scripts: { test: 'echo "Error: no test specified" && exit 1' } });
  const [js] = detectComponents(repo);
  assert.equal(js.commands.test, null);
});

test('setup keeps user-edited commands on re-run, and false disables a check', (t) => {
  const repo = tmp(t);
  write(repo, 'go.mod', 'module x\ngo 1.22\n');
  setupFactory(repo, { testCmd: 'go test -race ./...', lintCmd: 'none' });
  const again = setupFactory(repo, {});
  assert.equal(again.components[0].commands.test, 'go test -race ./...');
  assert.equal(again.components[0].commands.lint, false);
  assert.equal(again.components[0].commands.typecheck, 'go vet ./...');
});

test('setup with several components needs --component for command options', (t) => {
  const repo = tmp(t);
  write(repo, 'api/go.mod', 'module api\ngo 1.22\n');
  write(repo, 'web/package.json', { dependencies: { react: '^19' }, scripts: { test: 'vitest' } });
  assert.throws(() => setupFactory(repo, { testCmd: 'x' }), /several components.*--component/);
  const cfg = setupFactory(repo, { component: 'api', testCmd: 'go test -short ./...' });
  assert.equal(byName(cfg.components).api.commands.test, 'go test -short ./...');
  assert.throws(() => setupFactory(repo, { component: 'nope', testCmd: 'x' }), /Unknown component 'nope'/);
});

test('a v1 config (top-level language and *_cmd) is migrated to one root component', (t) => {
  const repo = tmp(t);
  write(repo, 'package.json', { scripts: { test: 'node --test' } });
  write(repo, '.factory/config.json', {
    version: 1,
    language: 'javascript',
    language_reference: '.agents/skills/factory/references/languages/typescript-javascript.md',
    test_cmd: 'npm run test:unit',
    typecheck_cmd: null,
    lint_cmd: 'npm run lint',
    tracker: 'github',
    base_branch: 'main',
    max_review_rounds: 2,
  });
  const cfg = setupFactory(repo, {});
  assert.equal(cfg.version, 2);
  assert.equal(cfg.tracker, 'github');
  assert.equal(cfg.max_review_rounds, 2);
  assert.equal(cfg.components.length, 1);
  assert.equal(cfg.components[0].name, 'root');
  assert.equal(cfg.components[0].commands.test, 'npm run test:unit');
  assert.equal(cfg.components[0].commands.lint, 'npm run lint');
  assert.equal('test_cmd' in cfg, false);
});

test('strictness: an established repo is brownfield, a new one greenfield', (t) => {
  const fresh = tmp(t);
  write(fresh, 'go.mod', 'module x\ngo 1.22\n');
  assert.equal(setupFactory(fresh, {}).strictness, 'greenfield');

  const old = tmp(t);
  execFileSync('git', ['init', '-q'], { cwd: old });
  write(old, 'go.mod', 'module x\ngo 1.22\n');
  for (let i = 0; i < 35; i++) write(old, `pkg/f${i}.go`, 'package pkg\n');
  execFileSync('git', ['add', '-A'], { cwd: old });
  assert.equal(setupFactory(old, {}).strictness, 'brownfield');
});

test('Windows: relative program paths are converted for cmd.exe, everything else is untouched', () => {
  assert.equal(normalizeCommandForPlatform('vendor/bin/phpunit', 'win32'), 'vendor\\bin\\phpunit');
  assert.equal(
    normalizeCommandForPlatform('vendor/bin/pint --test "app/Models/User.php"', 'win32'),
    'vendor\\bin\\pint --test "app/Models/User.php"'
  );
  assert.equal(normalizeCommandForPlatform('./node_modules/.bin/vitest run', 'win32'), '.\\node_modules\\.bin\\vitest run');
  assert.equal(normalizeCommandForPlatform('composer test', 'win32'), 'composer test');
  assert.equal(normalizeCommandForPlatform('go test ./...', 'win32'), 'go test ./...');
  assert.equal(normalizeCommandForPlatform('vendor/bin/phpunit', 'linux'), 'vendor/bin/phpunit');
});
