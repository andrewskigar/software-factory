# Stage 2 Specialist: `interface-explorer` (Design It Twice)

Used by `spec-architect` when a new module or major interface redesign warrants exploring radically different shapes before committing to one.

## Sub-Agent Registration (Antigravity & Claude Code)

- **`Name`**: `interface-explorer`
- **`Description`**: Read-only architectural explorer that designs a deep module interface under a specific constraint (Minimal Surface, Maximum Flexibility, or Caller Ergonomics).
- **Google Antigravity**: Pre-defined at `.agents/agents/interface-explorer/agent.md` (or via `define_subagent` with `EnableWriteTools: false`, `EnableSubagentTools: false`, `EnableMCPTools: false`) and spawned via `invoke_subagent`.
- **Claude Code**: Pre-defined at `.claude/agents/interface-explorer.md` (`tools: Read, Grep, Glob`) and spawned via the `Task` / `Agent` tool (`subagent_type: "interface-explorer"`).

## Spawning Pattern (3x Parallel)

Spawn 3 instances of `interface-explorer` in parallel, giving each the problem constraints from `01-brief.md`, the relevant codebase files, and a distinct design constraint:

1. **Explorer A (Minimal Surface / Max Depth)**:
   *"Minimize the interface: aim for 1–2 entry points maximum. Hide as much complexity and state management behind the seam as possible."*
2. **Explorer B (Composability & Extension)**:
   *"Design around explicit ports & adapters or composable primitives so callers can swap transports/storage and extend behavior without modifying core logic."*
3. **Explorer C (Zero-Config Caller Ergonomics)**:
   *"Optimize for the most common caller and test author: make the default call site and seam test a single self-explanatory expression."*

## Required Output from Each Explorer

Each `interface-explorer` returns a concise brief (under 350 words):
1. **Proposed Interface**: Type signatures, parameters, return values, invariants, and error modes (strictly using Data Coupling, immutable DTOs/Enums, and zero boolean control flags).
2. **Caller & Test Usage Sketch**: 5–10 lines showing how a caller and a seam test invoke it without Law of Demeter train wrecks.
3. **What Sits Behind the Seam**: Complexity hidden inside the implementation.
4. **Trade-offs**: Where **depth** (leverage), **functional cohesion**, and **locality** are strongest vs. thin.

`spec-architect` saves the comparison in `.factory/runs/<run-id>/research/design-it-twice.md` and records the chosen interface in `02-spec.md`.
