/**
 * End-to-end integration test: resolveUrl join holds on a REALLY-BUILT graph.
 *
 * Risk being tested: graph.httpRoots is keyed by ownerNodeId(findOwner(main.ts)),
 * while resolveUrl joins via the endpoint's `endpoint-of` edge target
 * (ownerNodeId(findOwner(orders.controller.ts))). Both files live under
 * apps/api/ so both should resolve to service:api — this test proves the join holds.
 *
 * WHY temp dir: `isExcludedSourceFile` drops any path containing `/.claude/`,
 * and this worktree IS under `.claude/`. Building fixture files here yields 0
 * endpoints. We write the mini-app to an OS temp dir outside `.claude/` instead.
 * We do NOT modify `isExcludedSourceFile` — the exclusion is intentional.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runBuild } from '../pipeline/build.js';
import { resolveUrl } from './route-resolver.js';
import type { ArchGraphConfig } from '../core/config.js';
import type { ArchGraph } from '../core/types.js';

let tempDir: string;
let graph: ArchGraph;

beforeAll(async () => {
    // Create temp dir OUTSIDE .claude/ — realpathSync resolves macOS /var → /private/var symlink
    // so cfg.root and ts-morph's getFilePath() share the same canonical prefix.
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), 'ag-route-e2e-')));

    // Write mini NestJS bootstrap — extractor matches decorator/method call text.
    mkdirSync(join(tempDir, 'apps', 'api', 'src'), { recursive: true });

    writeFileSync(
        join(tempDir, 'apps', 'api', 'src', 'main.ts'),
        `// Minimal NestJS bootstrap stub for route-resolver integration test
declare const NestFactory: { create: (m: any) => Promise<any> };
declare class AppModule {}
declare const VersioningType: { URI: string };
async function bootstrap() {
    const app = await NestFactory.create(AppModule);
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    await app.listen(3000);
}
bootstrap();
`,
    );

    writeFileSync(
        join(tempDir, 'apps', 'api', 'src', 'orders.controller.ts'),
        `// NestJS fixture — extractor matches decorator names only.
declare function Controller(prefix?: string): any;
declare function Get(path?: string): any;

@Controller('orders')
export class OrdersController {
    @Get(':id')
    findOne() { return null; }
}
`,
    );

    const cfg: ArchGraphConfig = {
        id: 'route-resolver-e2e',
        root: tempDir,
        appsGlob: 'apps/*',
    };

    const result = await runBuild(cfg);
    graph = result.graph;
}, 60_000);

afterAll(() => {
    if (tempDir) {
        rmSync(tempDir, { recursive: true, force: true });
    }
});

describe('resolveUrl integration — built graph (temp dir, outside .claude/)', () => {
    it('(a) join holds: httpRoots key matches endpoint-of edge target (service:api)', () => {
        // Find the OrdersController.findOne endpoint node
        const ep = graph.nodes.find(
            (n) =>
                n.kind === 'endpoint' &&
                String(n.meta?.['controllerClass']) === 'OrdersController' &&
                String(n.meta?.['methodName']) === 'findOne',
        );
        expect(
            ep,
            `endpoint node for OrdersController.findOne not found. All endpoint nodes: ${JSON.stringify(
                graph.nodes.filter((n) => n.kind === 'endpoint').map((n) => ({ id: n.id, meta: n.meta })),
            )}`,
        ).toBeDefined();

        // Find the endpoint-of edge for this endpoint
        const epOfEdge = graph.edges.find(
            (e) => e.kind === 'endpoint-of' && e.from === ep!.id,
        );
        expect(epOfEdge, `endpoint-of edge not found for ${ep?.id}`).toBeDefined();

        const edgeTarget = epOfEdge!.to;
        const httpRootsKeys = Object.keys(graph.httpRoots ?? {});

        // The join holds — edge target is in httpRoots, not an unknown: key
        expect(edgeTarget, `edge target should be service:api but got: ${edgeTarget}`).toBe('service:api');
        expect(
            httpRootsKeys,
            `httpRoots keys: ${JSON.stringify(httpRootsKeys)}, edge target: ${edgeTarget}`,
        ).toContain(edgeTarget);
        expect(edgeTarget, `edge target must not start with 'unknown:' — ownership resolution failed`).not.toMatch(
            /^unknown:/,
        );
    });

    it('(b) forward: OrdersController.findOne → /api/v1/orders/:id (defaultVersion fold)', () => {
        const result = resolveUrl(graph, 'OrdersController.findOne');
        expect(result.direction).toBe('forward');
        expect(result.matches.length, `Expected at least one match, got: ${JSON.stringify(result.matches)}`).toBeGreaterThan(0);
        expect(result.matches[0]!.fullPath).toBe('/api/v1/orders/:id');
    });

    it('(c) reverse: /api/v1/orders/42 → handler OrdersController.findOne', () => {
        const result = resolveUrl(graph, '/api/v1/orders/42');
        expect(result.direction).toBe('reverse');
        const handlers = result.matches.map((m) => m.handler);
        expect(
            handlers,
            `Expected OrdersController.findOne in handlers, got: ${JSON.stringify(handlers)}`,
        ).toContain('OrdersController.findOne');
    });
});
