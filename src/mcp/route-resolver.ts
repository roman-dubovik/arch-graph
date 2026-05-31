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

export function resolveUrl(graph: ArchGraph, input: string, opts: { direction?: 'forward' | 'reverse'; method?: string } = {}): ResolveUrlResult {
    const direction = opts.direction ?? (/^(\/|[A-Za-z]+\s+\/)/.test(input.trim()) ? 'reverse' : 'forward');
    const endpoints = collectEndpoints(graph);

    if (direction === 'forward') {
        const [cls, m] = input.trim().split('.', 2);
        const matches = endpoints
            .filter((e) => e.controllerClass === cls && (m === undefined || e.methodName === m))
            .map((e) => toMatch(graph, e));
        return { direction, matches };
    }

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
