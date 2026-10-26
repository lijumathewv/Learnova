import { Module, Controller, Get } from '@nestjs/common';
@Controller('health') class HealthController { @Get() getHealth() { return { status: 'ok', service: 'learnpassport-api' }; } }
@Module({ controllers: [HealthController] }) export class AppModule {}
