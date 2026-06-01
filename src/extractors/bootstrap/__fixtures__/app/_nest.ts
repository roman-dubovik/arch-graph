// no-op NestJS shims — only names matter for ts-morph AST parsing.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unused-vars */
export function Controller(_p?: string): any { return () => {}; }
export function Get(_p?: string): any { return () => {}; }
export function Version(_v?: string): any { return () => {}; }
export const VersioningType = { URI: 'uri', HEADER: 'header', MEDIA_TYPE: 'media' };
export const NestFactory = { create: async (_m?: any): Promise<any> => ({ setGlobalPrefix() {}, enableVersioning() {}, async listen() {} }) };
export class AppModule {}
