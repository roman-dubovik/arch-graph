// src/mcp/route-resolver.test.ts
import { describe, it, expect } from 'vitest';
import { buildFullPath } from './route-resolver.js';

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
