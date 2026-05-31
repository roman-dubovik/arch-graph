// Minimal NestJS bootstrap stub for build.test.ts httpRoots test
declare const NestFactory: { create: (m: any) => Promise<any> };
declare class AppModule {}
async function bootstrap() {
    const app = await NestFactory.create(AppModule);
    app.setGlobalPrefix('api');
    await app.listen(3000);
}
bootstrap();
