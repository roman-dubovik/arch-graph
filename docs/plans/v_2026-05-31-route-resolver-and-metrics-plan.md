# Route Resolver + Code Metrics Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add two read-only MCP tools — `code_metrics` (raw ranked deterministic facts over the code-intel call graph) and `resolve_url` (bidirectional handler↔URL with NestJS global-prefix/URI-version folding).

**Architecture:** Module B is pure aggregation over the existing `CodeIntelIndex` (no new extraction). Module A adds one small ts-morph extractor for `setGlobalPrefix`/`enableVersioning`, stores results in a new optional `ArchGraph.httpRoots` field, and resolves full URLs at query time by composing that with existing `endpoint` nodes. Both follow the project's TDD rhythm: a RED test commit, then a feat commit.

**Tech Stack:** TypeScript, ts-morph, vitest, zod, `@modelcontextprotocol/sdk`.

**Spec:** [`docs/plans/2026-05-31-route-resolver-and-metrics-design.md`](./2026-05-31-route-resolver-and-metrics-design.md)

**Conventions observed in this codebase:**
- Tests are co-located `*.test.ts`; run a single file with `npx vitest run <path>`.
- MCP tools register via `server.registerTool(name, { description, inputSchema: { ...zod } }, async (args) => jsonResult(fn(await loadX(), args)))`. Code-intel tools use `loadCodeIntelFn()`; graph tools use `loadGraphFn()`.
- The TDD commit pattern is two commits per unit: `test(...): RED для <thing>` then `feat(...): <thing>`. Keep it.
- `CodeIntelSymbol extends SourceLoc` → has `.file`, `.line`, `.column`, plus `.id`, `.kind`, `.fqn`, `.endLine?`, `.parentId?`.
- Commit message trailer: `Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>`.

---

## File Structure

| File | Responsibility |
|---|---|
| `src/code-intel/metrics.ts` (create) | Pure metric functions + `computeMetric` dispatcher over `CodeIntelIndex`. |
| `src/code-intel/metrics.test.ts` (create) | Unit tests for all four metrics + dispatcher. |
| `src/extractors/bootstrap/extractor.ts` (create) | Extract `setGlobalPrefix`/`enableVersioning` per owner → `BootstrapHttpConfig[]`. |
| `src/extractors/bootstrap/extractor.test.ts` (create) | Unit tests for the extractor. |
| `src/extractors/bootstrap/__fixtures__/` (create) | On-disk mini NestJS app for acceptance. |
| `src/mcp/route-resolver.ts` (create) | `buildFullPath` + `resolveUrl(graph, input, opts)`. |
| `src/mcp/route-resolver.test.ts` (create) | Forward/reverse/composition tests + fixture acceptance. |
| `src/core/types.ts` (modify) | Add `ArchGraph.httpRoots?` + `BootstrapHttpConfig` type. |
| `src/pipeline/build.ts` (modify) | Call bootstrap extractor, attach `graph.httpRoots`. |
| `src/mcp/server.ts` (modify) | Register `code_metrics` + `resolve_url` tools. |
| `README.md`, `ROADMAP.md` (modify) | Tool list + Shipped entry (final task). |

---

# MODULE B — code_metrics (build first)

## Task 1: Coupling metrics (fan-in / fan-out)

**Files:**
- Create: `src/code-intel/metrics.ts`
- Test: `src/code-intel/metrics.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// src/code-intel/metrics.test.ts
import { describe, it, expect } from 'vitest';
import { computeMetric } from './metrics.js';
import type { CodeIntelIndex } from './types.js';

// Minimal index factory — only the fields the metrics read.
function idx(partial: Partial<CodeIntelIndex>): CodeIntelIndex {
    return {
        manifest: { schemaVersion: 2, builtAt: '', root: '', counts: { symbols: 0, calls: 0, flows: 0, branches: 0, impacts: 0 } },
        symbols: [], calls: [], flows: [], branches: [], impacts: [],
        ...partial,
    };
}

const sym = (id: string, over: Partial<CodeIntelIndex['symbols'][number]> = {}) =>
    ({ id, kind: 'method', name: id, fqn: id, file: `${id}.ts`, line: 1, column: 1, ...over }) as CodeIntelIndex['symbols'][number];
const call = (callerId: string, calleeId: string | undefined, n: number) =>
    ({ id: `c${n}`, callerId, callee: calleeId ?? '?', calleeId, caller: callerId, order: n, expression: '', args: [], file: 'x.ts', line: n, column: 1 }) as CodeIntelIndex['calls'][number];

describe('computeMetric — coupling', () => {
    it('fan_out counts DISTINCT callees per caller, ignoring unresolved', () => {
        const index = idx({
            symbols: [sym('A'), sym('B'), sym('C')],
            calls: [call('A', 'B', 1), call('A', 'C', 2), call('A', 'B', 3), call('A', undefined, 4)],
        });
        const r = computeMetric(index, 'fan_out');
        expect(r.returned[0]).toMatchObject({ symbolId: 'A', value: 2 });
    });

    it('fan_in counts DISTINCT callers per callee', () => {
        const index = idx({
            symbols: [sym('A'), sym('B'), sym('C')],
            calls: [call('A', 'C', 1), call('B', 'C', 2), call('A', 'C', 3)],
        });
        const r = computeMetric(index, 'fan_in');
        expect(r.returned.find((x) => x.symbolId === 'C')).toMatchObject({ value: 2 });
    });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/code-intel/metrics.test.ts`
Expected: FAIL — "Cannot find module './metrics.js'".

- [ ] **Step 3: Write minimal implementation**

