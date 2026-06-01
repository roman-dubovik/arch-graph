# Design: Actionable `self_check` status (self-check-actionable-status-v1)

Date: 2026-05-26
Status: shipped (retro doc, written 2026-05-31)
Branch: landed on `main` (commits 7fc1673 … dd83d15)

> Retro note: this line was built test-first across 2026-05-24…05-27 without a
> pre-written design doc. This document reconstructs the goal, the contract, and
> the acceptance criteria from the shipped code (`src/code-intel/queries.ts`
> `selfCheck()`) and the four `queries.self-check.*.test.ts` suites, so the
> decision record is not lost.

## Goal

Make `self_check`'s `status` field **actionable**: it must go `degraded` ONLY when
there is a real silent-wrong-answer risk for a downstream tool, and stay `ok`
for the normal name-collision noise that a healthy NestJS monorepo always has.

The prior `stabilization-v1` verdict still over-fired on real targets: cross-service
fanout (every microservice declaring its own `AreaController`), per-script local
duplicates, React `IProps` interfaces, and generated-file symbols all surfaced as
"dangerous collisions", pushing `status` to `degraded` and scaring LLM agents away
from tools that were, in fact, safe to use.

The honesty contract: **a `degraded` status an agent learns to ignore is worse than
no status at all.** So `degraded` must mean "a lookup can silently return the wrong
answer", nothing weaker.

## Out of scope

- Changing the underlying collision detection (`ambiguousFqns` extraction) — unchanged.
- Renaming or de-duplicating user code — `self_check` reports, it does not mutate.
- Cross-file rename suggestions / auto-fix — agent territory.

## Status contract (the shipped semantics)

- `status: 'ok'` — index is complete; downstream lookups are unambiguous OR any
  remaining ambiguity is disambiguable by the caller (path suffix to
  `resolve_symbol`, file-qualified composite `id`). A non-empty
  `info.nameCollisions` does NOT degrade.
- `status: 'degraded'` — REAL problem: `warnings.skippedFiles` (missing graph
  edges) or `warnings.dangerousCollisions` (intra-service member/class FQN
  duplicate → downstream picks first-by-rank, can return the wrong class WITHOUT
  warning).
- `info` is purely informational, never gates behaviour — it exposes the volume
  and breakdown of harmless omonymy for transparency.

## Acceptance criteria

### A — Noise filters (drop from `dangerous`, never degrade)

Implemented in `isStructuralNoise(fqn, bucket)`:

- **F (universal local-only, primary).** If a collision bucket has SOME reference
  signal (at least one symbol referenced anywhere) but NONE of its symbols is
  referenced cross-file, the collision cannot cause a silent wrong answer → drop.
  Child→parent signal is aggregated (a class with a referenced method counts as
  referenced) so per-script `class Logger` whose `Logger.log` is called only in
  the same file is correctly treated as local. The "any signal" precondition
  prevents over-firing on minimal indices with no calls/impacts.
- **A1.** `*.logger` member collisions → always noise.
- **A2.** `*Cmd` member collisions → noise (NATS message-routing convention).
- **A3.** DTO/db-entity audit fields (`createdAt`, etc.) → noise ONLY when ALL
  parents are `dto`/`db-entity`.
- **D.** React-local Hungarian-`I`-prefix interfaces (`IProps`, `IFormProps`) in
  `.tsx` files → noise, both class-level (`IProps`) and field-level
  (`IProps.isLoading`) shapes.
- **E.** Generated-file collisions — every duplicate copy lives in a
  `*.generated.[tj]sx?` file → noise.
- **B8 (heritage).** All-delegation overrides sharing a single base class → same
  implementation effectively → noise.

### B — Service-prefix partition (the actionable split)

`dangerous` contains ONLY **intra-service** collisions:

- Cross-service duplicates (copies in different `packages/<svc>/` | `apps/<svc>/`
  | `libs/<svc>/`) → EXPECTED NestJS fanout → `info.collisionBreakdown` only,
  status stays `ok`.
- Same-service (or unrecognised layout) duplicates → real disambiguation risk →
  `warnings.dangerousCollisions`, status `degraded`.

`info.collisionBreakdown`: `{ structuralNoise, crossServiceDuplicates,
intraServiceDuplicates, classLevel }`.

### C — Status & message

- `degraded` iff `skippedFiles.length > 0 || dangerous.length > 0`.
- `degraded` message names the cause and the fix (use file-qualified `id`, or
  rename/delete the intra-service duplicate; rebuild after skipped-file fixes).
- `ok`-with-collisions message explains the remaining volume is expected fanout /
  normal omonymy and the agent should NOT be afraid to use the tools.
- Malformed `manifest.warnings` (present but wrong-typed) → `degraded` "rebuild
  recommended" (must not masquerade as a healthy legacy index).

## Tests (shipped, all green)

- `queries.self-check.local-only.test.ts` (6) — F filter.
- `queries.self-check.noise.test.ts` (7) — A1/A2/A3 + partition.
- `queries.self-check.react-generated.test.ts` (7) — D + E.
- `queries.self-check.actionable-status.test.ts` (6) — degraded-only-on-real-bugs.

## Known limits (honest)

- Service layout detection is path-prefix based (`packages|apps|libs/<svc>/`);
  non-standard monorepo layouts fall through to "intra-service" (conservative —
  may over-flag rather than under-flag, which preserves the honesty contract).
- `<dynamic>`-prefixed symbols are still counted as their literal placeholder.
