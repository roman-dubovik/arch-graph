// src/extractors/bootstrap/extractor.test.ts
import { describe, it, expect } from 'vitest';
import { Project } from 'ts-morph';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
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

    // FIX-1 RED: non-literal defaultVersion → dynamic:true + diagnostic
    it('non-literal defaultVersion → dynamic:true + diagnostic (FIX-1)', () => {
        const p = projectWith({
            '/app/main.ts': `app.enableVersioning({ type: VersioningType.URI, defaultVersion: DEFAULT_VERSION });`,
        });
        const r = extractBootstrapHttp(p, ownership);
        expect(r.configs[0].dynamic).toBe(true);
        expect(r.diagnostics.length).toBeGreaterThan(0);
    });

    // Two owners with different rootDirs and prefixes → two distinct configs
    it('two owners (service:api + service:worker) → configs.length===2 distinct', () => {
        const twoOwners = new OwnershipRegistry('/', [
            { id: 'api', rootDir: '/app1' } as any,
            { id: 'worker', rootDir: '/app2' } as any,
        ], []);
        const p = projectWith({
            '/app1/main.ts': `app.setGlobalPrefix('api');`,
            '/app2/main.ts': `app.setGlobalPrefix('worker');`,
        });
        const r = extractBootstrapHttp(p, twoOwners);
        expect(r.configs.length).toBe(2);
        const apiCfg = r.configs.find((c) => c.ownerId === 'service:api');
        const workerCfg = r.configs.find((c) => c.ownerId === 'service:worker');
        expect(apiCfg?.globalPrefix).toBe('api');
        expect(workerCfg?.globalPrefix).toBe('worker');
    });

    // Dedup: unowned file with BOTH setGlobalPrefix + enableVersioning → exactly ONE unknown-owner diagnostic
    it('unowned file with setGlobalPrefix + enableVersioning → exactly one unknown-owner diagnostic', () => {
        const p = projectWith({
            '/unowned/main.ts': `app.setGlobalPrefix('api'); app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });`,
        });
        const r = extractBootstrapHttp(p, ownership);
        const unownedDiags = r.diagnostics.filter(d => d.message.includes('not owned'));
        expect(unownedDiags.length).toBe(1);
    });

    // VersioningType.HEADER → type 'other'
    it('VersioningType.HEADER → versioning.type is "other"', () => {
        const p = projectWith({
            '/app/main.ts': `app.enableVersioning({ type: VersioningType.HEADER, header: 'X-Version' });`,
        });
        const r = extractBootstrapHttp(p, ownership);
        expect(r.configs[0].versioning?.type).toBe('other');
    });
});

const FIX = join(dirname(fileURLToPath(import.meta.url)), '__fixtures__/app');

it('acceptance: extracts global prefix + versioning from on-disk app', () => {
    const p = new Project({ useInMemoryFileSystem: false });
    p.addSourceFilesAtPaths(join(FIX, '**/*.ts'));
    const own = new OwnershipRegistry('/', [{ id: 'app', rootDir: FIX } as any], []);
    const r = extractBootstrapHttp(p, own);
    expect(r.configs[0]).toMatchObject({ ownerId: 'service:app', globalPrefix: 'api', versioning: { type: 'uri', defaultVersion: '1' } });
});
