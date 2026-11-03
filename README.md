# AI Software Factory

A portable, filesystem-driven **AI Software Factory** skill (`.agents/skills/factory/`) and sub-agent suite for **Google Antigravity** (`.agents/agents/`) and **Claude Code** (`.claude/agents/` + `.claude/commands/factory.md`) that orchestrates end-to-end software delivery—from raw problem triage to a reviewed Pull Request—across isolated sub-agents.

---

## Quick Start: Copy or Install Into Any Project

### Option A: One-Command Installer (Recommended)

Install into a specific project repository (copies `.agents/skills/factory/`, `.agents/agents/` for Antigravity, `.claude/agents/` + `.claude/commands/` for Claude Code, and auto-generates `.factory/config.json` with language pack detection):

```bash
node scripts/install-factory.mjs /path/to/your-project
```

Filter to a single harness if desired (`--harness all|antigravity|claude`, default `all`):

```bash
node scripts/install-factory.mjs /path/to/your-project --harness claude
```

Or install **globally** into `~/.gemini/config/` (Antigravity) and `~/.claude/` (Claude Code) so `/factory` and all sub-agents are available in every workspace on your machine:

```bash
node scripts/install-factory.mjs --global
```

### Option B: Direct Folder Copy

Copy `.agents/` and `.claude/` into any repository:

```bash
cp -R .agents .claude /path/to/your-project/
```

---

## Using `/factory`

Once installed in a project (or globally), invoke `/factory` in Google Antigravity or Claude Code:

| Command | What It Does |
| :--- | :--- |
| `/factory <problem or #issue>` | Starts a new Factory Run in `interactive` mode (pauses only on triage ambiguity or to approve Spec + Test Seams, then builds, reviews, and prepares the PR autonomously). |
| `/factory --afk <problem or #issue>` | Runs the full pipeline zero-touch from `TRIAGE` to `PR` unless hard-blocked. |
| `/factory status` | Displays the active run's stage, ticket frontier (`done/total`), and next orchestrator action. |
| `/factory resume [run-id]` | Resumes an interrupted or compacted run from its exact stage and ticket frontier in `.factory/runs/<run-id>/`. |
| `/factory setup` | Auto-detects `language`, `language_reference`, `test_cmd`, `typecheck_cmd`, `lint_cmd`, and issue tracker (`github`, `gitlab`, or `local`) and writes `.factory/config.json`. |

---

## Sub-Agent Architecture (Antigravity & Claude Code)

The main `/factory` agent acts strictly as a lightweight **Orchestrator**—it reads `.factory/runs/<run-id>/PROGRESS.md` and `state.json`, dispatches isolated sub-agents across real context boundaries, and validates deterministic completion gates via [`factory-state.mjs`](.agents/skills/factory/scripts/factory-state.mjs).

| Stage | Sub-Agent (`TypeName`) | Antigravity Definition | Claude Code Definition | Input Artifact | Output Artifact | Role |
| :- | :--- | :--- | :--- | :--- | :--- | :--- |
| **1. `TRIAGE`** | `triage-investigator` | `.agents/agents/triage-investigator/agent.md` | `.claude/agents/triage-investigator.md` | `00-problem.md`, `CONTEXT.md` | `01-brief.md` | Verifies/reproduces the claim, checks redundancy & `.out-of-scope/`, writes a durable **Agent Brief**. |
| **2. `SPEC`** | `spec-architect` *(+ 3x `interface-explorer`)* | `.agents/agents/spec-architect/agent.md` | `.claude/agents/spec-architect.md` | `01-brief.md` | `02-spec.md`, `tickets/01-*.md` … `NN-*.md` | Selects the highest **test seam**, optionally runs *Design It Twice*, and slices work into vertical **tracer-bullet tickets** with `Blocked by` edges. |
| **3. `IMPLEMENT`** | `slice-builder` *(1 fresh instance per ticket)* | `.agents/agents/slice-builder/agent.md` | `.claude/agents/slice-builder.md` | `02-spec.md`, single unblocked `tickets/NN-*.md`, `language_reference` | Code commit + updated `tickets/NN-*.md` | Executes a strict **Red → Green TDD loop** at the agreed seam enforcing **Universal SDLC Craftsmanship** & **Language Pack idioms**. |
| **4. `REVIEW`** | `standards-reviewer` & `spec-reviewer` *(parallel)* | `.agents/agents/{standards,spec}-reviewer/agent.md` | `.claude/agents/{standards,spec}-reviewer.md` | `git diff <base>...HEAD`, `02-spec.md`, `tickets/*.md`, `language_reference` | `reviews/round-N-standards.md`, `reviews/round-N-spec.md` | Orthogonal **Two-Axis Review**. Any `FAIL` auto-creates a remediation ticket in `tickets/` and loops back to `IMPLEMENT` (up to `max_review_rounds`). |
| **5. `PR`** | `pr-publisher` | `.agents/agents/pr-publisher/agent.md` | `.claude/agents/pr-publisher.md` | All run artifacts | `05-pr.md` + Pull Request | Verifies clean working tree and green test suite, pushes branch, opens PR with scorecard, and marks run `DONE`. |

