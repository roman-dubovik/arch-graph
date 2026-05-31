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
