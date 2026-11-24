# Domain Glossary: Software Factory

Canonical vocabulary used across the factory orchestrator, state engine, and sub-agents.

- **Factory Run (`Run`)**: One tracked execution of the factory solving one problem, bug or feature, stored in `.factory/runs/<run-id>/`.
- **Orchestrator**: The top-level `/factory` agent. It reads disk state, dispatches stage sub-agents, enforces stage gates and handles human checkpoints, without writing production code itself.
- **Stage**: A phase of a run: `TRIAGE`, `SPEC`, `IMPLEMENT`, `REVIEW`, `PR`, `DONE`. Each Stage has the artifact it produces (if any), its Next Action, its Stage Gate, and whether it waits for human approval (only `SPEC`, in interactive mode). _Avoid_: phase, step.
- **Next Action (`next_action`)**: The one instruction the state engine gives the Orchestrator for a run, derived from its current Stage and status: spawn a sub-agent, claim a ticket, advance, or wait for a human.
- **Lane**: `standard` (all stages) or `quick` (SPEC skipped; the brief's acceptance criteria become a single ticket). Chosen at `init` with `--quick`.
- **Stage Gate**: The check in code (`factory-state advance`) that a stage's required artifacts and criteria exist before the run may move on.
- **HITL Checkpoint (`WAITING_FOR_HUMAN`)**: A deliberate pause in `interactive` mode for triage questions or spec approval.
- **AFK Mode (`afk`)**: Autonomous execution. Checkpoints are skipped unless a hard blocker (`BLOCKED_NEEDS_HUMAN`) occurs.
- **Component**: A part of the repository with its own folder, language, language version, frameworks, project type and verification commands (for example `backend` = Laravel in `backend/`, `frontend` = React in `frontend/`). Listed in `config.components`. A single-stack repo has one component.
- **Project Type**: A component's kind: `backend`, `frontend`, `cli`, `library` or `unknown`. It decides which seams are appropriate and whether the security axis runs automatically.
- **Strictness**: `greenfield` (apply the packs fully) or `brownfield` (match existing local style first; packs apply to new code where consistent). Detected from codebase size at setup.
- **Baseline**: The result of running every component's checks on the untouched base commit at `init`. Checks that already fail are only gated on files the run changes (via scoped commands), or skipped, once the user accepts the baseline.
- **Scoped Command**: A verification command limited to the run's changes, using `{files}` (changed files in the component) or `{base_sha}`.
- **Agent Brief (`01-brief.md`)**: The triage contract: status, category, summary, component, seam, verified reproduction, current vs. desired behaviour, key interfaces, acceptance criteria, and out of scope.
- **Seam**: The public boundary where a module's behaviour can be tested without coupling to internals. Chosen per project type (`references/seams.md`) and agreed in `02-spec.md` before any test is written.
- **Tracer-Bullet Ticket (`tickets/NN-<slug>.md`)**: One vertical slice through all needed layers, sized for one fresh `slice-builder`, declaring its `**Seam:**`, `**Component:**` (required when there are several components), `**Blocked by:**` edges, optional `**Test change:** not-required — <reason>`, and acceptance criteria.
- **Artifact Field**: A `**Label:** value` line in a run artifact (brief, ticket, review report). It is the shared contract between the prompts that write artifacts and the gates that read them. The plain `Label: value` form is accepted but never written. _Avoid_: header, metadata, front matter.
- **Ticket Status**: Where a ticket is in its life: `ready-for-agent`, then `claimed` (one slice-builder owns it), then `done` (accepted by the Completion Gate). Synonyms such as `in-progress` or `resolved` are read as these three.
- **Acceptance Criterion**: One `- [ ]` checkbox line in a brief or ticket stating a testable behaviour. The slice-builder ticks it; the Completion Gate only checks that every box is ticked. _Avoid_: requirement, AC item.
- **Remediation Ticket**: A Tracer-Bullet Ticket the REVIEW Stage Gate creates when an axis fails. Each finding becomes one of its Acceptance Criteria.
- **Frontier**: The open tickets whose `Blocked by` dependencies are all done, so they can be worked now.
- **Completion Gate**: `complete-ticket`. It accepts a ticket only if it is claimed, its criteria are ticked, the tree is clean, the commit is new on the run branch, a test file changed (unless `**Test change:** not-required`), and the ticket's component checks pass.
- **Precedence**: The single order every agent follows when guidance conflicts: repo docs > existing code style > framework overlay > language pack > universal directives (`references/precedence.md`).
- **Language Pack (`references/languages/<lang>.md`)**: Language idioms, split into sections by minimum version, applied according to the component's `language_version`.
- **Framework Overlay (`references/frameworks/<name>.md`)**: Framework idioms that override the language pack and universal rules where they conflict (Laravel, Symfony, Django, FastAPI, React, Next.js, Vue, CLI).
- **Review Axes**: Parallel, read-only reviews of the run's diff: **Standards** (conventions, packs, craftsmanship, smells), **Spec** (requirement coverage, test validity, scope, full verification), and optionally **Security**. Stored in `reviews/round-N-<axis>.md`.
- **Harness**: The agent environment running the factory: Claude Code, Google Antigravity or Pi. The skill, state engine, packs and gates are shared; only sub-agent dispatch and guard wiring differ per harness.
- **Access Level**: Each sub-agent's permission tier (`readonly`, `report`, `write`, `orchestrating`), declared once in its source and translated into each harness's tool names.
- **Pi Runner (`pi-subagent.mjs`)**: Starts factory sub-agents under Pi, which has no native sub-agents, as isolated session-less `pi -p` processes with restricted tools.
- **Plugin / Package**: Distribution forms. The Claude Code plugin (`plugin/`, listed in `.claude-plugin/marketplace.json`) and the Pi package (`package.json` → `"pi"`) ship the same skill. The installer (`scripts/install-factory.mjs`) copies it into a project or home folder for any mix of harnesses.
- **Guard**: `factory-guard.mjs`, wired as a Claude Code or Antigravity `PreToolUse` hook or a Pi `tool_call` extension. It blocks force-pushes, base-branch pushes and `--no-verify`, and confines read-only reviewers to writing their reports.
