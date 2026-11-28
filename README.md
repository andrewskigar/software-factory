# AI Software Factory

A portable `/factory` skill and sub-agent suite for **Claude Code**, **Google Antigravity** and the **Pi coding agent**. It takes a raw problem or issue to a reviewed pull request: triage → spec & test seams → tracer-bullet TDD slices → parallel review → PR. Each stage runs in an isolated sub-agent, and all state lives in files under `.factory/`, so a run started in one harness can be resumed in another.

It works in **new and existing** repositories with **PHP, Python, Go, JavaScript/TypeScript and Rust**, for **backends, frontends, CLIs, libraries and monorepos** (for example a Laravel `backend/` plus a React `frontend/`).

---

## Harness support at a glance

| | Claude Code | Google Antigravity | Pi |
| :--- | :--- | :--- | :--- |
| Skill (`/factory`) | `.claude/skills/factory/` or plugin | `.agents/skills/factory/` · `~/.gemini/config/skills/` | `.agents/skills/factory/` · `~/.pi/agent/skills/` (`/skill:factory`, or `/factory` via prompt template) |
| Sub-agents | `.claude/agents/*.md` (Agent tool) | `.agents/agents/<name>/agent.md` (`invoke_subagent`) | No native sub-agents: the bundled `pi-subagent.mjs` runs each one as an isolated `pi -p` process. Pi's optional `subagent` extension can use `.pi/agents/*.md` |
| Parallel reviewers | several Agent calls in one message | several entries in one `invoke_subagent` | several `--agent/--task` pairs in one runner call |
| Guard (force-push, base-branch push, `--no-verify`) | `PreToolUse` hook in `.claude/settings.json` / plugin | `PreToolUse` hook in `.agents/hooks.json` | `tool_call` extension `.pi/extensions/factory-guard.ts` |
| Read-only reviewers enforced | yes (hook `agent_type`) | by tool list only (no edit tools) | yes (runner sets `FACTORY_AGENT`) + tool list |
| Permission allow-list | written to `.claude/settings.json` | set in the app (Settings › Permissions), e.g. `command(regex:npm run (test\|lint))` | not needed (Pi doesn't prompt) |

The skill, the state engine, the packs and the gates are identical everywhere. Only how sub-agents are started differs, and `SKILL.md` tells the orchestrator how to do it in each harness.

---

## Install

### Claude Code plugin

```bash
claude plugin marketplace add <path-or-git-url-of-this-repo>
claude plugin install software-factory@software-factory
```

The plugin ships the skill, all sub-agents, and the guard hook. Then, in a project, run `/factory setup`.

### Pi package

```bash
pi install git:<git-url-of-this-repo>          # or: pi install ./path/to/this/repo   (add -l for project-only)
```

This loads the skill, the `/factory` prompt template and the guard extension, as declared in `package.json` under `"pi"`. Sub-agents run through the bundled runner, so nothing else is needed. Requires Pi with Node 22.19+.

### Installer (any combination of harnesses, per project or global)

```bash
npx ai-software-factory init /path/to/project                        # all three harnesses
npx ai-software-factory init /path/to/project --harness pi,antigravity
npx ai-software-factory init /path/to/project --dry-run              # show the plan, change nothing
npx ai-software-factory init --global                                 # ~/.claude, ~/.gemini/config, ~/.pi/agent
```

| Option | Effect |
| :--- | :--- |
| `--harness all\|claude,antigravity,pi` | Harness(es) to install for, comma-separated (default `all`) |
| `--global` | Install into your home folder for every project instead of one repo (no `.factory/config.json`, no `.gitignore` change) |
| `--dry-run` | Print every create/update/remove without writing |
| `--track-runs` | Don't add `.factory/runs/` to `.gitignore` (commit run history) |
| `--no-settings` | Don't merge Claude permissions/hook or the Antigravity `hooks.json` guard |
| `--no-config` | Don't detect or write `.factory/config.json` |

What it writes into a project:

- **Claude Code:**
  - `.claude/skills/factory/`, `.claude/agents/*.md`;
  - `.claude/settings.json`, merged, never replaced: allow rules for the factory CLI, read-only/commit git commands and the detected test/typecheck/lint commands, so AFK runs don't stall (`git push` still asks), plus the guard hook;
  - `.claude/settings.local.json`: the machine-specific absolute CLI path.
- **Google Antigravity:** `.agents/skills/factory/`, `.agents/agents/<name>/agent.md`, and the guard merged into `.agents/hooks.json` (your other hooks are kept).
- **Pi:** `.agents/skills/factory/` (the same folder Antigravity uses, which Pi also reads), `.pi/agents/*.md`, `.pi/prompts/factory.md`, `.pi/extensions/factory-guard.ts`. Pi loads `.pi/` resources only after you trust the project.
- **All:** `.factory/config.json`, the detected components (commit this), and `.gitignore` gets `.factory/runs/` (per-developer run state).

Global installs use `~/.claude/`, `~/.gemini/config/` (skills, agents, `hooks.json`) and `~/.pi/agent/` (skills, agents, prompts, extensions).

Existing files that differ are backed up as `<file>.bak-<timestamp>` before they are replaced. Your own agents and hooks are never touched. Re-running the installer is idempotent.

---

## Use

| Command | What it does |
| :--- | :--- |
| `/factory setup` | Detects components and writes `.factory/config.json`; confirm or correct it |
| `/factory <problem or #issue>` | New run in `interactive` mode (pauses on triage questions and for spec approval) |
| `/factory --afk <problem>` | Runs zero-touch unless hard-blocked |
| `/factory --quick <problem>` | Quick lane for small, clear fixes: skips SPEC; triage's acceptance criteria become one ticket |
| `/factory status` / `list` | Progress table (read-only) |
| `/factory resume [run-id]` | Continue an interrupted run from its exact stage and ticket |

In Pi, type `/skill:factory …`, or `/factory …` with the bundled prompt template. All three harnesses can also start the skill on their own from a plain request such as "run the software factory on #42".

The Pi runner can also be used by hand:

```bash
node .agents/skills/factory/scripts/pi-subagent.mjs run \
  --agent standards-reviewer --task "Review round 1 of .factory/runs/<run-id>/" \
  --agent spec-reviewer      --task "Review round 1 of .factory/runs/<run-id>/"
```

Each `--agent/--task` pair starts a session-less `pi -p` process. It gets the agent's instructions and the task in its system prompt, its tools are limited to its access level, and `FACTORY_AGENT=<name>` is set for the guard. The pairs run concurrently (4 at a time by default) and the runner prints JSON with each agent's final report. `--model <pattern>` picks the model, and `FACTORY_PI_BIN` overrides the `pi` executable.

### Stages and sub-agents

| Stage | Sub-agent | Output | Role |
| :- | :--- | :--- | :--- |
| `TRIAGE` | `triage-investigator` | `01-brief.md` | Reproduce/verify, check redundancy and `.out-of-scope/`, write the brief |
| `SPEC` | `spec-architect` (+ `interface-explorer` ×3) | `02-spec.md`, `tickets/NN-*.md` | Pick test seams for the project type and slice vertical tickets, each naming its `**Component:**` |
| `IMPLEMENT` | `slice-builder` (fresh per ticket) | one commit per ticket | Red → Green TDD at the seam, following repo conventions and packs |
| `REVIEW` | `standards-reviewer`, `spec-reviewer`, `security-reviewer` (parallel) | `reviews/round-N-*.md` | Any FAIL → remediation ticket → back to IMPLEMENT (up to `max_review_rounds`) |
| `PR` | `pr-publisher` | `05-pr.md` + PR/MR | Final full verify, push, open PR (`gh`/`glab`) or write a local PR doc |

The security axis runs when `security_review` is `true`, or when it is `auto` (the default) and some component is a backend.

---

## How it adapts to your project

### Components (monorepos and mixed stacks)

`setup` scans the repo root and two folder levels deep. For each component it records:

- `path` and `language`;
- `language_version`, from `require.php`, `requires-python`, the `go` directive, the TypeScript version, or `rust-version`;
- `frameworks` and `project_type` (`backend`, `frontend`, `cli`, `library`);
- the commands, but only for tools that are actually installed or declared. No phantom `vendor/bin/phpstan` if PHPStan isn't there.

Detection details:

| Stack | Detected from | Commands (when present) |
| :--- | :--- | :--- |
| PHP | `composer.json`: Laravel, Symfony, Laravel Zero, symfony/console | composer scripts, else Pest/PHPUnit, PHPStan/Larastan/Psalm (at your configured level), Pint/PHP-CS-Fixer/PHPCS |
| JS/TS | `package.json`: React, Next, Vue/Nuxt, Svelte, Angular, Express/Nest/Fastify, Commander/yargs/oclif | npm/pnpm/yarn/bun scripts, else Vitest/Jest, `tsc`/`vue-tsc`, ESLint/Biome |
| Python | `pyproject.toml`, `requirements*.txt`, `setup.py`, `Pipfile`: Django, FastAPI, Flask, Click/Typer | pytest/unittest, mypy/pyright, ruff/flake8, run via `uv run`/`poetry run`/`pdm run`/`pipenv run`/`python -m` |
| Go | `go.mod`: cobra, urfave/cli, gin/echo/chi/fiber | `go test ./...`, `go vet ./...`, `golangci-lint run` (if configured) |
| Rust | `Cargo.toml`: clap, axum/actix | `cargo test`, `cargo check`, `cargo clippy -D warnings` |

A Laravel app with a Vue/React frontend in the same folder yields two components. A `package.json` that only runs Vite builds does not. npm/pnpm workspaces stay one component.

In a multi-component repo, every ticket names its `**Component:**`. The completion gate then runs only that component's checks, from that component's folder.

### Rules: precedence, packs and overlays

All agents use the same order (`references/precedence.md`):

1. **Repo docs and configs** (`AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`, ADRs, linter configs)
2. **Existing code style** around the change (decisive in `brownfield` repos)
3. **Framework overlay**: `references/frameworks/` → `laravel`, `symfony`, `django`, `fastapi`, `react`, `next`, `vue`, `cli`
4. **Language pack**, version-gated: `references/languages/` → `php` (8.1 baseline; 8.2/8.3/8.4/8.5 sections), `python` (3.9 → 3.12), `go` (1.21 → 1.23), `javascript` + `typescript`, `rust`
5. **Universal craftsmanship directives**

`references/seams.md` defines good test seams per project type:

- backend: the HTTP handler;
- frontend: the rendered component via Testing Library;
- CLI: argv → stdout/stderr/exit code, plus golden files;
- library: the public API.

`strictness` is `greenfield` or `brownfield`. It is detected from the size of the codebase. In brownfield repos, agents match local style and never refactor outside the ticket.

Add your own rule files per component with `"extra_packs": ["docs/agents/our-php-rules.md"]` in `.factory/config.json`.

### Existing projects: the baseline

When a run starts, `init` runs every component's checks on the untouched code. If something already fails (old lint or type debt, flaky tests), it stops and shows you the failures, with three options:

- fix them first;
- `--accept-baseline`: those checks are gated **only on files the run changes**, using `scoped_commands` (for example `vendor/bin/pint --test {files}`, `eslint {files}`, `ruff check {files}`, `golangci-lint run --new-from-rev={base_sha}`), or reported as skipped where no scoped command exists;
- `--skip-baseline`.

### The completion gate (trusts nothing)

`complete-ticket` rejects a ticket unless all of these hold:

- the ticket was claimed;
- every acceptance criterion is ticked;
- the working tree is clean;
- the commit exists, is on the run branch, and is new since the base;
- the slice's commits touched a test file (opt out per ticket with `**Test change:** not-required — <reason>`);
- the ticket's component checks pass.

`ticket_verification: "scoped"` speeds up large repos by verifying tickets with scoped commands. Reviewers and `pr-publisher` always run the full `verify`.

### Windows

Commands are stored portably and converted at run time: `vendor/bin/phpunit` → `vendor\bin\phpunit` for `cmd.exe`. CI runs on Windows, macOS and Linux.

### Guard (all harnesses)

`factory-guard.mjs` is one script with one adapter per harness. It understands each harness's tool names: `Bash`/`Write`/`Edit`, `run_command`/`write_to_file`/`replace_file_content`, and `bash`/`write`/`edit`. It blocks:

- force-pushes, pushes to the base branch, and `--no-verify`, for every agent;
- for the read-only reviewers: any file write outside `.factory/runs/*/reviews/`, and history-changing git commands. Claude Code identifies them by the hook's `agent_type`, Pi sub-agents by `FACTORY_AGENT`. Antigravity's hook payload doesn't document an agent identity, so there the reviewers are limited by their tool list instead: they get no edit tools.

How it is wired in each harness:
- **Claude Code:** a `PreToolUse` hook (deny via `permissionDecision`).
- **Antigravity:** a `PreToolUse` hook in `hooks.json`, run with `--harness antigravity`, which returns `{"decision":"deny"}`.
- **Pi:** a `tool_call` extension that returns `{ block: true, reason }`.

It is inactive in repos without `.factory/config.json`.

---

## Configuration (`.factory/config.json`, v2)

```json
{
  "version": 2,
  "base_branch": "main",
  "tracker": "github",
  "default_mode": "interactive",
  "max_review_rounds": 3,
  "strictness": "brownfield",
  "security_review": "auto",
  "ticket_verification": "full",
  "baseline": "check",
  "components": [
    {
      "name": "backend",
      "path": "backend",
      "language": "php",
      "language_version": "8.3",
      "frameworks": ["laravel"],
      "project_type": "backend",
      "commands": {
        "prepare": null,
        "test": "vendor/bin/phpunit",
        "typecheck": "vendor/bin/phpstan analyse --no-progress",
        "lint": "vendor/bin/pint --test"
      },
      "scoped_commands": { "test": null, "typecheck": "vendor/bin/phpstan analyse --no-progress {files}", "lint": "vendor/bin/pint --test {files}" },
      "packs": ["references/languages/php.md", "references/frameworks/laravel.md"],
      "extra_packs": []
    }
  ]
}
```

- Change values with `factory-state setup --component <name> --test-cmd "<cmd>"` (likewise `--typecheck-cmd`, `--lint-cmd`, `--prepare-cmd`, `--scoped-*-cmd`; `none` disables a check), or edit the file.
- Re-running `setup` keeps your edits and only fills in `null`s.
- `prepare` runs before every verification, for example `docker compose up -d db`. It must be idempotent.
- v1 configs (top-level `language`/`test_cmd`) are migrated automatically.

### State CLI (`factory-state`)

The orchestrator drives everything through `node <skill>/scripts/factory-state.mjs <command>` (or `npx factory-state`), run from the repository root. Every command prints JSON.

| Command | What it does |
| :--- | :--- |
| `setup` | Detect components and write or update `.factory/config.json`. Flags: `--component`, `--test-cmd`, `--typecheck-cmd`, `--lint-cmd`, `--prepare-cmd`, `--scoped-{test,typecheck,lint}-cmd`, `--tracker`, `--base-branch`, `--mode`, `--max-review-rounds`, `--strictness`, `--security-review`, `--ticket-verification`, `--baseline` |
| `detect` | Show what detection finds, without writing anything |
| `init <slug>` | Start a run. Flags: `--prompt`, `--issue`, `--afk`, `--quick`, `--branch`, `--use-current-branch`, `--allow-dirty`, `--accept-baseline`, `--skip-baseline` |
| `list` / `status [run-id]` | List runs, or show one run's state and its `next_action` (read-only) |
| `frontier [run-id]` | Tickets that can be worked now |
| `claim-ticket [run-id] <ticket>` | Mark a ticket in progress |
| `complete-ticket [run-id] <ticket> --commit <sha>` | Run the completion gate |
| `verify [run-id] [--component a,b]` | Run the full checks for the run's components |
| `advance [run-id]` | Check the current stage's gate and move on |
| `approve [run-id] --note "…"` | Record a human approval (spec checkpoint) |
| `record-decision [run-id] "<text>"` | Add a decision to `PROGRESS.md` |

`run-id` defaults to `latest`.

---

## Run state (`.factory/runs/<YYYY-MM-DD-slug>/`)

```text
state.json        stage, lane, baseline, review round, history
PROGRESS.md       human dashboard (stage bar, tickets, decisions)
00-problem.md     raw request
01-brief.md       triage output
02-spec.md        spec + test seams
tickets/NN-*.md   vertical slices (Seam, Component, Blocked by, Test change, Status, criteria, gate verification)
research/         optional notes and Design-It-Twice comparisons
reviews/          round-N-{standards,spec,security}.md
05-pr.md          PR record
```

---

## Developing this template

- **Agent prompts have one source:** `src/agents/*.md` plus shared snippets in `src/shared/`. Each source has a JSON header with:
  - `access`: `readonly`, `report`, `write` or `orchestrating`;
  - `"web": true` when the agent needs web tools (only triage-investigator today);
  - per-harness model overrides (`claude`, `antigravity`, `pi`).

  Tools are never listed by hand. Each harness has an adapter in `scripts/lib/harnesses/` (Claude Code, Antigravity, Pi). It owns that harness's tool names for each `access` level, how its agent files look and where they install, its Guard wiring and deny format, and its settings. The build, the installer, the Guard and the Pi runner all loop over these adapters, so a new harness is one new adapter. `tests/harness-adapters.test.mjs` runs the same contract against every adapter.
- **The build:** `npm run build` generates `.claude/agents/`, `.agents/agents/`, `pi/` (agents, prompt template, guard extension), `.agents/skills/factory/agents/` (plain prompts, also used by the Pi runner), `references/precedence.md`, and the whole `plugin/` folder. Never edit generated files. `npm run build:check` (run in CI and the tests) fails when they drift.
- **Hand-written:** `.agents/skills/factory/` (SKILL.md, references, scripts including `pi-subagent.mjs` and `factory-guard.mjs`), `scripts/install-factory.mjs`.
- **Tests:** `npm test`, using Node's built-in runner with no dependencies. The Pi runner is tested against a fake `pi` executable. The generated Pi extension is loaded for real on Node versions that can import TypeScript.
- **Agent models:** set per agent in the source header.
  - Claude: `inherit` for spec-architect and slice-builder, `sonnet` for the others.
  - Antigravity: `inherit`, `flash` or `pro`.
  - Pi: any `--model` pattern, unset by default, so the default model is used.

  Change them there and rebuild.
- **Try it in this repo:** Antigravity and Pi pick up `.agents/skills/factory/` directly. For Claude Code, `.claude/commands/factory.md` is a development entry point that uses the same skill in place.
