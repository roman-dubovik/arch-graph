import { NestFactory, VersioningType, AppModule } from './_nest';
async function bootstrap() {
    const app = await NestFactory.create(AppModule);
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    await app.listen(3000);
}
bootstrap();