---

## SDLC Craftsmanship & Progressive-Disclosure Language Packs

The implementator agent (`slice-builder`) and standards reviewer (`standards-reviewer`) enforce two tiers of engineering standards:

1. **Universal SDLC Craftsmanship Directives (Inline)**:
   - **Rule of Three**: Tolerate localized duplication for 1–2 occurrences; extract shared abstractions only on the 3rd occurrence of the *exact same domain intent* (knowledge DRY over syntactic WET).
   - **Functional Cohesion & Minimal Coupling**: Single responsibility per module/function; **Data Coupling** over **Stamp Coupling**; zero boolean flag arguments (**no Control Coupling**).
   - **Law of Demeter**: Communicate only with immediate friends; ban "train-wreck" method/property chains (`a.getB().getC().getD()`) in favor of delegating methods on owning types.
   - **Composition over Inheritance & Explicit DI**: Concrete classes `final` / sealed by default; narrow interfaces for polymorphism; constructor/parameter Dependency Injection; zero Singletons or global mutable state.
   - **Strict Type Safety, Immutability & Modern Encapsulation**: Strict file-level types, zero `mixed`/`any`, zero static-analyzer suppression tags, immutable DTOs/Value Objects/Events by default, and language-native encapsulation instead of boilerplate getters/setters.
   - **Exhaustive Control Flow & Why-Only Commentary**: Early-return guard clauses, Backed Enums / ADTs with exhaustive `match` expressions over `switch`, and comments explaining *why* (business justification/invariants), never *what*.

2. **Disclosed Language Packs (`.agents/skills/factory/references/languages/`)**:
   Auto-detected during `/factory setup` into `.factory/config.json` (`language` & `language_reference`):
   - **PHP (`php.md`)**: PHP 8.4+ (`declare(strict_types=1);`, Union/Intersection/DNF types, Asymmetric Visibility `public private(set)`, Property Hooks `get`/`set`, `final readonly class` + Constructor Property Promotion, Backed Enums + `match`, PER-CS 2.0/3.0, PHPStan Level 9).
   - **TypeScript / JavaScript (`typescript-javascript.md`)**: Strict TS (`"strict": true`, `unknown` + narrowing over `any`, Discriminated Unions + `assertNever`, `readonly` DTOs, native accessors, explicit DI).
   - **Python (`python.md`)**: Python 3.12+ (`mypy --strict` / `pyright` + `ruff`, `@dataclass(frozen=True, slots=True, kw_only=True)`, `@final`, `Protocol`, `@property`, `StrEnum` + `match`/`assert_never`).
   - **Go (`go.md`)**: Go 1.22+ (`go vet` / `golangci-lint`, domain value types, consumer-defined interfaces, value-semantic DTOs, explicit `%w` error wrapping & guard clauses).
   - **Rust (`rust.md`)**: Rust (`cargo clippy -- -D warnings`, Newtype pattern, rich `enum` ADTs with exhaustive `match`, borrowing accessors, `Result<T, E>` without `.unwrap()`).

---

## Filesystem State Layout (`.factory/`)

```text
.factory/
├── config.json                             # Per-repo language, language_reference, test/typecheck/lint commands, tracker
└── runs/
    └── <YYYY-MM-DD-slug>/
        ├── state.json                      # Machine state, stage, ticket_summary, review_round, history
        ├── PROGRESS.md                     # Human & orchestrator low-resolution dashboard
        ├── 00-problem.md                   # Raw problem statement / issue reference
        ├── 01-brief.md                     # Stage 1 output: verified Agent Brief
        ├── 02-spec.md                      # Stage 2 output: behavioral spec + agreed test seams
        ├── tickets/
        │   ├── 01-<slice-slug>.md          # Vertical slice ticket (Seam, Blocked by, Status, Acceptance criteria)
        │   └── 02-<slice-slug>.md
        ├── research/                       # Optional primary-source research & Design-It-Twice comparisons
        ├── reviews/
        │   ├── round-1-standards.md        # Standards axis review report & PASS/FAIL verdict
        │   └── round-1-spec.md             # Spec axis review report & PASS/FAIL verdict
        └── 05-pr.md                        # Stage 5 output: PR URL, slice commits, and review scorecard
```
