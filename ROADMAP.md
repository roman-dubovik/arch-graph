# arch-graph roadmap

_Last updated: 2026-05-31_

No ETAs. Order within a section is rough priority, not a commitment.

## Where we are

A deterministic TypeScript architecture-graph builder for NestJS monorepos with an optional local multilingual semantic sidecar. Pipeline: ts-morph extractors → `graph.json` + (optional) `embeddings.jsonl` + `manifest.json`. **Zero LLM tokens at build and query.**

## Shipped

### Route resolver + code metrics (2026-05-31)
- **`resolve_url`** — bidirectional handler↔URL. Reverse (URL→handler) folds in `setGlobalPrefix` + URI version that are invisible at the controller; returns all overlapping candidates (no faked precedence). See [`docs/plans/v_2026-05-31-route-resolver-and-metrics-design.md`](./docs/plans/v_2026-05-31-route-resolver-and-metrics-design.md).
- **`code_metrics`** — raw ranked deterministic facts (coupling fan-in/out, function LOC, branch complexity, god-class members); no thresholds, no smell labels — the agent interprets.

### Actionable self_check (2026-05-26)
- **`self-check-actionable-status-v1`** — `self_check` `status` is now actionable: `degraded` ONLY on real silent-wrong-answer risk (skipped files, or intra-service member/class FQN duplicates within ONE `packages/<svc>/`). Cross-service fanout (every microservice declaring its own `AreaController`) is EXPECTED and surfaces under `info.collisionBreakdown` without degrading. A universal local-only filter (collisions referenced same-file but never cross-file) plus framework noise filters (`*.logger`, `*Cmd`, DTO audit-fields, React `IProps` in `.tsx`, `*.generated.*`, all-delegation heritage overrides) keep the verdict honest — a `degraded` an agent learns to ignore is worse than none. See [`docs/plans/v_2026-05-26-self-check-actionable-status-design.md`](./docs/plans/v_2026-05-26-self-check-actionable-status-design.md).

### Code-intel heritage (2026-05-25)
- **`code-intel-heritage-v1`** — TypeScript `extends`-chain awareness. Classes record `extendsClass` + `extendsTypeArgs`; methods/fields record `inheritsFrom` + `overrideKind` (`delegation`/`augmented`/`replaced`). `super.X(...)` calls emit `super-call` edges. `get_type_definition` returns `inheritedMembers`. `find_references` follows super-call edges and surfaces `viaDelegation: true` for delegation wrappers. `self_check` filters pure-delegation collisions; class-level and augmented/replaced collisions stay flagged. Per-class extraction isolation prevents a single failure from aborting the index build.

### Code-intel hardening (2026-05-24)
- **`code-intel-stabilization-v1`** — Honest `self_check` verdict: degrades only on real silent-wrong-answer risks (skipped files, class/method or `type` collisions where downstream tools would misresolve). Normal short-name omonymy surfaces under `info.nameCollisions`, status stays `ok`.
- **Composite file-qualified symbol IDs** — `symbol:<path>#<name>:<line>:<col>`; ambiguous short FQNs return all matches, path-suffix queries pin a specific file.
- **Atomic CLI writes + torn-write tolerant MCP loader** — every artifact write is tmp-+-rename; MCP server falls back to last-good cache on a corrupt read.
- **Cursor marker migration** — `.cursorrules` upgrades from shell-style (`# >>> arch-graph >>>`) to HTML comments (`<!-- arch-graph:cursor -->`) automatically on re-install; no duplicate blocks.
- **Markdown-aware uninstall** — strips the arch-graph block but preserves user content; never wipes a `.cursorrules` that still has user headings.
- **Per-file extractor isolation** — one unparseable file no longer aborts the build; failures surface in `manifest.warnings.skippedFiles`.

### Foundation (2026-05-16)
- **Cycle detection** — Johnson's algorithm across subgraphs.
- **Semantic sidecar** — Local multilingual search.
- **Guards / Interceptors / Pipes** — Metadata extraction.
- **TypeORM entity-relation edges** — Cross-table links.

### AI Runtime Layer & Code Intelligence (2026-05-22)
- **`code-intel-v1`** — Deterministic TypeScript facts sidecar. **30+ tools** including symbols, members, references, call traces, and DTO/Entity impact.
- **Exception Flow (Throw Graph)** — `trace_exceptions` tool and enhanced `trace_scenario` capture `throw` statements and `try-catch` blocks bubbling from an entry point.
- **Surgical Reads** — `get_file_outline` with line-range detection (90% context token savings).
- **Cross-Service Flow** — `trace_message_flow` bridges structural NATS/RMQ edges with code-intel traces.
- **AI Operating System** — Orientation hooks, Style Guardians, and Dependency Guardrails integrated into multi-agent setup.
- **Unified Benchmarks** — Aggregated results across **3 real-world monorepos**.

### Post-semantic expansion (2026-05-17)
- **`doc-section-v1`** — Documentation as graph nodes.
- **`code-vs-docs-v1`** — Split search tools (70% recall).
- **`ui-uplift-v1`** — Tailwind & i18n component enrichment.
- **`openapi-enrich-v1`** — Swagger metadata folding.
- **`fe-i18n-multi-enum-v1`** — Locale & Enum route resolution.

### Cron & BullMQ (2026-05-19)
- **`cron-v1`** — NestJS Schedule semantics.
- **`bullmq-extras-v1/v2/v3`** — High-fidelity queue extraction with generics and inheritance.

## Future

_Priorities refined 2026-05-31 — the deterministic, fact-providing half of each item is the high-value core; the generative/active half (auto-fix, suggest) competes with what the LLM already does well, and is deferred._

### 1. Actionable guardrail verdicts (validate_proposal v2)
The valuable deterministic core: turn `validate_proposal`'s verdict into evidence — cite the violated rule, count the precedent (e.g. "47 controller→service edges, 0 controller→repository"), point to the canonical exemplar, and enumerate the exact missing structural wiring (which DI injection + which module import) to make the proposal legal. The agent then writes the trivial code. Gated on actually running `validate_proposal` in the loop.
- **Deferred (overreach):** auto-fixer code patches / synthesized blueprints — the generative half erodes trust in a deterministic tool; leave the patch to the agent.

### 2. Cross-Repo Intelligence
Federated graphs linking multiple monorepos. Highest ceiling — the one thing an agent structurally cannot do (see a sibling repo while editing the current one) — but heavy (federation, graph sync) and needs a real multi-repo eval set. Deferred until a concrete multi-repo need.
- **Global Impact Analysis:** cross-repo contract change tracking.

### 3. Refactoring suggestions
The deterministic metrics index (`code_metrics`) shipped. Remaining deferred idea:
- **`suggest_refactoring`:** the fuzzy half — risks low-signal noise that competes with LLM intuition; only worth it with careful thresholds (the self_check noise lesson).

## Known limits (honest)
- **Static extraction** — cannot see runtime-only config.
- **Eval set** — currently 3 monorepos (expanding soon).

## Related artifacts
- [`docs/BENCHMARKS.md`](./docs/BENCHMARKS.md) — Durable summary.
- [`docs/comparison.html`](./docs/comparison.html) — Capability matrix.
