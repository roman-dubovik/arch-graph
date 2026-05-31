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
