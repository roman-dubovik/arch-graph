// src/mcp/route-resolver.test.ts
import { describe, it, expect } from 'vitest';
import { buildFullPath } from './route-resolver.js';
import type { ArchGraph } from '../core/types.js';
import { resolveUrl } from './route-resolver.js';

function graphWith(over: Partial<ArchGraph>): ArchGraph {
    return { version: '1', buildAt: '', root: '', nodes: [], edges: [], ...over };
}
const endpointNode = (method: string, pattern: string, controllerClass: string, methodName: string, version?: string) => ({
    id: `endpoint:${method} ${pattern}`, kind: 'endpoint' as const, label: `${method} ${pattern}`, path: 'c.ts',
    meta: { controllerClass, methodName, ...(version ? { version } : {}) },
});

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

    it('inline "GET /api/v1/orders/me" form → direction reverse, same result as separate method opt', () => {
        // Inline form: "METHOD /path" as a single string
        const rInline = resolveUrl(graph, 'GET /api/v1/orders/me');
        expect(rInline.direction).toBe('reverse');
        // Separate method opt form
        const rOpt = resolveUrl(graph, '/api/v1/orders/me', { method: 'GET' });
        // Both should return the same handlers
        const handlersInline = rInline.matches.map((m) => m.handler).sort();
        const handlersOpt = rOpt.matches.map((m) => m.handler).sort();
        expect(handlersInline).toEqual(handlersOpt);
    });

    it('"POST /api/v1/orders/me" → empty (no POST endpoints defined)', () => {
        const r = resolveUrl(graph, 'POST /api/v1/orders/me');
        expect(r.direction).toBe('reverse');
        expect(r.matches).toEqual([]);
    });
});
