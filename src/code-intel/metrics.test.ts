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