```ts
// src/code-intel/metrics.ts
import type { CodeIntelIndex, CodeIntelSymbol } from './types.js';

export type MetricName = 'fan_out' | 'fan_in' | 'length' | 'branches' | 'members';

export interface MetricRow {
    symbolId: string;
    fqn: string;
    file: string;
    line: number;
    value: number;
}

export interface MetricResult {
    metric: MetricName;
    returned: MetricRow[];
    totalCandidates: number;
    skipped: number;
}

interface MetricOptions {
    topN?: number;
    pathFilter?: string;
}

function rowFor(sym: CodeIntelSymbol, value: number): MetricRow {
    return { symbolId: sym.id, fqn: sym.fqn, file: sym.file, line: sym.line, value };
}

/** value-per-symbol producers. `skipped` counts eligible-but-uncomputable symbols. */
function rawRows(index: CodeIntelIndex, metric: MetricName): { rows: MetricRow[]; skipped: number } {
    const byId = new Map(index.symbols.map((s) => [s.id, s]));

    if (metric === 'fan_out' || metric === 'fan_in') {
        const adj = new Map<string, Set<string>>();
        for (const c of index.calls) {
            if (!c.calleeId) continue; // unresolved — not an edge
            const key = metric === 'fan_out' ? c.callerId : c.calleeId;
            const other = metric === 'fan_out' ? c.calleeId : c.callerId;
            if (!adj.has(key)) adj.set(key, new Set());
            adj.get(key)!.add(other);
        }
        const rows: MetricRow[] = [];
        for (const [id, set] of adj) {
            const sym = byId.get(id);
            if (sym) rows.push(rowFor(sym, set.size));
        }
        return { rows, skipped: 0 };
    }

    throw new Error(`metric ${metric} not yet implemented`);
}

export function computeMetric(index: CodeIntelIndex, metric: MetricName, opts: MetricOptions = {}): MetricResult {
    const { rows, skipped } = rawRows(index, metric);
    const filtered = opts.pathFilter ? rows.filter((r) => r.file.includes(opts.pathFilter!)) : rows;
    filtered.sort((a, b) => b.value - a.value);
    const topN = opts.topN ?? 20;
    return { metric, returned: filtered.slice(0, topN), totalCandidates: filtered.length, skipped };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/code-intel/metrics.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add src/code-intel/metrics.ts src/code-intel/metrics.test.ts
git commit -m "feat(code-intel): code_metrics coupling (fan-in/fan-out)

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 2: function length (LOC) metric

**Files:**
- Modify: `src/code-intel/metrics.ts`, `src/code-intel/metrics.test.ts`

- [ ] **Step 1: Write the failing test** (append to `metrics.test.ts`)

```ts
describe('computeMetric — length', () => {
    it('uses endLine - line, skips symbols without endLine, only fn/method kinds', () => {
        const index = idx({
            symbols: [
                sym('big', { kind: 'method', line: 10, endLine: 60 }),
                sym('small', { kind: 'function', line: 5, endLine: 8 }),
                sym('noEnd', { kind: 'method', line: 1 }),          // skipped
                sym('aClass', { kind: 'class', line: 1, endLine: 99 }), // ignored kind
            ],
        });
        const r = computeMetric(index, 'length');
        expect(r.returned.map((x) => x.symbolId)).toEqual(['big', 'small']);
        expect(r.returned[0]).toMatchObject({ symbolId: 'big', value: 50 });
        expect(r.skipped).toBe(1);
    });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/code-intel/metrics.test.ts -t length`
Expected: FAIL — `metric length not yet implemented`.

- [ ] **Step 3: Write minimal implementation** (add a branch in `rawRows`, before the final `throw`)

```ts
    if (metric === 'length') {
        const LEN_KINDS = new Set(['function', 'method']);
        const rows: MetricRow[] = [];
        let skipped = 0;
        for (const s of index.symbols) {
            if (!LEN_KINDS.has(s.kind)) continue;
            if (s.endLine === undefined) { skipped++; continue; }
            rows.push(rowFor(s, s.endLine - s.line));
        }
        return { rows, skipped };
    }
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/code-intel/metrics.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/code-intel/metrics.ts src/code-intel/metrics.test.ts
git commit -m "feat(code-intel): code_metrics function length (LOC)

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 3: branch complexity metric

**Files:**
- Modify: `src/code-intel/metrics.ts`, `src/code-intel/metrics.test.ts`

- [ ] **Step 1: Write the failing test** (append)

```ts
describe('computeMetric — branches', () => {
    it('counts branches per functionId, attributed to the function symbol', () => {
        const branch = (functionId: string, n: number) =>
            ({ id: `b${n}`, functionId, functionName: functionId, condition: 'x', thenText: '', nestedIn: [], calls: [], file: 'f.ts', line: n, column: 1 }) as CodeIntelIndex['branches'][number];
        const index = idx({
            symbols: [sym('hot', { kind: 'method' }), sym('cold', { kind: 'method' })],
            branches: [branch('hot', 1), branch('hot', 2), branch('hot', 3), branch('cold', 4)],
        });
        const r = computeMetric(index, 'branches');
        expect(r.returned[0]).toMatchObject({ symbolId: 'hot', value: 3 });
        expect(r.returned[1]).toMatchObject({ symbolId: 'cold', value: 1 });
    });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/code-intel/metrics.test.ts -t branches`
Expected: FAIL — `metric branches not yet implemented`.

- [ ] **Step 3: Write minimal implementation** (add branch in `rawRows`)

```ts
    if (metric === 'branches') {
        const byId = new Map(index.symbols.map((s) => [s.id, s]));
        const counts = new Map<string, number>();
        for (const b of index.branches) counts.set(b.functionId, (counts.get(b.functionId) ?? 0) + 1);
        const rows: MetricRow[] = [];
        for (const [id, count] of counts) {
            const sym = byId.get(id);
            if (sym) rows.push(rowFor(sym, count));
        }
        return { rows, skipped: 0 };
    }
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/code-intel/metrics.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/code-intel/metrics.ts src/code-intel/metrics.test.ts
git commit -m "feat(code-intel): code_metrics branch complexity

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 4: god-class (member count) metric

**Files:**
- Modify: `src/code-intel/metrics.ts`, `src/code-intel/metrics.test.ts`

- [ ] **Step 1: Write the failing test** (append)

```ts
describe('computeMetric — members', () => {
    it('counts children (parentId) per class symbol', () => {
        const index = idx({
            symbols: [
                sym('C', { kind: 'class' }),
                sym('C.m1', { kind: 'method', parentId: 'C' }),
                sym('C.m2', { kind: 'method', parentId: 'C' }),
                sym('C.f1', { kind: 'field', parentId: 'C' }),
                sym('D', { kind: 'class' }),
            ],
        });
        const r = computeMetric(index, 'members');
        expect(r.returned.find((x) => x.symbolId === 'C')).toMatchObject({ value: 3 });
        expect(r.returned.find((x) => x.symbolId === 'D')).toMatchObject({ value: 0 });
    });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/code-intel/metrics.test.ts -t members`
Expected: FAIL — `metric members not yet implemented`.

- [ ] **Step 3: Write minimal implementation** (add branch in `rawRows`)

```ts
    if (metric === 'members') {
        const childCount = new Map<string, number>();
        for (const s of index.symbols) {
            if (s.parentId) childCount.set(s.parentId, (childCount.get(s.parentId) ?? 0) + 1);
        }
        const rows = index.symbols
            .filter((s) => s.kind === 'class')
            .map((s) => rowFor(s, childCount.get(s.id) ?? 0));
        return { rows, skipped: 0 };
    }
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/code-intel/metrics.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add src/code-intel/metrics.ts src/code-intel/metrics.test.ts
git commit -m "feat(code-intel): code_metrics god-class member count

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 5: register `code_metrics` MCP tool

**Files:**
- Modify: `src/mcp/server.ts` (add import near the other code-intel imports ~line 60; register near `self_check` ~line 690)
- Modify: `src/mcp/code-intel.test.ts` (add a wiring smoke test)

- [ ] **Step 1: Write the failing test** (append to `src/mcp/code-intel.test.ts`)

```ts
import { computeMetric } from '../code-intel/metrics.js';
// (reuse this file's existing helpers to build a small CodeIntelIndex; if none,
//  import { computeMetric } and assert the dispatcher contract directly)
describe('code_metrics dispatcher contract', () => {
    it('returns a MetricResult with topN slicing and truncation count', () => {
        const index = { manifest: { schemaVersion: 2, builtAt: '', root: '', counts: { symbols: 0, calls: 0, flows: 0, branches: 0, impacts: 0 } }, symbols: [], calls: [], flows: [], branches: [], impacts: [] } as any;
        const r = computeMetric(index, 'fan_out', { topN: 5 });
        expect(r).toMatchObject({ metric: 'fan_out', returned: [], totalCandidates: 0, skipped: 0 });
    });
});
```

- [ ] **Step 2: Run test to verify it fails (or passes trivially) then add the tool**

Run: `npx vitest run src/mcp/code-intel.test.ts -t code_metrics`
Expected: PASS for the dispatcher contract (function exists). This step exists to lock the public contract before wiring the tool.

- [ ] **Step 3: Register the tool in `server.ts`**

Add import:
```ts
import { computeMetric } from '../code-intel/metrics.js';
```
Register (place after the `self_check` registration block):
```ts
    server.registerTool(
        'code_metrics',
        {
            description:
                'Ranked DETERMINISTIC code-quality facts (no smell labels, no thresholds — you interpret). ' +
                'metric: fan_out (distinct callees — god-logic), fan_in (distinct callers — hub/blast-radius), ' +
                'length (method/function LOC), branches (cyclomatic proxy), members (class method+field count). ' +
                'Returns top-N rows {symbolId, fqn, file, line, value} plus totalCandidates/skipped so truncation is explicit.',
            inputSchema: {
                metric: z.enum(['fan_out', 'fan_in', 'length', 'branches', 'members']),
                topN: z.number().int().positive().max(200).optional(),
                pathFilter: z.string().optional().describe('Substring match on file path.'),
            },
        },
        async ({ metric, topN, pathFilter }) =>
            jsonResult(computeMetric(await loadCodeIntelFn(), metric, { topN, pathFilter })),
    );
```

- [ ] **Step 4: Typecheck + full code-intel test run**

Run: `npx vitest run src/mcp/code-intel.test.ts src/code-intel/metrics.test.ts`
Expected: PASS. Then `npx tsc -p tsconfig.typecheck.json` → no errors.

- [ ] **Step 5: Commit**

```bash
git add src/mcp/server.ts src/mcp/code-intel.test.ts
git commit -m "feat(mcp): register code_metrics tool

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

# MODULE A — resolve_url

## Task 6: `ArchGraph.httpRoots` type + `BootstrapHttpConfig`

**Files:**
- Modify: `src/core/types.ts` (add type + field on `ArchGraph`)

- [ ] **Step 1: Add the types** (no test — type-only; the extractor test in Task 7 exercises them)

In `src/core/types.ts`, add above `ArchGraph`:
```ts
/** Per-owner HTTP bootstrap config (from setGlobalPrefix / enableVersioning). */
export interface BootstrapHttpConfig {
    globalPrefix?: string;
    versioning?: { type: 'uri' | 'other'; defaultVersion?: string };
    /** A contributing argument was non-literal — full URLs carry `<dynamic>`. */
    dynamic?: boolean;
}
```
Add the optional field to `ArchGraph`:
```ts
export interface ArchGraph {
    version: string;
    buildAt: string;
    root: string;
    nodes: GraphNode[];
    edges: GraphEdge[];
    /** Keyed by owner node id, e.g. `service:foo`. Absent when no bootstrap config found. */
    httpRoots?: Record<string, BootstrapHttpConfig>;
}
```

- [ ] **Step 2: Typecheck**

Run: `npx tsc -p tsconfig.typecheck.json`
Expected: no errors (optional field is backward-compatible).

- [ ] **Step 3: Commit**

```bash
git add src/core/types.ts
git commit -m "feat(core): ArchGraph.httpRoots + BootstrapHttpConfig type

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 7: bootstrap extractor

**Files:**
- Create: `src/extractors/bootstrap/extractor.ts`
- Test: `src/extractors/bootstrap/extractor.test.ts`

Mirror the in-memory-project test style used by other extractor tests (`src/code-intel/extractor.test.ts` constructs a ts-morph `Project` with `createInMemoryProject`-style helpers; reuse `src/__fixtures__/in-memory-project.ts` if it exports a project factory, else `new Project({ useInMemoryFileSystem: true })`).

- [ ] **Step 1: Write the failing test**

```ts
// src/extractors/bootstrap/extractor.test.ts
import { describe, it, expect } from 'vitest';
import { Project } from 'ts-morph';
import { extractBootstrapHttp } from './extractor.js';
import { OwnershipRegistry } from '../../core/service-registry.js';

function projectWith(files: Record<string, string>): Project {
    const p = new Project({ useInMemoryFileSystem: true });
    for (const [path, src] of Object.entries(files)) p.createSourceFile(path, src);
    return p;
}
// Single-service ownership: everything under /app belongs to service:api.
const ownership = new OwnershipRegistry('/', [{ id: 'api', rootDir: '/app' } as any], []);

describe('extractBootstrapHttp', () => {
    it('captures setGlobalPrefix string literal per owner', () => {
        const p = projectWith({
            '/app/main.ts': `const app = await NestFactory.create(AppModule); app.setGlobalPrefix('api');`,
        });
        const r = extractBootstrapHttp(p, ownership);
        expect(r.configs).toContainEqual(expect.objectContaining({ ownerId: 'service:api', globalPrefix: 'api' }));
    });

    it('captures URI versioning with defaultVersion', () => {
        const p = projectWith({
            '/app/main.ts': `app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });`,
        });
        const r = extractBootstrapHttp(p, ownership);
        expect(r.configs[0].versioning).toEqual({ type: 'uri', defaultVersion: '1' });
    });

    it('emits <dynamic> + diagnostic for non-literal prefix', () => {
        const p = projectWith({ '/app/main.ts': `app.setGlobalPrefix(API_PREFIX);` });
        const r = extractBootstrapHttp(p, ownership);
        expect(r.configs[0]).toMatchObject({ globalPrefix: '<dynamic>', dynamic: true });
        expect(r.diagnostics.length).toBeGreaterThan(0);
    });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/extractors/bootstrap/extractor.test.ts`
Expected: FAIL — "Cannot find module './extractor.js'".

- [ ] **Step 3: Write minimal implementation**

```ts
// src/extractors/bootstrap/extractor.ts
import { Node, SyntaxKind, type Project, type CallExpression } from 'ts-morph';
import type { OwnershipRegistry } from '../../core/service-registry.js';
import type { BootstrapHttpConfig } from '../../core/types.js';
import { ownerNodeId } from '../../mapper/owner-node.js';

export interface BootstrapHttpSite extends BootstrapHttpConfig {
    ownerId: string;
}
export interface BootstrapExtractResult {
    configs: BootstrapHttpSite[];
    diagnostics: Array<{ file: string; line: number; message: string }>;
}

/** Literal string from a node, or undefined if non-literal. */
function strLit(node: Node | undefined): string | undefined {
    if (node && Node.isStringLiteral(node)) return node.getLiteralValue();
    return undefined;
}

export function extractBootstrapHttp(project: Project, ownership: OwnershipRegistry): BootstrapExtractResult {
    const byOwner = new Map<string, BootstrapHttpConfig>();
    const diagnostics: BootstrapExtractResult['diagnostics'] = [];

    const ownerOf = (file: string): string => ownerNodeId(ownership.findOwner(file));
    const cfgFor = (file: string): BootstrapHttpConfig => {
        const id = ownerOf(file);
        if (!byOwner.has(id)) byOwner.set(id, {});
        return byOwner.get(id)!;
    };

    for (const sf of project.getSourceFiles()) {
        const text = sf.getFullText();
        if (!text.includes('setGlobalPrefix') && !text.includes('enableVersioning')) continue;
        const file = sf.getFilePath();

        for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression) as CallExpression[]) {
            const expr = call.getExpression();
            if (!Node.isPropertyAccessExpression(expr)) continue;
            const method = expr.getName();
            const args = call.getArguments();
            const loc = sf.getLineAndColumnAtPos(call.getStart());

            if (method === 'setGlobalPrefix') {
                const lit = strLit(args[0]);
                const cfg = cfgFor(file);
                if (lit === undefined) {
                    cfg.globalPrefix = '<dynamic>'; cfg.dynamic = true;
                    diagnostics.push({ file, line: loc.line, message: 'setGlobalPrefix uses non-literal arg — using <dynamic> placeholder' });
                } else {
                    cfg.globalPrefix = lit;
                }
            } else if (method === 'enableVersioning') {
                const cfg = cfgFor(file);
                const obj = args[0];
                let type: 'uri' | 'other' = 'other';
                let defaultVersion: string | undefined;
                if (obj && Node.isObjectLiteralExpression(obj)) {
                    const typeProp = obj.getProperty('type');
                    const typeText = typeProp?.getText() ?? '';
                    if (/VersioningType\.URI|['"]uri['"]/i.test(typeText)) type = 'uri';
                    const dvProp = obj.getProperty('defaultVersion');
                    if (dvProp && Node.isPropertyAssignment(dvProp)) defaultVersion = strLit(dvProp.getInitializer());
                }
                cfg.versioning = defaultVersion !== undefined ? { type, defaultVersion } : { type };
            }
        }
    }

    return {
        configs: [...byOwner.entries()].map(([ownerId, c]) => ({ ownerId, ...c })),
        diagnostics,
    };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/extractors/bootstrap/extractor.test.ts`
Expected: PASS (3 tests). If the `OwnershipRegistry` constructor shape differs, adjust the test's `ServiceManifest` literal to match `src/core/service-registry.ts` (`{ id, rootDir }`).

- [ ] **Step 5: Commit**

```bash
git add src/extractors/bootstrap/extractor.ts src/extractors/bootstrap/extractor.test.ts
git commit -m "feat(extractor): bootstrap setGlobalPrefix/enableVersioning extractor

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 8: wire bootstrap extractor into build + attach `graph.httpRoots`

**Files:**
- Modify: `src/pipeline/build.ts` (import near line 18; call alongside the endpoint domain ~line 446; attach after `assembleGraph`)

- [ ] **Step 1: Write the failing test** — extend `src/pipeline/build.test.ts`

Add a fixture file to the existing build test's in-memory/disk project with a `main.ts` containing `app.setGlobalPrefix('api')`, then assert:
```ts
it('populates graph.httpRoots from bootstrap', async () => {
    const { graph } = await buildGraph(/* existing test cfg that has an app with main.ts */);
    expect(graph.httpRoots).toBeDefined();
    expect(Object.values(graph.httpRoots!)[0]).toMatchObject({ globalPrefix: 'api' });
});
```
If `build.test.ts` uses a fixed on-disk fixture, add `main.ts` to that fixture instead and assert the same.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/pipeline/build.test.ts -t httpRoots`
Expected: FAIL — `graph.httpRoots` is `undefined`.

- [ ] **Step 3: Wire it in `build.ts`**

Import:
```ts
import { extractBootstrapHttp } from '../extractors/bootstrap/extractor.js';
```
After the endpoints block (~line 463) and BEFORE `assembleGraph`/after it (httpRoots needs the assembled graph object), add:
```ts
    const bootstrap = extractBootstrapHttp(project, ownership);
```
Immediately after `const graph = assembleGraph(...)`:
```ts
    if (bootstrap.configs.length > 0) {
        graph.httpRoots = Object.fromEntries(
            bootstrap.configs.map(({ ownerId, ...cfg }) => [ownerId, cfg]),
        );
    }
```
Merge `bootstrap.diagnostics` into the diagnostics object under a new `bootstrap` key (follow the `endpoint:` diagnostics pattern at ~line 604).

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/pipeline/build.test.ts`
Expected: PASS. Then `npx tsc -p tsconfig.typecheck.json` → no errors.

- [ ] **Step 5: Commit**

```bash
git add src/pipeline/build.ts src/pipeline/build.test.ts
git commit -m "feat(pipeline): populate graph.httpRoots from bootstrap extractor

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 9: `buildFullPath` composition

**Files:**
- Create: `src/mcp/route-resolver.ts`
- Test: `src/mcp/route-resolver.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// src/mcp/route-resolver.test.ts
import { describe, it, expect } from 'vitest';
import { buildFullPath } from './route-resolver.js';

describe('buildFullPath', () => {
    it('folds globalPrefix + v{version} + pattern, normalising slashes', () => {
        expect(buildFullPath({ globalPrefix: 'api', versioning: { type: 'uri' } }, '1', '/users/:id'))
            .toEqual({ fullPath: '/api/v1/users/:id', dynamic: false });
    });
    it('omits version when VERSION_NEUTRAL (no own version, no defaultVersion)', () => {
        expect(buildFullPath({ globalPrefix: 'api', versioning: { type: 'uri' } }, undefined, '/users'))
            .toEqual({ fullPath: '/api/users', dynamic: false });
    });
    it('applies defaultVersion when the route has NO explicit @Version', () => {
        // The common NestJS style: enableVersioning({defaultVersion}) set once,
        // routes annotate nothing → URL still carries /v{defaultVersion}/.
        expect(buildFullPath({ globalPrefix: 'api', versioning: { type: 'uri', defaultVersion: '2' } }, undefined, '/users'))
            .toEqual({ fullPath: '/api/v2/users', dynamic: false });
    });
    it('own @Version overrides defaultVersion', () => {
        expect(buildFullPath({ globalPrefix: 'api', versioning: { type: 'uri', defaultVersion: '2' } }, '1', '/users'))
            .toEqual({ fullPath: '/api/v1/users', dynamic: false });
    });
    it('no global prefix, no versioning → pattern unchanged', () => {
        expect(buildFullPath(undefined, undefined, '/users/:id'))
            .toEqual({ fullPath: '/users/:id', dynamic: false });
    });
    it('marks dynamic when a contributing piece is <dynamic>', () => {
        expect(buildFullPath({ globalPrefix: '<dynamic>', dynamic: true }, undefined, '/users'))
            .toMatchObject({ dynamic: true });
    });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/mcp/route-resolver.test.ts`
Expected: FAIL — "Cannot find module './route-resolver.js'".

- [ ] **Step 3: Write minimal implementation**

```ts
// src/mcp/route-resolver.ts
import type { ArchGraph, BootstrapHttpConfig } from '../core/types.js';

function normalize(raw: string): string {
    const n = raw.replace(/\/+/g, '/').replace(/\/$/, '');
    return n === '' ? '/' : n;
}

/** Compose the full runtime URL pattern for one endpoint. */
export function buildFullPath(
    root: BootstrapHttpConfig | undefined,
    version: string | undefined,
    pattern: string,
): { fullPath: string; dynamic: boolean } {
    const parts: string[] = [];
    if (root?.globalPrefix) parts.push(root.globalPrefix);
    // URI versioning: insert v{version} after global prefix, before controller path.
    // The route's own @Version wins; otherwise fall back to enableVersioning's
    // defaultVersion (NestJS applies it to every route without an explicit version).
    const effectiveVersion = version ?? root?.versioning?.defaultVersion;
    if (root?.versioning?.type === 'uri' && effectiveVersion !== undefined) parts.push(`v${effectiveVersion}`);
    parts.push(pattern);
    return { fullPath: normalize('/' + parts.join('/')), dynamic: root?.dynamic === true || pattern.includes('<dynamic>') };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/mcp/route-resolver.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/mcp/route-resolver.ts src/mcp/route-resolver.test.ts
git commit -m "feat(mcp): buildFullPath URL composition (prefix + uri-version)

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 10: `resolveUrl` forward (handler → URL)

**Files:**
- Modify: `src/mcp/route-resolver.ts`, `src/mcp/route-resolver.test.ts`

Endpoint nodes: `id = "endpoint:METHOD /pattern"`, `meta.controllerClass`, `meta.methodName`, `meta.version?`; an `endpoint-of` edge runs endpoint → owner node id.

- [ ] **Step 1: Write the failing test** (append)

```ts
import type { ArchGraph } from '../core/types.js';
import { resolveUrl } from './route-resolver.js';

function graphWith(over: Partial<ArchGraph>): ArchGraph {
    return { version: '1', buildAt: '', root: '', nodes: [], edges: [], ...over };
}
const endpointNode = (method: string, pattern: string, controllerClass: string, methodName: string, version?: string) => ({
    id: `endpoint:${method} ${pattern}`, kind: 'endpoint' as const, label: `${method} ${pattern}`, path: 'c.ts',
    meta: { controllerClass, methodName, ...(version ? { version } : {}) },
});

describe('resolveUrl — forward', () => {
    it('handler → full URL with global prefix + version', () => {
        const graph = graphWith({
            nodes: [endpointNode('GET', '/orders/:id', 'OrdersController', 'findOne', '1')],
            edges: [{ from: 'endpoint:GET /orders/:id', to: 'service:api', kind: 'endpoint-of' } as any],
            httpRoots: { 'service:api': { globalPrefix: 'api', versioning: { type: 'uri' } } },
        });
        const r = resolveUrl(graph, 'OrdersController.findOne');
        expect(r.direction).toBe('forward');
        expect(r.matches[0]).toMatchObject({ method: 'GET', fullPath: '/api/v1/orders/:id', handler: 'OrdersController.findOne' });
    });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/mcp/route-resolver.test.ts -t forward`
Expected: FAIL — `resolveUrl` not exported.

- [ ] **Step 3: Write minimal implementation** (add to `route-resolver.ts`)

```ts
export interface RouteMatch {
    method: string;
    fullPath: string;
    handler: string;
    file?: string;
    dynamic: boolean;
}
export interface ResolveUrlResult {
    direction: 'forward' | 'reverse';
    matches: RouteMatch[];
}

interface EndpointRec { method: string; pattern: string; controllerClass: string; methodName: string; version?: string; ownerId?: string; file?: string; }

function collectEndpoints(graph: ArchGraph): EndpointRec[] {
    const ownerOf = new Map<string, string>(); // endpoint id → owner id
    for (const e of graph.edges) if (e.kind === 'endpoint-of') ownerOf.set(e.from, e.to);
    const recs: EndpointRec[] = [];
    for (const n of graph.nodes) {
        if (n.kind !== 'endpoint') continue;
        const [method, pattern] = n.label.split(' ', 2);
        const meta = (n.meta ?? {}) as Record<string, unknown>;
        recs.push({
            method, pattern,
            controllerClass: String(meta.controllerClass ?? ''),
            methodName: String(meta.methodName ?? ''),
            version: meta.version as string | undefined,
            ownerId: ownerOf.get(n.id),
            file: n.path,
        });
    }
    return recs;
}

function toMatch(graph: ArchGraph, rec: EndpointRec): RouteMatch {
    const root = rec.ownerId ? graph.httpRoots?.[rec.ownerId] : undefined;
    const { fullPath, dynamic } = buildFullPath(root, rec.version, rec.pattern);
    return { method: rec.method, fullPath, handler: `${rec.controllerClass}.${rec.methodName}`, file: rec.file, dynamic };
}

export function resolveUrl(graph: ArchGraph, input: string, opts: { direction?: 'forward' | 'reverse'; method?: string } = {}): ResolveUrlResult {
    const direction = opts.direction ?? (/^(\/|[A-Za-z]+\s+\/)/.test(input.trim()) ? 'reverse' : 'forward');
    const endpoints = collectEndpoints(graph);

    if (direction === 'forward') {
        const [cls, m] = input.split('.', 2);
        const matches = endpoints
            .filter((e) => e.controllerClass === cls && (m === undefined || e.methodName === m))
            .map((e) => toMatch(graph, e));
        return { direction, matches };
    }
    return { direction, matches: [] }; // reverse implemented in next task
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/mcp/route-resolver.test.ts`
Expected: PASS. If `GraphEdge` field names differ (`from/to/kind`), align the test + `collectEndpoints` to the real shape in `src/core/types.ts`.

- [ ] **Step 5: Commit**

```bash
git add src/mcp/route-resolver.ts src/mcp/route-resolver.test.ts
git commit -m "feat(mcp): resolveUrl forward (handler -> URL)

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 11: `resolveUrl` reverse (URL → handler)

**Files:**
- Modify: `src/mcp/route-resolver.ts`, `src/mcp/route-resolver.test.ts`

- [ ] **Step 1: Write the failing test** (append)

```ts
describe('resolveUrl — reverse', () => {
    const graph = graphWith({
        nodes: [
            endpointNode('GET', '/orders/:id', 'OrdersController', 'findOne', '1'),
            endpointNode('GET', '/orders/me', 'OrdersController', 'findMine', '1'),
        ],
        edges: [
            { from: 'endpoint:GET /orders/:id', to: 'service:api', kind: 'endpoint-of' } as any,
            { from: 'endpoint:GET /orders/me', to: 'service:api', kind: 'endpoint-of' } as any,
        ],
        httpRoots: { 'service:api': { globalPrefix: 'api', versioning: { type: 'uri' } } },
    });

    it('concrete URL → all overlapping handlers (no fake precedence)', () => {
        const r = resolveUrl(graph, '/api/v1/orders/me');
        expect(r.direction).toBe('reverse');
        const handlers = r.matches.map((m) => m.handler).sort();
        expect(handlers).toEqual(['OrdersController.findMine', 'OrdersController.findOne']);
    });
    it(':id segment does NOT match two path segments', () => {
        const r = resolveUrl(graph, '/api/v1/orders/1/2');
        expect(r.matches).toEqual([]);
    });
    it('method filter narrows results', () => {
        const r = resolveUrl(graph, '/api/v1/orders/me', { method: 'POST' });
        expect(r.matches).toEqual([]);
    });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/mcp/route-resolver.test.ts -t reverse`
Expected: FAIL — reverse returns `[]`.

- [ ] **Step 3: Implement reverse** (replace the reverse stub `return` in `resolveUrl`)

```ts
    // reverse
    const { method: inMethod, segs: inSegs } = parseUrlInput(input, opts.method);
    const matches = endpoints
        .map((e) => ({ e, match: toMatch(graph, e) }))
        .filter(({ e, match }) => {
            if (inMethod && e.method !== inMethod) return false;
            return segMatch(match.fullPath, inSegs);
        })
        .map(({ match }) => match);
    return { direction, matches };
```
Add helpers at module scope:
```ts
function splitSegs(path: string): string[] {
    return path.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
}
function parseUrlInput(input: string, method?: string): { method?: string; segs: string[] } {
    const trimmed = input.trim();
    const m = trimmed.match(/^([A-Za-z]+)\s+(\/.*)$/);
    if (m) return { method: m[1].toUpperCase(), segs: splitSegs(m[2]) };
    return { method: method?.toUpperCase(), segs: splitSegs(trimmed) };
}
/** Does a route pattern's full path match the concrete/pattern input segments? `:param` matches any one segment. */
function segMatch(fullPath: string, inSegs: string[]): boolean {
    const pSegs = splitSegs(fullPath);
    if (pSegs.length !== inSegs.length) return false;
    return pSegs.every((p, i) => p.startsWith(':') || inSegs[i].startsWith(':') || p === inSegs[i]);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/mcp/route-resolver.test.ts`
Expected: PASS (all forward + reverse).

- [ ] **Step 5: Commit**

```bash
git add src/mcp/route-resolver.ts src/mcp/route-resolver.test.ts
git commit -m "feat(mcp): resolveUrl reverse (URL -> handler, all candidates)

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 12: register `resolve_url` MCP tool

**Files:**
- Modify: `src/mcp/server.ts` (import near graph-query imports; register near `explain` ~line 528)

- [ ] **Step 1: Add import + registration**

```ts
import { resolveUrl } from './route-resolver.js';
```
```ts
    server.registerTool(
        'resolve_url',
        {
            description:
                'Bidirectional HTTP route resolver. REVERSE (headline): given a runtime URL like ' +
                '"/api/v1/orders/42" (optionally "GET /api/v1/orders/42"), returns the handler(s) — ' +
                'folds in setGlobalPrefix + URI version that are NOT visible at the controller. ' +
                'FORWARD: given "OrdersController.findOne", returns the full URL(s). Direction is ' +
                'auto-detected (leading "/" or "METHOD /" → reverse). Overlapping routes return ALL ' +
                'candidates (no fake NestJS precedence). `:param` matches exactly one segment.',
            inputSchema: {
                input: z.string().min(1).describe('A URL/path (reverse) or "Controller.method" (forward).'),
                direction: z.enum(['forward', 'reverse']).optional(),
                method: z.string().optional().describe('Optional HTTP method filter for reverse, e.g. GET.'),
            },
        },
        async ({ input, direction, method }) =>
            jsonResult(resolveUrl(await loadGraphFn(), input, { direction, method })),
    );
```

- [ ] **Step 2: Typecheck + run resolver tests**

Run: `npx tsc -p tsconfig.typecheck.json && npx vitest run src/mcp/route-resolver.test.ts`
Expected: no type errors; tests PASS.

- [ ] **Step 3: Commit**

```bash
git add src/mcp/server.ts
git commit -m "feat(mcp): register resolve_url tool

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 13: on-disk fixture app + end-to-end acceptance

**Files:**
- Create: `src/extractors/bootstrap/__fixtures__/app/_nest.ts`, `.../main.ts`, `.../orders.controller.ts`
- Test: `src/extractors/bootstrap/extractor.test.ts` (add an on-disk acceptance test)

Mirror `src/code-intel/__fixtures__/heritage/_decorators.ts` — local no-op shims so the fixture has NO `@nestjs/*` dependency (ts-morph parses AST only; `tsconfig.typecheck.json` already excludes `__fixtures__`, so this also keeps the typecheck gate clean).

- [ ] **Step 1: Create the fixture files**

```ts
// src/extractors/bootstrap/__fixtures__/app/_nest.ts
// no-op NestJS shims — only names matter for ts-morph AST parsing.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unused-vars */
export function Controller(_p?: string): any { return () => {}; }
export function Get(_p?: string): any { return () => {}; }
export function Version(_v?: string): any { return () => {}; }
export const VersioningType = { URI: 'uri', HEADER: 'header', MEDIA_TYPE: 'media' };
export const NestFactory = { create: async (_m?: any): Promise<any> => ({ setGlobalPrefix() {}, enableVersioning() {}, async listen() {} }) };
export class AppModule {}
```
```ts
// src/extractors/bootstrap/__fixtures__/app/main.ts
import { NestFactory, VersioningType, AppModule } from './_nest';
async function bootstrap() {
    const app = await NestFactory.create(AppModule);
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    await app.listen(3000);
}
bootstrap();
```
```ts
// src/extractors/bootstrap/__fixtures__/app/orders.controller.ts
import { Controller, Get, Version } from './_nest';
@Controller('orders')
export class OrdersController {
    @Version('1') @Get(':id') findOne() { return null; }
    @Version('1') @Get('me') findMine() { return null; }
}
```

- [ ] **Step 2: Write the failing acceptance test**

```ts
import { Project } from 'ts-morph';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const FIX = join(dirname(fileURLToPath(import.meta.url)), '__fixtures__/app');

it('acceptance: extracts global prefix + versioning from on-disk app', () => {
    const p = new Project({ useInMemoryFileSystem: false });
    p.addSourceFilesAtPaths(join(FIX, '**/*.ts'));
    const own = new OwnershipRegistry('/', [{ id: 'app', rootDir: FIX } as any], []);
    const r = extractBootstrapHttp(p, own);
    expect(r.configs[0]).toMatchObject({ ownerId: 'service:app', globalPrefix: 'api', versioning: { type: 'uri', defaultVersion: '1' } });
});
```

- [ ] **Step 3: Run test to verify it passes (extractor already implemented)**

Run: `npx vitest run src/extractors/bootstrap/extractor.test.ts`
Expected: PASS. (This is a coverage/regression test over real syntax, not new behaviour.)

- [ ] **Step 4: Confirm the fixture is excluded from self-build noise**

Verify `__fixtures__/` is already excluded by `arch-graph.config.ts` `excludeGlobs` (it is: `/__fixtures__/`). No change needed; note it in the commit.

- [ ] **Step 5: Commit**

```bash
git add src/extractors/bootstrap/__fixtures__ src/extractors/bootstrap/extractor.test.ts
git commit -m "test(extractor): on-disk bootstrap fixture app + acceptance

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 14: full suite + typecheck gate

- [ ] **Step 1: Run the whole suite**

Run: `npx vitest run`
Expected: all green except the pre-existing environment-gated `src/bench/run.test.ts` e5-base test (skipped/timeout without a cached model — NOT introduced here). Confirm the count went up by the new tests.

- [ ] **Step 2: Typecheck**

Run: `npx tsc -p tsconfig.typecheck.json`
Expected: no errors.

- [ ] **Step 3: No commit** (verification only).

---

## Task 15: docs — README tool list + ROADMAP Shipped

**Files:**
- Modify: `README.md` (tool list ~line 461 where existing tool names are listed)
- Modify: `ROADMAP.md` (move items 3 & 4 from Future → Shipped; add a dated entry)

- [ ] **Step 1: Update README tool list**

Add `code_metrics` and `resolve_url` to the MCP tool enumeration, each with a one-line description matching the tool `description` strings.

- [ ] **Step 2: Update ROADMAP**

Add under `## Shipped` (newest first):
```markdown
### Route resolver + code metrics (2026-05-31)
- **`resolve_url`** — bidirectional handler↔URL. Reverse (URL→handler) folds in `setGlobalPrefix` + URI version that are invisible at the controller; returns all overlapping candidates. `code_metrics` ships alongside.
- **`code_metrics`** — raw ranked deterministic facts (fan-in/out, function LOC, branch complexity, god-class members); no thresholds, no smell labels.
```
Remove the corresponding `### 3. Static Route Resolver` and `### 4. Code Metrics & Refactoring` blocks from `## Future` (or trim #4 to just the deferred `suggest_refactoring` with a note).

- [ ] **Step 3: Commit**

```bash
git add README.md ROADMAP.md
git commit -m "docs: ship resolve_url + code_metrics in README/ROADMAP

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Self-Review notes (for the implementer)

- **Spec coverage:** Module A (A1–A5 extractor, B storage, C1–C3 resolve, D tool, fixture, known limits) → Tasks 6–13. Module B (E1–E5 metrics, F tool) → Tasks 1–5. Docs → Task 15.
- **Deferred (must NOT appear):** RouterModule, version arrays, `exclude`, header/media versioning, `suggest_refactoring`, thresholds/labels. If you feel the urge to add a threshold to `code_metrics`, stop — that's the deferred half.
- **Confirmed against real types (2026-05-31):** `GraphEdge = { id, from, to, kind, ... }` (test edge literals use `as any` to skip `id`/`EdgeKind` — fine); `tsconfig.typecheck.json` excludes `src/**/__fixtures__/**` (fixture shims don't hit the typecheck gate); endpoint node has `label = "METHOD /pattern"`, `meta.controllerClass`, `meta.methodName`, `meta.version?`.
- **Still verify before coding:** `ServiceManifest` constructor shape for `OwnershipRegistry` (tests assume `{ id, rootDir }`). Adjust the test literals if it differs.
- **Honesty invariants:** non-literal args → `<dynamic>` + diagnostic (never silent); `defaultVersion` MUST fold into the URL for routes without an explicit `@Version` (else the resolver silently drops the version segment — a deterministic-tool silent-wrong-answer); `code_metrics` reports `skipped`/`totalCandidates` (no silent truncation); reverse returns all candidates (no faked precedence).
