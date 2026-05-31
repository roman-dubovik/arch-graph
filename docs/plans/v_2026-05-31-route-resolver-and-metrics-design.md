# Design: Deterministic query expansion v1 — Route Resolver + Code Metrics

Date: 2026-05-31
Status: design (not yet implemented)
Branch: `feat/route-resolver-and-metrics` (to be created)

## Goal

Add two read-only, zero-LLM-token query capabilities that surface deterministic
facts an agent cannot cheaply or reliably compute by hand:

- **Module A — `resolve_url`**: bidirectional mapping between an HTTP handler
  (`Controller.method`) and its full runtime URL, with NestJS prefix/version
  folding. The headline is **reverse** (URL → handler): an agent sees
  `GET /api/v1/orders/42` in a log / frontend / bug report and wants the exact
  source handler. Today it must grep controllers and mentally re-derive the
  global prefix (declared far away in `main.ts`) and the URI version (not in the
  path at all) — exactly where hand-derivation breaks.
- **Module B — `code_metrics`**: ranked deterministic facts over the existing
  code-intel call graph — coupling (fan-in/fan-out), function length, branch
  complexity, god-class member counts. Surfaces "what's hot" across a large repo
  that no one can eyeball. Output is **raw ranked facts only** — no opinionated
  "smell" labels and no arbitrary thresholds (the `self_check` noise lesson:
  thresholds become noise that competes with LLM intuition).

Both ship as one stream: each is a new MCP tool plus a pure function over data
that is ~80–100% already extracted.

## Out of scope (deferred, documented as Known limits)

- `RouterModule.register(...)` / `forRoutes(...)` module-level route prefixes.
- Global-prefix `exclude` option; non-`v` or disabled version prefix (`prefix`
  option); header / media-type versioning.
- `@Version([...])` / object-form `version: [...]` arrays (extractor captures a
  single string literal today).
