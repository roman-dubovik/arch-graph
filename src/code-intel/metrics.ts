// src/code-intel/metrics.ts
import type { CodeIntelIndex, CodeIntelSymbol } from './types.js';

export type MetricName = 'fan_out' | 'fan_in' | 'length' | 'branches' | 'members';

export interface MetricRow {
    symbolId: string;
    fqn: string;
    file: string;
    line: number;
    /** Metric-dependent unit: lines of code for `length`; count (edges, branches, members) otherwise. */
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

    if (metric === 'branches') {
        const counts = new Map<string, number>();
        for (const b of index.branches) counts.set(b.functionId, (counts.get(b.functionId) ?? 0) + 1);
        const rows: MetricRow[] = [];
        for (const [id, count] of counts) {
            const sym = byId.get(id);
            if (sym) rows.push(rowFor(sym, count));
        }
        return { rows, skipped: 0 };
    }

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

    throw new Error(`metric ${metric} not yet implemented`);
}

export function computeMetric(index: CodeIntelIndex, metric: MetricName, opts: MetricOptions = {}): MetricResult {
    const { rows, skipped } = rawRows(index, metric);
    const filtered = opts.pathFilter ? rows.filter((r) => r.file.includes(opts.pathFilter!)) : rows;
    filtered.sort((a, b) => b.value - a.value);
    const topN = opts.topN ?? 20;
    return { metric, returned: filtered.slice(0, topN), totalCandidates: filtered.length, skipped };
}
