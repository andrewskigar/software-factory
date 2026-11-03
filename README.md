# AI Software Factory

A portable, filesystem-driven **AI Software Factory** skill (`.agents/skills/factory/`) for Google Antigravity that orchestrates end-to-end software delivery—from raw problem triage to a reviewed Pull Request—across isolated sub-agents.

---

## Quick Start: Copy or Install Into Any Project

### Option A: One-Command Installer (Recommended)

Install into a specific project repository (copies `.agents/skills/factory/` and auto-generates `.factory/config.json`):

```bash
node scripts/install-factory.mjs /path/to/your-project
```

Or install **globally** into `~/.gemini/config/skills/factory/` so `/factory` is available in every workspace on your machine:

```bash
node scripts/install-factory.mjs --global
```

### Option B: Direct Folder Copy

Copy `.agents/skills/factory/` into any repository's `.agents/skills/` directory:

```bash
cp -R .agents/skills/factory /path/to/your-project/.agents/skills/factory
```

---

## Using `/factory`

Once installed in a project (or globally), invoke the skill in Antigravity chat:

| Command | What It Does |
| :--- | :--- |
| `/factory <problem or #issue>` | Starts a new Factory Run in `interactive` mode (pauses only on triage ambiguity or to approve Spec + Test Seams, then builds, reviews, and prepares the PR autonomously). |
| `/factory --afk <problem or #issue>` | Runs the full pipeline zero-touch from `TRIAGE` to `PR` unless hard-blocked. |
| `/factory status` | Displays the active run's stage, ticket frontier (`done/total`), and next orchestrator action. |
| `/factory resume [run-id]` | Resumes an interrupted or compacted run from its exact stage and ticket frontier in `.factory/runs/<run-id>/`. |
| `/factory setup` | Auto-detects `test_cmd`, `typecheck_cmd`, `lint_cmd`, and issue tracker (`github`, `gitlab`, or `local`) and writes `.factory/config.json`. |

---

## Sub-Agent Architecture

The main `/factory` agent acts strictly as a lightweight **Orchestrator**—it reads `.factory/runs/<run-id>/PROGRESS.md` and `state.json`, dispatches isolated sub-agents across real context boundaries, and validates deterministic completion gates via [`factory-state.mjs`](.agents/skills/factory/scripts/factory-state.mjs).

| Stage | Sub-Agent (`TypeName`) | Access | Input Artifact | Output Artifact | Role |
| :- | :--- | :--- | :--- | :--- | :--- |
| **1. `TRIAGE`** | `triage-investigator` | `.factory/` + Repro CLI | `00-problem.md`, `CONTEXT.md` | `01-brief.md` | Verifies/reproduces the claim, checks redundancy & `.out-of-scope/`, writes a durable **Agent Brief**. |
| **2. `SPEC`** | `spec-architect` *(+ 3x `interface-explorer` on demand)* | `.factory/`, `CONTEXT.md`, `docs/adr/` | `01-brief.md` | `02-spec.md`, `tickets/01-*.md` … `NN-*.md` | Selects the highest **test seam**, optionally runs *Design It Twice*, and slices work into vertical **tracer-bullet tickets** with `Blocked by` edges. |
| **3. `IMPLEMENT`** | `slice-builder` *(1 fresh instance per ticket)* | Full codebase write + CLI | `02-spec.md`, single unblocked `tickets/NN-*.md` | Code commit + updated `tickets/NN-*.md` | Executes a strict **Red → Green TDD loop** at the agreed seam for a single vertical slice. |
| **4. `REVIEW`** | `standards-reviewer` & `spec-reviewer` *(parallel)* | Read-only on code (`reviews/` output only) | `git diff <base>...HEAD`, `02-spec.md`, `tickets/*.md` | `reviews/round-N-standards.md`, `reviews/round-N-spec.md` | Orthogonal **Two-Axis Review**. Any `FAIL` auto-creates a remediation ticket in `tickets/` and loops back to `IMPLEMENT` (up to `max_review_rounds`). |
| **5. `PR`** | `pr-publisher` | Git + `gh`/`glab` + `.factory/` | All run artifacts | `05-pr.md` + Pull Request | Verifies clean working tree and green test suite, pushes branch, opens PR with scorecard, and marks run `DONE`. |

---

## Filesystem State Layout (`.factory/`)

```text
.factory/
├── config.json                             # Per-repo test/typecheck/lint commands, tracker, max_review_rounds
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
