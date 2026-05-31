// src/mcp/route-resolver.ts
import type { ArchGraph, BootstrapHttpConfig } from '../core/types.js';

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
