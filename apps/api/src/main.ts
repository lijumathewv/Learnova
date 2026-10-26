import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './module';
async function bootstrap() { const app = await NestFactory.create(AppModule); app.setGlobalPrefix('api/v1'); app.enableCors({ origin: [/^http:\/\/localhost:\d+$/] }); await app.listen(Number(process.env.API_PORT ?? 4000)); }
bootstrap().catch((error) => { console.error(error); process.exit(1); });
