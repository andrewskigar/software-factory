# Domain Glossary: Software Factory

Canonical vocabulary used across the factory orchestrator, state engine, and sub-agents.

- **Factory Run (`Run`)**: A single tracked execution of the software factory solving one problem, bug, or feature request, stored in `.factory/runs/<run-id>/`.
- **Orchestrator**: The top-level `/factory` agent that reads disk state, dispatches stage sub-agents across context boundaries, enforces stage gates, and manages HITL checkpoints without writing production code itself.
- **Stage**: One of the discrete phases of a Factory Run: `TRIAGE`, `SPEC`, `IMPLEMENT`, `REVIEW`, `PR`, `DONE`.
- **Stage Gate**: The deterministic filesystem check (`factory-state.mjs advance`) verifying that the current stage's required artifact and completion criteria exist on disk before the run can transition to the next stage.
- **HITL Checkpoint (`WAITING_FOR_HUMAN`)**: A deliberate pause in `interactive` mode where the Orchestrator surfaces an ambiguity (during `TRIAGE`) or presents the Spec and Test Seams (after `SPEC`) for human approval before autonomous execution continues.
- **AFK Mode (`afk`)**: Autonomous execution mode where non-blocking HITL checkpoints (such as Spec approval) are bypassed unless a hard blocker (`BLOCKED_NEEDS_HUMAN`) is encountered.
- **Agent Brief (`01-brief.md`)**: The durable contract produced by `triage-investigator` stating the category (`bug` or `enhancement`), verified reproduction/codebase status, current vs. desired behavior, key interfaces, acceptance criteria, and out-of-scope boundaries.
- **Seam**: The public interface boundary at which a module's observable behavior can be tested without coupling to internal implementation details. Agreed in `02-spec.md` before any test is written.
- **Tracer-Bullet Ticket (`tickets/NN-<slug>.md`)**: A single vertical slice cutting end-to-end through all necessary layers, sized for one fresh `slice-builder` context window, declaring its `Blocked by` edges, test seam, and verifiable acceptance criteria.
- **Frontier**: The set of open, unclaimed Tracer-Bullet Tickets in a Factory Run whose `Blocked by` dependencies are all `done` and can therefore be worked immediately (in serial or parallel).
- **SDLC Craftsmanship Directives**: The universal architectural and code-quality constraints enforced by `slice-builder` and audited by `standards-reviewer` across all languages: Rule of Three (knowledge DRY over syntactic WET), Functional Cohesion, Data Coupling (no boolean control flags or stamp coupling), Law of Demeter, Composition over Inheritance (`final` by default, zero Singletons), Strict Type Safety & Immutability, Guard Clauses & Exhaustive Pattern Matching, and Why-Only Commentary.
- **Disclosed Language Pack (`references/languages/<lang>.md`)**: On-demand, language-specific craftsmanship and static analysis rules (`php.md`, `typescript-javascript.md`, `python.md`, `go.md`, `rust.md`) linked via `language_reference` in `.factory/config.json` and loaded only by `slice-builder` and `standards-reviewer`.
- **Two-Axis Review**: Parallel, read-only evaluation of the run's diff along two independent axes—**Standards** (`standards-reviewer`: repo conventions, SDLC craftsmanship, language pack idioms, module depth, Fowler code smells) and **Spec** (`spec-reviewer`: requirement coverage, scope creep, test validity)—stored in `reviews/round-N-*.md`.
