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

    const warnedUnowned = new Set<string>();
    const ownerOf = (file: string): string => {
        const owner = ownership.findOwner(file);
        if (owner.kind === 'unknown' && !warnedUnowned.has(file)) {
            warnedUnowned.add(file);
            diagnostics.push({ file, line: 0, message: 'bootstrap file not owned by any configured service/lib — its global prefix/version will not apply to any endpoint (endpoints only resolve to service/lib owners)' });
        }
        return ownerNodeId(owner);
    };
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
                if (obj && !Node.isObjectLiteralExpression(obj)) {
                    // (a) arg present but not an object literal — mark dynamic
                    cfg.dynamic = true;
                    diagnostics.push({ file, line: loc.line, message: 'enableVersioning non-literal config — versioning not extracted' });
                } else if (obj && Node.isObjectLiteralExpression(obj)) {
                    const typeProp = obj.getProperty('type');
                    const typeText = typeProp?.getText() ?? '';
                    if (/VersioningType\.URI|['"]uri['"]/i.test(typeText)) type = 'uri';
                    const dvProp = obj.getProperty('defaultVersion');
                    if (dvProp && Node.isPropertyAssignment(dvProp)) {
                        const dvLit = strLit(dvProp.getInitializer());
                        if (dvLit === undefined) {
                            // (b) defaultVersion property exists but is non-literal
                            cfg.dynamic = true;
                            diagnostics.push({ file, line: loc.line, message: 'enableVersioning non-literal defaultVersion — version not extracted' });
                            defaultVersion = '<dynamic>';
                        } else {
                            defaultVersion = dvLit;
                        }
                    }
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
