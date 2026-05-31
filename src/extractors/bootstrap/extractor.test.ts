// src/extractors/bootstrap/extractor.test.ts
import { describe, it, expect } from 'vitest';
import { Project } from 'ts-morph';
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
});