- `suggest_refactoring` and any threshold-based "smell" labelling.
- Architectural Policies / Auto-Fixer (#1) and Cross-Repo (#2) — separate work.

## Required input data (READ BEFORE STARTING)

No user-provided monorepo data is required; both modules validate against on-disk
fixtures built into this work (see Acceptance E.6 for metrics — code-intel
fixtures already exist; F for routing — a new bootstrap fixture app is needed
because arch-graph's own config sets `endpoint: false` and cannot self-dogfood).

---

## Module A — `resolve_url`

### A — Bootstrap extractor (`src/extractors/bootstrap/extractor.ts`)

**A1.** Scans source files for member-call expressions `*.setGlobalPrefix(<arg>)`
and `*.enableVersioning(<argObj>)`. Bootstrap files (`main.ts`) are already in the
build glob (`**/*.ts`, only `.spec/.test/.d.ts` excluded).

**A2.** Per call, resolve the owning service via `OwnershipRegistry.findOwner(file)`
→ `service:<id>` / `lib:<id>` / `unknown:<path>`.

**A3.** Capture per owner:
- `globalPrefix?: string` — string-literal arg of `setGlobalPrefix`.
- `versioning?: { type: 'uri' | 'other'; defaultVersion?: string }` — from
  `enableVersioning({ type: VersioningType.URI, defaultVersion })`. Only `URI`
  type folds into the path; other types are captured with `type:'other'` and a
  diagnostic, never folded.

**A4.** Non-literal args (`setGlobalPrefix(API_PREFIX)`, computed version) → emit a
`<dynamic>` placeholder + a diagnostic, mirroring the existing `@Controller(API_PREFIX)`
convention. Honest extraction: never silently drop.

**A5.** Returns `BootstrapHttpConfig[]` (one per owner that has either field). The
extractor is gated behind the existing `domains.endpoint` flag (resolve_url is
meaningless without endpoints).

### B — Storage: `ArchGraph.httpRoots` field (NOT a new NodeKind)

**B1.** This is per-service config metadata, not a structural entity traversed by
edges. Adding a `NodeKind` would drag in the exhaustiveness gate
(`types.kind.test.ts`), the mermaid renderer, and node-iterating switches for no
benefit. `ArchGraph` has no manifest sub-object (`{ version, buildAt, root,
nodes, edges }`), so add one optional top-level field — backward-compatible, and
`writeGraphJson` already does `JSON.stringify(graph)` so it round-trips for free:

```ts
// core/types.ts — ArchGraph
httpRoots?: Record<string /* owner node id, e.g. service:foo */, {
  globalPrefix?: string;
  versioning?: { type: 'uri' | 'other'; defaultVersion?: string };
  dynamic?: boolean; // a contributing arg was non-literal
}>
```

Populated post-`assembleGraph` in `build.ts` (`graph.httpRoots = …`).

**B2.** Owners with no bootstrap config simply have no entry → resolve to no
prefix (graceful; lib/unknown-owned controllers naturally fall here).

### C — `resolveUrl(graph, input, opts?)` (`src/mcp/route-resolver.ts`)

Pure function over `ArchGraph`. Direction auto-detected from `input` shape;
overridable via `opts.direction`.

**C1 — Forward (`Controller.method` → URL).** Find `endpoint` nodes where
`meta.controllerClass` + `meta.methodName` match. For each, compose the full path
(C3) using the endpoint's owner (via `endpoint-of` edge → `httpRoots[ownerId]`)
and the endpoint's `meta.version`. Return
`Array<{ method, fullPath, handler, file, line, dynamic? }>`.

**C2 — Reverse (URL / pattern → handler).** Input is a concrete URL
(`/api/v1/orders/42`), optionally `METHOD /path`, or a pattern with `:param`.
Compose the full path of every endpoint (C3), then match input segment-by-segment
where a `:param` segment matches any single concrete segment. Optional method
filter. **Return ALL candidates** on overlap (`/users/me` vs `/users/:id`) — do
NOT fake NestJS declaration-order precedence (honest: we cannot see registration
order reliably). Normalise leading/trailing slashes on input.

**C3 — Composition rule** (confirmed against NestJS docs: URI version is inserted
*after* the global prefix and *before* controller/route paths; default version
prefix is `v`):
```
fullPath = normalize( '/' + [globalPrefix] + ['/v' + version  unless VERSION_NEUTRAL]
                      + endpoint.pattern )
```
`endpoint.pattern` already contains controller-prefix + method-path (built by
`combinePattern`). Reuse the same slash-normalisation. If any contributing piece
is `<dynamic>`, the result carries `dynamic: true` and the dynamic segment is
left as `<dynamic>`.

### D — MCP tool `resolve_url` (`src/mcp/server.ts`)

**D1.** Register one tool `resolve_url` with params `{ input: string,
direction?: 'forward'|'reverse', method?: HttpMethod }`. Description states the
reverse use case explicitly. Returns the C1/C2 result as JSON. Empty-result is a
normal answer (not an error).

### Module A — Known limits

RouterModule prefixes; global-prefix `exclude`; non-`v`/disabled version prefix;
header/media-type versioning; `@Version([...])` arrays; controllers owned by
`lib`/`unknown` get no global prefix (owner resolution attributes them to the
lib, so an app's prefix is not applied).

---

## Module B — `code_metrics`

### E — Metrics functions (`src/code-intel/metrics.ts`)

Pure functions over `CodeIntelIndex`. All four reuse already-extracted data.

**E1 — coupling.** `fanOut(symbol)` = count of DISTINCT `calleeId` where
`callerId == symbol.id` (from `index.calls`; unresolved calls with no `calleeId`
are ignored for fan-out distinctness but may be counted as raw call-site volume —
decide in plan). `fanIn(symbol)` = count of DISTINCT `callerId` where
`calleeId == symbol.id`.

**E2 — function length (LOC).** `endLine - line` for `kind` in
{`function`, `method`, `arrow`/`function-expression` free functions}. Symbols
without `endLine` are skipped (reported in a `skipped` count, not silently).

**E3 — branch complexity.** Aggregate `flow.branches` per owning symbol (proxy for
cyclomatic complexity). Map each flow/branch to its enclosing symbol id.

**E4 — god-class (members).** For `kind: 'class'`, count children
(`symbols where parentId == class.id`), split into methods vs fields.

**E5 — output shape.** Each metric returns a ranked list
`Array<{ symbolId, fqn, file, line, value }>`, sorted desc by `value`. No labels,
no thresholds. A `skipped`/coverage note where a metric could not be computed for
some symbols (honest: no silent caps — if top-N truncates, say how many were
dropped).

**E6 — tests.** Reuse existing code-intel fixtures
(`src/code-intel/__fixtures__/`, including `heritage/`) — they already contain
classes, methods, calls, and branches sufficient to assert deterministic rankings.

### F — MCP tool `code_metrics` (`src/mcp/server.ts`)

**F1.** Register `code_metrics` with params
`{ metric: 'fan_out'|'fan_in'|'length'|'branches'|'members', topN?: number,
pathFilter?: string }`. Returns the E5 ranked list for the requested metric
(default `topN = 20`). `pathFilter` is a path-substring filter. Truncation beyond
`topN` is reported in the response (`totalCandidates`, `returned`).

### Module B — Known limits

Branch count is a proxy, not true cyclomatic complexity (no nesting weight). Fan
counts depend on call-resolution quality (unresolved dynamic calls are not edges).
No cross-file duplication / clone detection. No churn / git-history signal.

---

## Testing strategy

- Module A: unit tests for the bootstrap extractor (literal, object-form,
  `<dynamic>`, multi-service); composition unit tests (global prefix + version +
  VERSION_NEUTRAL + dynamic); `resolveUrl` forward & reverse incl. `:param`
  overlap returning all candidates; an on-disk fixture app acceptance test.
- Module B: deterministic ranking assertions over existing fixtures for each of
  the four metrics; `skipped`/truncation reporting.
- Both: MCP tool wiring smoke (params → JSON result) in `src/mcp/*.test.ts`.
- TDD throughout (RED test → feat), matching the project's existing rhythm.

## Build sequence (for the implementation plan)

1. Module B first (no new extractor, pure aggregation, fastest to green) — metrics
   functions → `code_metrics` tool.
2. Module A: bootstrap extractor + `httpRoots` storage → `resolveUrl` → tool →
   fixture app acceptance.
3. Docs: README tool list + ROADMAP Shipped entry on completion.
